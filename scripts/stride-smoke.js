// A bounded, read-only check of the actual wire contract, independent of frontend CI.
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const BACKENDS = [
  { name: 'Stride', key: 'VITE_STRIDE_API', origin: 'https://open-bus-stride-api.hasadna.org.il' },
  {
    name: 'Stride Lite',
    key: 'VITE_STRIDE_LITE_API',
    origin: 'https://d2uqtzxw09mygh.cloudfront.net',
  },
]
const MINUTE_MS = 60_000
const DAY_MS = 24 * 60 * MINUTE_MS
const RIDE_LIMIT = 8
const STOP_LIMIT = 150
const TIMEOUT_MS = 25_000
const OPERATOR = 3
// Public control route: Egged line 15 in Rehovot (circular direction 3).
const LINE_REF = 11650
const positiveId = (value) => Number.isSafeInteger(value) && value > 0
const nullableId = (value) => value == null || positiveId(value)
const instant = (value) =>
  typeof value === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? Date.parse(value) : NaN

class ContractError extends Error {}

function requireContract(condition, field) {
  if (!condition) throw new ContractError(field)
}

const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function civilDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const ms = Date.parse(value + 'T00:00:00Z')
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value ? ms : null
}

// Choose the most recent completely elapsed Sunday–Thursday in Israel and its week-prior
// counterpart. Both probes use a fixed 06:00–08:00 UTC window, comfortably within that local day
// in both winter and summer; this is not an entire-day query or an inferred local midnight.
export function controlDays(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jerusalem',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const get = (type) => parts.find((part) => part.type === type).value
  let day = civilDay(`${get('year')}-${get('month')}-${get('day')}`) - DAY_MS
  while ([5, 6].includes(new Date(day).getUTCDay())) day -= DAY_MS
  const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10)
  return [isoDay(day), isoDay(day - 7 * DAY_MS)]
}

// Read only these two literal settings. Never source .env or use its values as arbitrary URLs.
// An intentional backend host change must update this allowlist too.
export function configuredBackends(dotenv) {
  return BACKENDS.map(({ name, key, origin }) => {
    const matching = dotenv.split(/\r?\n/).filter((line) => line.startsWith(key + '='))
    requireContract(matching.length === 1 && matching[0].slice(key.length + 1) === origin, key)
    return { name, origin }
  })
}

async function json(fetcher, origin, path, params = {}) {
  const url = new URL(path, origin)
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value))
  let response
  try {
    response = await fetcher(url, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch {
    throw new ContractError('network error or timeout')
  }
  requireContract(response.ok, `HTTP ${response.status}`)
  try {
    return await response.json()
  } catch {
    throw new ContractError('invalid JSON or body timeout')
  }
}

function rideSummary(payload, from, to) {
  requireContract(Array.isArray(payload), 'rides response must be an array')
  requireContract(payload.length <= RIDE_LIMIT, 'ride limit exceeded')
  for (const row of payload) {
    requireContract(record(row) && positiveId(row.id), 'ride id')
    requireContract(
      row.siri_route__operator_ref === OPERATOR && row.siri_route__line_ref === LINE_REF,
      'ride outside requested operator/line',
    )
    const start = instant(row.scheduled_start_time)
    requireContract(
      start >= Date.parse(from) && start <= Date.parse(to),
      'ride outside time window',
    )
    requireContract(nullableId(row.gtfs_ride_id), 'GTFS link type')
    requireContract(
      nullableId(row.first_vehicle_location_id) && nullableId(row.last_vehicle_location_id),
      'archive boundary id type',
    )
  }
  const linked = payload.filter((row) => positiveId(row.gtfs_ride_id))
  const withBounds = payload.filter(
    (row) => positiveId(row.first_vehicle_location_id) && positiveId(row.last_vehicle_location_id),
  )
  return {
    count: payload.length,
    linked: linked.length,
    withBounds: withBounds.length,
    planId: linked[0]?.gtfs_ride_id,
  }
}

function planSummary(payload, planId) {
  requireContract(Array.isArray(payload), 'stop plan response must be an array')
  requireContract(payload.length <= STOP_LIMIT, 'stop plan limit exceeded')
  for (const row of payload) {
    requireContract(record(row) && row.gtfs_ride_id === planId, 'stop outside requested GTFS ride')
    requireContract(Number.isSafeInteger(row.stop_sequence), 'stop sequence type')
    requireContract(
      Number.isFinite(instant(row.arrival_time)) && Number.isFinite(instant(row.departure_time)),
      'stop schedule timestamp',
    )
  }
  return payload.length
}

function liteFreshness(status, now) {
  requireContract(record(status), 'status response must be an object')
  requireContract(
    typeof status.newest_snapshot === 'string' &&
      /^(?:\d{4}\/\d{2}\/\d{2}\/\d{2}\/\d{2})?$/.test(status.newest_snapshot),
    'newest snapshot archive path',
  )
  const date = status.newest_gtfs_date
  requireContract(date == null || civilDay(date) !== null, 'newest GTFS date')
  const snapshot = status.newest_snapshot
  if (!snapshot) return 'unknown (no seen snapshot reported)'
  const [year, month, day, hour, minute] = snapshot.split('/')
  const dayMs = civilDay(`${year}-${month}-${day}`)
  requireContract(dayMs !== null && Number(hour) < 24 && Number(minute) < 60, 'snapshot path date')
  const ageHours =
    (now.getTime() - (dayMs + (Number(hour) * 60 + Number(minute)) * MINUTE_MS)) / (60 * MINUTE_MS)
  const freshness =
    ageHours < 0 ? 'unknown (future watermark)' : ageHours > 24 ? 'stale (>24h)' : 'seen within 24h'
  return `${freshness}; newest seen archive path ${snapshot}; newest GTFS date ${date ?? 'unknown'}; enrichment completion unknown`
}

/** Probe at most seven requests across both backends; continue to report the other backend when
 * one request fails. Only contract/transport failures fail the job. Missing data or linkage is
 * reported as unknown, even for an older sample; this is not a service-performance assertion. */
export async function runSmoke({ dotenv, fetcher = fetch, now = new Date() }) {
  const lines = ['### Stride backend smoke check', '']
  let failed = false
  const [recent, older] = controlDays(now)

  const check = async (label, run) => {
    try {
      return await run()
    } catch (error) {
      failed = true
      // Never print payloads, query strings, vehicle/ride IDs or unchecked exception contents.
      lines.push(
        `- ${label}: FAIL (${error instanceof ContractError ? error.message : 'unexpected error'})`,
      )
      return null
    }
  }

  const backends = await check('backend configuration', async () => configuredBackends(dotenv))
  for (const { name, origin } of backends ?? []) {
    if (name === 'Stride Lite') {
      const freshness = await check(name + ' freshness', async () =>
        liteFreshness(await json(fetcher, origin, '/status'), now),
      )
      if (freshness !== null) lines.push(`- ${name} freshness: ${freshness}`)
    } else {
      lines.push(`- ${name} freshness: unknown (no equivalent public /status)`)
    }

    for (const [kind, day] of [
      ['recent', recent],
      ['older', older],
    ]) {
      const from = day + 'T06:00:00Z'
      const to = day + 'T08:00:00Z'
      const label = `${name} ${kind} (${day}, 06:00–08:00 UTC)`
      const summary = await check(label, async () =>
        rideSummary(
          await json(fetcher, origin, '/siri_rides/list', {
            siri_route__operator_refs: OPERATOR,
            siri_route__line_refs: LINE_REF,
            scheduled_start_time_from: from,
            scheduled_start_time_to: to,
            order_by: 'scheduled_start_time asc',
            limit: RIDE_LIMIT,
            get_count: false,
          }),
          from,
          to,
        ),
      )
      if (summary === null) continue
      const linkedStatus = !summary.count
        ? 'unknown (no sampled rides)'
        : !summary.linked
          ? 'unknown (no linked ride; pending or unavailable)'
          : 'some links present'
      lines.push(
        `- ${label}: ${summary.count} sampled rides; ${summary.linked} linked; ${summary.withBounds} with both archive IDs; ${linkedStatus}`,
      )

      if (kind !== 'older') continue
      if (!summary.planId) {
        lines.push(`- ${name} older stop plan: unknown (no linked ride to query)`)
        continue
      }
      const stopCount = await check(name + ' older stop plan', async () =>
        planSummary(
          await json(fetcher, origin, '/gtfs_ride_stops/list', {
            gtfs_ride_ids: summary.planId,
            limit: STOP_LIMIT,
            get_count: false,
          }),
          summary.planId,
        ),
      )
      if (stopCount !== null)
        lines.push(
          `- ${name} older stop plan: ${stopCount} stops; ${stopCount === 0 || stopCount === STOP_LIMIT ? 'unknown (empty or capped)' : 'sampled stop contract passed'}`,
        )
    }
  }

  return { failed, report: lines.join('\n') }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const dotenv = await readFile(new URL('../.env', import.meta.url), 'utf8')
    const result = await runSmoke({ dotenv })
    console.log(result.report)
    process.exitCode = result.failed ? 1 : 0
  } catch {
    console.error('Smoke check setup failed')
    process.exitCode = 1
  }
}
