import type { SiriVehicleLocationWithRelatedPydanticModel } from '@hasadna/open-bus-api-client'
import type { PositionGroup } from 'src/pages/components/map-related/map-types'
import type { PartialRouteCandidate } from './partialRouteDetection'
import {
  boundedPeerFetcher,
  evaluatePeerContext,
  PEER_LIMIT,
  peerRequest,
  peerScope,
  screenPeerContext,
} from './partialRoutePeerContext'

const { api } = vi.hoisted(() => ({ api: vi.fn() }))
vi.mock('src/api/apiConfig', () => ({ SIRI_API: { siriVehicleLocationsListGet: api } }))
const t = Date.parse('2026-05-01T08:00:00Z')
const minute = 60_000
const stop = (i: number) => ({
  sequence: i + 1,
  name: String(i),
  time: t + i * minute,
  departure: t + i * minute,
  loc: [32.1 + i * 0.004, 34.8] as [number, number],
})
const group: PositionGroup = {
  color: '',
  positions: [
    {
      loc: stop(2).loc,
      color: 0,
      recordedAtTime: stop(2).time,
      point: {
        siriRideId: 10,
        siriRideGtfsRideId: 100,
        siriRideVehicleRef: 'a',
        siriRouteLineRef: 200,
        siriRouteOperatorRef: 3,
      },
    },
  ],
}
const candidate: PartialRouteCandidate = {
  observedStop: stop(2),
  point: { t: stop(2).time, loc: stop(2).loc },
  unobservedCount: 2,
  unobservedStops: [stop(0), stop(1)],
}
const scope = peerScope(group, 'start', candidate)!
const rowsFor = (indexes: number[]): SiriVehicleLocationWithRelatedPydanticModel[] =>
  indexes.flatMap((i) =>
    [200, 201].flatMap((line, j) =>
      [0, 1].map((k) => ({
        siriRideId: j + 20,
        siriRideVehicleRef: 'v' + j,
        siriRouteLineRef: line,
        siriRouteOperatorRef: 3,
        recordedAtTime: new Date(scope.buckets[i].start + k * minute),
        lat: 32.1 + k * 0.001,
        lon: 34.8,
      })),
    ),
  )
const healthy = () => rowsFor(scope.buckets.map((_, index) => index))

beforeEach(() => api.mockReset())

describe('partial route independent peer check', () => {
  it('bounds time, local geography, operator and records; does not filter to target line only', () => {
    const request = peerRequest(scope)
    expect(request).toMatchObject({ siriRoutesOperatorRef: '3', limit: PEER_LIMIT })
    expect(request.siriRoutesLineRef).toBeUndefined()
    expect(
      request.recordedAtTimeTo!.getTime() - request.recordedAtTimeFrom!.getTime(),
    ).toBeLessThanOrEqual(5 * minute)
    expect(request.latGreaterOrEqual).toBeLessThan(32.1)
    expect(request.latGreaterOrEqual).toBeGreaterThan(32)
    expect(request.lonGreaterOrEqual).toBeGreaterThan(34.7)
  })
  it('requires independent peers in every interval and rejects a shared reporting gap', () => {
    expect(evaluatePeerContext(scope, healthy())).toEqual({
      status: 'supported',
      supportedBuckets: scope.buckets.length,
      totalBuckets: scope.buckets.length,
    })
    expect(evaluatePeerContext(scope, rowsFor([0, scope.buckets.length - 1]))).toEqual({
      status: 'possible_widespread_gap',
      supportedBuckets: 2,
      totalBuckets: scope.buckets.length,
    })
  })
  it('does not label a sharply reduced peer count relative to healthy flanks as supported', () => {
    const flanks = rowsFor([0, scope.buckets.length - 1])
    const more = Array.from({ length: 4 }, (_, i) =>
      flanks.map((row) => ({
        ...row,
        siriRideId: row.siriRideId! + 100 * (i + 1),
        siriRideVehicleRef: row.siriRideVehicleRef! + i,
      })),
    ).flat()
    expect(evaluatePeerContext(scope, [...healthy(), ...more]).status).toBe(
      'possible_widespread_gap',
    )
  })
  it('ignores stale duplicate fix rows, stationary traces, target/duplicate GTFS/vehicle and other operators', () => {
    const stationary = healthy().map((p) => ({ ...p, lat: 32.1 }))
    const repeated = healthy()
      .filter((_, i) => i % 2 === 0)
      .flatMap((p) => Array.from({ length: 20 }, () => ({ ...p })))
    for (const rows of [
      stationary,
      repeated,
      healthy().map((p) => ({ ...p, siriRideVehicleRef: 'a' })),
      healthy().map((p) => ({ ...p, siriRideGtfsRideId: 100 })),
      healthy().map((p) => ({ ...p, siriRouteOperatorRef: 1 })),
      healthy().map((p) => ({ ...p, siriRideVehicleRef: 'same' })),
      healthy().map((p) => ({ ...p, siriRouteLineRef: 200 })),
      healthy().map((p) => ({ ...p, lat: 31 })),
    ]) {
      expect(evaluatePeerContext(scope, rows).status).toBe('insufficient')
    }
  })
  it('abstains on capped/missing rows and on a missing interval or geography too broad for the query', () => {
    expect(evaluatePeerContext(scope, undefined).status).toBe('insufficient')
    expect(
      evaluatePeerContext(
        scope,
        Array.from({ length: PEER_LIMIT }, () => healthy()[0]),
      ).status,
    ).toBe('insufficient')
    expect(
      peerScope(group, 'start', {
        ...candidate,
        point: { ...candidate.point, t: t + 40 * minute },
      }),
    ).toBeUndefined()
    expect(
      peerScope(group, 'start', {
        ...candidate,
        unobservedStops: [{ ...stop(0), loc: [31, 34.8] }],
      }),
    ).toBeUndefined()
  })
  it('downgrades candidate when the check fails, or independently supports it when adequate', async () => {
    const signal = new AbortController().signal
    const raw = { status: 'review' as const, start: candidate, end: null }
    expect(
      await screenPeerContext(group, raw, () => Promise.reject(new Error('network')), signal),
    ).toMatchObject({
      status: 'insufficient',
      reason: 'peer-context',
      context: { start: { evidence: { status: 'insufficient' } } },
    })
    expect(
      await screenPeerContext(
        group,
        raw,
        (req) =>
          Promise.resolve(
            healthy().filter(
              (row) =>
                row.recordedAtTime! >= req.recordedAtTimeFrom! &&
                row.recordedAtTime! <= req.recordedAtTimeTo!,
            ),
          ),
        signal,
      ),
    ).toMatchObject({
      status: 'review',
      start: candidate,
      context: { start: { evidence: { status: 'supported' } } },
    })
  })
  it('deduplicates requests, caps additional calls, and propagates cancellation', async () => {
    api.mockResolvedValue(healthy())
    const controller = new AbortController()
    const fetch = boundedPeerFetcher(controller.signal, 1)
    const request = peerRequest(scope)
    await fetch(request)
    await fetch(request)
    expect(await fetch({ ...request, lonLowerOrEqual: 34 })).toBeUndefined()
    expect(api).toHaveBeenCalledTimes(1)
    controller.abort()
    await expect(
      screenPeerContext(
        group,
        { status: 'review', start: candidate, end: null },
        fetch,
        controller.signal,
      ),
    ).rejects.toThrow()
  })
})
