import type {
  SiriRideWithRelatedPydanticModel,
  SiriVehicleLocationsListGetRequest,
  SiriVehicleLocationWithRelatedPydanticModel,
} from '@hasadna/open-bus-api-client'
import { civilDate } from 'src/model/time/civilDate'
import { RIDE_SCAN_LIMIT, scanPartialRoutes, type ScanScope, scanWindow } from './scanPartialRoutes'

const { rides, pings, stops, snapshots } = vi.hoisted(() => ({
  rides: vi.fn(),
  pings: vi.fn(),
  stops: vi.fn(),
  snapshots: vi.fn(),
}))
vi.mock('src/api/apiConfig', () => ({
  SIRI_API: {
    siriRidesListGet: rides,
    siriVehicleLocationsListGet: pings,
    siriSnapshotsListGet: snapshots,
  },
  GTFS_API: { gtfsRideStopsListGet: stops },
}))
export const scope: ScanScope = {
  date: civilDate('2026-05-01')!,
  hour: 8,
  route: {
    date: new Date('2026-05-01'),
    key: '100-1-0',
    operatorId: '3',
    lineNumber: '1',
    fromName: 'A',
    toName: 'B',
    direction: '1',
    routeIds: [100],
    lineRef: 200,
    routeAlternative: '0',
    mkt: '100',
  },
}
const start = Date.parse('2026-05-01T09:00:00+03:00')
const time = (i: number) => new Date(start + i * 60_000)
const loc = (i: number) => [32.1 + i * 0.004, 34.8] as const
const ride = (n: number): SiriRideWithRelatedPydanticModel => ({
  id: n,
  vehicleRef: String(n),
  siriRouteLineRef: 200,
  siriRouteOperatorRef: 3,
  gtfsRideId: n + 1000,
  gtfsRideGtfsRouteId: 100,
  scheduledStartTime: time(0),
  gtfsRideStartTime: time(0),
  firstVehicleLocationId: n * 100 + 2,
  lastVehicleLocationId: n * 100 + 5,
})
const raw = (n: number): SiriVehicleLocationWithRelatedPydanticModel[] =>
  [2, 3, 4, 5].map((i) => ({
    id: n * 100 + i,
    siriRideId: n,
    siriRouteLineRef: 200,
    siriRouteOperatorRef: 3,
    siriRideVehicleRef: String(n),
    siriRideGtfsRideId: n + 1000,
    siriRideScheduledStartTime: time(0),
    siriRideFirstVehicleLocationId: n * 100 + 2,
    siriRideLastVehicleLocationId: n * 100 + 5,
    recordedAtTime: time(i),
    lat: loc(i)[0],
    lon: loc(i)[1],
  }))
const plan = (n: number) =>
  Array.from({ length: 8 }, (_, i) => ({
    gtfsRideId: n + 1000,
    gtfsRideGtfsRouteId: 100,
    gtfsRideStartTime: time(0),
    gtfsRideEndTime: time(7),
    stopSequence: i + 1,
    gtfsStopLat: loc(i)[0],
    gtfsStopLon: loc(i)[1],
    arrivalTime: time(i),
    departureTime: time(i),
  }))
const peerRows = ({
  recordedAtTimeFrom,
  recordedAtTimeTo,
}: {
  recordedAtTimeFrom?: Date
  recordedAtTimeTo?: Date
}) => {
  const start = recordedAtTimeFrom!.getTime()
  return Array.from({ length: Math.ceil((recordedAtTimeTo!.getTime() - start) / 60_000) }, (_, i) =>
    [200, 201, 200, 201].map((line, j) => ({
      siriRideId: j + 100,
      siriRideVehicleRef: String(j + 100),
      siriRouteLineRef: line,
      siriRouteOperatorRef: 3,
      recordedAtTime: new Date(start + i * 60_000),
      lat: 32.1 + (j >= 2 ? 0.028 : 0) + (i % 2) * 0.001,
      lon: 34.8,
    })),
  ).flat()
}
beforeEach(() => {
  vi.stubEnv('VITE_STRIDE_LITE_API', '')
  snapshots.mockReset()
  snapshots.mockImplementation(({ snapshotIdPrefix }: { snapshotIdPrefix: string }) =>
    Promise.resolve(
      Array.from({ length: 60 }, (_, i) => ({
        id: i + 1,
        snapshotId: snapshotIdPrefix + '/' + String(i).padStart(2, '0'),
        etlStatus: 'loaded',
        numSuccessfulParseVehicleLocations: 1000,
      })),
    ),
  )
  rides.mockReset()
  pings.mockReset()
  stops.mockReset()
  rides.mockResolvedValue([ride(1)])
  pings.mockImplementation((q: SiriVehicleLocationsListGetRequest) =>
    Promise.resolve(q.siriRidesIds ? raw(Number(q.siriRidesIds)) : peerRows(q)),
  )
  stops.mockImplementation(({ gtfsRideIds }) => Promise.resolve(plan(Number(gtfsRideIds) - 1000)))
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('bounded route scan', () => {
  it('uses real route/time filters and exact ride IDs, and returns a detector candidate', async () => {
    const progress = vi.fn()
    const result = await scanPartialRoutes(scope, new AbortController().signal, progress)
    expect(rides).toHaveBeenCalledWith(
      expect.objectContaining({
        siriRouteLineRefs: '200',
        siriRouteOperatorRefs: '3',
        scheduledStartTimeFrom: new Date('2026-05-01T05:00:00Z'),
        scheduledStartTimeTo: new Date('2026-05-01T08:59:59.999Z'),
        limit: RIDE_SCAN_LIMIT + 1,
      }),
      expect.anything(),
    )
    expect(pings).toHaveBeenCalledWith(
      expect.objectContaining({ siriRidesIds: '1', limit: 2000 }),
      expect.anything(),
    )
    expect(stops).toHaveBeenCalledWith(
      expect.objectContaining({ gtfsRideIds: '1001', limit: 1000 }),
      expect.anything(),
    )
    expect(result.rows[0].result).toMatchObject({
      status: 'review',
      start: { unobservedCount: 2 },
      end: { unobservedCount: 2 },
    })
    expect(progress).toHaveBeenLastCalledWith({ checked: 1, total: 1, truncated: false })
  })
  it('keeps GPS outages uncertain instead of labeling them candidates', async () => {
    pings.mockImplementation((q: SiriVehicleLocationsListGetRequest) =>
      Promise.resolve(q.siriRidesIds ? raw(Number(q.siriRidesIds)) : []),
    )
    const { rows } = await scanPartialRoutes(scope, new AbortController().signal, vi.fn())
    expect(rows[0].result).toMatchObject({ status: 'insufficient', reason: 'peer-context' })
  })
  it('keeps unlinked, wrong-route, incomplete GPS, and failed retrieval separate', async () => {
    rides.mockResolvedValue([
      ride(1),
      { ...ride(2), gtfsRideId: undefined },
      { ...ride(3), gtfsRideGtfsRouteId: 999 },
      ride(4),
      ride(5),
    ])
    pings.mockImplementation((q: SiriVehicleLocationsListGetRequest) => {
      if (!q.siriRidesIds) return Promise.resolve(peerRows(q))
      const { siriRidesIds } = q
      const n = Number(siriRidesIds)
      if (n === 4) return Promise.resolve(raw(n).slice(1))
      if (n === 5) return Promise.reject(new Error('network'))
      return Promise.resolve(raw(n))
    })
    const { rows } = await scanPartialRoutes(scope, new AbortController().signal, vi.fn())
    expect(rows.map((r) => r.result.status)).toEqual([
      'review',
      'insufficient',
      'insufficient',
      'insufficient',
      'error',
    ])
    expect(rows[1].result).toEqual({ status: 'insufficient', reason: 'missing-link' })
    expect(rows[2].result).toEqual({ status: 'insufficient', reason: 'plan' })
    expect(rows[3].result).toEqual({ status: 'insufficient', reason: 'gps' })
    expect(stops).toHaveBeenCalledTimes(1)
    expect(pings.mock.calls.filter(([q]) => q.siriRidesIds).length).toBe(3)
    expect(
      pings.mock.calls.filter(([q]) => !q.siriRidesIds).length + snapshots.mock.calls.length,
    ).toBeLessThanOrEqual(18)
  })
  it('checks one Lite seen watermark for a real unlinked line 15 assignment and a synthetic neighbor', async () => {
    vi.stubEnv('VITE_STRIDE_LITE_API', 'https://stride-lite.example')
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            newest_snapshot: '2026/12/23/09/57',
            newest_gtfs_date: '2026-12-23',
            vehicle_locations: 1000,
            refresh_tasks: 4,
            refresh_tasks_failing: 0,
          }),
        ),
      ),
    )
    vi.stubGlobal('fetch', fetchMock)
    const realScope: ScanScope = {
      ...scope,
      date: civilDate('2026-12-22')!,
      hour: 4,
      route: {
        ...scope.route,
        lineNumber: '15',
        lineRef: 11650,
        mkt: '16015',
        key: '16015-3-#',
        direction: '3',
        routeAlternative: '#',
        routeIds: [10136610],
      },
    }
    // The 06:45 real unlinked assignment and a synthetic nearby assignment
    // exercise one shared status query without fabricating a time for the 09:50 ride.
    rides.mockResolvedValue([
      {
        id: 157590055,
        journeyRef: '2026-12-22-11237728',
        scheduledStartTime: new Date('2026-12-22T06:45:00+02:00'),
        siriRouteLineRef: 11650,
        siriRouteOperatorRef: 3,
      },
      {
        id: 900000001,
        journeyRef: '2026-12-22-900000001',
        scheduledStartTime: new Date('2026-12-22T07:50:00+02:00'),
        siriRouteLineRef: 11650,
        siriRouteOperatorRef: 3,
      },
    ])
    const { rows } = await scanPartialRoutes(realScope, new AbortController().signal, vi.fn())
    expect(rows.map((r) => r.result)).toEqual([
      { status: 'insufficient', reason: 'pending-link' },
      { status: 'insufficient', reason: 'pending-link' },
    ])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(stops).not.toHaveBeenCalled()
    expect(pings).not.toHaveBeenCalled()
  })
  it('never checks more than 40 returned records and flags incomplete results', async () => {
    rides.mockResolvedValue(
      Array.from({ length: 42 }, (_, i) => ({ ...ride(i + 1), gtfsRideId: undefined })),
    )
    const { rows, truncated } = await scanPartialRoutes(
      scope,
      new AbortController().signal,
      vi.fn(),
    )
    expect(rows).toHaveLength(RIDE_SCAN_LIMIT)
    expect(truncated).toBe(true)
    expect(pings).not.toHaveBeenCalled()
  })
  it('limits concurrent retrievals to two and preserves list order', async () => {
    let active = 0,
      max = 0
    rides.mockResolvedValue([ride(1), ride(2), ride(3), ride(4)])
    pings.mockImplementation(async (q: SiriVehicleLocationsListGetRequest) => {
      active++
      max = Math.max(active, max)
      await new Promise((resolve) => setTimeout(resolve, 5))
      active--
      return q.siriRidesIds ? raw(Number(q.siriRidesIds)) : peerRows(q)
    })
    const { rows } = await scanPartialRoutes(scope, new AbortController().signal, vi.fn())
    expect(max).toBe(2)
    expect(rows.map((row) => row.siriRideId)).toEqual([1, 2, 3, 4])
  })
  it('does not start more work after cancellation', async () => {
    const controller = new AbortController()
    rides.mockResolvedValue([ride(1), ride(2), ride(3)])
    pings.mockImplementation(({ siriRidesIds }) => {
      controller.abort()
      return Promise.resolve(raw(Number(siriRidesIds)))
    })
    await expect(scanPartialRoutes(scope, controller.signal, vi.fn())).rejects.toThrow()
    expect(pings.mock.calls.length).toBeLessThanOrEqual(2)
    expect(stops).not.toHaveBeenCalled()
  })
  it('covers the Israel civil day edges including DST transition', () => {
    const spring = civilDate('2026-03-27')!
    expect(scanWindow(spring, 0).end.diff(scanWindow(spring, 0).start, 'hour')).toBe(3)
    expect(scanWindow(spring, 20).end.format('YYYY-MM-DD HH:mm')).toBe('2026-03-28 00:00')
  })
})
