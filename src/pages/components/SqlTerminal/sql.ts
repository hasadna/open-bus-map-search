export const MAX_DISPLAYED_ROWS = 1000

export const VEHICLE_LOCATIONS_VIEW = 'siri_vehicle_locations'
const VEHICLE_LOCATIONS_FILES = 's3://databus-duckdb/transit_*.parquet'

export function setupStatements(extensionRepository: string) {
  return [
    `SET custom_extension_repository = '${extensionRepository}'`,
    'LOAD httpfs',
    "SET s3_region = 'us-east-1'",
    "SET s3_url_style = 'vhost'",
    `CREATE VIEW ${VEHICLE_LOCATIONS_VIEW} AS SELECT * FROM read_parquet('${VEHICLE_LOCATIONS_FILES}')`,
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
