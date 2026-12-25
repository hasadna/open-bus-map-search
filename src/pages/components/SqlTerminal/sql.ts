export const MAX_DISPLAYED_ROWS = 1000

const BUCKET = 's3://databus-duckdb'
const EVERY_DAY = '*/*/*.parquet'

export const VIEWS = [
  'gtfs_agency',
  'gtfs_calendar',
  'gtfs_ride',
  'gtfs_ride_stop',
  'gtfs_route',
  'gtfs_routes',
  'gtfs_stop',
  'gtfs_stop_mot_id',
  'gtfs_stop_times',
  'gtfs_stops',
  'gtfs_trips',
  'siri_ride',
  'siri_ride_durations',
  'siri_ride_gtfs_ride',
  'siri_ride_stop',
  'siri_ride_stop_gtfs_stop',
  'siri_route',
  'siri_stop',
  'siri_vehicle_location',
  'siri_vehicle_location_distance_from_gtfs_stop',
]
export const VEHICLE_LOCATIONS_VIEW = 'siri_vehicle_location'

export function setupStatements(extensionRepository: string) {
  return [
    `SET custom_extension_repository = '${extensionRepository}'`,
    'LOAD httpfs',
    "SET s3_region = 'us-east-1'",
    "SET s3_url_style = 'vhost'",
    ...VIEWS.map(
      (view) =>
        `CREATE VIEW ${view} AS SELECT * FROM read_parquet('${BUCKET}/${view}/${EVERY_DAY}')`,
    ),
  ]
}

export function formatCell(value: unknown, typeName: string): string {
  if (value === null || value === undefined) return 'NULL'
  if (typeof value === 'number' && typeName.startsWith('Timestamp')) {
    return new Date(value).toISOString()
  }
  if (typeof value === 'number' && typeName.startsWith('Date')) {
    return new Date(value).toISOString().slice(0, 10)
  }
  if (typeof value === 'object') {
    return JSON.stringify(value, (_, inner: unknown) =>
      typeof inner === 'bigint' ? inner.toString() : inner,
    )
  }
  return String(value)
}

const KEYWORDS = [
  'ALL',
  'AND',
  'AS',
  'ASC',
  'BETWEEN',
  'BY',
  'CASE',
  'CAST',
  'DESC',
  'DESCRIBE',
  'DISTINCT',
  'ELSE',
  'END',
  'FROM',
  'GROUP',
  'HAVING',
  'ILIKE',
  'IN',
  'INNER',
  'INTERVAL',
  'IS',
  'JOIN',
  'LEFT',
  'LIKE',
  'LIMIT',
  'NOT',
  'NULL',
  'OFFSET',
  'ON',
  'OR',
  'ORDER',
  'OVER',
  'PARTITION',
  'QUALIFY',
  'SELECT',
  'SHOW',
  'SUMMARIZE',
  'TABLES',
  'THEN',
  'UNION',
  'WHEN',
  'WHERE',
  'WITH',
]
const MAX_SUGGESTIONS = 10

export interface CompletionCandidates {
  columns: string[]
  functions: string[]
}

export function wordAt(text: string, caret: number) {
  let start = caret
  while (start > 0 && /\w/.test(text[start - 1])) start--
  return { start, prefix: text.slice(start, caret) }
}

export function suggest(prefix: string, { columns, functions }: CompletionCandidates) {
  if (!prefix) return []
  const lower = prefix.toLowerCase()
  const seen = new Set<string>()
  const matches: string[] = []
  for (const group of [[...columns, ...VIEWS], KEYWORDS, functions]) {
    for (const word of group.toSorted((a, b) => a.localeCompare(b))) {
      const key = word.toLowerCase()
      if (key.startsWith(lower) && !seen.has(key)) {
        seen.add(key)
        matches.push(word)
      }
    }
  }
  if (matches.length === 1 && matches[0].toLowerCase() === lower) return []
  return matches.slice(0, MAX_SUGGESTIONS)
}
