import type { SiriRideWithRelatedPydanticModel } from '@hasadna/open-bus-api-client'
import { uniqBy } from 'es-toolkit/compat'
import { GTFS_API, SIRI_API } from 'src/api/apiConfig'
import { strideLiteApiBasePath } from 'src/api/strideLite'
import { israelDayBounds, parseIsraelLocalDatetime, toIsraelTimezone } from 'src/dayjs'
import type { BusRoute } from 'src/model/busRoute'
import type { CivilDate } from 'src/model/time/civilDate'
import {
  locationFixKey,
  type PositionGroup,
  toPoint,
} from 'src/pages/components/map-related/map-types'
import { hasArchiveBoundaries } from 'src/pages/components/utils/gpsCoverage'
import {
  detectPartialRoute,
  exactGtfsRideId,
  type PartialRouteResult,
} from 'src/pages/singleLineMap/partialRouteDetection'
import {
  journeyLinkDate,
  newestSeenSnapshotForLinking,
  unlinkedReason,
} from 'src/pages/singleLineMap/partialRouteLinkStatus'
import {
  boundedPeerFetcher,
  type FetchContextRows,
  type PeerScreenResult,
  screenPeerContext,
} from 'src/pages/singleLineMap/partialRoutePeerContext'

export const RIDE_SCAN_LIMIT = 40
const PING_LIMIT = 2000
const STOP_LIMIT = 1000
const CONCURRENCY = 2
export const SCAN_HOURS = [0, 4, 8, 12, 16, 20] as const
type ScanHour = (typeof SCAN_HOURS)[number]
export type ScanScope = { date: CivilDate; route: BusRoute; hour: ScanHour }
export type ScanRow = {
  key: number
  siriRideId?: number
  vehicleRef?: string
  time?: string
  result: PeerScreenResult | { status: 'error' }
}
export type ScanProgress = { checked: number; total: number; truncated: boolean }
export type ScanResults = { rows: ScanRow[]; truncated: boolean }

const id = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0

/** Four-hour Israel-local windows, with an exclusive upper bound even on DST days. */
export function scanWindow(date: CivilDate, hour: ScanHour) {
  const bounds = israelDayBounds(date)
  const atHour = (h: number) =>
    parseIsraelLocalDatetime(`${date}T${String(h).padStart(2, '0')}:00:00`)!
  return {
    start: hour === 0 ? bounds.start : atHour(hour),
    end: hour === 20 ? bounds.end : atHour(hour + 4),
  }
}

const requestSignal = (signal: AbortSignal) =>
  AbortSignal.any([signal, AbortSignal.timeout(25_000)])

function unknown(
  reason: Extract<PartialRouteResult, { status: 'insufficient' }>['reason'],
): Extract<PartialRouteResult, { status: 'insufficient' }> {
  return { status: 'insufficient', reason }
}

async function inspectRide(
  ride: SiriRideWithRelatedPydanticModel,
  scope: ScanScope,
  signal: AbortSignal,
  now: number,
  fetchPeers: FetchContextRows,
  readLinkWatermark: () => Promise<string | null>,
): Promise<PeerScreenResult> {
  const { route, date, hour } = scope
  const scheduled = ride.scheduledStartTime?.getTime()
  const window = scanWindow(date, hour)
  if (
    !id(ride.id) ||
    ride.siriRouteLineRef !== route.lineRef ||
    String(ride.siriRouteOperatorRef) !== route.operatorId ||
    scheduled === undefined ||
    !Number.isFinite(scheduled) ||
    scheduled < window.start.valueOf() ||
    scheduled >= window.end.valueOf()
  )
    return unknown('plan')

  if (ride.gtfsRideId == null) {
    const watermark = journeyLinkDate(ride.journeyRef) ? await readLinkWatermark() : null
    signal.throwIfAborted()
    return unknown(unlinkedReason(ride.journeyRef, watermark))
  }
  if (
    !id(ride.gtfsRideId) ||
    ride.gtfsRideGtfsRouteId === undefined ||
    !route.routeIds.includes(ride.gtfsRideGtfsRouteId) ||
    scheduled !== ride.gtfsRideStartTime?.getTime()
  )
    return unknown('plan')

  if (!id(ride.firstVehicleLocationId) || !id(ride.lastVehicleLocationId)) return unknown('gps')

  const raw = await SIRI_API.siriVehicleLocationsListGet(
    {
      siriRidesIds: String(ride.id),
      recordedAtTimeFrom: window.start.subtract(1, 'day').toDate(),
      recordedAtTimeTo: window.end.add(1, 'day').toDate(),
      orderBy: 'recorded_at_time asc',
      limit: PING_LIMIT,
      getCount: false,
    },
    { signal: requestSignal(signal) },
  )
  signal.throwIfAborted()
  if (
    !hasArchiveBoundaries(raw, ride.id, PING_LIMIT) ||
    raw.some(
      (p) =>
        p.siriRideFirstVehicleLocationId !== ride.firstVehicleLocationId ||
        p.siriRideLastVehicleLocationId !== ride.lastVehicleLocationId ||
        p.siriRideScheduledStartTime?.getTime() !== scheduled,
    )
  )
    return unknown('gps')
  const group: PositionGroup = {
    color: '',
    positions: uniqBy(raw, locationFixKey).map(toPoint),
    rideArchiveComplete: true,
  }
  if (exactGtfsRideId(group.positions) !== ride.gtfsRideId) return unknown('plan')

  const plan = await GTFS_API.gtfsRideStopsListGet(
    { gtfsRideIds: String(ride.gtfsRideId), getCount: false, limit: STOP_LIMIT },
    { signal: requestSignal(signal) },
  )
  signal.throwIfAborted()
  if (
    plan.length >= STOP_LIMIT ||
    plan.some(
      (row) =>
        row.gtfsRideGtfsRouteId !== ride.gtfsRideGtfsRouteId ||
        row.gtfsRideStartTime?.getTime() !== scheduled,
    )
  )
    return unknown('plan')
  return screenPeerContext(group, detectPartialRoute(group, plan, now), fetchPeers, signal)
}

/** Explicitly bounded SIRI assignment scan, NOT a census of planned rides or enforcement.
 * One ride-list request + max 2 requests per examined row + at most 18 cached context queries (peer locations and hourly national snapshots) + at most one Lite status query for unlinked journeys; at most 2 in flight.
 * Unknown/error rows stay in the denominator of returned assignments, never treated as compliant.
 */
export async function scanPartialRoutes(
  scope: ScanScope,
  signal: AbortSignal,
  onProgress: (progress: ScanProgress) => void,
): Promise<ScanResults> {
  const { start, end } = scanWindow(scope.date, scope.hour)
  const now = Date.now()
  const rides = await SIRI_API.siriRidesListGet(
    {
      siriRouteLineRefs: String(scope.route.lineRef),
      siriRouteOperatorRefs: scope.route.operatorId,
      scheduledStartTimeFrom: start.toDate(),
      scheduledStartTimeTo: end.subtract(1, 'millisecond').toDate(),
      orderBy: 'scheduled_start_time asc',
      limit: RIDE_SCAN_LIMIT + 1,
      getCount: false,
    },
    { signal: requestSignal(signal) },
  )
  signal.throwIfAborted()
  const truncated = rides.length >= RIDE_SCAN_LIMIT
  const selected = rides.slice(0, RIDE_SCAN_LIMIT)
  const fetchPeers = boundedPeerFetcher(signal)
  const basePath = strideLiteApiBasePath()
  let linkWatermark: Promise<string | null> | undefined
  const readLinkWatermark = () => (linkWatermark ??= newestSeenSnapshotForLinking(signal, basePath))
  let next = 0
  let checked = 0
  const rows: ScanRow[] = Array.from({ length: selected.length })
  onProgress({ checked, total: selected.length, truncated })
  async function worker() {
    while (next < selected.length) {
      signal.throwIfAborted()
      const index = next++
      const ride = selected[index]
      let result: ScanRow['result']
      try {
        result = await inspectRide(ride, scope, signal, now, fetchPeers, readLinkWatermark)
      } catch (error) {
        if (signal.aborted) throw error
        result = { status: 'error' }
      }
      signal.throwIfAborted()
      const time =
        ride.scheduledStartTime == null ? undefined : toIsraelTimezone(ride.scheduledStartTime)
      rows[index] = {
        key: index,
        siriRideId: ride.id,
        vehicleRef: ride.vehicleRef,
        time:
          time?.isValid() && time.format('YYYY-MM-DD') === scope.date
            ? time.format('HH:mm')
            : undefined,
        result,
      }
      onProgress({ checked: ++checked, total: selected.length, truncated })
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, selected.length) }, worker))
  return { rows, truncated }
}
