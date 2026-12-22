import type { AsyncDuckDBConnection } from '@duckdb/duckdb-wasm'
import { BUCKET_DAY_FILES, connectionSetupStatements, type DayFiles, missingFiles } from './bucket'
import { extensionRepositoryUrl, getDatabase } from './engine'
import { type JsonRow, toJsonValue } from './rows'
import { sqlString } from './sql'

let connection: Promise<AsyncDuckDBConnection> | undefined

async function connect() {
  const conn = await (await getDatabase()).connect()
  for (const statement of connectionSetupStatements(extensionRepositoryUrl())) {
    await conn.query(statement)
  }
  return conn
}

function dataConnection() {
  connection ??= connect().catch((error: unknown) => {
    connection = undefined
    throw error
  })
  return connection
}

export async function queryRows(sql: string): Promise<JsonRow[]> {
  const table = await (await dataConnection()).query(sql)
  const types = new Map(table.schema.fields.map((field) => [field.name, String(field.type)]))
  return table.toArray().map((row: { toJSON: () => JsonRow }) => {
    const values = row.toJSON()
    return Object.fromEntries(
      Object.entries(values).map(([name, value]) => [name, toJsonValue(value, types.get(name)!)]),
    )
  })
}

/** New days are published daily, so a page open for long lists the bucket again. */
const CATALOG_MAX_AGE_MS = 60 * 60 * 1000

let catalog: { listedAt: number; files: Promise<Set<string>> } | undefined

function bucketFiles() {
  if (!catalog || Date.now() - catalog.listedAt > CATALOG_MAX_AGE_MS) {
    const files = queryRows(`SELECT file FROM glob(${sqlString(BUCKET_DAY_FILES)})`).then(
      (rows) => new Set(rows.map((row) => String(row.file))),
    )
    catalog = { listedAt: Date.now(), files }
    void files.catch(() => {
      catalog = undefined
    })
  }
  return catalog.files
}

export async function missingDayFiles(needed: DayFiles[]) {
  return missingFiles(await bucketFiles(), needed)
}
