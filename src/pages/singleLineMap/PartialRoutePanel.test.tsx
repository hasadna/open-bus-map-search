import type { GtfsRideStopWithRelatedPydanticModel } from '@hasadna/open-bus-api-client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import i18n from 'src/locale/allTranslations'
import { civilDate } from 'src/model/time/civilDate'
import type { PositionGroup } from 'src/pages/components/map-related/map-types'
import { PartialRoutePanel } from './PartialRoutePanel'

const { stopsMock, peersMock, snapshotsMock } = vi.hoisted(() => ({
  stopsMock: vi.fn(),
  peersMock: vi.fn(),
  snapshotsMock: vi.fn(),
}))
vi.mock('src/api/apiConfig', () => ({
  GTFS_API: { gtfsRideStopsListGet: stopsMock },
  SIRI_API: { siriVehicleLocationsListGet: peersMock, siriSnapshotsListGet: snapshotsMock },
}))

const start = Date.parse('2024-02-12T02:30:00Z')
const time = (index: number) => new Date(start + index * 60_000)
const loc = (index: number): [number, number] => [32.05 + index * 0.004, 34.81]

const plan: GtfsRideStopWithRelatedPydanticModel[] = Array.from({ length: 8 }, (_, i) => ({
  gtfsRideId: 10,
  gtfsRideGtfsRouteId: 100,
  gtfsRideStartTime: time(0),
  gtfsRideEndTime: time(7),
  gtfsStopLat: loc(i)[0],
  gtfsStopLon: loc(i)[1],
  gtfsStopName: `תחנה ${i + 1}`,
  arrivalTime: time(i),
  departureTime: time(i),
  stopSequence: i + 1,
}))

const group: PositionGroup = {
  color: '#fff',
  rideArchiveComplete: true,
  label: 'vehicle',
  positions: [2, 3, 4, 5].map((i) => ({
    loc: loc(i),
    color: 0,
    recordedAtTime: time(i).getTime(),
    point: {
      siriRideId: 1,
      siriRideVehicleRef: 'target',
      siriRouteLineRef: 200,
      siriRouteOperatorRef: 3,
      siriRideGtfsRideId: 10,
      siriRideScheduledStartTime: time(0),
    },
  })),
}

const renderPanel = (
  positionGroups: PositionGroup[] = [group],
  onFocusPing = vi.fn(),
  selection = { date: '2024-02-12', scheduledTime: '04:30' },
) => {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <PartialRoutePanel
        positionGroups={positionGroups}
        routeIds={[100]}
        date={civilDate(selection.date)!}
        scheduledTime={selection.scheduledTime}
        onFocusPing={onFocusPing}
      />
    </QueryClientProvider>,
  )
  return onFocusPing
}

beforeEach(() => {
  vi.stubEnv('VITE_STRIDE_LITE_API', '')
  snapshotsMock.mockReset()
  snapshotsMock.mockImplementation(({ snapshotIdPrefix }: { snapshotIdPrefix: string }) =>
    Promise.resolve(
      Array.from({ length: 60 }, (_, i) => ({
        id: i + 1,
        snapshotId: snapshotIdPrefix + '/' + String(i).padStart(2, '0'),
        etlStatus: 'loaded',
        numSuccessfulParseVehicleLocations: 1000,
      })),
    ),
  )
  peersMock.mockReset()
  peersMock.mockImplementation(
    ({
      recordedAtTimeFrom,
      recordedAtTimeTo,
    }: {
      recordedAtTimeFrom: Date
      recordedAtTimeTo: Date
    }) => {
      const start = recordedAtTimeFrom.getTime()
      const rows = Array.from(
        { length: Math.ceil((recordedAtTimeTo.getTime() - start) / 60_000) },
        (_, i) =>
          [200, 201].map((line, j) => ({
            siriRideId: j + 2,
            siriRideVehicleRef: String(j + 2),
            siriRouteLineRef: line,
            siriRouteOperatorRef: 3,
            recordedAtTime: new Date(start + i * 60_000),
            lat: 32.05 + (i % 2) * 0.001,
            lon: 34.81,
          })),
      ).flat()
      return Promise.resolve([
        ...rows,
        ...rows.map((row) => ({
          ...row,
          lat: row.lat + 0.028,
          siriRideId: row.siriRideId + 10,
          siriRideVehicleRef: row.siriRideVehicleRef + 'end',
        })),
      ])
    },
  )
  stopsMock.mockReset()
  stopsMock.mockResolvedValue(plan)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('PartialRoutePanel', () => {
  it('loads the exact ride and shows both review candidates with map focus', async () => {
    const onFocusPing = renderPanel()
    expect(await screen.findByText(i18n.t('partial_route_start_candidate'))).toBeInTheDocument()
    expect(screen.getByText(i18n.t('partial_route_end_candidate'))).toBeInTheDocument()
    expect(screen.getByText(i18n.t('partial_route_description'))).toBeInTheDocument()
    expect(
      screen.getByText(i18n.t('partial_route_snapshot_supported', { total: 4 })),
    ).toBeInTheDocument()
    expect(stopsMock).toHaveBeenCalledWith(
      expect.objectContaining({ gtfsRideIds: '10' }),
      expect.anything(),
    )
    fireEvent.click(screen.getAllByRole('button', { name: i18n.t('partial_route_show_on_map') })[1])
    expect(onFocusPing).toHaveBeenCalledWith(loc(5))
  })

  it('downgrades both boundaries when local GPS controls are absent', async () => {
    peersMock.mockResolvedValue([])
    renderPanel()
    expect(await screen.findByText(i18n.t('partial_route_start_uncertain'))).toBeInTheDocument()
    expect(screen.getByText(i18n.t('partial_route_end_uncertain'))).toBeInTheDocument()
    expect(screen.queryByText(i18n.t('partial_route_start_candidate'))).not.toBeInTheDocument()
  })
  it('rechecks at the grace deadline and requests refreshed positions without remounting', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(time(67).getTime() - 1000)
    const refresh = vi.fn()
    try {
      render(
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <PartialRoutePanel
            positionGroups={[group]}
            routeIds={[100]}
            date={civilDate('2024-02-12')!}
            scheduledTime="04:30"
            onRefreshPositions={refresh}
          />
        </QueryClientProvider>,
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100)
      })
      expect(screen.getByText(i18n.t('partial_route_insufficient_unfinished'))).toBeInTheDocument()
      expect(refresh).not.toHaveBeenCalled()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(900)
      })
      expect(refresh).toHaveBeenCalledTimes(1)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100)
      })
      expect(
        screen.queryByText(i18n.t('partial_route_insufficient_unfinished')),
      ).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })
  it('shares context requests across simultaneous cards', async () => {
    const second = {
      ...group,
      label: 'second',
      positions: group.positions.map((p) => ({
        ...p,
        point: { ...p.point!, siriRideId: 101, siriRideVehicleRef: 'second' },
      })),
    }
    renderPanel([group, second])
    await waitFor(() =>
      expect(screen.getAllByText(i18n.t('partial_route_start_candidate'))).toHaveLength(2),
    )
    expect(peersMock).toHaveBeenCalledTimes(7)
    expect(snapshotsMock).toHaveBeenCalledTimes(1)
  })
  it('never queries the plan on an incomplete archive', () => {
    renderPanel([{ ...group, rideArchiveComplete: false }])
    expect(screen.getByText(i18n.t('partial_route_insufficient_gps'))).toBeInTheDocument()
    expect(stopsMock).not.toHaveBeenCalled()
  })

  // Synthetic scenario inspired by issue #1659: the old extended service-day
  // link said 24:10. Current selection uses local civil dates + 00–23 hours,
  // so never silently reinterpret the old time against the previous civil day.
  const afterMidnightStart = Date.parse('2026-06-12T00:10:00+03:00')
  const midnightTime = (index: number) => new Date(afterMidnightStart + index * 60_000)
  const midnightPlan = plan.map((stop, index) => ({
    ...stop,
    gtfsRideStartTime: midnightTime(0),
    gtfsRideEndTime: midnightTime(7),
    arrivalTime: midnightTime(index),
    departureTime: midnightTime(index),
  }))
  const movingAtMidnight: PositionGroup = {
    ...group,
    label: 'moving',
    positions: midnightPlan.map((_, index) => ({
      loc: loc(index),
      color: 0,
      recordedAtTime: midnightTime(index).getTime(),
      point: {
        siriRideId: 1,
        siriRideGtfsRideId: 10,
        siriRideScheduledStartTime: midnightTime(0),
      },
    })),
  }
  const parkedAtMidnight: PositionGroup = {
    ...movingAtMidnight,
    label: 'parked',
    positions: movingAtMidnight.positions.map((p) => ({
      ...p,
      loc: loc(7),
      point: { ...p.point, siriRideId: 2 },
    })),
  }

  it('cannot assess an extended service-day timestamp against the previous civil day', () => {
    renderPanel([movingAtMidnight, parkedAtMidnight], vi.fn(), {
      date: '2026-06-11',
      scheduledTime: '24:10',
    })
    expect(screen.getAllByText(i18n.t('partial_route_insufficient_plan'))).toHaveLength(2)
    expect(stopsMock).not.toHaveBeenCalled()
  })

  it('reports the moving and stationary traces independently for a valid civil-day selection', async () => {
    stopsMock.mockResolvedValue(midnightPlan)
    renderPanel([movingAtMidnight, parkedAtMidnight], vi.fn(), {
      date: '2026-06-12',
      scheduledTime: '00:10',
    })
    expect(await screen.findByText(i18n.t('partial_route_endpoints_observed'))).toBeInTheDocument()
    expect(screen.getByText(i18n.t('partial_route_insufficient_ambiguous'))).toBeInTheDocument()
    expect(screen.queryByText(i18n.t('partial_route_start_candidate'))).not.toBeInTheDocument()
    expect(screen.queryByText(i18n.t('partial_route_end_candidate'))).not.toBeInTheDocument()
    expect(stopsMock).toHaveBeenCalledTimes(1)
  })

  it.each(['11:00', '21:30', '22:30'])(
    'does not query a scheduled plan for moving unlinked extra trip %s with journey_ref = 0',
    (hhmm) => {
      const start = Date.parse(`2026-06-23T${hhmm}:00+03:00`)
      const unlinked = {
        ...group,
        label: 'extra',
        positions: movingAtMidnight.positions.map((p, i) => ({
          ...p,
          recordedAtTime: start + i * 60_000,
          point: {
            ...p.point,
            siriRideJourneyRef: '2026-06-23-0',
            siriRideScheduledStartTime: new Date(start),
            siriRideGtfsRideId: undefined,
          },
        })),
      }
      renderPanel([unlinked], vi.fn(), { date: '2026-06-23', scheduledTime: hhmm })
      expect(
        screen.getByText(i18n.t('partial_route_insufficient_missing-link')),
      ).toBeInTheDocument()
      expect(stopsMock).not.toHaveBeenCalled()
    },
  )

  // Association-only regression: these two real Rehovot Egged line 15 circular
  // departures had all GTFS linking IDs null on Stride Lite on Dec 23.
  // The synthetic points below carry the real SIRI IDs/journey refs and the
  // reported archive boundary IDs, but no real vehicle IDs or GPS trajectory.
  const reviewedRides = [
    {
      time: '06:45',
      id: 157590055,
      journey: '2026-12-22-11237728',
      first: 1313247163,
      last: 1314108289,
    },
    {
      time: '09:50',
      id: 157615363,
      journey: '2026-12-22-55364890',
      first: 1314770168,
      last: 1315062357,
    },
  ]
  const reviewGroup = (r: (typeof reviewedRides)[number]): PositionGroup => {
    const start = Date.parse(`2026-12-22T${r.time}:00+02:00`)
    return {
      ...group,
      positions: [0, 1, 2, 3].map((i) => ({
        loc: [31.892163 + i * 0.001, 34.785009],
        color: 0,
        recordedAtTime: start + i * 60_000,
        point: {
          siriRideId: r.id,
          siriRideJourneyRef: r.journey,
          siriRideVehicleRef: 'synthetic',
          siriRouteOperatorRef: 3,
          siriRouteLineRef: 11650,
          siriRideScheduledStartTime: new Date(start),
          siriRideFirstVehicleLocationId: r.first,
          siriRideLastVehicleLocationId: r.last,
        },
      })),
    }
  }
  const status = (watermark: string) =>
    new Response(
      JSON.stringify({
        newest_snapshot: watermark,
        newest_gtfs_date: '2026-12-23',
        vehicle_locations: 1000,
        refresh_tasks: 4,
        refresh_tasks_failing: 0,
      }),
    )
  it.each(reviewedRides)(
    'explains pending eligibility for real line 15 $time when seen watermark is Dec 23',
    async (r) => {
      vi.stubEnv('VITE_STRIDE_LITE_API', 'https://stride-lite.example')
      const fetchMock = vi.fn(() => Promise.resolve(status('2026/12/23/09/57')))
      vi.stubGlobal('fetch', fetchMock)
      renderPanel([reviewGroup(r)], vi.fn(), { date: '2026-12-22', scheduledTime: r.time })
      expect(
        await screen.findByText(i18n.t('partial_route_insufficient_pending-link')),
      ).toBeInTheDocument()
      expect(stopsMock).not.toHaveBeenCalled()
      expect(peersMock).not.toHaveBeenCalled()
      expect(fetchMock).toHaveBeenCalledTimes(1)
    },
  )
  it('does not claim processing is complete or pending merely because seen watermark advanced', async () => {
    vi.stubEnv('VITE_STRIDE_LITE_API', 'https://stride-lite.example')
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(status('2026/12/24/00/00'))),
    )
    const r = reviewedRides[0]
    renderPanel([reviewGroup(r)], vi.fn(), { date: '2026-12-22', scheduledTime: r.time })
    expect(
      await screen.findByText(i18n.t('partial_route_insufficient_missing-link')),
    ).toBeInTheDocument()
    expect(stopsMock).not.toHaveBeenCalled()
  })
  it('shows missing association, not pending, if the status request fails', async () => {
    vi.stubEnv('VITE_STRIDE_LITE_API', 'https://stride-lite.example')
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('offline'))),
    )
    const r = reviewedRides[1]
    renderPanel([reviewGroup(r)], vi.fn(), { date: '2026-12-22', scheduledTime: r.time })
    expect(
      await screen.findByText(i18n.t('partial_route_insufficient_missing-link')),
    ).toBeInTheDocument()
    expect(stopsMock).not.toHaveBeenCalled()
  })
  it('never checks Lite status for production Stride or an unlinked extra journey', () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const r = reviewedRides[0]
    renderPanel([reviewGroup(r)], vi.fn(), { date: '2026-12-22', scheduledTime: r.time })
    expect(screen.getByText(i18n.t('partial_route_insufficient_missing-link'))).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses a linked trip if scheduled departure disagrees with the SIRI ride', async () => {
    stopsMock.mockResolvedValue(
      plan.map((stop) => ({
        ...stop,
        gtfsRideStartTime: new Date(start + 60_000),
      })),
    )
    renderPanel()
    expect(await screen.findByText(i18n.t('partial_route_insufficient_plan'))).toBeInTheDocument()
    expect(screen.queryByText(i18n.t('partial_route_start_candidate'))).not.toBeInTheDocument()
  })

  it('refuses an exact ride linked to a different route', async () => {
    stopsMock.mockResolvedValue(plan.map((stop) => ({ ...stop, gtfsRideGtfsRouteId: 200 })))
    renderPanel()
    expect(await screen.findByText(i18n.t('partial_route_insufficient_plan'))).toBeInTheDocument()
    expect(screen.queryByText(i18n.t('partial_route_start_candidate'))).not.toBeInTheDocument()
  })
})
