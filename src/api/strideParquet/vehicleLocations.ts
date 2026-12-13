import { addDays, type CivilDate, toCivilDate } from 'src/model/time/civilDate'

type Layout = 'by_ride' | 'by_vehicle' | 'by_line' | 'by_time'

export interface Manifest {
  siri_vehicle_locations: Partial<Record<Layout, Record<string, string>>> & {
    by_time: Record<string, string>
  }
}

function bestLayout(params: URLSearchParams): Layout {
  if (params.has('siri_rides__ids')) return 'by_ride'
  if (params.has('siri_ride__vehicle_ref')) return 'by_vehicle'
  if (params.has('siri_routes__line_ref')) return 'by_line'
  return 'by_time'
}

const TIMESTAMP_COLUMNS = ['recorded_at_time', 'siri_ride__scheduled_start_time']

const ORDERS: Record<string, string> = {
  'recorded_at_time asc': 'recorded_at_time ASC',
  'recorded_at_time desc': 'recorded_at_time DESC',
  'distance_from_siri_ride_stop_meters desc': 'distance_from_siri_ride_stop_meters DESC',
  'id asc': 'id ASC',
}

const SUPPORTED = new Set([
  'limit',
  'offset',
  'get_count',
  'order_by',
  'recorded_at_time_from',
  'recorded_at_time_to',
  'siri_rides__schedualed_start_time_from',
  'siri_rides__schedualed_start_time_to',
  'siri_rides__scheduled_start_time_from',
  'siri_rides__scheduled_start_time_to',
  'siri_routes__line_ref',
  'siri_routes__operator_ref',
  'siri_ride__vehicle_ref',
  'siri_rides__ids',
  'lat__greater_or_equal',
  'lat__lower_or_equal',
  'lon__greater_or_equal',
  'lon__lower_or_equal',
])

const isNumber = (value: string) => value !== '' && Number.isFinite(Number(value))
const isIdList = (value: string) => /^\d+(,\d+)*$/.test(value)
const quote = (value: string) => `'${value.replaceAll("'", "''")}'`
const utcTimestamp = (value: string) =>
  `TIMESTAMP '${new Date(value).toISOString().slice(0, 19).replace('T', ' ')}'`

function israelDays(from: string, to: string): CivilDate[] {
  const last = toCivilDate(new Date(to))
  const days: CivilDate[] = []
  for (let day = toCivilDate(new Date(from)); day && last && day <= last; day = addDays(day, 1)) {
    days.push(day)
  }
  return days
}

function timeWindow(params: URLSearchParams): [string, string] | null {
  const from = params.get('recorded_at_time_from')
  const to = params.get('recorded_at_time_to')
  if (from && to) return [from, to]
  const scheduledFrom =
    params.get('siri_rides__scheduled_start_time_from') ??
    params.get('siri_rides__schedualed_start_time_from')
  const scheduledTo =
    params.get('siri_rides__scheduled_start_time_to') ??
    params.get('siri_rides__schedualed_start_time_to')
  if (scheduledFrom && scheduledTo) {
    const dayAfter = new Date(new Date(scheduledTo).getTime() + 24 * 3600 * 1000).toISOString()
    return [scheduledFrom, dayAfter]
  }
  return null
}

export function vehicleLocationsQuery(
  params: URLSearchParams,
  manifest: Manifest,
  baseUrl: string,
): string | null {
  if ([...params.keys()].some((key) => !SUPPORTED.has(key))) return null
  const window = timeWindow(params)
  if (!window || [window[0], window[1]].some((value) => Number.isNaN(Date.parse(value))))
    return null

  const layouts = manifest.siri_vehicle_locations
  const layout = bestLayout(params)
  const files = israelDays(...window)
    .map((day) => layouts[layout]?.[day] ?? layouts.by_time[day])
    .filter(Boolean)
    .map((path) => quote(`${baseUrl}/${path}`))
  if (!files.length) return null

  const where: string[] = []
  const numeric = (param: string, column: string) => {
    const value = params.get(param)
    if (value === null) return true
    if (!isNumber(value)) return false
    where.push(`${column} = ${Number(value)}`)
    return true
  }
  const range = (low: string, high: string, column: string) => {
    const from = params.get(low)
    const to = params.get(high)
    if (from === null && to === null) return true
    if ((from !== null && !isNumber(from)) || (to !== null && !isNumber(to))) return false
    if (from !== null && to !== null)
      where.push(`${column} BETWEEN ${Number(from)} AND ${Number(to)}`)
    else if (from !== null) where.push(`${column} >= ${Number(from)}`)
    else where.push(`${column} <= ${Number(to)}`)
    return true
  }
  const timeRange = (low: string[], high: string[], column: string) => {
    const from = low.map((name) => params.get(name)).find((value) => value !== null)
    const to = high.map((name) => params.get(name)).find((value) => value !== null)
    if (from) where.push(`${column} >= ${utcTimestamp(from)}`)
    if (to) where.push(`${column} <= ${utcTimestamp(to)}`)
  }

  const valid =
    numeric('siri_routes__line_ref', 'siri_route__line_ref') &&
    numeric('siri_routes__operator_ref', 'siri_route__operator_ref') &&
    range('lat__greater_or_equal', 'lat__lower_or_equal', 'lat') &&
    range('lon__greater_or_equal', 'lon__lower_or_equal', 'lon')
  if (!valid) return null

  timeRange(['recorded_at_time_from'], ['recorded_at_time_to'], 'recorded_at_time')
  timeRange(
    ['siri_rides__scheduled_start_time_from', 'siri_rides__schedualed_start_time_from'],
    ['siri_rides__scheduled_start_time_to', 'siri_rides__schedualed_start_time_to'],
    'siri_ride__scheduled_start_time',
  )

  const rideIds = params.get('siri_rides__ids')
  if (rideIds !== null) {
    if (!isIdList(rideIds)) return null
    where.push(`siri_ride__id IN (${rideIds.split(',').join(', ')})`)
  }
  const vehicleRef = params.get('siri_ride__vehicle_ref')
  if (vehicleRef !== null) where.push(`siri_ride__vehicle_ref = ${quote(vehicleRef)}`)

  const orderBy = params.get('order_by')
  if (orderBy !== null && !(orderBy in ORDERS)) return null
  const limit = params.get('limit')
  const offset = params.get('offset')
  if ([limit, offset].some((value) => value !== null && !/^\d+$/.test(value))) return null

  const formatted = TIMESTAMP_COLUMNS.map(
    (column) => `strftime(${column}, '%Y-%m-%dT%H:%M:%S+00:00') AS ${column}`,
  ).join(', ')
  return [
    `SELECT * REPLACE (${formatted}) FROM read_parquet([${files.join(', ')}])`,
    where.length ? `WHERE ${where.join(' AND ')}` : '',
    orderBy ? `ORDER BY ${ORDERS[orderBy]}` : '',
    limit ? `LIMIT ${limit}` : '',
    offset ? `OFFSET ${offset}` : '',
  ]
    .filter(Boolean)
    .join(' ')
}
