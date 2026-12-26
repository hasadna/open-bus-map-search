import {
  GtfsRideStopWithRelatedPydanticModelFromJSON,
  GtfsRideWithRelatedPydanticModelFromJSON,
  GtfsRoutePydanticModelFromJSON,
  GtfsStopPydanticModelFromJSON,
  SiriRideWithRelatedPydanticModelFromJSON,
  SiriVehicleLocationWithRelatedPydanticModelFromJSON,
} from '@hasadna/open-bus-api-client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import type { PropsWithChildren } from 'react'
import { civilDate } from 'src/model/time/civilDate'
import { findPositionByFixKey, locationFixKey } from 'src/pages/components/map-related/map-types'
import {
  classifyGap,
  distanceMeters,
  distinctPingCount,
  medianPingInterval,
  pingGaps,
} from 'src/pages/components/utils/gpsCoverage'
import fixture from './testdata/rehovot-loop-2026-12-22.json'
import { useSingleLineData } from './useSingleLineData'

const { routesList, ridesList, locationsList, plansList, planStopsList, stopGet } = vi.hoisted(
  () => ({
    routesList: vi.fn(),
    ridesList: vi.fn(),
    locationsList: vi.fn(),
    plansList: vi.fn(),
    planStopsList: vi.fn(),
    stopGet: vi.fn(),
  }),
)

vi.mock('src/api/apiConfig', () => ({
  SIRI_API: { siriRidesListGet: ridesList, siriVehicleLocationsListGet: locationsList },
  GTFS_API: {
    gtfsRoutesListGet: routesList,
    gtfsRidesListGet: plansList,
    gtfsRideStopsListGet: planStopsList,
    gtfsStopsGetGet: stopGet,
  },
}))

type ReplayCase = (typeof fixture.cases)[number]
const timestamp = (start: string, offset: number) =>
  new Date(Date.parse(start) + offset * 1000).toISOString()

// Expand the compact fixture *before* deserialization: time offsets preserve
// recorded reporting cadence; the wire fields preserve actual null associations.
function locationRows(c: ReplayCase) {
  return c.fixes.map(([id, seconds, lat, lon]) =>
    SiriVehicleLocationWithRelatedPydanticModelFromJSON({
      ...c.pingFields,
      id,
      recorded_at_time: timestamp(c.ride.scheduled_start_time, seconds),
      lat,
      lon,
    }),
  )
}

function stopRows(c: ReplayCase) {
  return fixture.stopPlan.map((stop) =>
    GtfsRideStopWithRelatedPydanticModelFromJSON({
      id: 3000 + stop.sequence,
      gtfs_ride_id: c.plan.id,
      gtfs_stop_id: 4000 + stop.sequence,
      gtfs_stop__code: stop.code,
      gtfs_stop__name: stop.name,
      gtfs_stop__lat: stop.lat,
      gtfs_stop__lon: stop.lon,
      stop_sequence: stop.sequence,
      gtfs_ride__gtfs_route_id: c.routeId,
      gtfs_ride__start_time: c.plan.start_time,
      gtfs_ride__end_time: c.plan.end_time,
      arrival_time: timestamp(c.plan.start_time, stop.arrival),
      departure_time: timestamp(c.plan.start_time, stop.departure),
    }),
  )
}

beforeEach(() => vi.resetAllMocks())

describe('single-line archive replay: Rehovot circular line 15, December 22', () => {
  it.each(fixture.cases)('$backend / $time preserves the archived evidence', async (c) => {
    const sameBackend = fixture.cases.filter((row) => row.backend === c.backend)
    const archived = locationRows(c)
    // Route and plan are present even when SIRI has no linked GTFS ride.
    routesList.mockResolvedValue([
      GtfsRoutePydanticModelFromJSON({ ...fixture.route, id: c.routeId }),
    ])
    ridesList.mockResolvedValue(
      sameBackend.map((row) => SiriRideWithRelatedPydanticModelFromJSON(row.ride)),
    )
    locationsList.mockResolvedValue(archived)
    // The existing map uses a representative trip for the black polyline,
    // not a proven association. Return the selected schedule as the fixture's
    // representative since both departures have exactly the same stop plan.
    plansList.mockResolvedValue([GtfsRideWithRelatedPydanticModelFromJSON(c.plan)])
    planStopsList.mockResolvedValue(stopRows(c))
    stopGet.mockImplementation(({ id }: { id: number }) => {
      const stop = fixture.stopPlan.find((s) => 4000 + s.sequence === id)!
      return Promise.resolve(
        GtfsStopPydanticModelFromJSON({
          id,
          date: fixture.date,
          code: stop.code,
          lat: stop.lat,
          lon: stop.lon,
          city: 'רחובות',
          name: stop.name,
        }),
      )
    })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
    const wrapper = ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )
    const { result, unmount } = renderHook(
      () =>
        useSingleLineData({
          operatorId: '3',
          lineNumber: '15',
          date: civilDate(fixture.date)!,
          routeKey: '16015-3-#',
          rideTime: c.time.replace(':', '-'),
        }),
      { wrapper },
    )
    try {
      await waitFor(() => expect(result.current.positionGroups).toHaveLength(1))
      await waitFor(() => expect(result.current.plannedRouteStops.length).toBeGreaterThan(0))

      expect(result.current.options.map(({ value }) => value)).toEqual(['06:45', '09:50'])
      expect(result.current.startTime).toBe(c.time)
      expect(locationsList).toHaveBeenCalledWith(
        expect.objectContaining({ siriRidesIds: String(c.ride.id) }),
      )
      const ride = SiriRideWithRelatedPydanticModelFromJSON(c.ride)
      const plan = GtfsRideWithRelatedPydanticModelFromJSON(c.plan)
      expect(plan.startTime).toEqual(ride.scheduledStartTime)
      expect(plan.gtfsRouteId).toBe(c.routeId)
      expect(plan.gtfsRouteDate).toEqual(new Date(fixture.date))
      expect(ride.gtfsRideGtfsRouteId).toBe(c.backend === 'lite' ? undefined : c.routeId)
      expect(ride.gtfsRideStartTime).toEqual(c.backend === 'lite' ? undefined : plan.startTime)
      expect(ride.durationMinutes).toBe(c.ride.duration_minutes)
      const group = result.current.positionGroups[0]
      expect(archived).toHaveLength(c.expected.rawCount)
      expect(group.positions).toHaveLength(c.expected.uniqueFixes)
      expect(ride.gtfsRideId).toBe(c.backend === 'lite' ? undefined : c.plan.id)
      for (const { point } of group.positions) {
        expect(point?.siriRideId).toBe(ride.id)
        expect(point?.siriRideGtfsRideId).toBe(ride.gtfsRideId)
        expect(point?.siriRideFirstVehicleLocationId).toBe(ride.firstVehicleLocationId)
        expect(point?.siriRideLastVehicleLocationId).toBe(ride.lastVehicleLocationId)
        expect(point?.siriRideScheduledStartTime).toEqual(ride.scheduledStartTime)
      }
      // Archive-bound IDs refer to raw rows, not necessarily the one retained
      // by physical-fix deduplication.
      expect(archived.some((p) => p.id === ride.firstVehicleLocationId)).toBe(true)
      expect(archived.some((p) => p.id === ride.lastVehicleLocationId)).toBe(true)
      for (const row of archived) {
        const match = findPositionByFixKey([group], locationFixKey(row))
        expect(match).not.toBeNull()
        expect(locationFixKey(group.positions[match!.positionIndex].point!)).toBe(
          locationFixKey(row),
        )
      }
      const gaps = pingGaps(group.positions)
      expect(distinctPingCount(group.positions)).toBe(c.expected.uniqueTimes)
      expect(Math.max(...gaps.map(({ gapMs }) => gapMs))).toBe(c.expected.maxGapMs)
      expect(classifyGap(c.expected.maxGapMs, medianPingInterval(group.positions))).toBe('gap')

      const stops = result.current.plannedRouteStops
      expect(stops).toHaveLength(64)
      expect(stops.filter((s) => s.code === '31100').map((s) => s.stopSequence)).toEqual([25, 43])

      // The planned start and end are distinct stop codes about 54m apart.
      // Both must remain distinguishable on the representative map polyline.
      const first = result.current.plannedRouteStops.find((s) => s.stopSequence === 1)!
      const last = result.current.plannedRouteStops.find((s) => s.stopSequence === 64)!
      expect(first.code).not.toBe(last.code)
      const terminalDistance = distanceMeters(
        [first.location.latitude, first.location.longitude],
        [last.location.latitude, last.location.longitude],
      )
      expect(terminalDistance).toBeGreaterThan(50)
      expect(terminalDistance).toBeLessThan(60)
      expect(last.minutesFromRouteStartTime).toBe(73)
      // This replay checks observed evidence only. It never labels service as
      // partial or complete from the gaps or the nearby circular endpoints.
    } finally {
      unmount()
      client.clear()
    }
  })
})
