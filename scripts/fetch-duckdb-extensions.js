import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const EXTENSIONS = ['httpfs', 'parquet', 'json']
const PLATFORM = 'wasm_eh'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dist = join(root, 'node_modules/@duckdb/duckdb-wasm/dist')
const target = join(root, 'public/duckdb-extensions')

async function duckdbVersion() {
  const duckdb = createRequire(import.meta.url)(join(dist, 'duckdb-node-blocking.cjs'))
  const bundles = {
    mvp: { mainModule: join(dist, 'duckdb-mvp.wasm'), mainWorker: '' },
    eh: { mainModule: join(dist, 'duckdb-eh.wasm'), mainWorker: '' },
  }
  const db = await duckdb.createDuckDB(bundles, new duckdb.VoidLogger(), duckdb.NODE_RUNTIME)
  await db.instantiate()
  return db.getVersion()
}

const version = await duckdbVersion()
for (const name of EXTENSIONS) {
  const path = `${version}/${PLATFORM}/${name}.duckdb_extension.wasm`
  const file = join(target, path)
  if (existsSync(file)) continue
  try {
    const response = await fetch(`https://extensions.duckdb.org/${path}`)
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, Buffer.from(await response.arrayBuffer()))
    console.log(`fetched duckdb extension ${path}`)
  } catch (error) {
    console.warn(
      `could not fetch duckdb extension ${path}; the SQL terminal will not read S3:`,
      error,
    )
  }
}
