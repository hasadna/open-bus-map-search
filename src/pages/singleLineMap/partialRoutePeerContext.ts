import type {
  SiriVehicleLocationsListGetRequest,
  SiriVehicleLocationWithRelatedPydanticModel,
} from '@hasadna/open-bus-api-client'
import { SIRI_API } from 'src/api/apiConfig'
import type { PositionGroup } from 'src/pages/components/map-related/map-types'
import { distanceMeters } from 'src/pages/components/utils/gpsCoverage'
import type { PartialRouteCandidate, PartialRouteResult } from './partialRouteDetection'

const MINUTE = 60_000
const BUCKET = 5 * MINUTE
const MAX_MISSING_WINDOW = 20 * MINUTE
const LOCAL_RADIUS = 1500
export const PEER_LIMIT = 3000
export const MAX_PEER_REQUESTS_PER_SCAN = 12
export const MAX_PEER_REQUESTS_PER_RIDE = 14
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
export type PeerContext = {
  status: 'supported' | 'possible_widespread_gap' | 'insufficient'
  supportedBuckets: number
  totalBuckets: number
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
    locations,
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

export type FetchPeerRows = (
  request: SiriVehicleLocationsListGetRequest,
) => Promise<Row[] | undefined>
export const fetchPeerRows = (request: SiriVehicleLocationsListGetRequest, signal: AbortSignal) =>
  SIRI_API.siriVehicleLocationsListGet(request, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
  })

/** A scan-level request budget (including unsuccessful requests) and exact-query cache. */
export function boundedPeerFetcher(
  signal: AbortSignal,
  maxRequests = MAX_PEER_REQUESTS_PER_SCAN,
): FetchPeerRows {
  let remaining = maxRequests
  const cache = new Map<string, Promise<Row[] | undefined>>()
  return (request) => {
    signal.throwIfAborted()
    const key = JSON.stringify(request)
    const cached = cache.get(key)
    if (cached) return cached
    if (remaining <= 0) return Promise.resolve(undefined)
    remaining--
    const result = fetchPeerRows(request, signal).catch(() => {
      signal.throwIfAborted()
      return undefined
    })
    cache.set(key, result)
    return result
  }
}

export async function screenPeerContext(
  group: PositionGroup,
  result: PartialRouteResult,
  fetch: FetchPeerRows,
  signal: AbortSignal,
): Promise<PeerScreenResult> {
  if (result.status !== 'review') return result
  const context: Context = { start: null, end: null }
  for (const side of ['start', 'end'] as const) {
    signal.throwIfAborted()
    const candidate = result[side]
    if (!candidate) continue
    const scope = peerScope(group, side, candidate)
    let evidence = insufficient(scope?.buckets.length)
    if (scope) {
      try {
        const rows: Row[] = []
        let complete = true
        for (const bucket of scope.buckets) {
          signal.throwIfAborted()
          const batch = await fetch(peerRequest(scope, bucket))
          if (!batch || batch.length >= PEER_LIMIT) {
            complete = false
            break
          }
          rows.push(...batch)
        }
        evidence = evaluatePeerContext(scope, complete ? rows : undefined)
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
