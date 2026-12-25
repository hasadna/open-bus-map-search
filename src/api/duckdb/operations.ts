import { israelDayBounds } from 'src/dayjs'
import { civilDate } from 'src/model/time/civilDate'
import { page, wantsCount } from './filters'
import type { Query } from './query'

export function required(params: URLSearchParams, name: string) {
  const value = params.get(name)
  if (!value) throw new Error(`Missing ${name}`)
  return value
}

export function paginate(
  params: URLSearchParams,
  sql: string,
  values: Query['values'],
  order: string,
  defaultLimit = 100,
): Query {
  if (wantsCount(params)) {
    return { sql: `SELECT count(*) AS count FROM (${sql})`, values }
  }
  return {
    sql: `${sql} ORDER BY ${order} LIMIT ? OFFSET ?`,
    values: [...values, ...page(params, undefined, defaultLimit)],
  }
}

function timetable(params: URLSearchParams) {
  const from = params.get('planned_start_time_date_from')
  const to = params.get('planned_start_time_date_to')
  const lines = params.get('line_refs')
  if (!lines && !(from && to)) throw new Error('Specify line_refs or both timetable dates')
  if (from && to && Date.parse(to) - Date.parse(from) > 86400000)
    throw new Error('Maximum timetable interval is one day')
  return paginate(
    params,
    `
    SELECT s.id, s.name, s.city, s.lat, s.lon, rs.arrival_time AS planned_arrival_time,
      r.start_time AS gtfs_line_start_time, r.id::VARCHAR AS gtfs_ride_id, rt.line_ref::VARCHAR AS gtfs_line_ref
    FROM gtfs_stop s
    JOIN gtfs_ride_stop rs ON rs.gtfs_stop_id = s.id
    JOIN gtfs_ride r ON r.id = rs.gtfs_ride_id
    JOIN gtfs_route rt ON rt.id = r.gtfs_route_id
    WHERE true
      ${from ? 'AND r.start_time >= ?::TIMESTAMPTZ' : ''}
      ${to ? 'AND r.start_time <= ?::TIMESTAMPTZ' : ''}
      ${lines ? "AND rt.line_ref IN (SELECT unnest(string_split(?, ','))::BIGINT)" : ''}
    `,
    [from, to, lines].filter((value): value is string => !!value),
    'planned_arrival_time',
  )
}

function arrivals(params: URLSearchParams) {
  const stop = params.get('gtfs_stop_id')
  const rides = params.get('gtfs_ride_ids')
  return paginate(
    params,
    `
    SELECT v.recorded_at_time AS actual_arrival_time
    FROM gtfs_stop s
    JOIN siri_ride_stop rs ON rs.gtfs_stop_id = s.id
    JOIN siri_vehicle_location v ON v.id = rs.nearest_siri_vehicle_location_id
    JOIN siri_ride r ON r.id = rs.siri_ride_id
    WHERE true
      ${stop ? 'AND s.id = ?' : ''}
      ${rides ? "AND r.route_gtfs_ride_id IN (SELECT trim(unnest(string_split(?, ','))))" : ''}
    `,
    [stop, rides].filter((value): value is string => !!value),
    'actual_arrival_time',
  )
}

function executions(params: URLSearchParams) {
  const from = civilDate(required(params, 'date_from'))
  const to = civilDate(required(params, 'date_to'))
  if (!from || !to) throw new Error('Invalid date range')
  const filters = [
    required(params, 'operator_ref'),
    required(params, 'line_ref'),
    israelDayBounds(from).start.toISOString(),
    israelDayBounds(to).end.toISOString(),
  ]
  return paginate(
    params,
    `
    SELECT actual_start_time, planned_start_time, gtfs_ride_id
    FROM (
      SELECT r.scheduled_start_time AS actual_start_time
      FROM siri_ride r JOIN siri_route rt ON r.siri_route_id = rt.id
      WHERE rt.operator_ref = ? AND rt.line_ref = ?
        AND r.scheduled_start_time >= ?::TIMESTAMPTZ AND r.scheduled_start_time < ?::TIMESTAMPTZ
    ) actual
    FULL OUTER JOIN (
      SELECT r.start_time AS planned_start_time, r.id AS gtfs_ride_id
      FROM gtfs_ride r JOIN gtfs_route rt ON r.gtfs_route_id = rt.id
      WHERE rt.operator_ref = ? AND rt.line_ref = ?
        AND r.start_time >= ?::TIMESTAMPTZ AND r.start_time < ?::TIMESTAMPTZ
    ) planned ON actual_start_time = planned_start_time
  `,
    [...filters, ...filters],
    'planned_start_time, actual_start_time',
  )
}

export const operations: Record<string, (params: URLSearchParams) => Query> = {
  '/route_timetable/list': timetable,
  '/stop_arrivals/list': arrivals,
  '/rides_execution/list': executions,
}
