import type { AsyncDuckDBConnection } from '@duckdb/duckdb-wasm'
import { extensionRepositoryUrl, getDatabase } from 'src/api/duckdb/engine'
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

async function connect() {
  const conn = await (await getDatabase()).connect()
  for (const statement of setupStatements(extensionRepositoryUrl())) {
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

async function column(sql: string) {
  const conn = await getConnection()
  const table = await conn.query(sql)
  return table.toArray().map((row: { name: string }) => row.name)
}

export async function getCompletionCandidates(): Promise<CompletionCandidates> {
  const [columns, functions] = await Promise.all([
    column(`SELECT column_name AS name FROM (DESCRIBE ${VEHICLE_LOCATIONS_VIEW})`),
    column(
      "SELECT DISTINCT function_name AS name FROM duckdb_functions() WHERE regexp_matches(function_name, '^[a-z][a-z0-9_]*$')",
    ),
  ])
  return { columns, functions }
}
