import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { civilDate } from 'src/model/time/civilDate'
import { useSingleLineData } from './useSingleLineData'

const locations = vi.hoisted(() => vi.fn().mockResolvedValue([]))
const plannedStops = vi.hoisted(() => vi.fn().mockResolvedValue([]))

vi.mock('src/api/gtfsService', () => ({
  getRoutesAsync: () => Promise.resolve([{ key: 'route', lineRef: 2262, routeIds: [1] }]),
  getStopsForRouteAsync: plannedStops,
}))

vi.mock('src/api/apiConfig', () => ({
  SIRI_API: {
    siriRidesListGet: () =>
      Promise.resolve([
        {
          id: '2262;5;2026-12-15-37517515',
          vehicleRef: '123',
          scheduledStartTime: new Date('2026-12-15T04:35Z'),
        },
        {
          id: '2262;5;2026-12-15-37517516',
          vehicleRef: '456',
          scheduledStartTime: new Date('2026-12-15T05:35Z'),
        },
        {
          id: '2262;5;2026-12-15-37517517',
          vehicleRef: '789',
          scheduledStartTime: new Date('2026-12-15T04:35Z'),
        },
      ]),
    siriVehicleLocationsListGet: locations,
  },
}))

it('batches rides for the departure, narrows the window and reuses cached results', async () => {
  locations.mockClear()
  locations.mockResolvedValueOnce([
    { siriRideId: '2262;5;2026-12-15-37517517', lat: 32, lon: 35 },
    { siriRideId: '2262;5;2026-12-15-37517515', lat: 31, lon: 34 },
  ])
  const client = new QueryClient()
  const { result, rerender } = renderHook(
    ({ rideTime }) =>
      useSingleLineData({
        date: civilDate('2026-12-15')!,
        operatorId: '5',
        lineNumber: '5',
        routeKey: 'route',
        rideTime,
      }),
    {
      initialProps: { rideTime: '06:35' },
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  )
  await waitFor(() => expect(result.current.positionGroups[0]?.vehicleRef).toBe('123'))
  expect(result.current.positionGroups.map((group) => group.positions[0].loc)).toEqual([
    [31, 34],
    [32, 35],
  ])
  expect(locations).toHaveBeenCalledWith(
    expect.objectContaining({
      siriRidesIds: '2262;5;2026-12-15-37517515,2262;5;2026-12-15-37517517',
      recordedAtTimeFrom: new Date('2026-12-15T02:35Z'),
      recordedAtTimeTo: new Date('2026-12-15T10:35Z'),
    }),
    { signal: expect.any(AbortSignal) },
  )
  expect(locations).toHaveBeenCalledTimes(1)
  rerender({ rideTime: '07:35' })
  await waitFor(() => expect(result.current.positionGroups[0]?.vehicleRef).toBe('456'))
  rerender({ rideTime: '06:35' })
  expect(result.current.positionGroups[0]?.vehicleRef).toBe('123')
  expect(locations).toHaveBeenCalledTimes(2)
})

it('cancels old vehicle and planned stop requests when the departure changes', async () => {
  locations.mockClear()
  plannedStops.mockClear()
  let finishOldLocations!: (rows: []) => void
  locations.mockImplementationOnce(
    () =>
      new Promise<[]>((resolve) => {
        finishOldLocations = resolve
      }),
  )
  plannedStops.mockImplementationOnce(() => new Promise(() => {}))
  const client = new QueryClient()
  const { result, rerender } = renderHook(
    ({ rideTime }) =>
      useSingleLineData({
        date: civilDate('2026-12-15')!,
        operatorId: '5',
        lineNumber: '5',
        routeKey: 'route',
        rideTime,
      }),
    {
      initialProps: { rideTime: '06:35' },
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  )
  await waitFor(() => {
    expect(locations).toHaveBeenCalledTimes(1)
    expect(plannedStops).toHaveBeenCalledTimes(1)
  })
  const oldLocationSignal: AbortSignal = locations.mock.calls[0][1].signal
  const oldStopsSignal: AbortSignal = plannedStops.mock.calls[0][2]

  rerender({ rideTime: '07:35' })

  expect(oldLocationSignal.aborted).toBe(true)
  expect(oldStopsSignal.aborted).toBe(true)
  await waitFor(() => expect(result.current.positionGroups[0]?.vehicleRef).toBe('456'))
  await act(() => Promise.resolve(finishOldLocations([])))
  expect(result.current.positionGroups[0]?.vehicleRef).toBe('456')
  expect(result.current.locationsAreLoading).toBe(false)
})
