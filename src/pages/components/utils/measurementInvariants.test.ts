import type { SiriVehicleLocationWithRelatedPydanticModel } from '@hasadna/open-bus-api-client'
import { uniqBy } from 'es-toolkit/compat'
import { computeDestinationPoint } from 'geolib'
import { getTrainStationTimings, groupTrainRides } from 'src/pages/train/trainData'
import { locationFixKey, type Point, toPoint } from '../map-related/map-types'
import {
  classifyGap,
  distinctPingCount,
  gapSeverity,
  medianPingInterval,
  pingGaps,
} from './gpsCoverage'
import {
  formatStartTimeForQuery,
  normalizeScheduledTime,
  parseStartTimeToken,
} from './startTimeUtils'

/**
 * Deterministic generated cases: vary gaps, vehicle identity, timestamp and
 * coordinate independently instead of asserting only one happy-path fixture.
 * No live API, random seed from the environment, or service inference.
 */
function generator(seed: number) {
  let state = seed >>> 0
  return (max: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state % max
  }
}

function shuffled<T>(input: T[], next: ReturnType<typeof generator>): T[] {
  const result = [...input]
  for (let i = result.length - 1; i > 0; i--) {
    const j = next(i + 1)
    ;[result[i], result[j]] = [result[j], result[i]]
  }
  return result
}

const epoch = Date.parse('2026-12-22T04:45:00Z')
const point = (recordedAtTime: number | undefined, loc: Point['loc'] = [32, 34.8]): Point => ({
  color: 0,
  loc,
  recordedAtTime,
})

describe('measurement invariants', () => {
  it.each(Array.from({ length: 48 }, (_, i) => i + 1))(
    'preserves temporal coverage under row reordering, re-emissions and conflicting coordinates (seed %i)',
    (seed) => {
      const next = generator(seed)
      // Vary cadence, include a potentially long dropout and vary trace length.
      const times = [epoch]
      for (let i = 0, length = 2 + next(12); i < length; i++) {
        times.push(times.at(-1)! + 1_000 + next(300_000))
      }
      const clean = times.map((t) => point(t))
      const invalid = [undefined, 0, -1, NaN, Infinity, -Infinity].map((t) => point(t))
      const noisy = shuffled(
        [...clean, ...clean.map((p) => ({ ...p, loc: [31.1, 35.8] as Point['loc'] })), ...invalid],
        next,
      )
      // Only temporal metrics are invariant: a conflicting fix's location
      // cannot be determined from this data.
      const gaps = pingGaps(noisy)
      const durations = times.slice(1).map((t, i) => t - times[i])
      expect(gaps.map((g) => g.gapMs)).toEqual(durations)
      expect(distinctPingCount(noisy)).toBe(times.length)
      expect(medianPingInterval(noisy)).toBe(medianPingInterval(clean))
      expect(gaps.every((g) => Number.isFinite(g.gapMs) && g.gapMs > 0)).toBe(true)
      expect(gaps.reduce((sum, g) => sum + g.gapMs, 0)).toBe(times.at(-1)! - times[0])
    },
  )

  it.each(Array.from({ length: 24 }, (_, i) => i + 1))(
    'deduplicates re-emissions without merging distinct vehicles or conflicting fixes (seed %i)',
    (seed) => {
      const next = generator(seed)
      const fix: SiriVehicleLocationWithRelatedPydanticModel = {
        id: 1,
        siriRideVehicleRef: 'synthetic-A',
        recordedAtTime: new Date(epoch + next(600_000)),
        lat: 31 + next(10_000) / 10_000,
        lon: 34 + next(10_000) / 10_000,
      }
      const same = { ...fix, id: 2 }
      const otherVehicle = { ...fix, id: 3, siriRideVehicleRef: 'synthetic-B' }
      const otherTime = {
        ...fix,
        id: 4,
        recordedAtTime: new Date(fix.recordedAtTime!.getTime() + 1),
      }
      const otherLat = { ...fix, id: 5, lat: fix.lat! + 0.001 }
      const otherLon = { ...fix, id: 6, lon: fix.lon! + 0.001 }
      const rows = shuffled([fix, same, otherVehicle, otherTime, otherLat, otherLon], next)
      expect(uniqBy(rows, locationFixKey)).toHaveLength(5)
      expect(locationFixKey(fix)).toBe(locationFixKey(same))
      expect(
        new Set([fix, otherVehicle, otherTime, otherLat, otherLon].map(locationFixKey)).size,
      ).toBe(5)
      expect(toPoint(fix).recordedAtTime).toBe(toPoint(same).recordedAtTime)
    },
  )

  it.each(Array.from({ length: 12 }, (_, i) => i + 1))(
    'keeps separate SIRI ride assignments even when vehicle and planned departure coincide (seed %i)',
    (seed) => {
      const next = generator(seed)
      const time = new Date(epoch + next(600_000))
      const fix = {
        siriRideVehicleRef: 'synthetic-A',
        siriRideScheduledStartTime: time,
        siriRouteLineRef: 1,
        siriRideGtfsRideId: 100,
        lat: 32,
        lon: 34.8,
      }
      // Same vehicle, line, departure, GTFS ride and observation instants,
      // but two distinct SIRI assignments. Do not stitch these into a trace.
      const rows = [11, 12].flatMap((siriRideId) =>
        [0, 60_000].map((offset) => ({
          ...fix,
          siriRideId,
          recordedAtTime: new Date(time.getTime() + offset),
        })),
      )
      const grouped = groupTrainRides(shuffled(rows, next), [])
      expect(grouped).toHaveLength(2)
      expect(grouped.map((r) => r.rideId).sort()).toEqual([11, 12])
      for (const ride of grouped) {
        expect(ride.locations.map((p) => p.siriRideId)).toEqual([ride.rideId, ride.rideId])
        expect(ride.locations.map((p) => p.recordedAtTime!.getTime())).toEqual([
          time.getTime(),
          time.getTime() + 60_000,
        ])
      }
    },
  )

  it.each([1, 15_000, 59_999, 180_000])(
    'has monotone bounded coverage severity (baseline %i ms)',
    (baseline) => {
      const order = { ok: 0, sparse: 1, gap: 2 }
      let previousSeverity = 0
      let previousClass = 0
      for (let i = 0; i <= 80; i++) {
        const gap = (i * baseline) / 10
        const severity = gapSeverity(gap, baseline)
        expect(severity).toBeGreaterThanOrEqual(previousSeverity)
        expect(severity).toBeLessThanOrEqual(1)
        const classification = order[classifyGap(gap, baseline)]
        expect(classification).toBeGreaterThanOrEqual(previousClass)
        previousSeverity = severity
        previousClass = classification
      }
    },
  )

  it('round-trips every valid wall-clock minute and rejects malformed hour, minute and second fields', () => {
    const pad = (n: number) => String(n).padStart(2, '0')
    for (let hour = 0; hour < 24; hour++) {
      for (let minute = 0; minute < 60; minute++) {
        const time = `${pad(hour)}:${pad(minute)}`
        const queryTime = formatStartTimeForQuery(time)
        expect(parseStartTimeToken(queryTime)?.scheduledTime).toBe(time)
        expect(normalizeScheduledTime(`${time}:59`)).toBe(time)
        expect(normalizeScheduledTime(`${time}:60`)).toBeUndefined()
      }
    }
    for (let n = 24; n < 100; n++) expect(normalizeScheduledTime(`${n}:00`)).toBeUndefined()
    for (let n = 60; n < 100; n++) {
      expect(normalizeScheduledTime(`00:${n}`)).toBeUndefined()
      expect(normalizeScheduledTime(`00:00:${n}`)).toBeUndefined()
    }
  })

  it.each(Array.from({ length: 24 }, (_, i) => i + 1))(
    'cannot turn geographically distant or temporally stale GPS fixes into station observations (seed %i)',
    (seed) => {
      const next = generator(seed)
      // Synthetic station plus a plausible outlier in each generated direction.
      const lat = 31 + next(10_000) / 10_000
      const lon = 34.5 + next(5_000) / 10_000
      const station = { gtfsStopLat: lat, gtfsStopLon: lon, arrivalTime: new Date(epoch) }
      const distant = computeDestinationPoint(
        { latitude: lat, longitude: lon },
        3000 + next(10_000),
        next(360),
      )
      const near = { lat, lon, recordedAtTime: new Date(epoch + 2 * 60_000) }
      const outlier = {
        lat: distant.latitude,
        lon: distant.longitude,
        recordedAtTime: new Date(epoch + 4 * 60_000),
      }
      const stale = { lat, lon, recordedAtTime: new Date(epoch + 31 * 60_000) }
      const invalid = { lat, lon, recordedAtTime: new Date(NaN) }
      const suspect = shuffled([outlier, stale, invalid], next)
      const [withoutEvidence] = getTrainStationTimings([station], suspect)
      expect(withoutEvidence.status).toBe('no-data')
      expect(withoutEvidence.delayMinutes).toBeUndefined()
      expect(getTrainStationTimings([station], shuffled([near, ...suspect], next))).toEqual(
        getTrainStationTimings([station], [near]),
      )
    },
  )
})
