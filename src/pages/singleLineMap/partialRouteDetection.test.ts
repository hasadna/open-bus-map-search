import type { GtfsRideStopWithRelatedPydanticModel } from '@hasadna/open-bus-api-client'
import { type Point, type PositionGroup } from 'src/pages/components/map-related/map-types'
import { detectPartialRoute, exactGtfsRideId } from './partialRouteDetection'

const START = Date.parse('2026-05-01T08:00:00Z')
const MINUTE = 60_000
const NOW = START + 120 * MINUTE
const loc = (index: number): [number, number] => [32.1 + index * 0.004, 34.8]
const plan: GtfsRideStopWithRelatedPydanticModel[] = Array.from({ length: 8 }, (_, index) => ({
  gtfsRideId: 10,
  gtfsRideGtfsRouteId: 100,
  stopSequence: index + 1,
  gtfsStopName: `stop-${index + 1}`,
  gtfsStopLat: loc(index)[0],
  gtfsStopLon: loc(index)[1],
  arrivalTime: new Date(START + index * MINUTE),
  departureTime: new Date(START + index * MINUTE),
  gtfsRideStartTime: new Date(START),
  gtfsRideEndTime: new Date(START + 7 * MINUTE),
}))
function ping(index: number): Point {
  return {
    loc: loc(index),
    color: 0,
    recordedAtTime: START + index * MINUTE,
    point: { siriRideId: 1, siriRideGtfsRideId: 10 },
  }
}
function group(indices: number[], rideArchiveComplete = true): PositionGroup {
  return { color: '#fff', positions: indices.map(ping), rideArchiveComplete }
}

describe('detectPartialRoute', () => {
  it('observes both endpoints without making a service claim', () => {
    expect(detectPartialRoute(group([0, 1, 2, 3, 4, 5, 6, 7]), plan, NOW)).toEqual({
      status: 'endpoints-observed',
    })
  })

  it('flags a possible mid-route start with concrete observed evidence', () => {
    expect(detectPartialRoute(group([2, 3, 4, 5, 6, 7]), plan, NOW)).toMatchObject({
      status: 'review',
      start: { unobservedCount: 2, observedStop: { sequence: 3 }, point: { loc: loc(2) } },
      end: null,
    })
  })

  it('flags a possible early termination independently', () => {
    expect(detectPartialRoute(group([0, 1, 2, 3, 4, 5]), plan, NOW)).toMatchObject({
      status: 'review',
      start: null,
      end: { unobservedCount: 2, observedStop: { sequence: 6 }, point: { loc: loc(5) } },
    })
  })

  it('can report both ends for a single ride', () => {
    expect(detectPartialRoute(group([2, 3, 4, 5]), plan, NOW)).toMatchObject({
      status: 'review',
      start: { unobservedCount: 2 },
      end: { unobservedCount: 2 },
    })
  })

  it('never flags an incomplete archive or sparse pings', () => {
    expect(detectPartialRoute(group([2, 3, 4, 5], false), plan, NOW)).toEqual({
      status: 'insufficient',
      reason: 'gps',
    })
    expect(detectPartialRoute(group([0, 1, 5, 6]), plan, NOW)).toEqual({
      status: 'insufficient',
      reason: 'gps',
    })
  })

  it('rejects contradictory same-time locations', () => {
    const g = group([2, 3, 4, 5])
    g.positions.push({ ...ping(7), recordedAtTime: g.positions[0].recordedAtTime })
    expect(detectPartialRoute(g, plan, NOW)).toEqual({ status: 'insufficient', reason: 'gps' })
  })

  it('rejects physically impossible motion of about 444 metres per second', () => {
    const moving = group([0, 1, 2, 3, 4, 5])
    moving.positions = moving.positions.map((point, i) => ({
      ...point,
      recordedAtTime: START + i * 1000,
    }))
    expect(detectPartialRoute(moving, plan, NOW)).toEqual({ status: 'insufficient', reason: 'gps' })
    // The same geometry at plausible timestamps remains assessable.
    expect(detectPartialRoute(group([0, 1, 2, 3, 4, 5]), plan, NOW)).toMatchObject({
      status: 'review',
      end: { unobservedCount: 2 },
    })
  })

  it('rejects arrival before the previous departure, but permits equal times', () => {
    const invalid = plan.map((stop, i) =>
      i === 2 ? { ...stop, departureTime: new Date(START + 4 * MINUTE) } : stop,
    )
    expect(detectPartialRoute(group([2, 3, 4, 5]), invalid, NOW)).toEqual({
      status: 'insufficient',
      reason: 'plan',
    })
    const equal = plan.map((stop, i) =>
      i === 2 ? { ...stop, departureTime: new Date(START + 3 * MINUTE) } : stop,
    )
    expect(detectPartialRoute(group([2, 3, 4, 5]), equal, NOW)).toMatchObject({ status: 'review' })
  })

  it('abstains on overlapping circular endpoints, including interior-only traces', () => {
    // Rehovot Egged line 15, route ref 11650, has distinct terminal stop codes
    // 36099 and 36488 but their actual planned locations are ~54m apart. The
    // interior path below is synthetic, not a claim about either observed ride.
    const circle: [number, number][] = [
      [31.892163, 34.785009],
      [31.895, 34.785009],
      [31.898, 34.785009],
      [31.898, 34.788],
      [31.895, 34.788],
      [31.892, 34.788],
      [31.892, 34.7865],
      [31.892432, 34.785488],
    ]
    const circular = plan.map((stop, i) => ({
      ...stop,
      gtfsStopLat: circle[i][0],
      gtfsStopLon: circle[i][1],
    }))
    const trace = (indices: number[]) => {
      const g = group(indices)
      g.positions = g.positions.map((point, i) => ({ ...point, loc: circle[indices[i]] }))
      return g
    }
    expect(detectPartialRoute(trace([0, 1, 2, 3, 4, 5, 6, 7]), circular, NOW)).toEqual({
      status: 'insufficient',
      reason: 'circular',
    })
    expect(detectPartialRoute(trace([2, 3, 4, 5]), circular, NOW)).toEqual({
      status: 'insufficient',
      reason: 'circular',
    })
  })

  it('rejects an incomplete or mismatched plan', () => {
    expect(detectPartialRoute(group([2, 3, 4, 5]), plan.slice(1), NOW)).toMatchObject({
      status: 'insufficient',
      reason: 'plan',
    })
    expect(
      detectPartialRoute(
        group([2, 3, 4, 5]),
        plan.map((stop) => ({ ...stop, gtfsRideId: 11 })),
        NOW,
      ),
    ).toMatchObject({ status: 'insufficient', reason: 'plan' })
  })

  it('accepts different arrival and departure times at planned endpoints', () => {
    const withDwell = plan.map((stop, index) => ({
      ...stop,
      // Stride uses departure at the first stop and arrival at the last stop;
      // these need not match the other timestamps at each stop.
      gtfsRideStartTime: new Date(START + 30_000),
      gtfsRideEndTime: new Date(START + 7 * MINUTE),
      departureTime: new Date(START + index * MINUTE + 30_000),
    }))
    expect(detectPartialRoute(group([2, 3, 4, 5]), withDwell, NOW)).toMatchObject({
      status: 'review',
      start: { unobservedCount: 2 },
      end: { unobservedCount: 2 },
    })
  })

  it('rejects a ride still within the grace window', () => {
    expect(detectPartialRoute(group([0, 1, 2, 3]), plan, START + 10 * MINUTE)).toMatchObject({
      status: 'insufficient',
      reason: 'unfinished',
    })
  })

  it('does not guess on overlapping route geometry or reverse progress', () => {
    const loop = plan.map((stop, index) =>
      index === 0 ? { ...stop, gtfsStopLat: loc(2)[0], gtfsStopLon: loc(2)[1] } : stop,
    )
    expect(detectPartialRoute(group([2, 3, 4, 5]), loop, NOW)).toMatchObject({
      status: 'insufficient',
      reason: 'ambiguous',
    })
    const reverse = group([2, 3, 4, 5])
    reverse.positions[2].loc = loc(1)
    expect(detectPartialRoute(reverse, plan, NOW)).toMatchObject({
      status: 'insufficient',
      reason: 'ambiguous',
    })
  })

  // Synthetic regressions inspired by #1659, NOT a replay of its archived rides.
  it('does not infer service from a stationary assignment parked at the destination', () => {
    const parked = group([0, 1, 2, 3, 4, 5, 6, 7])
    parked.positions = parked.positions.map((p) => ({
      ...p,
      loc: loc(7),
      point: { ...p.point, siriRideId: 2, siriRideVehicleRef: 'parked' },
    }))
    expect(detectPartialRoute(parked, plan, NOW)).toEqual({
      status: 'insufficient',
      reason: 'ambiguous',
    })
    expect(detectPartialRoute(group([0, 1, 2, 3, 4, 5, 6, 7]), plan, NOW)).toEqual({
      status: 'endpoints-observed',
    })
  })

  it('does not stitch an incomplete moving ride with the parked vehicle at the same planned slot', () => {
    const moving = group([0, 1, 2, 3, 4, 5])
    const parkedTail = [6, 7].map((index) => ({
      ...ping(index),
      loc: loc(7),
      point: { ...ping(index).point, siriRideId: 2 },
    }))
    const mixed = { ...moving, positions: [...moving.positions, ...parkedTail] }
    expect(detectPartialRoute(mixed, plan, NOW)).toMatchObject({
      status: 'insufficient',
      reason: 'plan',
    })
    expect(detectPartialRoute(moving, plan, NOW)).toMatchObject({
      status: 'review',
      end: { unobservedCount: 2 },
    })
  })

  it('cannot seed a mid-route start from a separate stationary assignment', () => {
    const moving = group([4, 5, 6, 7])
    const stationaryHead = [2, 3].map((index) => ({
      ...ping(index),
      loc: loc(2),
      point: { ...ping(index).point, siriRideId: 2 },
    }))
    expect(
      detectPartialRoute(
        { ...moving, positions: [...stationaryHead, ...moving.positions] },
        plan,
        NOW,
      ),
    ).toEqual({ status: 'insufficient', reason: 'plan' })
    expect(detectPartialRoute({ ...moving, positions: stationaryHead }, plan, NOW)).toEqual({
      status: 'insufficient',
      reason: 'gps',
    })
  })

  it.each(['11:00', '21:30', '22:30'])(
    'preserves a moving but unlinked extra trip at %s as unassessed, not a phantom ride',
    (hhmm) => {
      const start = Date.parse(`2026-06-23T${hhmm}:00+03:00`)
      const reinforcement = group([0, 1, 2, 3, 4, 5, 6, 7])
      reinforcement.positions = reinforcement.positions.map((p, index) => ({
        ...p,
        recordedAtTime: start + index * MINUTE,
        point: {
          ...p.point,
          siriRideJourneyRef: '2026-06-23-0',
          siriRideScheduledStartTime: new Date(start),
          siriRideGtfsRideId: undefined,
        },
      }))
      // A GTFS trip on the same geometry one minute later is deliberately close
      // enough for a time-only matcher, but the absent link must remain absent.
      const nearbyPlan = plan.map((stop, index) => ({
        ...stop,
        arrivalTime: new Date(start + (index + 1) * MINUTE),
        departureTime: new Date(start + (index + 1) * MINUTE),
        gtfsRideStartTime: new Date(start + MINUTE),
        gtfsRideEndTime: new Date(start + 8 * MINUTE),
      }))
      expect(detectPartialRoute(reinforcement, nearbyPlan, start + 120 * MINUTE)).toEqual({
        status: 'insufficient',
        reason: 'plan',
      })
    },
  )

  it('rejects a null, sentinel, or mixed GTFS ride association', () => {
    expect(exactGtfsRideId([])).toBeUndefined()
    expect(
      exactGtfsRideId([
        { ...ping(0), point: { ...ping(0).point, siriRideVehicleRef: 'first' } },
        { ...ping(1), point: { ...ping(1).point, siriRideVehicleRef: 'second' } },
      ]),
    ).toBeUndefined()
    expect(exactGtfsRideId([{ ...ping(0), point: { siriRideGtfsRideId: -1 } }])).toBeUndefined()
    expect(
      exactGtfsRideId([ping(0), { ...ping(1), point: { siriRideGtfsRideId: 11 } }]),
    ).toBeUndefined()
  })
})
