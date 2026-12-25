import { type Manifest, vehicleLocationsQuery } from './vehicleLocations'

const manifest: Manifest = {
  siri_vehicle_locations: {
    by_line: { '2026-12-10': 'svl/by_line/date=2026-12-10.parquet' },
    by_ride: { '2026-12-10': 'svl/by_ride/date=2026-12-10.parquet' },
    by_vehicle: { '2026-12-10': 'svl/by_vehicle/date=2026-12-10.parquet' },
    by_time: {
      '2026-12-10': 'svl/by_time/date=2026-12-10.parquet',
      '2026-12-11': 'svl/by_time/date=2026-12-11.parquet',
    },
  },
}
const BASE = 'https://example.org/data'

const query = (params: Record<string, string>) =>
  vehicleLocationsQuery(new URLSearchParams(params), manifest, BASE)

describe('vehicleLocationsQuery', () => {
  it('reads the line-sorted file when a line is given, filtered to the Israel day in UTC', () => {
    const sql = query({
      siri_routes__line_ref: '8642',
      recorded_at_time_from: '2026-12-10T06:00:00.000Z',
      recorded_at_time_to: '2026-12-10T14:00:00.000Z',
      limit: '1024',
    })!
    expect(sql).toContain(`read_parquet(['${BASE}/svl/by_line/date=2026-12-10.parquet'])`)
    expect(sql).toContain('siri_route__line_ref = 8642')
    expect(sql).toContain("recorded_at_time >= TIMESTAMP '2026-12-10 06:00:00'")
    expect(sql).toContain("recorded_at_time <= TIMESTAMP '2026-12-10 14:00:00'")
    expect(sql).toMatch(/LIMIT 1024$/)
  })

  it('reads the time-sorted files of every Israel day the window touches', () => {
    const sql = query({
      recorded_at_time_from: '2026-12-10T21:50:00.000Z',
      recorded_at_time_to: '2026-12-10T22:10:00.000Z',
      siri_routes__operator_ref: '3',
    })!
    expect(sql).toContain(
      `read_parquet(['${BASE}/svl/by_time/date=2026-12-10.parquet', '${BASE}/svl/by_time/date=2026-12-11.parquet'])`,
    )
    expect(sql).toContain('siri_route__operator_ref = 3')
  })

  it('reads the ride-sorted file for rides and the vehicle-sorted file for a vehicle', () => {
    const window = {
      recorded_at_time_from: '2026-12-10T06:00:00Z',
      recorded_at_time_to: '2026-12-10T07:00:00Z',
    }
    expect(query({ ...window, siri_rides__ids: '1' })).toContain('svl/by_ride/')
    expect(query({ ...window, siri_ride__vehicle_ref: '7' })).toContain('svl/by_vehicle/')
  })

  it('falls back to the time-sorted file when the best one is missing for a day', () => {
    const sql = query({
      siri_rides__ids: '1',
      recorded_at_time_from: '2026-12-11T06:00:00Z',
      recorded_at_time_to: '2026-12-11T07:00:00Z',
    })
    expect(sql).toContain('svl/by_time/date=2026-12-11.parquet')
  })

  it('filters by rides, vehicle and bounding box, and orders as asked', () => {
    const sql = query({
      siri_rides__ids: '156424086,156424087',
      siri_ride__vehicle_ref: "31692603'x",
      recorded_at_time_from: '2026-12-10T00:00:00.000Z',
      recorded_at_time_to: '2026-12-10T12:00:00.000Z',
      lat__greater_or_equal: '29',
      lat__lower_or_equal: '33.5',
      lon__greater_or_equal: '34',
      lon__lower_or_equal: '36.3',
      order_by: 'recorded_at_time asc',
    })!
    expect(sql).toContain('siri_ride__id IN (156424086, 156424087)')
    expect(sql).toContain("siri_ride__vehicle_ref = '31692603''x'")
    expect(sql).toContain('lat BETWEEN 29 AND 33.5')
    expect(sql).toContain('lon BETWEEN 34 AND 36.3')
    expect(sql).toContain('ORDER BY recorded_at_time ASC')
  })

  it('formats timestamps as the API does', () => {
    expect(
      query({
        recorded_at_time_from: '2026-12-10T06:00:00Z',
        recorded_at_time_to: '2026-12-10T07:00:00Z',
      }),
    ).toContain("strftime(recorded_at_time, '%Y-%m-%dT%H:%M:%S+00:00') AS recorded_at_time")
  })

  it('declines what it cannot answer, so the request goes to the API', () => {
    const window = {
      recorded_at_time_from: '2026-12-10T06:00:00Z',
      recorded_at_time_to: '2026-12-10T07:00:00Z',
    }
    expect(query({ ...window, siri_snapshot_ids: '1' })).toBeNull()
    expect(query({ ...window, order_by: 'velocity desc' })).toBeNull()
    expect(query({ ...window, siri_routes__line_ref: 'abc' })).toBeNull()
    expect(query({ siri_routes__line_ref: '1' })).toBeNull()
    expect(
      query({
        recorded_at_time_from: '2026-12-01T06:00:00Z',
        recorded_at_time_to: '2026-12-01T07:00:00Z',
      }),
    ).toBeNull()
  })
})
