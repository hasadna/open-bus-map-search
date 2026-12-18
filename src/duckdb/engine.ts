import { AsyncDuckDB, type AsyncDuckDBConnection, VoidLogger } from '@duckdb/duckdb-wasm'
import workerUrl from '@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url'
import wasmUrl from '@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url'

let database: Promise<AsyncDuckDB> | undefined

async function instantiate() {
  const db = new AsyncDuckDB(new VoidLogger(), new Worker(workerUrl))
  await db.instantiate(wasmUrl)
  return db
}

function getDatabase() {
  database ??= instantiate().catch((error: unknown) => {
    database = undefined
    throw error
  })
  return database
}

export async function openConnection(): Promise<AsyncDuckDBConnection> {
  const conn = await (await getDatabase()).connect()
  const extensionRepository = new URL(
    `${import.meta.env.BASE_URL}duckdb-extensions`,
    window.location.href,
  ).href
  await conn.query(`SET custom_extension_repository = '${extensionRepository}'`)
  await conn.query('LOAD httpfs')
  return conn
}
