import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { configuredBackends, controlDays, runSmoke } from './stride-smoke.js'

const dotenv = await readFile(new URL('../.env', import.meta.url), 'utf8')
const backends = configuredBackends(dotenv)
const now = new Date('2026-12-23T12:00:00Z')
const response = (data, status = 200) => new Response(JSON.stringify(data), { status })

function mockFetch(overrides = {}) {
  const requests = []
  const fetcher = async (url, options) => {
    requests.push({ url, options })
    assert.equal(options.method, 'GET')
    assert.equal(options.redirect, 'error')
    assert.ok(options.signal instanceof AbortSignal)
    assert.ok(backends.some(({ origin }) => origin === url.origin))
    if (overrides.fetch) {
      const result = overrides.fetch(url)
      if (result) return result
    }
    if (url.pathname === '/status')
      return response({
        newest_snapshot: '2026/12/23/09/57',
        newest_gtfs_date: '2026-12-23',
      })
    if (url.pathname === '/siri_rides/list') {
      const q = url.searchParams
      const recent = q.get('scheduled_start_time_from').startsWith('2026-12-22')
      return response([
        {
          id: 42,
          vehicle_ref: 'must-not-leak',
          siri_route__operator_ref: 3,
          siri_route__line_ref: 11650,
          scheduled_start_time: q.get('scheduled_start_time_from'),
          gtfs_ride_id: recent && url.origin === backends[1].origin ? null : 77,
          first_vehicle_location_id: 91,
          last_vehicle_location_id: 92,
        },
      ])
    }
    assert.equal(url.pathname, '/gtfs_ride_stops/list')
    assert.equal(url.searchParams.get('gtfs_ride_ids'), '77')
    return response([
      {
        gtfs_ride_id: 77,
        stop_sequence: 1,
        arrival_time: '2026-12-15T06:00:00Z',
        departure_time: '2026-12-15T06:00:00Z',
      },
    ])
  }
  return { fetcher, requests }
}

test('control dates are elapsed Israeli days across UTC midnight and a weekend', () => {
  assert.deepEqual(controlDays(now), ['2026-12-22', '2026-12-15'])
  assert.deepEqual(controlDays(new Date('2026-06-14T21:30:00Z')), ['2026-06-14', '2026-06-07'])
  assert.deepEqual(controlDays(new Date('2026-12-20T04:00:00Z')), ['2026-12-17', '2026-12-10'])
})

test('both configured origins are fixed and no arbitrary destination is allowed', async () => {
  const changed = dotenv.replace(backends[0].origin, 'https://attacker.invalid')
  const { fetcher, requests } = mockFetch()
  const result = await runSmoke({ dotenv: changed, now, fetcher })
  assert.equal(result.failed, true)
  assert.equal(requests.length, 0)
  assert.match(result.report, /backend configuration: FAIL/)
})

test('bounded requests report recent Lite unlinked rides without failing or revealing IDs', async () => {
  const { fetcher, requests } = mockFetch()
  const result = await runSmoke({ dotenv, now, fetcher })
  assert.equal(result.failed, false)
  assert.equal(requests.length, 7)
  assert.match(result.report, /Stride Lite recent.*1 sampled rides; 0 linked.*unknown/)
  assert.match(result.report, /Stride older stop plan: 1 stops/)
  assert.match(result.report, /Stride Lite older stop plan: 1 stops/)
  assert.match(result.report, /enrichment completion unknown/)
  assert.match(result.report, /Stride freshness: unknown/)
  assert.doesNotMatch(result.report, /must-not-leak/)
  for (const { url } of requests.filter(({ url }) => url.pathname === '/siri_rides/list')) {
    assert.equal(url.searchParams.get('limit'), '8')
    assert.equal(url.searchParams.get('get_count'), 'false')
    assert.equal(url.searchParams.get('siri_route__line_refs'), '11650')
    assert.equal(url.searchParams.get('siri_route__operator_refs'), '3')
  }
})

test('empty historical sample is unknown, not proof of no service or a failure', async () => {
  const { fetcher, requests } = mockFetch({
    fetch: (url) => (url.pathname === '/siri_rides/list' ? response([]) : undefined),
  })
  const result = await runSmoke({ dotenv, now, fetcher })
  assert.equal(result.failed, false)
  assert.equal(requests.length, 5)
  assert.match(result.report, /unknown \(no sampled rides\)/)
  assert.match(result.report, /unknown \(no linked ride to query\)/)
})

test('contract mismatch and network error fail the check while other probes continue', async () => {
  const { fetcher, requests } = mockFetch({
    fetch: (url) => {
      if (url.origin === backends[0].origin && url.pathname === '/siri_rides/list')
        return response({ private: 'never print this' })
      if (url.pathname === '/status') throw new Error('never print this')
    },
  })
  const result = await runSmoke({ dotenv, now, fetcher })
  assert.equal(result.failed, true)
  assert.match(result.report, /rides response must be an array/)
  assert.match(result.report, /network error or timeout/)
  assert.match(result.report, /Stride Lite older stop plan: 1 stops/)
  assert.equal(requests.length, 6)
  assert.doesNotMatch(result.report, /never print this/)
})

test('out-of-window timestamps, wrong route, and malformed link types are contract failures', async () => {
  for (const bad of [
    { scheduled_start_time: '2026-12-20T06:00:00Z' },
    { siri_route__line_ref: 99999 },
    { gtfs_ride_id: '77' },
  ]) {
    const { fetcher } = mockFetch({
      fetch: (url) =>
        url.pathname === '/siri_rides/list'
          ? response([
              {
                id: 42,
                siri_route__operator_ref: 3,
                siri_route__line_ref: 11650,
                scheduled_start_time: url.searchParams.get('scheduled_start_time_from'),
                gtfs_ride_id: 77,
                ...bad,
              },
            ])
          : undefined,
    })
    assert.equal((await runSmoke({ dotenv, now, fetcher })).failed, true)
  }
})

test('stale and future seen snapshot dates remain distinct from enrichment completion', async () => {
  for (const [watermark, expected] of [
    ['2026/12/20/08/00', /stale \(>24h\)/],
    ['2026/12/24/08/00', /unknown \(future watermark\)/],
    ['', /unknown \(no seen snapshot reported\)/],
  ]) {
    const { fetcher } = mockFetch({
      fetch: (url) =>
        url.pathname === '/status'
          ? response({ newest_snapshot: watermark, newest_gtfs_date: null })
          : undefined,
    })
    const result = await runSmoke({ dotenv, now, fetcher })
    assert.equal(result.failed, false)
    assert.match(result.report, expected)
  }
})

test('a stop plan for a different ride is a contract failure', async () => {
  const { fetcher } = mockFetch({
    fetch: (url) =>
      url.pathname === '/gtfs_ride_stops/list'
        ? response([{ gtfs_ride_id: 13, stop_sequence: 1 }])
        : undefined,
  })
  const result = await runSmoke({ dotenv, now, fetcher })
  assert.equal(result.failed, true)
  assert.match(result.report, /stop outside requested GTFS ride/)
})
