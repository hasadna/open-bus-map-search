import { expect, it, vi } from 'vitest'
import { connect } from 'src/pages/components/SqlTerminal/duckdb'
import { duckdbFetch } from './client'

vi.mock('src/pages/components/SqlTerminal/duckdb', () => ({ connect: vi.fn() }))
vi.mock('./query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./query')>()),
  withSources: (sql: string) => Promise.resolve(sql),
}))

it('cancels queued and active requests and runs the next query on a fresh worker', async () => {
  const active = new AbortController()
  const queued = new AbortController()
  const terminate = vi.fn().mockResolvedValue(undefined)
  const prepared = vi.fn().mockImplementation(() => new Promise(() => {}))
  const replacement = vi.fn().mockResolvedValue({
    send: () => Promise.resolve([[{ payload: '{"id":"new"}' }]]),
    close: () => Promise.resolve(),
  })
  vi.mocked(connect)
    .mockResolvedValueOnce({
      query: vi.fn(),
      prepare: prepared,
      bindings: { terminate },
    } as unknown as Awaited<ReturnType<typeof connect>>)
    .mockResolvedValueOnce({ query: vi.fn(), prepare: replacement } as unknown as Awaited<
      ReturnType<typeof connect>
    >)

  const activeRequest = duckdbFetch('/gtfs_stops/get?id=active', { signal: active.signal })
  const activeResult = expect(activeRequest).rejects.toMatchObject({ name: 'AbortError' })
  await vi.waitFor(() => expect(prepared).toHaveBeenCalledOnce())

  const queuedRequest = duckdbFetch('/gtfs_stops/get?id=queued', { signal: queued.signal })
  const queuedResult = expect(queuedRequest).rejects.toMatchObject({ name: 'AbortError' })
  await Promise.resolve()
  queued.abort()
  await queuedResult
  expect(terminate).not.toHaveBeenCalled()

  const nextRequest = duckdbFetch('/gtfs_stops/get?id=new')
  active.abort()
  await activeResult
  expect(terminate).toHaveBeenCalledOnce()
  expect(await (await nextRequest).json()).toEqual({ id: 'new' })
  expect(prepared).toHaveBeenCalledOnce()
  expect(replacement).toHaveBeenCalledOnce()
})
