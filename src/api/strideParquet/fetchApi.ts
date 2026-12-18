import type { AsyncDuckDBConnection } from '@duckdb/duckdb-wasm'
import { openConnection } from 'src/duckdb/engine'
import { type Manifest, vehicleLocationsQuery } from './vehicleLocations'

const ENABLED_STORAGE_KEY = 'strideParquetEnabled'

export const strideParquetBaseUrl = (): string =>
  new URL(
    import.meta.env.VITE_STRIDE_PARQUET_BASE ?? `${import.meta.env.BASE_URL}stride-parquet`,
    window.location.href,
  ).href.replace(/\/+$/, '')

export const isStrideParquetEnabled = (): boolean => {
  try {
    return localStorage.getItem(ENABLED_STORAGE_KEY) === 'true'
  } catch {
    return false
  }
}

let connection: Promise<AsyncDuckDBConnection> | undefined
let manifest: Promise<Manifest> | undefined

const getConnection = () => (connection ??= openConnection())
const getManifest = () =>
  (manifest ??= fetch(`${strideParquetBaseUrl()}/manifest.json`).then(
    (response) => response.json() as Promise<Manifest>,
  ))

const toJson = (rows: unknown[]) =>
  JSON.stringify(rows, (_, value: unknown) => (typeof value === 'bigint' ? Number(value) : value))

async function answerFromParquet(url: URL): Promise<Response | null> {
  if (!url.pathname.endsWith('/siri_vehicle_locations/list')) return null
  const sql = vehicleLocationsQuery(url.searchParams, await getManifest(), strideParquetBaseUrl())
  if (!sql) return null
  const started = performance.now()
  const table = await (await getConnection()).query(sql)
  const rows = table.toArray().map((row: { toJSON: () => unknown }) => row.toJSON())
  console.debug(
    '[stride-parquet]',
    url.search,
    `${rows.length} rows`,
    `${Math.round(performance.now() - started)} ms`,
  )
  return new Response(toJson(rows), { headers: { 'Content-Type': 'application/json' } })
}

export const strideParquetFetch: typeof fetch = async (input, init) => {
  if (isStrideParquetEnabled()) {
    const url = new URL(input instanceof Request ? input.url : input.toString())
    try {
      const response = await answerFromParquet(url)
      if (response) return response
    } catch (error) {
      console.warn('[stride-parquet] falling back to the API', error)
    }
  }
  return fetch(input, init)
}
