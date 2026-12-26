import type {
  SiriSnapshotPydanticModel,
  SiriVehicleLocationWithRelatedPydanticModel,
} from '@hasadna/open-bus-api-client'
import type { PositionGroup } from 'src/pages/components/map-related/map-types'
import type { PartialRouteCandidate } from './partialRouteDetection'
import {
  boundedPeerFetcher,
  evaluatePeerContext,
  evaluateSnapshotHealth,
  PEER_LIMIT,
  peerRequest,
  peerScope,
  screenPeerContext,
  SNAPSHOT_LIMIT,
  snapshotHourKeys,
} from './partialRoutePeerContext'

const { api, snapshotApi } = vi.hoisted(() => ({ api: vi.fn(), snapshotApi: vi.fn() }))
vi.mock('src/api/apiConfig', () => ({
  SIRI_API: { siriVehicleLocationsListGet: api, siriSnapshotsListGet: snapshotApi },
}))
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

const snapshots = (hour: string): SiriSnapshotPydanticModel[] =>
  Array.from({ length: 60 }, (_, i) => ({
    id: i + 1,
    snapshotId: hour + '/' + String(i).padStart(2, '0'),
    etlStatus: 'loaded',
    numSuccessfulParseVehicleLocations: 1000,
  }))
const healthyHours = () => new Map(snapshotHourKeys(scope).map((hour) => [hour, snapshots(hour)]))
beforeEach(() => {
  api.mockReset()
  snapshotApi.mockReset()
})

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
  it.each(['start', 'end'] as const)(
    'requires endpoint-local peers for the missing %s',
    async (side) => {
      const endpoint = { ...stop(0), loc: [32.1, 34.8] as [number, number] }
      const interior = { ...stop(2), loc: [32.172, 34.8] as [number, number] }
      const observed = side === 'start' ? interior : { ...interior, time: t, departure: t }
      const missing =
        side === 'start'
          ? endpoint
          : { ...endpoint, time: t + 2 * minute, departure: t + 2 * minute }
      const target = {
        ...candidate,
        observedStop: observed,
        point: { t: observed.time, loc: observed.loc },
        unobservedStops: [missing],
      }
      const targetScope = peerScope(group, side, target)!
      const movingAt = (lat: number) =>
        targetScope.buckets.flatMap((bucket) =>
          [200, 201].flatMap((line, j) =>
            [0, 1].map((k) => ({
              siriRideId: j + 20,
              siriRideVehicleRef: 'peer' + j,
              siriRouteLineRef: line,
              siriRouteOperatorRef: 3,
              recordedAtTime: new Date(bucket.start + k * minute),
              lat: lat + k * 0.001,
              lon: 34.8,
            })),
          ),
        )
      const raw = {
        status: 'review' as const,
        start: side === 'start' ? target : null,
        end: side === 'end' ? target : null,
      }
      const evaluate = (lat: number) =>
        screenPeerContext(
          group,
          raw,
          {
            peers: (req) =>
              Promise.resolve(
                movingAt(lat).filter(
                  (row) =>
                    row.recordedAtTime >= req.recordedAtTimeFrom! &&
                    row.recordedAtTime <= req.recordedAtTimeTo!,
                ),
              ),
            snapshots: (hour) => Promise.resolve(snapshots(hour)),
          },
          new AbortController().signal,
        )
      expect(await evaluate(32.172)).toMatchObject({
        status: 'insufficient',
        context: {
          [side]: { evidence: { status: 'insufficient', snapshotHealth: { status: 'supported' } } },
        },
      })
      expect(await evaluate(32.1)).toMatchObject({
        status: 'review',
        context: { [side]: { evidence: { status: 'supported' } } },
      })
    },
  )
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
  it('assesses a 45-minute missing interval with a bounded number of five-minute queries', () => {
    const longScope = peerScope(group, 'start', {
      ...candidate,
      point: { ...candidate.point, t: t + 45 * minute },
    })
    expect(longScope).toBeDefined()
    expect(longScope!.buckets).toHaveLength(11)
    expect(longScope!.buckets.length + snapshotHourKeys(longScope!).length).toBeLessThanOrEqual(18)
    expect(longScope!.buckets.every((bucket) => bucket.end - bucket.start === 5 * minute)).toBe(
      true,
    )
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
        point: { ...candidate.point, t: t + 61 * minute },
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
      await screenPeerContext(
        group,
        raw,
        {
          peers: () => Promise.reject(new Error('network')),
          snapshots: (hour) => Promise.resolve(snapshots(hour)),
        },
        signal,
      ),
    ).toMatchObject({
      status: 'insufficient',
      reason: 'peer-context',
      context: { start: { evidence: { status: 'insufficient' } } },
    })
    expect(
      await screenPeerContext(
        group,
        raw,
        {
          peers: (req) =>
            Promise.resolve(
              healthy().filter(
                (row) =>
                  row.recordedAtTime! >= req.recordedAtTimeFrom! &&
                  row.recordedAtTime! <= req.recordedAtTimeTo!,
              ),
            ),
          snapshots: (hour) => Promise.resolve(snapshots(hour)),
        },
        signal,
      ),
    ).toMatchObject({
      status: 'review',
      start: candidate,
      context: { start: { evidence: { status: 'supported' } } },
    })
  })
  it('requires four loaded positive distinct minutes relative to hourly median in every bucket', () => {
    expect(evaluateSnapshotHealth(scope, healthyHours())).toMatchObject({
      status: 'supported',
      healthyBuckets: scope.buckets.length,
    })
    const target = scope.buckets[1]
    const minutePrefix = new Date(target.start).toISOString().slice(0, 13).replace(/[-T]/g, '/')
    const targetMinute = new Date(target.start).getUTCMinutes()
    const degraded = healthyHours()
    degraded.set(
      minutePrefix,
      snapshots(minutePrefix).map((row, i) =>
        i >= targetMinute && i < targetMinute + 5
          ? { ...row, numSuccessfulParseVehicleLocations: 100 }
          : row,
      ),
    )
    expect(evaluateSnapshotHealth(scope, degraded).status).toBe('possible_widespread_gap')
    degraded.set(
      minutePrefix,
      snapshots(minutePrefix).map((row, i) =>
        i >= targetMinute && i < targetMinute + 2 ? { ...row, etlStatus: 'error' } : row,
      ),
    )
    expect(evaluateSnapshotHealth(scope, degraded).status).toBe('possible_widespread_gap')
    degraded.set(
      minutePrefix,
      Array.from({ length: SNAPSHOT_LIMIT }, () => snapshots(minutePrefix)[0]),
    )
    expect(evaluateSnapshotHealth(scope, degraded)).toMatchObject({
      status: 'insufficient',
      unavailable: true,
    })
    expect(evaluateSnapshotHealth(scope, new Map()).status).toBe('insufficient')
  })
  it('downgrades a peer-supported candidate when national snapshots are degraded or unavailable', async () => {
    const raw = { status: 'review' as const, start: candidate, end: null }
    const signal = new AbortController().signal
    const peerRows = { peers: () => Promise.resolve(healthy()) }
    const missingHour = await screenPeerContext(
      group,
      raw,
      { ...peerRows, snapshots: () => Promise.resolve(undefined) },
      signal,
    )
    expect(missingHour).toMatchObject({
      status: 'insufficient',
      reason: 'peer-context',
      context: {
        start: { evidence: { peerStatus: 'supported', snapshotHealth: { unavailable: true } } },
      },
    })
    const degraded = await screenPeerContext(
      group,
      raw,
      {
        ...peerRows,
        snapshots: (hour) =>
          Promise.resolve(
            snapshots(hour).map((row) => ({ ...row, numSuccessfulParseVehicleLocations: 0 })),
          ),
      },
      signal,
    )
    expect(degraded).toMatchObject({
      status: 'insufficient',
      reason: 'peer-context',
      context: {
        start: { evidence: { status: 'possible_widespread_gap', peerStatus: 'supported' } },
      },
    })
  })
  it.each(['start', 'end'] as const)(
    'reserves the short boundary before a long %s, independently of side',
    async (longSide) => {
      const long =
        longSide === 'start'
          ? { ...candidate, point: { ...candidate.point, t: t + 45 * minute } }
          : {
              ...candidate,
              observedStop: stop(0),
              unobservedStops: [stop(1), stop(2)],
              point: { ...candidate.point, t: t - 40 * minute },
            }
      const short =
        longSide === 'start'
          ? {
              ...candidate,
              observedStop: stop(0),
              point: { t, loc: stop(0).loc },
              unobservedStops: [stop(1), stop(2)],
            }
          : candidate
      const raw = {
        status: 'review' as const,
        start: longSide === 'start' ? long : short,
        end: longSide === 'end' ? long : short,
      }
      const shortSide = longSide === 'start' ? 'end' : 'start'
      api.mockImplementation((req: { recordedAtTimeFrom: Date; recordedAtTimeTo: Date }) => {
        const localScope = peerScope(group, shortSide, short)!
        return Promise.resolve(
          localScope.buckets
            .flatMap((bucket) =>
              [200, 201].flatMap((line, j) =>
                [0, 1].map((k) => ({
                  siriRideId: j + 20,
                  siriRideVehicleRef: 'v' + j,
                  siriRouteLineRef: line,
                  siriRouteOperatorRef: 3,
                  recordedAtTime: new Date(bucket.start + k * minute),
                  lat: localScope.locations[0][0] + k * 0.001,
                  lon: 34.8,
                })),
              ),
            )
            .filter(
              (row) =>
                row.recordedAtTime >= req.recordedAtTimeFrom &&
                row.recordedAtTime <= req.recordedAtTimeTo,
            ),
        )
      })
      snapshotApi.mockImplementation((req: { snapshotIdPrefix: string }) =>
        Promise.resolve(snapshots(req.snapshotIdPrefix)),
      )
      const signal = new AbortController().signal
      const result = await screenPeerContext(group, raw, boundedPeerFetcher(signal, 6), signal)
      expect(result).toMatchObject({
        status: 'review',
        context: {
          [shortSide]: { evidence: { status: 'supported' } },
          [longSide]: { evidence: { status: 'insufficient', budgetExhausted: true } },
        },
      })
      expect(api.mock.calls.length + snapshotApi.mock.calls.length).toBeLessThanOrEqual(6)
    },
  )
  it('shares hourly snapshot cache and budget across all boundary queries', async () => {
    snapshotApi.mockImplementation(({ snapshotIdPrefix }: { snapshotIdPrefix: string }) =>
      Promise.resolve(snapshots(snapshotIdPrefix)),
    )
    const signal = new AbortController().signal
    const fetch = boundedPeerFetcher(signal, 1)
    const hour = snapshotHourKeys(scope)[0]
    await fetch.snapshots(hour)
    await fetch.snapshots(hour)
    expect(snapshotApi).toHaveBeenCalledTimes(1)
    expect(await fetch.peers(peerRequest(scope))).toBeUndefined()
    expect(api).not.toHaveBeenCalled()
  })
  it('deduplicates requests, caps additional calls, and propagates cancellation', async () => {
    api.mockResolvedValue(healthy())
    const controller = new AbortController()
    const fetch = boundedPeerFetcher(controller.signal, 1)
    const request = peerRequest(scope)
    await fetch.peers(request)
    await fetch.peers(request)
    expect(await fetch.peers({ ...request, lonLowerOrEqual: 34 })).toBeUndefined()
    expect(await fetch.snapshots(snapshotHourKeys(scope)[0])).toBeUndefined()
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
