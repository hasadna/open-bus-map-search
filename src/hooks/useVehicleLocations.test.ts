import { renderHook, waitFor } from '@testing-library/react'
import useVehicleLocations from 'src/hooks/useVehicleLocations'

// Exercises the fix: a failed LocationObservable load must NOT be cached as a
// completed one. The failed entry is evicted from the module-level cache so a
// later request for the same range refetches instead of replaying empty data.
const apiMock = vi.hoisted(() => vi.fn())

vi.mock('src/api/apiConfig', () => ({
  SIRI_API: { siriVehicleLocationsListGet: apiMock },
}))

it('shows the last DuckDB page and finishes without requesting an empty page', async () => {
  const previousBackend = localStorage.getItem('strideBackend')
  localStorage.setItem('strideBackend', 'duckdb')
  const location = { id: 'location-1', lat: 32, lon: 34 }
  apiMock.mockReset().mockResolvedValueOnce([location]).mockResolvedValue([])
  try {
    const { result } = renderHook(() =>
      useVehicleLocations({ from: 1_700_020_000_000, to: 1_700_020_060_000, splitMinutes: false }),
    )
    await waitFor(() => expect(result.current).toEqual({ locations: [location], isLoading: false }))
    expect(apiMock).toHaveBeenCalledTimes(1)
  } finally {
    if (previousBackend === null) localStorage.removeItem('strideBackend')
    else localStorage.setItem('strideBackend', previousBackend)
  }
})

describe('useVehicleLocations - failed load is not cached as success', () => {
  beforeEach(() => {
    apiMock.mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('refetches on a later request for the same range after a failed load', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    // Unique range so this test owns its cache key regardless of order.
    const base = 1_700_010_000_000
    const params = {
      from: base,
      to: base,
      lineRef: 101,
      operatorRef: 202,
      vehicleRef: 303,
      splitMinutes: false as const,
    }

    // First request fails on every attempt (3 internal retries -> throw).
    apiMock.mockRejectedValue(new Error('network down'))
    const first = renderHook(() => useVehicleLocations(params))
    await waitFor(() => expect(first.result.current.isLoading).toBe(false), {
      timeout: 10000,
    })
    expect(apiMock).toHaveBeenCalledTimes(3)
    expect(errorSpy).toHaveBeenCalledWith('Failed to load vehicle locations:', expect.any(Error))
    const callsAfterFailure = apiMock.mock.calls.length
    first.unmount()

    // A later request for the SAME range. If the failed observable were cached
    // (the bug), getLocations would replay it and never hit the API again.
    // With the fix it was evicted, so this must trigger a fresh fetch.
    apiMock.mockResolvedValue([])
    renderHook(() => useVehicleLocations(params))
    await waitFor(() => expect(apiMock.mock.calls.length).toBeGreaterThan(callsAfterFailure), {
      timeout: 10000,
    })
  }, 25000)
})
