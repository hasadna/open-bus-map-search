import { endpoints, prefixed, type Routes } from './filters'
import {
  relatedRides,
  relatedRoutes,
  rideFields,
  rideStopFields,
  routeFields,
  stopFields,
} from './gtfs'
import { required } from './operations'
import {
  hasRawLocationFiles,
  hasRawVehicleLocations,
  hasSnapshots,
  HEATMAP_WINDOW_MS,
  type Query,
} from './query'

const siriRide =
  'siri_route_id journey_ref scheduled_start_time vehicle_ref updated_first_last_vehicle_locations first_vehicle_location_id last_vehicle_location_id updated_duration_minutes duration_minutes journey_gtfs_ride_id route_gtfs_ride_id gtfs_ride_id'
const location =
  'siri_snapshot_id siri_ride_stop_id recorded_at_time lon lat bearing velocity distance_from_journey_start distance_from_siri_ride_stop_meters'
const coordinates =
  'lon__greater_or_equal lon__lower_or_equal lat__greater_or_equal lat__lower_or_equal'
const recorded = 'recorded_at_time_from recorded_at_time_to'
const scheduled = 'scheduled_start_time_from scheduled_start_time_to'
const joinRoute = 'join siri_route on siri_route.id = siri_ride.siri_route_id'
const joinRide = 'join siri_ride on siri_ride.id = siri_ride_stop.siri_ride_id'
const joinLocationRide = hasRawLocationFiles
  ? 'join siri_ride on siri_ride.id = siri_vehicle_location.siri_ride_id'
  : `join siri_ride_stop on siri_ride_stop.id = siri_vehicle_location.siri_ride_stop_id ${joinRide}`
const joinGtfs = `left join gtfs_ride on gtfs_ride.id = siri_ride.gtfs_ride_id
  left join gtfs_route on gtfs_route.id = gtfs_ride.gtfs_route_id`

export const siri: Routes = {
  '/single_line_map/locations': mapLocations,
  '/siri_velocity_aggregation/siri_velocity_aggregation': velocity,
  ...endpoints('siri_route', 'id line_ref operator_ref', 'line_refs operator_refs'),
  ...endpoints('siri_stop', 'id code', 'codes'),
  ...endpoints(
    'siri_snapshot',
    'id snapshot_id etl_status etl_start_time etl_end_time error num_successful_parse_vehicle_locations num_failed_parse_vehicle_locations num_added_siri_rides num_added_siri_ride_stops num_added_siri_routes num_added_siri_stops last_heartbeat created_by',
    'snapshot_id_prefix',
  ),
  ...endpoints(
    'siri_ride',
    'id ' + siriRide,
    `siri_route_ids siri_route__line_refs siri_route__operator_refs journey_ref_prefix journey_refs vehicle_refs
    ${scheduled} ${relatedRoutes} ${relatedRides}`,
    {
      joins: `${joinRoute} ${joinGtfs}`,
      fields: {
        siri_route: 'line_ref operator_ref',
        gtfs_ride: rideFields,
        gtfs_route: routeFields,
      },
    },
  ),
  ...endpoints(
    'siri_ride_stop',
    'id siri_stop_id siri_ride_id order gtfs_stop_id nearest_siri_vehicle_location_id',
    `siri_stop_ids siri_ride_ids gtfs_date_from gtfs_date_to ${prefixed('gtfs_stop', coordinates)}
    ${prefixed('siri_ride', scheduled)} ${prefixed('siri_vehicle_location', coordinates + ' ' + recorded)}`,
    {
      joins: `${joinRide}
        join siri_stop on siri_stop.id = siri_ride_stop.siri_stop_id
        left join gtfs_stop on gtfs_stop.id = siri_ride_stop.gtfs_stop_id
        left join siri_vehicle_location on siri_vehicle_location.id = siri_ride_stop.nearest_siri_vehicle_location_id
        ${joinGtfs}
        left join gtfs_ride_stop on gtfs_ride_stop.gtfs_stop_id = gtfs_stop.id and gtfs_ride_stop.gtfs_ride_id = gtfs_ride.id`,
      fields: {
        siri_stop: 'code',
        siri_ride: siriRide,
        gtfs_stop: stopFields,
        siri_vehicle_location: location,
        gtfs_ride_stop: rideStopFields,
        gtfs_ride: rideFields,
        gtfs_route: routeFields,
      },
    },
  ),
  ...endpoints(
    'siri_vehicle_location',
    'id ' + location,
    `siri_vehicle_location_ids siri_snapshot_ids siri_ride_stop_ids ${recorded} ${coordinates}
    siri_routes__line_ref siri_ride__vehicle_ref siri_routes__operator_ref siri_rides__ids siri_routes__ids
    siri_rides__schedualed_start_time_from siri_rides__schedualed_start_time_to ${prefixed('siri_rides', scheduled)}`,
    {
      joins: `${joinLocationRide} ${joinRoute}
        ${hasSnapshots ? 'join siri_snapshot on siri_snapshot.id = siri_vehicle_location.siri_snapshot_id' : ''}`,
      extra: hasSnapshots
        ? 'siri_snapshot.snapshot_id as siri_snapshot__snapshot_id'
        : 'null as siri_snapshot__snapshot_id',
      fields: {
        siri_route: 'id line_ref operator_ref',
        siri_ride:
          'id journey_ref scheduled_start_time vehicle_ref first_vehicle_location_id last_vehicle_location_id duration_minutes gtfs_ride_id',
      },
    },
  ),
}

function mapLocations(params: URLSearchParams): Query {
  const rideIds = [
    ...new Set(
      required(params, 'siri_rides__ids')
        .split(',')
        .map((id) => id.trim()),
    ),
  ]
  if (rideIds.some((id) => !id) || rideIds.length > 1000) throw new RangeError('Invalid ride IDs')

  const from = required(params, 'recorded_at_time_from')
  const to = required(params, 'recorded_at_time_to')
  const start = Date.parse(from)
  const end = Date.parse(to)
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end)
    throw new RangeError('Invalid location time range')

  const bounds = coordinates.split(' ').map((key) => Number(required(params, key)))
  if (!bounds.every(Number.isFinite) || bounds[0] > bounds[1] || bounds[2] > bounds[3])
    throw new RangeError('Invalid geographic bounds')

  const rideId = hasRawVehicleLocations ? 'location.siri_ride_id' : 'siri_ride.id'
  const details = hasRawVehicleLocations
    ? `location.map_line_ref AS siri_route__line_ref,
      location.map_operator_ref AS siri_route__operator_ref,
      location.vehicle_ref AS siri_ride__vehicle_ref`
    : `siri_route.line_ref AS siri_route__line_ref,
      siri_route.operator_ref AS siri_route__operator_ref,
      siri_ride.vehicle_ref AS siri_ride__vehicle_ref,
      siri_ride.scheduled_start_time AS siri_ride__scheduled_start_time`
  const joins = hasRawVehicleLocations
    ? ''
    : `JOIN siri_ride_stop ON siri_ride_stop.id = location.siri_ride_stop_id ${joinRide} ${joinRoute}`
  return {
    sql: `SELECT location.id, ${rideId} AS siri_ride__id, location.recorded_at_time,
      location.lon, location.lat, location.velocity, location.bearing, ${details}
    FROM siri_vehicle_location location ${joins}
    WHERE ${rideId} IN (${rideIds.map(() => '?').join(',')})
      AND location.recorded_at_time BETWEEN ? AND ?
      AND location.lon BETWEEN ? AND ? AND location.lat BETWEEN ? AND ?
    QUALIFY row_number() OVER (PARTITION BY ${rideId}
      ORDER BY location.recorded_at_time ASC, location.id DESC) <= 10000
    ORDER BY location.recorded_at_time ASC, location.id DESC`,
    values: [...rideIds, from, to, ...bounds],
  }
}

function velocity(params: URLSearchParams): Query {
  const precision = Number(params.get('rounding_precision') ?? 2)
  if (!Number.isInteger(precision) || precision < 0 || precision > 10)
    throw new Error('Invalid rounding_precision')
  const bounds = ['lon_min', 'lon_max', 'lat_min', 'lat_max'].map((key, i) =>
    Number(params.get(key) ?? [34.25, 35.7, 29.5, 33.33][i]),
  )
  if (!bounds.every(Number.isFinite)) throw new Error('Invalid geographic bounds')
  const from = required(params, 'recorded_from')
  const scale = 2 ** precision
  return {
    sql: `WITH rounded AS (
      SELECT round(lon * ? + 0.5) / ? AS rounded_lon, round(lat * ? + 0.5) / ? AS rounded_lat,
        velocity, recorded_at_time
      FROM siri_vehicle_location
      WHERE velocity > 0 AND velocity < 200 AND lon BETWEEN ? AND ? AND lat BETWEEN ? AND ?
        AND recorded_at_time BETWEEN ?::TIMESTAMPTZ AND ?::TIMESTAMPTZ
    ), rolling AS (
      SELECT rounded_lon, rounded_lat, avg(velocity) OVER (
        PARTITION BY rounded_lon, rounded_lat ORDER BY recorded_at_time
        ROWS BETWEEN 2 PRECEDING AND 2 FOLLOWING
      ) AS rolling_average FROM rounded
    )
    SELECT rounded_lon, rounded_lat, count(*) AS total_sample_count,
      avg(rolling_average) AS average_rolling_avg, stddev_samp(rolling_average) AS stddev_rolling_avg
    FROM rolling GROUP BY rounded_lon, rounded_lat ORDER BY rounded_lon, rounded_lat`,
    values: [
      scale,
      scale,
      scale,
      scale,
      ...bounds,
      from,
      new Date(Date.parse(from) + HEATMAP_WINDOW_MS).toISOString(),
    ],
  }
}
