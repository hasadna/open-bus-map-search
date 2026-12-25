import { afterEach, expect, it, vi } from 'vitest'
import { withSources } from './query'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it('lists and reads Parquet files from the configured S3 bucket', async () => {
  vi.stubEnv('VITE_DUCKDB_S3', 'https://example.com')
  vi.resetModules()
  const { withSources: withConfiguredSources } = await import('./query')
  const fetchListing = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response('<ListBucketResult><Key>gtfs_stop/2026/12/14.parquet</Key></ListBucketResult>'),
  )

  const query = await withConfiguredSources('SELECT * FROM gtfs_stop', new URLSearchParams())

  expect(fetchListing).toHaveBeenCalledWith(
    new URL('https://example.com/?list-type=2&prefix=gtfs_stop%2F'),
  )
  expect(query).toContain('https://example.com/gtfs_stop/2026/12/14.parquet')
})

it('shares a cold listing and lets one caller cancel while others wait', async () => {
  let resolveListing!: (response: Response) => void
  const fetchListing = vi.spyOn(globalThis, 'fetch').mockReturnValue(
    new Promise((resolve) => {
      resolveListing = resolve
    }),
  )
  const controller = new AbortController()
  const sql = 'SELECT * FROM gtfs_stop'
  const params = new URLSearchParams()
  const cancelled = withSources(sql, params, controller.signal)
  const waiting = Array.from({ length: 5 }, () => withSources(sql, params))
  const allWaiting = Promise.all(waiting)

  controller.abort()
  await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
  resolveListing(
    new Response('<ListBucketResult><Key>gtfs_stop/2026/12/14.parquet</Key></ListBucketResult>'),
  )

  for (const query of await allWaiting) {
    expect(query).toContain('gtfs_stop/2026/12/14.parquet')
  }
  await expect(withSources(sql, params)).resolves.toContain('gtfs_stop/2026/12/14.parquet')
  expect(fetchListing).toHaveBeenCalledTimes(1)
})

it('retries an S3 listing after a shared failure', async () => {
  const fetchListing = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(
      new Response('<ListBucketResult><Key>gtfs_route/2026/12/14.parquet</Key></ListBucketResult>'),
    )
  const sql = 'SELECT * FROM gtfs_route'
  const params = new URLSearchParams()
  const failures = await Promise.allSettled([withSources(sql, params), withSources(sql, params)])
  expect(failures).toEqual(
    Array.from({ length: 2 }, () => ({
      status: 'rejected',
      reason: new Error('Cannot list gtfs_route (503)'),
    })),
  )
  await expect(withSources(sql, params)).resolves.toContain('gtfs_route/2026/12/14.parquet')
  expect(fetchListing).toHaveBeenCalledTimes(2)
})
