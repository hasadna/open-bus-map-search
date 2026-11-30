import { AsyncDuckDB, type AsyncDuckDBConnection, VoidLogger } from '@duckdb/duckdb-wasm'
import workerUrl from '@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url'
import wasmUrl from '@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url'
import { formatCell, MAX_DISPLAYED_ROWS, setupStatements } from './sql'

export interface QueryResult {
  columns: string[]
  rows: string[][]
  totalRows: number
}

let connection: Promise<AsyncDuckDBConnection> | undefined

async function connect() {
  const db = new AsyncDuckDB(new VoidLogger(), new Worker(workerUrl))
  await db.instantiate(wasmUrl)
  const conn = await db.connect()
  const extensionRepository = new URL(
    `${import.meta.env.BASE_URL}duckdb-extensions`,
    window.location.href,
  ).href
  for (const statement of setupStatements(extensionRepository)) {
    await conn.query(statement)
  }
  return conn
}

export function getConnection() {
  connection ??= connect().catch((error: unknown) => {
    connection = undefined
    throw error
  })
  return connection
}

export async function runQuery(sql: string): Promise<QueryResult> {
  const conn = await getConnection()
  const reader = await conn.send(sql)
  const result: QueryResult = { columns: [], rows: [], totalRows: 0 }
  for await (const batch of reader) {
    const fields = batch.schema.fields
    result.columns = fields.map((field) => field.name)
    for (const row of batch) {
      result.totalRows++
      if (result.rows.length < MAX_DISPLAYED_ROWS) {
        const values = row.toArray() as unknown[]
        result.rows.push(values.map((value, i) => formatCell(value, String(fields[i].type))))
      }
    }
  }
  return result
}

export async function cancelQuery() {
  const conn = await connection
  await conn?.cancelSent()
}
