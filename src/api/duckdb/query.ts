export interface Query {
  sql: string
  values: (string | number | boolean)[]
  routePartitionRange?: { from: number; to: number }
}

const tables = [
  'gtfs_route',
  'gtfs_ride',
  'gtfs_ride_stop',
  'gtfs_stop',
  'siri_snapshot',
  'siri_route',
  'siri_stop',
  'siri_ride_stop',
  'siri_ride',
  'siri_vehicle_location',
]

const configuredPaths: unknown = import.meta.env.VITE_DUCKDB_PATHS
const paths: Record<string, string> = JSON.parse(
  typeof configuredPaths === 'string' && configuredPaths ? configuredPaths : '{}',
)
export const hasSnapshots = !!paths.siri_snapshot
export const hasRawVehicleLocations = !paths.siri_vehicle_location
export const hasRawLocationFiles = !paths.siri_vehicle_location && !paths.siri_ride_stop
const configuredBucket: unknown = import.meta.env.VITE_DUCKDB_S3
const bucket =
  typeof configuredBucket === 'string' && configuredBucket.trim()
    ? configuredBucket.trim().replace(/\/*$/, '/')
    : 'https://databus-duckdb.s3.amazonaws.com/'
export const HEATMAP_WINDOW_MS = 86_400_000
const listings = new Map<string, { expires: number; files: string[] }>()
const pendingListings = new Map<string, Promise<string[]>>()

async function listFiles(table: string, signal?: AbortSignal | null) {
  signal?.throwIfAborted()
  const cached = listings.get(table)
  if (cached && cached.expires > Date.now()) return cached.files

  let listing = pendingListings.get(table)
  if (!listing) {
    listing = fetchListing(table).finally(() => pendingListings.delete(table))
    pendingListings.set(table, listing)
  }
  if (!signal) return listing

  let onAbort: (() => void) | undefined
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => {
      const reason: unknown = signal.reason
      reject(reason instanceof Error ? reason : new DOMException('Listing aborted', 'AbortError'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    return await Promise.race([listing, aborted])
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort)
  }
}

async function fetchListing(table: string) {
  const files: string[] = []
  const url = new URL(bucket)
  url.searchParams.set('list-type', '2')
  url.searchParams.set('prefix', table + '/')
  for (;;) {
    const response = await fetch(url)
    if (!response.ok) throw new Error(`Cannot list ${table} (${response.status})`)
    const xml = new DOMParser().parseFromString(await response.text(), 'application/xml')
    for (const key of xml.querySelectorAll('Key')) {
      const path = key.textContent ?? ''
      if (/^\w+\/\d{4}\/\d{2}\/\d{2}\.parquet$/.test(path)) files.push(path)
    }
    const token = xml.querySelector('NextContinuationToken')?.textContent
    if (!token) break
    url.searchParams.set('continuation-token', token)
  }
  if (!files.length) throw new Error(`Missing ${table} Parquet data. Configure VITE_DUCKDB_PATHS.`)
  listings.set(table, { files, expires: Date.now() + 300000 })
  return files
}

export function selectFiles(
  files: string[],
  params: URLSearchParams,
  routePartitionRange?: Query['routePartitionRange'],
) {
  const table = files[0]?.split('/')[0]
  const routeRange = table === 'gtfs_route' ? routePartitionRange : undefined
  let ids = table?.startsWith('gtfs_') ? params.get('id') : null
  if (table === 'gtfs_ride' || table === 'gtfs_ride_stop')
    ids ??= params.get('gtfs_ride_ids') ?? params.get('gtfs_route_id')
  if (table === 'gtfs_route') ids ??= params.get('gtfs_route_id')
  if (table === 'gtfs_stop') ids ??= params.get('gtfs_stop_id')
  const dates = ids?.split(',').map((id) => id.trim().match(/^(\d{4}-\d{2}-\d{2}):/)?.[1])
  if (!routeRange && dates?.length && dates.every(Boolean)) {
    const days = new Set(dates.map((date) => date!.replaceAll('-', '/') + '.parquet'))
    return files.filter((path) => days.has(path.slice(path.indexOf('/') + 1)))
  }
  const heatmapFrom = params.get('recorded_from')
  const recordedFrom = Date.parse(heatmapFrom ?? params.get('recorded_at_time_from') ?? '')
  const recordedTo =
    heatmapFrom === null
      ? Date.parse(params.get('recorded_at_time_to') ?? '')
      : recordedFrom + HEATMAP_WINDOW_MS
  if (
    files[0]?.startsWith('siri_vehicle_location/') &&
    Number.isFinite(recordedFrom) &&
    Number.isFinite(recordedTo)
  ) {
    const firstDay = new Date(recordedFrom).toISOString().slice(0, 10).replaceAll('-', '/')
    const lastDay = new Date(recordedTo).toISOString().slice(0, 10).replaceAll('-', '/')
    return files.filter((path) => {
      const day = path.slice('siri_vehicle_location/'.length, -'.parquet'.length)
      return day >= firstDay && day <= lastDay
    })
  }
  const bounds = [...params].filter(
    ([key, value]) =>
      /(?:date|time|recorded)_(from|to)$/.test(key) && /^\d{4}-\d{2}-\d{2}/.test(value),
  )
  const from = bounds.find(([key]) => key.endsWith('_from'))?.[1]
  const to = bounds.find(([key]) => key.endsWith('_to'))?.[1]
  const margin = files[0]?.startsWith('gtfs_') && params.has('date_from') ? 0 : 86400000
  const start = routeRange?.from ?? (from ? Date.parse(from.slice(0, 10)) - margin : -Infinity)
  const end =
    routeRange?.to ??
    (to
      ? Date.parse(to.slice(0, 10)) + margin
      : params.has('recorded_from')
        ? start + 3 * 86400000
        : Infinity)
  return files.filter((path) => {
    const day = Date.parse(path.split('/').slice(1).join('-').replace('.parquet', ''))
    return day >= start && day <= end
  })
}

const compositeRideId = /^(\d+);(\d+);(\d{4}-\d{2}-\d{2})-(\d+)$/
const rawRideColumns = ['line_ref', 'operator_ref', 'data_frame_ref', 'dated_vehicle_journey_ref']

function source(table: string, files: string[], params: URLSearchParams) {
  const urls = files.map((file) => "'" + file.replaceAll("'", "''") + "'")
  const parquet = `read_parquet([${urls.join(',')}])`
  const rides = params
    .get('siri_rides__ids')
    ?.split(',')
    .map((id) => id.trim().match(compositeRideId))
  // Mixed IDs must retain the outer filter without excluding any matching raw rows.
  const rawRides = rides?.every((ride) => ride !== null) ? rides : undefined
  const rideIds = rawRides?.map(([id]) => `'${id}'`).join(',')
  if (table === 'siri_ride_stop' && rideIds)
    return `SELECT * FROM ${parquet} WHERE siri_ride_id IN (${rideIds})`
  if (table === 'siri_ride')
    return `SELECT *, NULL::TIMESTAMP AS updated_first_last_vehicle_locations,
    NULL::TIMESTAMP AS updated_duration_minutes FROM ${parquet}${rideIds ? ` WHERE id IN (${rideIds})` : ''}`
  if (table === 'siri_vehicle_location')
    return `SELECT
    line_ref || ';' || operator_ref || ';' || data_frame_ref || '-' || dated_vehicle_journey_ref AS siri_ride_id,
    strftime(recorded_at_time::TIMESTAMP, '%Y-%m-%d;%H:%M:%S') || ';' || siri_ride_id || ';' || vehicle_ref AS id,
    siri_ride_id || ';' || stop_point_ref || ';' || stop_order AS siri_ride_stop_id,
    siri_snapshot_id, recorded_at_time, vehicle_ref::VARCHAR AS vehicle_ref, try_cast(line_ref AS BIGINT) AS map_line_ref,
    try_cast(operator_ref AS BIGINT) AS map_operator_ref, try_cast(vehicle_location_longitude AS DOUBLE) AS lon,
    try_cast(vehicle_location_latitude AS DOUBLE) AS lat, try_cast(bearing AS INTEGER) AS bearing,
    try_cast(velocity AS INTEGER) AS velocity, NULL::INTEGER AS distance_from_journey_start,
    try_cast(distance_from_stop AS INTEGER) AS distance_from_siri_ride_stop_meters FROM ${parquet}
    ${
      rawRides
        ? 'WHERE ' +
          rawRideColumns
            .map((column, index) => {
              // Independent scan filters let Parquet prune row groups by each raw column.
              // The outer query still matches the full ID, excluding cross-product tuples.
              const values = [...new Set(rawRides.map((ride) => `'${ride[index + 1]}'`))]
              return values.length === 1
                ? `${column} = ${values[0]}`
                : `${column} IN (${values.join(',')})`
            })
            .join(' AND ')
        : ''
    }`
  if (table === 'siri_route')
    return `SELECT DISTINCT id, try_cast(line_ref AS BIGINT) AS line_ref,
    try_cast(operator_ref AS BIGINT) AS operator_ref FROM ${parquet}`
  if (table === 'siri_stop')
    return `SELECT DISTINCT id, try_cast(code AS BIGINT) AS code FROM ${parquet}`
  return `SELECT * FROM ${parquet}`
}

export async function withSources(
  sql: string,
  params: URLSearchParams,
  signal?: AbortSignal | null,
  routePartitionRange?: Query['routePartitionRange'],
) {
  const used = tables.filter((table) => new RegExp(`\\b${table}\\b`, 'i').test(sql))
  const sources = await Promise.all(
    used.map(async (table) => {
      if (paths[table])
        return `${table} AS (SELECT * FROM read_parquet('${paths[table].replaceAll("'", "''")}'))`
      const files = await listFiles(table, signal)
      const selected = selectFiles(files, params, routePartitionRange)
      const urls = (selected.length ? selected : files.slice(0, 1)).map((file) => bucket + file)
      return `${table} AS (${source(table, urls, params)}${selected.length ? '' : ' LIMIT 0'})`
    }),
  )
  return `WITH ${sources.join(',')} SELECT to_json(result)::VARCHAR AS payload FROM (${sql}) result`
}
