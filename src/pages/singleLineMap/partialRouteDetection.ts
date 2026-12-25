import type { GtfsRideStopWithRelatedPydanticModel } from '@hasadna/open-bus-api-client'
import type { Point, PositionGroup } from 'src/pages/components/map-related/map-types'
import { distanceMeters } from 'src/pages/components/utils/gpsCoverage'

const STOP_RADIUS_METERS = 100
const SEPARATION_METERS = 300
const MAX_GAP_MS = 3 * 60_000
const MAX_SPEED_METERS_PER_SECOND = 40
export const END_GRACE_MS = 60 * 60_000
const MIN_DISTINCT_MATCHES = 3
const MIN_UNOBSERVED_STOPS = 2

type Stop = {
  sequence: number
  name: string
  loc: [number, number]
  time: number
  departure: number
}
type TimedPoint = { loc: [number, number]; t: number }
export type PartialRouteCandidate = {
  observedStop: Stop
  unobservedCount: number
  point: TimedPoint
  unobservedStops: Stop[]
}

export type PartialRouteResult =
  | {
      status: 'insufficient'
      reason:
        'plan' | 'pending-link' | 'missing-link' | 'unfinished' | 'gps' | 'ambiguous' | 'circular'
    }
  | { status: 'endpoints-observed' }
  | {
      status: 'review'
      start: PartialRouteCandidate | null
      end: PartialRouteCandidate | null
    }

const validId = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0

/** No fallback to line number, generic route geometry, or departure time: the SIRI/GTFS
 * link must identify one exact ride. A mixed or absent link is not a match. */
export function exactGtfsRideId(positions: Point[]): number | undefined {
  const ids = new Set(positions.map((position) => position.point?.siriRideGtfsRideId))
  const siriIds = new Set(positions.map((position) => position.point?.siriRideId))
  const vehicles = new Set(positions.map((position) => position.point?.siriRideVehicleRef))
  const id = [...ids][0]
  // Duplicate assignments may share a scheduled trip ID but still be separate
  // SIRI ride traces. Never stitch fixes across them (see issue #1659).
  return ids.size === 1 &&
    validId(id) &&
    siriIds.size === 1 &&
    validId([...siriIds][0]) &&
    vehicles.size === 1
    ? id
    : undefined
}

const validLocation = (lat: unknown, lon: unknown): boolean =>
  typeof lat === 'number' &&
  typeof lon === 'number' &&
  Number.isFinite(lat) &&
  Number.isFinite(lon) &&
  lat >= 29 &&
  lat <= 33.5 &&
  lon >= 34 &&
  lon <= 36.3

function parsePlan(
  rows: GtfsRideStopWithRelatedPydanticModel[],
  rideId: number,
): Stop[] | undefined {
  // Reject malformed or partial plans, rather than silently dropping an endpoint.
  if (rows.length < 2) return undefined
  const stops: Stop[] = []
  for (const row of rows) {
    const time = row.arrivalTime == null ? NaN : new Date(row.arrivalTime).getTime()
    const departure = row.departureTime == null ? NaN : new Date(row.departureTime).getTime()
    const lat = row.gtfsStopLat
    const lon = row.gtfsStopLon
    if (
      row.gtfsRideId !== rideId ||
      !Number.isInteger(row.stopSequence) ||
      !validLocation(lat, lon) ||
      !Number.isFinite(time) ||
      !Number.isFinite(departure) ||
      departure < time
    ) {
      return undefined
    }
    stops.push({
      sequence: row.stopSequence!,
      name: row.gtfsStopName ?? String(row.gtfsStopCode ?? row.stopSequence),
      loc: [lat!, lon!],
      time,
      departure,
    })
  }
  stops.sort((a, b) => a.sequence - b.sequence)
  if (
    stops.some(
      (s, i) => i > 0 && (s.sequence <= stops[i - 1].sequence || s.time < stops[i - 1].departure),
    )
  ) {
    return undefined
  }
  // Stride's GTFS aggregation derives start_time from the FIRST stop's
  // departure_time and end_time from the LAST stop's arrival_time:
  // open-bus-stride-etl/open_bus_stride_etl/gtfs/update_ride_aggregations.py
  // Do not assume that the two times at a stop are identical.
  const firstDeparture = stops[0].departure
  const lastArrival = stops.at(-1)!.time
  if (
    firstDeparture > lastArrival ||
    rows.some(
      (row) =>
        row.gtfsRideStartTime == null ||
        row.gtfsRideEndTime == null ||
        new Date(row.gtfsRideStartTime).getTime() !== firstDeparture ||
        new Date(row.gtfsRideEndTime).getTime() !== lastArrival,
    )
  ) {
    return undefined
  }
  return stops
}

function parsePings(positions: Point[]): TimedPoint[] | undefined {
  const pings: TimedPoint[] = []
  for (const point of positions) {
    const t = point.recordedAtTime
    if (typeof t !== 'number' || !Number.isFinite(t) || t <= 0 || !validLocation(...point.loc)) {
      return undefined
    }
    pings.push({ loc: point.loc, t })
  }
  pings.sort((a, b) => a.t - b.t)
  // Same timestamp at different coordinates is conflicting evidence, not a new observation.
  if (
    pings.some(
      (p, i) => i > 0 && p.t === pings[i - 1].t && distanceMeters(p.loc, pings[i - 1].loc) > 1,
    )
  )
    return undefined
  return pings.filter((p, i) => i === 0 || p.t !== pings[i - 1].t)
}

/**
 * Screening only. Positive evidence = archive's first/last position uniquely located near
 * an interior stop and a dense forward-moving trace on the exact GTFS journey. No GPS
 * data proves a passenger was not served, even when every archived fix was returned.
 * An approved diversion, a missing SIRI feed outside the observed window, or a wrong
 * upstream ride association may explain any candidate. Never treat this as a violation.
 */
export function detectPartialRoute(
  group: PositionGroup,
  plan: GtfsRideStopWithRelatedPydanticModel[],
  now: number,
): PartialRouteResult {
  const id = exactGtfsRideId(group.positions)
  const stops = id == null ? undefined : parsePlan(plan, id)
  if (!stops) return { status: 'insufficient', reason: 'plan' }
  if (
    !Number.isFinite(now) ||
    stops.at(-1)!.time + END_GRACE_MS > now ||
    group.positions.some((p) => (p.recordedAtTime ?? Infinity) + END_GRACE_MS > now)
  ) {
    return { status: 'insufficient', reason: 'unfinished' }
  }
  if (!group.rideArchiveComplete) return { status: 'insufficient', reason: 'gps' }
  const pings = parsePings(group.positions)
  if (
    !pings ||
    pings.length < 4 ||
    pings.some((p, i) => {
      if (i === 0) return false
      const elapsed = p.t - pings[i - 1].t
      return (
        elapsed > MAX_GAP_MS ||
        distanceMeters(p.loc, pings[i - 1].loc) / (elapsed / 1000) > MAX_SPEED_METERS_PER_SECOND
      )
    })
  ) {
    return { status: 'insufficient', reason: 'gps' }
  }
  if (
    pings[0].t < stops[0].time - END_GRACE_MS ||
    pings.at(-1)!.t > stops.at(-1)!.time + END_GRACE_MS
  ) {
    return { status: 'insufficient', reason: 'ambiguous' }
  }
  // Circular or nearly coincident endpoints have overlapping matching radii.
  // The same physical location may be the start or the end of the trip. Even
  // a trace containing only unique interior stops is not sufficient to infer
  // a missing start/end on this geometry without an unambiguous loop matcher.
  if (distanceMeters(stops[0].loc, stops.at(-1)!.loc) <= 2 * STOP_RADIUS_METERS) {
    return { status: 'insufficient', reason: 'circular' }
  }
  const hits = pings.map((p) =>
    stops.flatMap((stop, i) => (distanceMeters(p.loc, stop.loc) <= STOP_RADIUS_METERS ? [i] : [])),
  )
  // Loops, adjacent/overlapping stops, or backwards motion are deliberately not
  // resolved by guessing a stop sequence. No numerical "skipped stop" count from them.
  if (hits.some((hit) => hit.length > 1)) return { status: 'insufficient', reason: 'ambiguous' }
  const matched = hits.flat()
  if (
    new Set(matched).size < MIN_DISTINCT_MATCHES ||
    matched.some((id, i) => i > 0 && id < matched[i - 1]) ||
    hits[0].length !== 1 ||
    hits.at(-1)!.length !== 1
  ) {
    return { status: 'insufficient', reason: 'ambiguous' }
  }
  const first = matched[0]
  const last = matched.at(-1)!
  if (first === 0 && last === stops.length - 1) return { status: 'endpoints-observed' }

  const candidate = (end: 'start' | 'end') => {
    const index = end === 'start' ? first : last
    const unobserved = end === 'start' ? stops.slice(0, index) : stops.slice(index + 1)
    if (unobserved.length < MIN_UNOBSERVED_STOPS) return null
    // Too near the observed segment, e.g. a loop or adjacent parallel carriageways.
    if (
      unobserved.some((a) =>
        stops.slice(first, last + 1).some((b) => distanceMeters(a.loc, b.loc) < SEPARATION_METERS),
      )
    )
      return null
    return {
      observedStop: stops[index],
      unobservedCount: unobserved.length,
      unobservedStops: unobserved,
      point: end === 'start' ? pings[0] : pings.at(-1)!,
    }
  }

  const start = candidate('start')
  const end = candidate('end')
  return start || end
    ? { status: 'review', start, end }
    : { status: 'insufficient', reason: 'ambiguous' }
}
