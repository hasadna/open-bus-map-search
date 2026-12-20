import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GTFS_API } from 'src/api/apiConfig'
import { strideBackend } from 'src/api/strideLite'
import dayjs from 'src/dayjs'
import { getStopsForRouteAsync } from './gtfsService'

vi.mock('src/api/apiConfig', () => ({
  GTFS_API: {
    gtfsRidesListGet: vi.fn(),
    gtfsRideStopsListGet: vi.fn(),
    gtfsStopsGetGet: vi.fn(),
  },
}))

vi.mock('src/api/strideLite', () => ({ strideBackend: vi.fn() }))

const date = new Date('2026-12-14T00:00:00Z')
const startTime = new Date('2026-12-14T09:30:00Z')
const arrivalTime = new Date('2026-12-14T09:35:00Z')
const stop = { id: 40, date, code: 123, name: 'Station', city: 'Pardes Hanna', lat: 32.5, lon: 34.9 }
const rideStop = { gtfsStopId: stop.id, stopSequence: 2, arrivalTime }
const expectedStop = {
  date,
  key: '123',
  stopId: 40,
  routeId: 1,
  stopSequence: 2,
  name: 'Station (Pardes Hanna)',
  code: '123',
  location: { latitude: 32.5, longitude: 34.9 },
  minutesFromRouteStartTime: 5,
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(GTFS_API.gtfsRidesListGet).mockResolvedValue([{ id: 10, gtfsRouteId: 1, startTime }])
  vi.mocked(GTFS_API.gtfsStopsGetGet).mockResolvedValue(stop)
})

describe('getStopsForRouteAsync', () => {
  it('uses joined DuckDB stop details and sorts the planned stops without separate lookups', async () => {
    vi.mocked(strideBackend).mockReturnValue('duckdb')
    const joinedStop = {
      ...rideStop,
      gtfsStopDate: stop.date,
      gtfsStopCode: stop.code,
      gtfsStopName: stop.name,
      gtfsStopCity: stop.city,
      gtfsStopLat: stop.lat,
      gtfsStopLon: stop.lon,
    }
    vi.mocked(GTFS_API.gtfsRideStopsListGet).mockResolvedValue([
      joinedStop,
      { ...joinedStop, stopSequence: 1, gtfsStopId: 41, gtfsStopCode: 456 },
    ])

    expect(await getStopsForRouteAsync([1], dayjs(startTime))).toEqual([
      { ...expectedStop, stopSequence: 1, stopId: 41, key: '456', code: '456' },
      expectedStop,
    ])
    expect(GTFS_API.gtfsStopsGetGet).not.toHaveBeenCalled()
  })

  it.each(['postgres', 'duckdb'] as const)('looks up missing stop details with %s', async (backend) => {
    vi.mocked(strideBackend).mockReturnValue(backend)
    vi.mocked(GTFS_API.gtfsRideStopsListGet).mockResolvedValue([rideStop])

    expect(await getStopsForRouteAsync([1], dayjs(startTime))).toEqual([expectedStop])
    expect(GTFS_API.gtfsStopsGetGet).toHaveBeenCalledExactlyOnceWith({ id: stop.id }, { signal: undefined })
  })

  it('does not request stop details after the planned ride lookup is cancelled', async () => {
    const controller = new AbortController()
    vi.mocked(GTFS_API.gtfsRidesListGet).mockImplementation(async () => {
      controller.abort()
      return [{ id: 10, gtfsRouteId: 1, startTime }]
    })

    await expect(getStopsForRouteAsync([1], dayjs(startTime), controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(GTFS_API.gtfsRideStopsListGet).not.toHaveBeenCalled()
  })
})
