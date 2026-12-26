import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import type { PropsWithChildren } from 'react'
import { applyStrideApiBasePath, GTFS_API, SIRI_API } from 'src/api/apiConfig'
import {
  setStrideLiteOptedIn,
  strideLiteCoverageQueryOptions,
  strideLiteStatusQueryOptions,
} from 'src/api/strideLite'
import { useSingleLineData } from 'src/hooks/useSingleLineData'
import { civilDate } from 'src/model/time/civilDate'

// Synthetic, minimal wire responses: test the generated client's JSON mapping, NOT
// camelCase mocks of its methods. IDs are deliberately different across backends.
// A route/representative plan may be present before SIRI is linked to the exact trip.
const day = civilDate('2026-12-22')!
const winter = {
  day,
  departure: '2026-12-21T22:05:00Z',
  end: '2026-12-21T23:05:00Z',
  dayStart: '2026-12-21T22:00:00.000Z',
  dayEnd: '2026-12-22T21:59:59.999Z',
  locationsFrom: '2026-12-20T22:00:00.000Z',
  locationsTo: '2026-12-23T22:00:00.000Z',
  planFrom: '2026-12-20T22:05:00.000Z',
  planTo: '2026-12-22T22:05:00.000Z',
}
const summer = {
  day: civilDate('2026-07-15')!,
  departure: '2026-07-14T21:05:00Z',
  end: '2026-07-14T22:05:00Z',
  dayStart: '2026-07-14T21:00:00.000Z',
  dayEnd: '2026-07-15T20:59:59.999Z',
  locationsFrom: '2026-07-13T21:00:00.000Z',
  locationsTo: '2026-07-16T21:00:00.000Z',
  planFrom: '2026-07-13T21:05:00.000Z',
  planTo: '2026-07-15T21:05:00.000Z',
}
const liteUrl = 'https://stride-lite.example'
const productionUrl = process.env.VITE_STRIDE_API!
const cases = [
  { name: 'Stride linked', lite: false, route: 101, ride: 201, plan: 301, link: 'linked' },
  { name: 'Stride null link', lite: false, route: 105, ride: 205, plan: 305, link: 'null' },
  { name: 'Stride Lite linked', lite: true, route: 102, ride: 202, plan: 302, link: 'linked' },
  { name: 'Stride Lite null link', lite: true, route: 103, ride: 203, plan: 303, link: 'null' },
  {
    name: 'Stride Lite omitted link',
    lite: true,
    route: 104,
    ride: 204,
    plan: 304,
    link: 'omitted',
  },

  {
    name: 'Stride summer midnight',
    lite: false,
    route: 106,
    ride: 206,
    plan: 306,
    link: 'linked',
    timing: summer,
  },
  {
    name: 'Stride Lite summer midnight',
    lite: true,
    route: 107,
    ride: 207,
    plan: 307,
    link: 'linked',
    timing: summer,
  },
] as const

function fixture(scenario: (typeof cases)[number]) {
  const { route, ride, plan, link } = scenario
  const timing = 'timing' in scenario ? scenario.timing : winter
  const { day, departure, end } = timing
  const linked = link === 'linked'
  const first = 401
  const last = 402
  // An unenriched assignment can also omit archive metadata altogether.
  const hasBounds = link !== 'omitted'
  const journey = day + '-12345678'
  const line = 123
  const operator = 3
  const routeName = 'Origin<->Destination-1'
  const rawRoute = {
    id: route,
    date: day,
    line_ref: line,
    operator_ref: operator,
    route_short_name: '15',
    route_long_name: routeName,
    route_mkt: '12345',
    route_direction: '1',
    route_alternative: '0',
  }
  const rawRide = {
    id: ride,
    journey_ref: journey,
    vehicle_ref: 'synthetic-a',
    scheduled_start_time: departure,
    siri_route__line_ref: line,
    siri_route__operator_ref: operator,
    ...(hasBounds
      ? { first_vehicle_location_id: first, last_vehicle_location_id: last, duration_minutes: 2 }
      : {}),
    ...(link !== 'omitted' ? { gtfs_ride_id: linked ? plan : null } : {}),
    ...(linked
      ? {
          gtfs_ride__start_time: departure,
          gtfs_ride__gtfs_route_id: route,
          gtfs_route__route_short_name: '15',
          gtfs_route__route_long_name: routeName,
        }
      : {}),
  }
  const ping = (id: number, time: string, lat: number) => ({
    id,
    recorded_at_time: time,
    lat,
    lon: 34.8,
    siri_route__line_ref: line,
    siri_route__operator_ref: operator,
    siri_ride__id: ride,
    siri_ride__journey_ref: journey,
    siri_ride__scheduled_start_time: departure,
    siri_ride__vehicle_ref: 'synthetic-a',
    ...(hasBounds
      ? { siri_ride__first_vehicle_location_id: first, siri_ride__last_vehicle_location_id: last }
      : {}),
    ...(link !== 'omitted' ? { siri_ride__gtfs_ride_id: linked ? plan : null } : {}),
  })
  const planned = { id: plan, gtfs_route_id: route, start_time: departure, end_time: end }
  const stop = { id: 501, date: day, code: 601, lat: 31.9, lon: 34.8, city: 'City', name: 'Origin' }
  const stopTime = {
    id: 701,
    gtfs_ride_id: plan,
    gtfs_ride__gtfs_route_id: route,
    gtfs_ride__start_time: departure,
    gtfs_ride__end_time: end,
    gtfs_stop_id: stop.id,
    gtfs_stop__code: stop.code,
    stop_sequence: 1,
    arrival_time: departure,
    departure_time: departure,
  }
  return {
    first,
    last,
    hasBounds,
    journey,
    line,
    operator,
    rawRoute,
    rawRide,
    rawPings: [
      ping(first, new Date(Date.parse(departure) + 60_000).toISOString(), 31.9),
      ping(last, new Date(Date.parse(departure) + 180_000).toISOString(), 31.91),
    ],
    planned,
    stop,
    stopTime,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  localStorage.clear()
  applyStrideApiBasePath()
})

describe('Stride and Stride Lite HTTP contracts', () => {
  test.each(cases)(
    '$name: real single-line hook accepts available data without inventing trip links',
    async (scenario) => {
      const f = fixture(scenario)
      const timing = 'timing' in scenario ? scenario.timing : winter
      const { day, departure, end } = timing
      vi.stubEnv('VITE_STRIDE_LITE_API', liteUrl)
      setStrideLiteOptedIn(scenario.lite)
      applyStrideApiBasePath()
      const expectedBase = scenario.lite ? liteUrl : productionUrl
      const requests: URL[] = []
      const responses: Record<string, unknown> = {
        '/gtfs_routes/list': [f.rawRoute],
        '/siri_rides/list': [f.rawRide],
        '/siri_vehicle_locations/list': f.rawPings,
        '/gtfs_rides/list': [f.planned],
        '/gtfs_ride_stops/list': [f.stopTime],
        '/gtfs_stops/get': f.stop,
      }
      vi.stubGlobal(
        'fetch',
        vi.fn((input: string, init?: RequestInit) => {
          const url = new URL(input)
          requests.push(url)
          if (!input.startsWith(expectedBase + '/') || init?.method !== 'GET') {
            return Promise.reject(new Error('Unexpected backend or HTTP method'))
          }
          if (!(url.pathname in responses))
            return Promise.reject(new Error('Unmocked endpoint: ' + url.pathname))
          return Promise.resolve(Response.json(responses[url.pathname]))
        }),
      )
      const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
      const wrapper = ({ children }: PropsWithChildren) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      )
      const { result, unmount } = renderHook(
        () =>
          useSingleLineData({
            operatorId: String(f.operator),
            lineNumber: '15',
            date: day,
            routeKey: '12345-1-0',
            rideTime: '00:05',
          }),
        { wrapper },
      )
      try {
        await waitFor(() => {
          expect(result.current.positionGroups[0]?.positions).toHaveLength(2)
          expect(result.current.plannedRouteStops).toHaveLength(1)
        })
        expect(result.current.options[0].value).toBe('00:05')
        expect(result.current.routes![0].routeIds).toEqual([scenario.route])
        expect(result.current.plannedRouteStops[0].routeId).toBe(scenario.route)

        const expectedLink = scenario.link === 'linked' ? scenario.plan : undefined
        const pings = result.current.positionGroups[0].positions
        expect(pings.map((p) => p.point?.siriRideGtfsRideId)).toEqual([expectedLink, expectedLink])
        expect(pings.map((p) => p.point?.id)).toEqual([f.first, f.last])
        expect(pings[0].point?.siriRideFirstVehicleLocationId).toBe(
          f.hasBounds ? f.first : undefined,
        )
        expect(pings[1].point?.siriRideLastVehicleLocationId).toBe(f.hasBounds ? f.last : undefined)
        expect(pings[0].point?.siriRideJourneyRef).toBe(f.journey)
        expect(pings[0].point?.siriRideScheduledStartTime).toEqual(new Date(departure))
        expect(pings[0].recordedAtTime).toBe(Date.parse(f.rawPings[0].recorded_at_time))

        const query = (path: string) =>
          Object.fromEntries(requests.find((r) => r.pathname === path)!.searchParams)
        expect(query('/gtfs_routes/list')).toMatchObject({
          date_from: day,
          date_to: day,
          operator_refs: String(f.operator),
          route_short_name: '15',
        })
        expect(query('/siri_rides/list')).toMatchObject({
          siri_route__line_refs: String(f.line),
          siri_route__operator_refs: String(f.operator),
          scheduled_start_time_from: timing.dayStart,
          scheduled_start_time_to: timing.dayEnd,
        })
        expect(query('/siri_vehicle_locations/list')).toMatchObject({
          siri_rides__ids: String(scenario.ride),
          recorded_at_time_from: timing.locationsFrom,
          recorded_at_time_to: timing.locationsTo,
          lat__greater_or_equal: '29',
          lat__lower_or_equal: '33.5',
          lon__greater_or_equal: '34',
          lon__lower_or_equal: '36.3',
          order_by: 'recorded_at_time asc',
          limit: '10000',
        })
        expect(query('/gtfs_rides/list')).toMatchObject({
          gtfs_route_id: String(scenario.route),
          start_time_from: timing.planFrom,
          start_time_to: timing.planTo,
          limit: '1',
          order_by: 'start_time',
        })
        expect(query('/gtfs_ride_stops/list')).toMatchObject({
          gtfs_ride_ids: String(scenario.plan),
        })
        expect(query('/gtfs_stops/get').id).toBe(String(f.stop.id))
        // Read the raw SIRI ride contract as well: an archive may already have
        // first/last IDs and duration even while no exact trip link is available.
        const rides = await SIRI_API.siriRidesListGet({ siriRouteLineRefs: String(f.line) })
        expect(rides[0]).toMatchObject({
          id: scenario.ride,
          scheduledStartTime: new Date(departure),
          firstVehicleLocationId: f.hasBounds ? f.first : undefined,
          lastVehicleLocationId: f.hasBounds ? f.last : undefined,
          durationMinutes: f.hasBounds ? 2 : undefined,
        })
        expect(rides[0].gtfsRideId).toBe(expectedLink)
        // The plan endpoint is usable independently of the trip link. A caller
        // must never treat the representative route plan as proof of a link.
        const [plannedStop] = await GTFS_API.gtfsRideStopsListGet({
          gtfsRideIds: String(scenario.plan),
        })
        expect(plannedStop).toMatchObject({
          gtfsRideId: scenario.plan,
          gtfsRideGtfsRouteId: scenario.route,
          gtfsRideStartTime: new Date(departure),
          gtfsRideEndTime: new Date(end),
          arrivalTime: new Date(departure),
          departureTime: new Date(departure),
        })
        expect(requests.every((request) => request.href.startsWith(expectedBase + '/'))).toBe(true)
        expect(requests.some((request) => request.pathname === '/status')).toBe(false)
      } finally {
        unmount()
        client.clear()
      }
    },
  )

  test('Lite status and coverage expose separate freshness and association counts', async () => {
    vi.stubEnv('VITE_STRIDE_LITE_API', liteUrl)
    const fetchMock = vi.fn((input: string) => {
      switch (input) {
        case liteUrl + '/status':
          return Promise.resolve(
            Response.json({
              newest_snapshot: '2026/12/23/09/57',
              newest_gtfs_date: '2026-12-23',
              vehicle_locations: 100,
              refresh_tasks: 4,
              refresh_tasks_failing: 0,
            }),
          )
        case liteUrl + '/coverage?limit=1':
          return Promise.resolve(
            Response.json([
              {
                day,
                snapshots: 1440,
                empty_snapshots: 0,
                vehicle_locations: 100,
                duplicate_ids: 0,
                rides: 10,
                rides_with_duration: 10,
                rides_linked_to_gtfs: 0,
                measured_at: null,
              },
            ]),
          )
        default:
          return Promise.reject(new Error('Unmocked URL: ' + input))
      }
    })
    vi.stubGlobal('fetch', fetchMock)
    const client = new QueryClient()
    try {
      const status = await client.fetchQuery(strideLiteStatusQueryOptions())
      const coverage = await client.fetchQuery(strideLiteCoverageQueryOptions(1))
      expect(status.newestSnapshot).toBe('2026/12/23/09/57')
      expect(status.newestGtfsDate).toBe('2026-12-23')
      expect(coverage[0]).toMatchObject({
        day,
        snapshots: 1440,
        rides: 10,
        ridesWithDuration: 10,
        ridesLinkedToGtfs: 0,
        measuredAt: null,
      })
      expect(fetchMock).toHaveBeenCalledTimes(2)
    } finally {
      client.clear()
    }
  })
})
