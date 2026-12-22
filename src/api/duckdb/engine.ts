import { AsyncDuckDB, VoidLogger } from '@duckdb/duckdb-wasm'
import workerUrl from '@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url'
import wasmUrl from '@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url'

let database: Promise<AsyncDuckDB> | undefined

async function instantiate() {
  const db = new AsyncDuckDB(new VoidLogger(), new Worker(workerUrl))
  await db.instantiate(wasmUrl)
  return db
}

/** The one DuckDB-wasm instance in the page, shared by the SQL console and the data layer.
 *  Each of them opens its own connection on it. */
export function getDatabase() {
  database ??= instantiate().catch((error: unknown) => {
    database = undefined
    throw error
  })
  return database
}

/** Where the app serves the DuckDB extensions it ships (see scripts/fetch-duckdb-extensions.js). */
export function extensionRepositoryUrl() {
  return new URL(`${import.meta.env.BASE_URL}duckdb-extensions`, window.location.href).href
}
