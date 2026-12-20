import { AsyncDuckDB, type AsyncDuckDBConnection, VoidLogger } from '@duckdb/duckdb-wasm'
import workerUrl from '@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url'
import wasmUrl from '@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url'
import {
  type CompletionCandidates,
  formatCell,
  MAX_DISPLAYED_ROWS,
  setupStatements,
  VEHICLE_LOCATIONS_VIEW,
} from './sql'

export interface QueryResult {
  columns: string[]
  rows: string[][]
  totalRows: number
}

let connection: Promise<AsyncDuckDBConnection> | undefined

export async function connect(terminal = true) {
  const worker = new Worker(workerUrl)
  try {
    const db = new AsyncDuckDB(new VoidLogger(), worker)
    await db.instantiate(wasmUrl)
    const conn = await db.connect()
    const extensionRepository = new URL(
      `${import.meta.env.BASE_URL}duckdb-extensions`,
      window.location.href,
    ).href
    for (const statement of setupStatements(extensionRepository, terminal)) {
      await conn.query(statement)
    }
    return conn
  } catch (error) {
    worker.terminate()
    throw error
  }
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
  const reader = await conn.send(sql, true)
  const result: QueryResult = { columns: [], rows: [], totalRows: 0 }
  for await (const batch of reader) {
    const fields = batch.schema.fields
    result.columns = fields.map((field) => field.name)
    result.totalRows += batch.numRows
    const count = Math.min(batch.numRows, MAX_DISPLAYED_ROWS - result.rows.length)
    for (let index = 0; index < count; index++) {
      const values = batch.get(index)!.toArray() as unknown[]
      result.rows.push(values.map((value, i) => formatCell(value, String(fields[i].type))))
    }
  }
  return result
}

export async function cancelQuery() {
  const conn = await connection
  await conn?.cancelSent()
}

async function column(sql: string) {
  const conn = await getConnection()
  const table = await conn.query(sql)
  return table.toArray().map((row: { name: string }) => row.name)
}

export async function getCompletionCandidates(): Promise<CompletionCandidates> {
  const columns = await column(
    `SELECT column_name AS name FROM (DESCRIBE ${VEHICLE_LOCATIONS_VIEW})`,
  )
  const functions = await column(
    "SELECT DISTINCT function_name AS name FROM duckdb_functions() WHERE regexp_matches(function_name, '^[a-z][a-z0-9_]*$')",
  )
  return { columns, functions }
}
