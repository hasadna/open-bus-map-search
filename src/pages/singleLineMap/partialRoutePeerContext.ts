import type {
  SiriSnapshotPydanticModel,
  SiriVehicleLocationsListGetRequest,
  SiriVehicleLocationWithRelatedPydanticModel,
} from '@hasadna/open-bus-api-client'
import { SIRI_API } from 'src/api/apiConfig'
import type { PositionGroup } from 'src/pages/components/map-related/map-types'
import { distanceMeters } from 'src/pages/components/utils/gpsCoverage'
import type { PartialRouteCandidate, PartialRouteResult } from './partialRouteDetection'

const MINUTE = 60_000
const BUCKET = 5 * MINUTE
const MAX_MISSING_WINDOW = 60 * MINUTE
const LOCAL_RADIUS = 1500
export const PEER_LIMIT = 3000
export const SNAPSHOT_LIMIT = 100
export const MAX_PEER_REQUESTS_PER_SCAN = 18
export const MAX_PEER_REQUESTS_PER_RIDE = 18
type Side = 'start' | 'end'
type Location = [number, number]
type Row = SiriVehicleLocationWithRelatedPydanticModel
type Bucket = { start: number; end: number }
type Scope = {
  operator: number
  line: number
  rideId: number
  gtfsRideId: number
  vehicle: string
  locations: Location[]
  buckets: Bucket[]
}
type CoverageStatus = 'supported' | 'possible_widespread_gap' | 'insufficient'
type SnapshotHealth = {
  status: CoverageStatus
  healthyBuckets: number
  totalBuckets: number
  unavailable: boolean
}
export type PeerContext = {
  status: CoverageStatus
  supportedBuckets: number
  totalBuckets: number
  snapshotHealth?: SnapshotHealth
  peerStatus?: CoverageStatus
  budgetExhausted?: boolean
}
type BoundaryContext = { candidate: PartialRouteCandidate; evidence: PeerContext }
type Context = Record<Side, BoundaryContext | null>
export type PeerScreenResult =
  | Exclude<PartialRouteResult, { status: 'review' }>
  | { status: 'insufficient'; reason: 'peer-context'; context: Context }
  | (Extract<PartialRouteResult, { status: 'review' }> & { context: Context })

const validId = (x: unknown): x is number =>
  typeof x === 'number' && Number.isSafeInteger(x) && x > 0
const validLoc = (lat?: number, lon?: number) =>
  typeof lat === 'number' &&
  typeof lon === 'number' &&
  Number.isFinite(lat) &&
  Number.isFinite(lon) &&
  lat >= 29 &&
  lat <= 33.5 &&
  lon >= 34 &&
  lon <= 36.3
const insufficient = (totalBuckets = 0): PeerContext => ({
  status: 'insufficient',
  supportedBuckets: 0,
  totalBuckets,
})

/**
 * Estimate the unobserved interval using planned elapsed time, aligned to the actual
 * boundary fix. The union with the planned endpoint time includes the scheduled
 * missing interval too. A longer or geographically broader interval abstains instead
 * of pretending a limited query covered it.
 */
export function peerScope(
  group: PositionGroup,
  side: Side,
  candidate: PartialRouteCandidate,
): Scope | undefined {
  const p = group.positions[0]?.point
  if (
    !p ||
    !validId(p.siriRideId) ||
    !validId(p.siriRideGtfsRideId) ||
    !validId(p.siriRouteLineRef) ||
    !validId(p.siriRouteOperatorRef) ||
    !p.siriRideVehicleRef?.trim()
  )
    return undefined
  if (
    group.positions.some(
      ({ point }) =>
        !point ||
        point.siriRideId !== p.siriRideId ||
        point.siriRideGtfsRideId !== p.siriRideGtfsRideId ||
        point.siriRideVehicleRef !== p.siriRideVehicleRef ||
        point.siriRouteLineRef !== p.siriRouteLineRef ||
        point.siriRouteOperatorRef !== p.siriRouteOperatorRef,
    )
  )
    return undefined
  const missing = candidate.unobservedStops
  if (!missing.length) return undefined
  const anchor = candidate.point.t
  const endpoint = side === 'start' ? missing[0].departure : missing.at(-1)!.time
  const plannedSpan =
    side === 'start'
      ? candidate.observedStop.time - endpoint
      : endpoint - candidate.observedStop.departure
  if (!Number.isFinite(plannedSpan) || plannedSpan < 0) return undefined
  const plannedAnchor =
    side === 'start' ? candidate.observedStop.time : candidate.observedStop.departure
  const span = Math.max(BUCKET, plannedSpan)
  const missingStart =
    side === 'start' ? Math.min(anchor - span, endpoint) : Math.min(anchor, plannedAnchor)
  const missingEnd =
    side === 'start' ? Math.max(anchor, plannedAnchor) : Math.max(anchor + span, endpoint)
  const width = missingEnd - missingStart
  if (!Number.isFinite(width) || width > MAX_MISSING_WINDOW) return undefined
  const start = Math.floor(missingStart / BUCKET) * BUCKET
  // At most 13 aligned missing buckets plus two flanks; at most three UTC snapshot hours.
  const missingBuckets = Math.ceil((missingEnd - start) / BUCKET)
  const buckets = Array.from({ length: missingBuckets + 2 }, (_, i) => ({
    start: start + (i - 1) * BUCKET,
    end: start + i * BUCKET,
  }))
  const locations = [...missing.map((s) => s.loc), candidate.observedStop.loc]
  // Avoid a broad geographical search when the missed segment is long.
  if (locations.some((loc) => distanceMeters(loc, candidate.observedStop.loc) > 10_000))
    return undefined
  return {
    operator: p.siriRouteOperatorRef,
    line: p.siriRouteLineRef,
    rideId: p.siriRideId,
    gtfsRideId: p.siriRideGtfsRideId,
    vehicle: p.siriRideVehicleRef,
    // The missing endpoint, not the first/last observed fix, is the local control.
    locations: [side === 'start' ? missing[0].loc : missing.at(-1)!.loc],
    buckets,
  }
}

export function peerRequest(
  scope: Scope,
  bucket = scope.buckets[0],
): SiriVehicleLocationsListGetRequest {
  const lats = scope.locations.map((loc) => loc[0])
  const lons = scope.locations.map((loc) => loc[1])
  // Rounded outward; bounded by peerScope. Extra rows are strictly filtered locally.
  const lower = (v: number) => Math.floor(v * 100) / 100
  const upper = (v: number) => Math.ceil(v * 100) / 100
  return {
    siriRoutesOperatorRef: String(scope.operator),
    recordedAtTimeFrom: new Date(bucket.start),
    recordedAtTimeTo: new Date(bucket.end - 1),
    latGreaterOrEqual: lower(Math.min(...lats) - 0.014),
    latLowerOrEqual: upper(Math.max(...lats) + 0.014),
    lonGreaterOrEqual: lower(Math.min(...lons) - 0.017),
    lonLowerOrEqual: upper(Math.max(...lons) + 0.017),
    orderBy: 'recorded_at_time asc',
    getCount: false,
    limit: PEER_LIMIT,
  }
}

/**
 * A positive control is a distinct moving vehicle/assignment, not a snapshot row
 * count. Require one same-line and one different-line peer in every 5-min bucket.
 * A gap between healthy flanks is consistent with a broader reporting gap, but
 * cannot establish a widespread outage. Neither result excludes a vehicle-specific
 * reporting failure, GPS drift/spoofing, mistaken trip association or detour.
 */
export function evaluatePeerContext(scope: Scope, rows: Row[] | undefined): PeerContext {
  if (
    !rows ||
    scope.buckets.some(
      (bucket) =>
        rows.filter((row) => {
          const time = row.recordedAtTime == null ? NaN : new Date(row.recordedAtTime).getTime()
          return time >= bucket.start && time < bucket.end
        }).length >= PEER_LIMIT,
    )
  )
    return insufficient(scope.buckets.length)
  type Fix = { time: number; loc: Location }
  type Peer = {
    id: number
    vehicle: string
    line: number
    fixes: Map<number, Fix>
    conflicting: boolean
  }
  const peers = new Map<number, Peer>()
  for (const row of rows) {
    const {
      siriRideId: id,
      siriRideVehicleRef: vehicle,
      siriRouteOperatorRef: operator,
      siriRouteLineRef: line,
      siriRideGtfsRideId,
      lat,
      lon,
      recordedAtTime,
    } = row
    if (
      !validId(id) ||
      !vehicle?.trim() ||
      !validId(line) ||
      operator !== scope.operator ||
      id === scope.rideId ||
      vehicle === scope.vehicle ||
      siriRideGtfsRideId === scope.gtfsRideId ||
      !validLoc(lat, lon) ||
      !recordedAtTime
    )
      continue
    const time = new Date(recordedAtTime).getTime()
    if (
      !Number.isFinite(time) ||
      time < scope.buckets[0].start ||
      time >= scope.buckets.at(-1)!.end
    )
      continue
    const loc: Location = [lat!, lon!]
    if (!scope.locations.some((anchor) => distanceMeters(anchor, loc) <= LOCAL_RADIUS)) continue
    let peer = peers.get(id)
    if (!peer) {
      peer = { id, vehicle, line, fixes: new Map(), conflicting: false }
      peers.set(id, peer)
    }
    if (peer.vehicle !== vehicle || peer.line !== line) {
      peer.conflicting = true
      continue
    }
    const prior = peer.fixes.get(time)
    if (prior && distanceMeters(prior.loc, loc) > 1) peer.conflicting = true
    else peer.fixes.set(time, { time, loc })
  }
  const controls = scope.buckets.map((bucket) => {
    const moving = [...peers.values()].filter((peer) => {
      if (peer.conflicting) return false
      const fixes = [...peer.fixes.values()]
        .filter((p) => p.time >= bucket.start && p.time < bucket.end)
        .sort((a, b) => a.time - b.time)
      return fixes.some((p, i) => {
        if (i === 0) return false
        const dt = p.time - fixes[i - 1].time
        const distance = distanceMeters(p.loc, fixes[i - 1].loc)
        return dt > 0 && dt <= 3 * MINUTE && distance >= 40 && distance / (dt / 1000) <= 40
      })
    })
    return {
      adequate: moving.some(
        (a) =>
          a.line === scope.line &&
          moving.some((b) => b.line !== scope.line && a.vehicle !== b.vehicle),
      ),
      vehicles: new Set(moving.map((p) => p.vehicle)).size,
    }
  })
  const baseline = Math.min(controls[0].vehicles, controls.at(-1)!.vehicles)
  const supported = controls.map(
    ({ adequate, vehicles }) => adequate && (baseline < 4 || vehicles >= baseline / 2),
  )
  const supportedBuckets = supported.filter(Boolean).length
  const totalBuckets = supported.length
  return {
    status:
      supportedBuckets === totalBuckets
        ? 'supported'
        : supported[0] && supported.at(-1)
          ? 'possible_widespread_gap'
          : 'insufficient',
    supportedBuckets,
    totalBuckets,
  }
}

const utcSnapshotMinute = (ms: number) =>
  new Date(ms).toISOString().slice(0, 16).replace(/[-T:]/g, '/')
export const snapshotHour = (ms: number) => utcSnapshotMinute(ms).slice(0, 13)
export function snapshotHourKeys(scope: Scope): string[] {
  return [...new Set(scope.buckets.map((bucket) => snapshotHour(bucket.start)))]
}
const median = (xs: number[]): number => {
  const sorted = [...xs].sort((a, b) => a - b)
  if (!sorted.length) return 0
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}
/** National archive health, independent of moving peer vehicle observations. Only
 * loaded distinct UTC snapshot minutes with positive parse counts qualify. Identical
 * duplicate minutes count once; contradictory duplicates abstain for that minute.
 * This is a relative coverage check, not proof that every bus was tracked. */
export function evaluateSnapshotHealth(
  scope: Scope,
  hours: Map<string, SiriSnapshotPydanticModel[] | undefined>,
): SnapshotHealth {
  const unavailable = {
    status: 'insufficient' as const,
    healthyBuckets: 0,
    totalBuckets: scope.buckets.length,
    unavailable: true,
  }
  const records = new Map<string, { minutes: Map<string, number>; baseline: number }>()
  for (const hour of snapshotHourKeys(scope)) {
    const rows = hours.get(hour)
    if (!rows || rows.length >= SNAPSHOT_LIMIT) return unavailable
    const minutes = new Map<string, number>()
    const conflicting = new Set<string>()
    for (const row of rows) {
      if (
        !row.snapshotId.startsWith(hour + '/') ||
        !/^\d{4}\/\d{2}\/\d{2}\/\d{2}\/[0-5]\d$/.test(row.snapshotId)
      )
        continue
      const count =
        row.etlStatus === 'loaded' && validId(row.numSuccessfulParseVehicleLocations)
          ? row.numSuccessfulParseVehicleLocations
          : 0
      if (minutes.has(row.snapshotId) && minutes.get(row.snapshotId) !== count)
        conflicting.add(row.snapshotId)
      else minutes.set(row.snapshotId, count)
    }
    conflicting.forEach((key) => minutes.delete(key))
    records.set(hour, {
      minutes,
      baseline: median([...minutes.values()].filter((count) => count > 0)),
    })
  }
  const healthy = scope.buckets.map((bucket) => {
    const { minutes, baseline } = records.get(snapshotHour(bucket.start))!
    const counts = Array.from(
      { length: 5 },
      (_, i) => minutes.get(utcSnapshotMinute(bucket.start + i * MINUTE)) ?? 0,
    ).filter((count) => count > 0)
    return counts.length >= 4 && baseline > 0 && median(counts) >= baseline / 2
  })
  const healthyBuckets = healthy.filter(Boolean).length
  return {
    status: healthy.every(Boolean)
      ? 'supported'
      : healthy.slice(1, -1).some((ok) => !ok)
        ? 'possible_widespread_gap'
        : 'insufficient',
    healthyBuckets,
    totalBuckets: healthy.length,
    unavailable: false,
  }
}

export type FetchPeerRows = (
  request: SiriVehicleLocationsListGetRequest,
) => Promise<Row[] | undefined>
export type FetchSnapshotRows = (hour: string) => Promise<SiriSnapshotPydanticModel[] | undefined>
export type FetchContextRows = {
  peers: FetchPeerRows
  snapshots: FetchSnapshotRows
  // Reserve a complete boundary atomically, including shared cache keys.
  reserve?: (scope: Scope) => boolean
  cost?: (scope: Scope) => number
}

const contextSignal = (signal: AbortSignal) => ({
  signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
})
/** A single scan-level request budget (including unsuccessful requests) and separate
 * exact-bucket and hourly snapshot caches. The budget counts both API endpoints. */
export function boundedPeerFetcher(
  signal: AbortSignal,
  maxRequests = MAX_PEER_REQUESTS_PER_SCAN,
): FetchContextRows {
  let remaining = maxRequests
  const reserved = new Set<string>()
  const keys = (scope: Scope) => [
    ...scope.buckets.map((bucket) => 'p:' + JSON.stringify(peerRequest(scope, bucket))),
    ...snapshotHourKeys(scope).map((hour) => 's:' + hour),
  ]
  const cost = (scope: Scope) => keys(scope).filter((key) => !reserved.has(key)).length
  const peerCache = new Map<string, Promise<Row[] | undefined>>()
  const snapshotCache = new Map<string, Promise<SiriSnapshotPydanticModel[] | undefined>>()
  function cached<T>(
    cache: Map<string, Promise<T[] | undefined>>,
    key: string,
    request: () => Promise<T[]>,
    reservationKey: string,
  ): Promise<T[] | undefined> {
    signal.throwIfAborted()
    const existing = cache.get(key)
    if (existing) return existing
    if (!reserved.has(reservationKey)) {
      if (remaining <= 0) return Promise.resolve(undefined)
      remaining--
      reserved.add(reservationKey)
    }
    const response = request().catch(() => {
      signal.throwIfAborted()
      return undefined
    })
    cache.set(key, response)
    return response
  }
  return {
    cost,
    reserve: (scope) => {
      signal.throwIfAborted()
      const needed = cost(scope)
      if (needed > remaining) return false
      remaining -= needed
      keys(scope).forEach((key) => reserved.add(key))
      return true
    },
    peers: (request) =>
      cached(
        peerCache,
        JSON.stringify(request),
        () => SIRI_API.siriVehicleLocationsListGet(request, contextSignal(signal)),
        'p:' + JSON.stringify(request),
      ),
    snapshots: (hour) =>
      cached(
        snapshotCache,
        hour,
        () =>
          SIRI_API.siriSnapshotsListGet(
            {
              snapshotIdPrefix: hour,
              limit: SNAPSHOT_LIMIT,
              getCount: false,
            },
            contextSignal(signal),
          ),
        's:' + hour,
      ),
  }
}

export async function screenPeerContext(
  group: PositionGroup,
  result: PartialRouteResult,
  fetch: FetchContextRows,
  signal: AbortSignal,
): Promise<PeerScreenResult> {
  if (result.status !== 'review') return result
  const context: Context = { start: null, end: null }
  const boundaries = (['start', 'end'] as const).flatMap((side) => {
    const candidate = result[side]
    return candidate ? [{ side, candidate, scope: peerScope(group, side, candidate) }] : []
  })
  // Choose the cheaper complete assessment first, independent of side. Reserve
  // both affordable boundaries synchronously before any network awaits.
  boundaries.sort(
    (a, b) =>
      (a.scope ? (fetch.cost?.(a.scope) ?? a.scope.buckets.length) : Infinity) -
      (b.scope ? (fetch.cost?.(b.scope) ?? b.scope.buckets.length) : Infinity),
  )
  const allocated = boundaries.map((boundary) => ({
    ...boundary,
    allowed: !boundary.scope || (fetch.reserve?.(boundary.scope) ?? true),
  }))
  for (const { side, candidate, scope, allowed } of allocated) {
    signal.throwIfAborted()
    let evidence = insufficient(scope?.buckets.length)
    if (!allowed) evidence.budgetExhausted = true
    else if (scope) {
      try {
        const rows: Row[] = []
        let complete = true
        for (const bucket of scope.buckets) {
          signal.throwIfAborted()
          const batch = await fetch.peers(peerRequest(scope, bucket))
          if (!batch || batch.length >= PEER_LIMIT) {
            complete = false
            break
          }
          rows.push(...batch)
        }
        const peerEvidence = evaluatePeerContext(scope, complete ? rows : undefined)
        evidence = { ...peerEvidence, peerStatus: peerEvidence.status, status: 'insufficient' }
        const snapshots = new Map<string, SiriSnapshotPydanticModel[] | undefined>()
        for (const hour of snapshotHourKeys(scope)) {
          signal.throwIfAborted()
          try {
            snapshots.set(hour, await fetch.snapshots(hour))
          } catch {
            signal.throwIfAborted()
            snapshots.set(hour, undefined)
          }
        }
        const snapshotHealth = evaluateSnapshotHealth(scope, snapshots)
        evidence = {
          ...peerEvidence,
          peerStatus: peerEvidence.status,
          snapshotHealth,
          status:
            !complete || snapshotHealth.unavailable
              ? 'insufficient'
              : snapshotHealth.status === 'possible_widespread_gap' ||
                  peerEvidence.status === 'possible_widespread_gap'
                ? 'possible_widespread_gap'
                : snapshotHealth.status === 'supported' && peerEvidence.status === 'supported'
                  ? 'supported'
                  : 'insufficient',
        }
      } catch {
        signal.throwIfAborted()
      }
    }
    signal.throwIfAborted()
    context[side] = { candidate, evidence }
  }
  const start = context.start?.evidence.status === 'supported' ? result.start : null
  const end = context.end?.evidence.status === 'supported' ? result.end : null
  return start || end
    ? { status: 'review', start, end, context }
    : { status: 'insufficient', reason: 'peer-context', context }
}
