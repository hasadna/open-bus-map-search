import { connect } from 'src/pages/components/SqlTerminal/duckdb'
import { gtfs } from './gtfs'
import { operations } from './operations'
import { type Query, withSources } from './query'
import { siri } from './siri'

const routes: Record<string, (params: URLSearchParams) => Query> = {
  ...gtfs,
  ...siri,
  ...operations,
}
let connection: ReturnType<typeof connect> | undefined
let queue = Promise.resolve()

type Connection = Awaited<ReturnType<typeof connect>>

async function execute(
  query: Query,
  signal: AbortSignal | null | undefined,
  onConnection: (db: Connection) => void,
) {
  signal?.throwIfAborted()
  connection ??= connect(false)
    .then(async (db) => {
      await db.query('LOAD json')
      return db
    })
    .catch((error) => {
      connection = undefined
      throw error
    })
  const db = await connection
  signal?.throwIfAborted()
  onConnection(db)
  const statement = await db.prepare(query.sql)
  try {
    signal?.throwIfAborted()
    const result = await statement.send(...query.values)
    const rows: Record<string, unknown>[] = []
    for await (const batch of result) {
      for (const row of batch) {
        const payload: unknown = row.payload
        if (typeof payload !== 'string') throw new Error('Invalid DuckDB row payload')
        rows.push(
          JSON.parse(payload, (_, value: unknown) =>
            typeof value === 'string'
              ? value.replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}(?:\.\d+)?)\+00$/, '$1T$2Z')
              : value,
          ) as Record<string, unknown>,
        )
      }
    }
    signal?.throwIfAborted()
    return rows
  } finally {
    if (!signal?.aborted) await statement.close()
  }
}

async function executeQueued(query: Query, signal?: AbortSignal | null) {
  signal?.throwIfAborted()
  let activeConnection: Connection | undefined
  let cancel: (() => void) | undefined
  const aborted = new Promise<never>((_, reject) => {
    cancel = () => {
      if (activeConnection) {
        connection = undefined
        void activeConnection.bindings.terminate()
      }
      const reason: unknown = signal?.reason
      reject(reason instanceof Error ? reason : new DOMException('Query aborted', 'AbortError'))
    }
    signal?.addEventListener('abort', cancel, { once: true })
  })
  const pending = queue.then(() =>
    Promise.race([
      execute(query, signal, (db) => {
        activeConnection = db
      }),
      aborted,
    ]),
  )
  queue = pending.then(
    () => undefined,
    () => undefined,
  )
  try {
    return await Promise.race([pending, aborted])
  } finally {
    if (cancel) signal?.removeEventListener('abort', cancel)
  }
}

export async function duckdbFetch(url: string, init?: RequestInit): Promise<Response> {
  const { pathname, searchParams } = new URL(url, window.location.href)
  const signal = init?.signal
  signal?.throwIfAborted()
  if (pathname === '/') return Response.json({ ok: true })
  const route = routes[pathname]
  if (!route) return Response.json({ message: 'Unknown Stride route' }, { status: 404 })
  let query: Query
  try {
    query = route(searchParams)
  } catch (error) {
    return Response.json({ detail: String(error) }, { status: 422 })
  }
  try {
    query.sql = await withSources(query.sql, searchParams, signal, query.routePartitionRange)
    const rows = await executeQueued(query, signal)
    if (pathname.endsWith('/get')) {
      return rows.length
        ? Response.json(rows[0])
        : Response.json({ message: 'No result found' }, { status: 404 })
    }
    return Response.json(rows[0]?.count ?? rows)
  } catch (error) {
    signal?.throwIfAborted()
    return Response.json({ message: String(error) }, { status: 503 })
  }
}
