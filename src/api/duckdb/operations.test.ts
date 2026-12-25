import { createRequire } from 'node:module'
import { beforeAll, describe, expect, it } from 'vitest'
import { gtfs } from './gtfs'
import { operations } from './operations'
import { siri } from './siri'

const requireModule = createRequire(import.meta.url)
const duckdb: typeof import('@duckdb/duckdb-wasm/blocking') = requireModule(
  '@duckdb/duckdb-wasm/blocking',
)
const routes = { ...operations, ...siri, ...gtfs }
let connection: ReturnType<Awaited<ReturnType<typeof duckdb.createDuckDB>>['connect']>

beforeAll(async () => {
  const bundle = {
    mainModule: requireModule.resolve('@duckdb/duckdb-wasm/dist/duckdb-eh.wasm'),
    mainWorker: '',
  }
  const db = await duckdb.createDuckDB(
    { mvp: bundle, eh: bundle },
    new duckdb.VoidLogger(),
    duckdb.NODE_RUNTIME,
  )
  await db.instantiate()
  connection = db.connect()
  connection.query(`
    CREATE TABLE gtfs_route AS SELECT 'r' AS id, DATE '2026-01-01' AS date, 23 AS line_ref,
      3 AS operator_ref, '23' AS route_short_name, 'Route' AS route_long_name;
    CREATE TABLE gtfs_ride AS SELECT 'xyz' AS id, 'r' AS gtfs_route_id, TIMESTAMPTZ '2026-01-01 02:00:00Z' AS start_time;
    CREATE TABLE gtfs_stop AS SELECT 'abc' AS id, 'Station' AS name, 'City' AS city, 30 AS lat, 35 AS lon;
    CREATE TABLE gtfs_ride_stop AS SELECT 'abc' AS gtfs_stop_id, 'xyz' AS gtfs_ride_id,
      TIMESTAMPTZ '2026-01-01 02:15:00Z' AS arrival_time;
    CREATE TABLE siri_route AS SELECT 's' AS id, '23' AS line_ref, '3' AS operator_ref;
    CREATE TABLE siri_ride AS SELECT 'a' AS id, 'xyz' AS scheduled_time_gtfs_ride_id, 'xyz' AS route_gtfs_ride_id,
      's' AS siri_route_id, TIMESTAMPTZ '2026-01-01 02:00:00Z' AS scheduled_start_time;
    CREATE TABLE siri_ride_stop AS SELECT 'abc' AS gtfs_stop_id, 'a' AS siri_ride_id, 'loc' AS nearest_siri_vehicle_location_id;
    CREATE TABLE siri_vehicle_location AS SELECT 'loc' AS id, 35 AS lon, 30 AS lat, 23 AS velocity,
      TIMESTAMPTZ '2026-01-01 02:16:00Z' AS recorded_at_time;
  `)
  return () => connection.close()
})

function run(path: string, query: string) {
  const { sql, values } = routes[path](new URLSearchParams(query))
  const statement = connection.prepare(sql)
  try {
    return statement
      .query(...values)
      .toArray()
      .map((row) => row.toJSON() as Record<string, unknown>)
  } finally {
    statement.close()
  }
}

describe('DuckDB operations', () => {
  const dates = 'date_from=2026-01-01&date_to=2026-01-01'

  it('returns a timetable only for the requested line', () => {
    expect(run('/route_timetable/list', 'line_refs=23')[0]).toMatchObject({
      name: 'Station',
      gtfs_ride_id: 'xyz',
    })
    expect(run('/route_timetable/list', 'line_refs=24')).toEqual([])
    expect(run('/route_timetable/list', 'line_refs=23&offset=1')).toEqual([])
    expect(run('/route_timetable/list', 'line_refs=23&get_count=yes&limit=0')).toEqual([
      { count: 1n },
    ])
    expect(() => run('/route_timetable/list', '')).toThrow()
  })

  it('returns the time of the nearest observation', () => {
    expect(
      run('/stop_arrivals/list', 'gtfs_stop_id=abc&gtfs_ride_ids=xyz')[0].actual_arrival_time,
    ).toBe(Date.parse('2026-01-01T02:16:00Z'))
  })

  it('matches scheduled rides by time and route', () => {
    const [ride] = run('/rides_execution/list', dates + '&line_ref=23&operator_ref=3')
    expect(ride.gtfs_ride_id).toBe('xyz')
    expect(ride.actual_start_time).toBe(ride.planned_start_time)
  })

  it('counts hourly rides and validates grouping fields', () => {
    expect(run('/gtfs_rides_agg/list', dates)[0].num_actual_rides).toBe(1n)
    expect(run('/gtfs_rides_agg/list', dates + '&exclude_hours_from=2')).toEqual([])
    expect(
      run('/gtfs_rides_agg/group_by', dates + '&group_by=operator_ref')[0].total_planned_rides,
    ).toBe(1n)
    expect(() => run('/gtfs_rides_agg/group_by', dates + '&group_by=id')).toThrow()
  })

  it('returns velocity samples in the requested area', () => {
    const path = '/siri_velocity_aggregation/siri_velocity_aggregation'
    const recorded = 'recorded_from=2026-01-01T00:00:00Z'
    expect(run(path, recorded)[0].average_rolling_avg).toBe(23)
    expect(run(path, recorded + '&lat_min=31')).toEqual([])
  })
})
