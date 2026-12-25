export const MAX_DISPLAYED_ROWS = 1000

export const VEHICLE_LOCATIONS_VIEW = 'siri_vehicle_locations'
const VEHICLE_LOCATIONS_FILES = 's3://databus-duckdb/transit_*.parquet'

export function setupStatements(extensionRepository: string, terminal = true) {
  return [
    `SET custom_extension_repository = '${extensionRepository}'`,
    'LOAD httpfs',
    "SET s3_region = 'us-east-1'",
    "SET s3_url_style = 'vhost'",
    ...(terminal
      ? [
          `CREATE VIEW ${VEHICLE_LOCATIONS_VIEW} AS SELECT * FROM read_parquet('${VEHICLE_LOCATIONS_FILES}')`,
        ]
      : []),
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
  for (const group of [[...columns, VEHICLE_LOCATIONS_VIEW], KEYWORDS, functions]) {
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
