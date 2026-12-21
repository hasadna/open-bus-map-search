import { endpoints, page, prefixed, type Routes } from './filters'
import { paginate, required } from './operations'
import type { Query } from './query'

export const routeFields =
  'date line_ref operator_ref route_short_name route_long_name route_mkt route_direction route_alternative agency_name route_type'
export const stopFields = 'date code lat lon name city'
export const rideFields = 'gtfs_route_id journey_ref start_time end_time'
export const rideStopFields =
  'gtfs_stop_id gtfs_ride_id arrival_time departure_time stop_sequence pickup_type drop_off_type shape_dist_traveled'

const routeFilters =
  'date_from date_to line_refs operator_refs route_short_name route_long_name_contains route_mkt route_direction route_alternative agency_name route_type'
const stopFilters = 'date_from date_to code city'
const rideFilters = 'gtfs_route_id journey_ref_prefix start_time_from start_time_to'
export const relatedRoutes = prefixed('gtfs_route', routeFilters)
export const relatedRides = prefixed('gtfs_ride', rideFilters)
const joinRoute = 'join gtfs_route on gtfs_route.id = gtfs_ride.gtfs_route_id'
const routeDateMarginDays = 30

export const gtfs: Routes = {
  '/gtfs_rides_agg/list': (params) => rideTotals(params, false),
  '/gtfs_rides_agg/group_by': (params) => rideTotals(params, true),
  '/gtfs_agencies/list': (params) => {
    const dates = [
      ['>=', params.get('date_from')],
      ['<=', params.get('date_to')],
    ].filter((entry): entry is [string, string] => !!entry[1])
    const conditions = dates.map(([operator]) => `date ${operator} ?`)
    return {
      sql: `select distinct date, operator_ref, agency_name from gtfs_route
        ${conditions.length ? 'where ' + conditions.join(' and ') : ''}
        order by date, agency_name limit ? offset ?`,
      values: [...dates.map(([, date]) => date), ...page(params, 100000)],
    }
  },
  ...endpoints('gtfs_route', 'id ' + routeFields, routeFilters),
  ...endpoints('gtfs_stop', 'id ' + stopFields, stopFilters),
  ...endpoints('gtfs_ride', 'id ' + rideFields, `${rideFilters} ${relatedRoutes}`, {
    joins: joinRoute,
    fields: { gtfs_route: routeFields },
  }),
  ...endpoints(
    'gtfs_ride_stop',
    'id ' + rideStopFields,
    `arrival_time_from arrival_time_to gtfs_stop_ids gtfs_ride_ids
    ${relatedRides} ${relatedRoutes} ${prefixed('gtfs_stop', stopFilters)}`,
    {
      joins: `join gtfs_ride on gtfs_ride.id = gtfs_ride_stop.gtfs_ride_id
        join gtfs_stop on gtfs_stop.id = gtfs_ride_stop.gtfs_stop_id
        ${joinRoute}`,
      fields: { gtfs_ride: rideFields, gtfs_stop: stopFields, gtfs_route: routeFields },
    },
  ),
}

function rideTotals(params: URLSearchParams, grouped: boolean): Query {
  const from = required(params, 'date_from')
  const to = required(params, 'date_to')
  const routeDate = Date.parse(from.slice(0, 10))
  const routeDateMargin = routeDateMarginDays * 86400000
  const routePartitionRange = { from: routeDate - routeDateMargin, to: routeDate + routeDateMargin }
  const values: Query['values'] = [from, to, from, from]
  let sql = `
    WITH hourly AS (
      SELECT r.gtfs_route_id, date_trunc('hour', r.start_time::TIMESTAMP) AS gtfs_route_hour,
        r.start_time::TIMESTAMP::DATE AS gtfs_route_date, count(DISTINCT r.id) AS num_planned_rides,
        count(s.scheduled_time_gtfs_ride_id) AS num_actual_rides
      FROM gtfs_ride r LEFT JOIN siri_ride s ON s.scheduled_time_gtfs_ride_id = r.id
      WHERE r.start_time::TIMESTAMP::DATE BETWEEN ?::DATE AND ?::DATE
      GROUP BY ALL
    ), totals AS (
      SELECT hourly.*, rt.operator_ref, rt.line_ref, rt.route_short_name, rt.route_long_name,
        lower(dayname(gtfs_route_hour)) AS day_of_week
      FROM hourly JOIN gtfs_route rt ON rt.id = hourly.gtfs_route_id
      WHERE rt.date BETWEEN ?::DATE - ${routeDateMarginDays} AND ?::DATE + ${routeDateMarginDays}`
  for (const [field, operator] of [
    ['exclude_hours_from', '<'],
    ['exclude_hours_to', '>'],
  ] as const) {
    const hour = Number(params.get(field))
    if (!Number.isInteger(hour)) throw new Error(`Invalid ${field}`)
    if (hour) {
      sql += ` AND hour(gtfs_route_hour) ${operator} ?`
      values.push(hour)
    }
  }
  sql += ') SELECT '
  if (!grouped) {
    sql +=
      'gtfs_route_id, gtfs_route_hour, num_planned_rides, num_actual_rides, operator_ref FROM totals'
    return {
      ...paginate(params, sql, values, 'gtfs_route_hour, gtfs_route_id', 1000),
      routePartitionRange,
    }
  }
  const allowed = ['gtfs_route_date', 'gtfs_route_hour', 'operator_ref', 'day_of_week', 'line_ref']
  const fields = required(params, 'group_by')
    .split(',')
    .map((field) => field.trim())
    .filter(Boolean)
  if (!fields.length || fields.some((field) => !allowed.includes(field)))
    throw new Error('Invalid group_by')
  if (fields.includes('line_ref')) {
    sql += `to_json(list(DISTINCT route_short_name))::VARCHAR AS route_short_name,
      to_json(list(DISTINCT route_long_name))::VARCHAR AS route_long_name, `
  }
  sql += `${fields.join(', ')}, count(*) AS total_routes, sum(num_planned_rides)::BIGINT AS total_planned_rides,
    sum(num_actual_rides)::BIGINT AS total_actual_rides FROM totals GROUP BY ALL`
  return { sql, values, routePartitionRange }
}
