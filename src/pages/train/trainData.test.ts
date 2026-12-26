import type {
  GtfsRideStopWithRelatedPydanticModel,
  GtfsRoutePydanticModel,
  SiriVehicleLocationWithRelatedPydanticModel,
} from '@hasadna/open-bus-api-client'
import { computeDestinationPoint } from 'geolib'
import { civilDate } from 'src/model/time/civilDate'
import { generator, shuffled } from 'src/pages/components/utils/deterministicTestCases'
import {
  getTrainDateRange,
  getTrainStationAverageDelays,
  getTrainStationTimings,
  groupTrainRides,
  groupTrainRoutes,
} from './trainData'

describe('train data', () => {
  it('builds a one-day Israel-local range and safe GTFS dates', () => {
    const range = getTrainDateRange(civilDate('2026-07-20')!)

    expect(range.dateFrom.toISOString()).toBe('2026-07-20T12:00:00.000Z')
    expect(range.dateTo.toISOString()).toBe('2026-07-20T12:00:00.000Z')
    expect(range.timeFrom.toISOString()).toBe('2026-07-19T21:00:00.000Z')
    expect(range.timeTo.toISOString()).toBe('2026-07-20T21:00:00.000Z')
  })

  it.each([
    ['2026-03-27', '2026-03-26T22:00:00.000Z', '2026-03-27T21:00:00.000Z'],
    ['2026-10-25', '2026-10-24T21:00:00.000Z', '2026-10-25T22:00:00.000Z'],
  ])('ends %s at the next Israel-local midnight across DST', (date, expectedFrom, expectedTo) => {
    const range = getTrainDateRange(civilDate(date)!)

    expect(range.timeFrom.toISOString()).toBe(expectedFrom)
    expect(range.timeTo.toISOString()).toBe(expectedTo)
  })

  it('groups route names and deduplicates line refs', () => {
    const route = (lineRef: number, routeLongName: string): GtfsRoutePydanticModel => ({
      id: lineRef,
      date: new Date('2026-07-20'),
      lineRef,
      operatorRef: 2,
      routeLongName,
    })

    expect(
      groupTrainRoutes([route(20, 'B'), route(11, 'A'), route(10, 'A'), route(10, 'A')]),
    ).toEqual([
      { routeLongName: 'A', lineRefs: [10, 11] },
      { routeLongName: 'B', lineRefs: [20] },
    ])
  })

  it('groups actual locations by ride and attaches ordered GTFS stops', () => {
    const locations: SiriVehicleLocationWithRelatedPydanticModel[] = [
      {
        id: 2,
        siriRideId: 7,
        siriRideGtfsRideId: 70,
        siriRideScheduledStartTime: new Date('2026-07-20T08:00:00Z'),
        recordedAtTime: new Date('2026-07-20T08:02:00Z'),
      },
      {
        id: 1,
        siriRideId: 7,
        siriRideGtfsRideId: 70,
        siriRideScheduledStartTime: new Date('2026-07-20T08:00:00Z'),
        recordedAtTime: new Date('2026-07-20T08:01:00Z'),
      },
    ]
    const stops: GtfsRideStopWithRelatedPydanticModel[] = [
      { id: 2, gtfsRideId: 70, stopSequence: 2 },
      { id: 1, gtfsRideId: 70, stopSequence: 1 },
    ]

    const [ride] = groupTrainRides(locations, stops)

    expect(ride.rideId).toBe(7)
    expect(ride.locations.map((location) => location.id)).toEqual([1, 2])
    expect(ride.stops.map((stop) => stop.id)).toEqual([1, 2])
  })

  it('attaches GTFS stops by line and start time when the SIRI ride is not linked', () => {
    const locations: SiriVehicleLocationWithRelatedPydanticModel[] = [
      {
        id: 1,
        siriRideId: 7,
        siriRouteLineRef: 30021,
        siriRideScheduledStartTime: new Date('2026-07-21T02:23:00Z'),
      },
    ]
    const stops: GtfsRideStopWithRelatedPydanticModel[] = [
      {
        id: 2,
        gtfsRideId: 70,
        gtfsRouteLineRef: 30021,
        arrivalTime: new Date('2026-07-21T02:26:00Z'),
        stopSequence: 2,
      },
      {
        id: 1,
        gtfsRideId: 70,
        gtfsRouteLineRef: 30021,
        arrivalTime: new Date('2026-07-21T02:23:00Z'),
        stopSequence: 1,
      },
    ]

    const [ride] = groupTrainRides(locations, stops)

    expect(ride.gtfsRideId).toBeUndefined()
    expect(ride.stops.map((stop) => stop.id)).toEqual([1, 2])
  })

  it('handles serialized API timestamps when matching and sorting rides', () => {
    const serializedDate = (value: string) => value as unknown as Date
    const locations: SiriVehicleLocationWithRelatedPydanticModel[] = [
      {
        id: 2,
        siriRideId: 7,
        siriRouteLineRef: 30021,
        siriRideScheduledStartTime: serializedDate('2026-07-21T02:23:00Z'),
        recordedAtTime: serializedDate('2026-07-21T02:25:00Z'),
      },
      {
        id: 1,
        siriRideId: 7,
        siriRouteLineRef: 30021,
        siriRideScheduledStartTime: serializedDate('2026-07-21T02:23:00Z'),
        recordedAtTime: serializedDate('2026-07-21T02:24:00Z'),
      },
    ]
    const stops: GtfsRideStopWithRelatedPydanticModel[] = [
      {
        id: 1,
        gtfsRideId: 70,
        gtfsRouteLineRef: 30021,
        arrivalTime: serializedDate('2026-07-21T02:23:00Z'),
        stopSequence: 1,
      },
    ]

    const [ride] = groupTrainRides(locations, stops)

    expect(ride.locations.map((location) => location.id)).toEqual([1, 2])
    expect(ride.stops.map((stop) => stop.id)).toEqual([1])
  })

  it('does not attach fallback stops from another line or start time', () => {
    const locations: SiriVehicleLocationWithRelatedPydanticModel[] = [
      {
        id: 1,
        siriRideId: 7,
        siriRouteLineRef: 30021,
        siriRideScheduledStartTime: new Date('2026-07-21T02:23:00Z'),
      },
    ]
    const stops: GtfsRideStopWithRelatedPydanticModel[] = [
      {
        id: 1,
        gtfsRideId: 70,
        gtfsRouteLineRef: 30022,
        arrivalTime: new Date('2026-07-21T02:23:00Z'),
        stopSequence: 1,
      },
      {
        id: 2,
        gtfsRideId: 71,
        gtfsRouteLineRef: 30021,
        arrivalTime: new Date('2026-07-21T02:24:00Z'),
        stopSequence: 1,
      },
    ]

    const [ride] = groupTrainRides(locations, stops)

    expect(ride.stops).toEqual([])
  })

  it('uses a buffered nearest-point range and takes its latest GPS candidate', () => {
    const plannedTime = new Date('2026-07-20T10:00:00Z')
    const stops: GtfsRideStopWithRelatedPydanticModel[] = [
      {
        id: 1,
        stopSequence: 1,
        gtfsStopName: 'Station',
        gtfsStopLat: 32,
        gtfsStopLon: 34,
        arrivalTime: plannedTime,
      },
    ]
    const locations: SiriVehicleLocationWithRelatedPydanticModel[] = [
      {
        id: 1,
        lat: 32.0001,
        lon: 34,
        recordedAtTime: new Date('2026-07-20T10:02:00Z'),
      },
      {
        id: 2,
        lat: 32.001,
        lon: 34,
        recordedAtTime: new Date('2026-07-20T10:04:00Z'),
      },
      {
        id: 3,
        lat: 32.005,
        lon: 34,
        recordedAtTime: new Date('2026-07-20T10:06:00Z'),
      },
      {
        id: 4,
        lat: 33,
        lon: 35,
        recordedAtTime: new Date('2026-07-20T10:10:00Z'),
      },
    ]

    const [station] = getTrainStationTimings(stops, locations)

    expect(station.delayMinutes).toBe(4)
    expect(station.status).toBe('on-time')
  })

  it('ignores nearby GPS candidates far from the scheduled arrival', () => {
    const plannedTime = new Date('2026-07-20T10:00:00Z')
    const stops: GtfsRideStopWithRelatedPydanticModel[] = [
      {
        id: 1,
        gtfsStopLat: 32,
        gtfsStopLon: 34,
        arrivalTime: plannedTime,
      },
    ]
    const locations: SiriVehicleLocationWithRelatedPydanticModel[] = [
      {
        id: 1,
        lat: 32,
        lon: 34,
        recordedAtTime: new Date('2026-07-20T10:04:00Z'),
      },
      {
        id: 2,
        lat: 32,
        lon: 34,
        recordedAtTime: new Date('2026-07-20T10:45:00Z'),
      },
    ]

    const [station] = getTrainStationTimings(stops, locations)

    expect(station.delayMinutes).toBe(4)
  })

  it('accepts a point at 1 km and applies the inclusive delay boundaries', () => {
    const plannedTime = new Date('2026-07-20T10:00:00Z')
    const stop = {
      id: 1,
      gtfsStopLat: 32,
      gtfsStopLon: 34,
      arrivalTime: plannedTime,
    }
    const pointAtOneKilometer = computeDestinationPoint(
      { latitude: stop.gtfsStopLat, longitude: stop.gtfsStopLon },
      // geolib's destination and distance calculations use slightly different
      // earth-radius approximations; 999 destination meters rounds to 1,000 here.
      999,
      90,
    )

    const [early] = getTrainStationTimings(
      [stop],
      [
        {
          lat: pointAtOneKilometer.latitude,
          lon: pointAtOneKilometer.longitude,
          recordedAtTime: new Date('2026-07-20T09:59:00Z'),
        },
      ],
    )
    const [late] = getTrainStationTimings(
      [stop],
      [
        {
          lat: stop.gtfsStopLat,
          lon: stop.gtfsStopLon,
          recordedAtTime: new Date('2026-07-20T10:05:00Z'),
        },
      ],
    )

    expect(early.distanceMeters).toBe(1_000)
    expect(early.status).toBe('on-time')
    expect(late.status).toBe('on-time')
  })

  it('allows an early arrival at the final stop regardless of its GTFS sequence', () => {
    const stops: GtfsRideStopWithRelatedPydanticModel[] = [
      {
        id: 1,
        stopSequence: 0,
        gtfsStopLat: 32,
        gtfsStopLon: 34,
        arrivalTime: new Date('2026-07-20T10:00:00Z'),
      },
      {
        id: 2,
        stopSequence: 10,
        gtfsStopLat: 32,
        gtfsStopLon: 34,
        arrivalTime: new Date('2026-07-20T10:00:00Z'),
      },
    ]
    const locations: SiriVehicleLocationWithRelatedPydanticModel[] = [
      {
        lat: 32,
        lon: 34,
        recordedAtTime: new Date('2026-07-20T09:58:00Z'),
      },
    ]

    const timings = getTrainStationTimings(stops, locations)

    expect(timings.map(({ status }) => status)).toEqual(['out-of-range', 'on-time'])
  })

  it('marks a station without usable GPS data as no-data', () => {
    const stops: GtfsRideStopWithRelatedPydanticModel[] = [
      {
        id: 1,
        stopSequence: 1,
        gtfsStopName: 'Station',
        gtfsStopLat: 32,
        gtfsStopLon: 34,
        arrivalTime: new Date('2026-07-20T10:00:00Z'),
      },
    ]
    const locations: SiriVehicleLocationWithRelatedPydanticModel[] = [
      { id: 1, recordedAtTime: new Date('2026-07-20T10:00:00Z') },
      { id: 2, lat: 33, lon: 35, recordedAtTime: new Date('2026-07-20T10:00:00Z') },
    ]

    expect(getTrainStationTimings(stops, locations)).toEqual([
      {
        id: 1,
        stopSequence: 1,
        name: 'Station',
        plannedTime: new Date('2026-07-20T10:00:00Z'),
        status: 'no-data',
      },
    ])
  })

  it('averages available delays for the same station across rides', () => {
    const ride = (
      rideId: number,
      stationId: number,
      stationName: string,
      stopSequence: number,
      delayMinutes?: number,
    ) => ({
      rideId,
      stops: [
        {
          gtfsStopId: stationId,
          gtfsStopName: stationName,
          stopSequence,
          gtfsStopLat: 32,
          gtfsStopLon: 34,
          arrivalTime: new Date('2026-07-20T10:00:00Z'),
        },
      ],
      locations:
        delayMinutes === undefined
          ? []
          : [
              {
                lat: 32,
                lon: 34,
                recordedAtTime: new Date(
                  new Date('2026-07-20T10:00:00Z').getTime() + delayMinutes * 60_000,
                ),
              },
            ],
    })

    expect(
      getTrainStationAverageDelays([
        ride(1, 20, 'Beta', 2, -1),
        ride(2, 10, 'Alpha', 1, 2),
        ride(3, 10, 'Alpha', 1, 4),
        ride(4, 10, 'Alpha', 1),
      ]),
    ).toEqual([
      { stationKey: '10', name: 'Alpha', averageDelayMinutes: 3 },
      { stationKey: '20', name: 'Beta', averageDelayMinutes: -1 },
    ])
  })
})

const invariantEpoch = Date.parse('2026-12-22T04:45:00Z')

describe('train measurement invariants', () => {
  it.each([
    { name: 'grouped', order: [0, 1, 2, 3] },
    { name: 'interleaved', order: [0, 2, 1, 3] },
    { name: 'reverse chronological', order: [3, 1, 2, 0] },
  ])(
    'keeps separate SIRI ride assignments even when vehicle and planned departure coincide ($name)',
    ({ order }) => {
      const time = new Date(invariantEpoch)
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
      const grouped = groupTrainRides(
        order.map((i) => rows[i]),
        [],
      )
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

  it.each(Array.from({ length: 24 }, (_, i) => i + 1))(
    'cannot turn geographically distant or temporally stale GPS fixes into station observations (seed %i)',
    (seed) => {
      const next = generator(seed)
      // Synthetic station plus a plausible outlier in each generated direction.
      const lat = 31 + next(10_000) / 10_000
      const lon = 34.5 + next(5_000) / 10_000
      const station = { gtfsStopLat: lat, gtfsStopLon: lon, arrivalTime: new Date(invariantEpoch) }
      const distant = computeDestinationPoint(
        { latitude: lat, longitude: lon },
        3000 + next(10_000),
        next(360),
      )
      const near = { lat, lon, recordedAtTime: new Date(invariantEpoch + 2 * 60_000) }
      const outlier = {
        lat: distant.latitude,
        lon: distant.longitude,
        recordedAtTime: new Date(invariantEpoch + 4 * 60_000),
      }
      const stale = { lat, lon, recordedAtTime: new Date(invariantEpoch + 31 * 60_000) }
      const invalid = { lat, lon, recordedAtTime: new Date(NaN) }
      const suspect = shuffled([outlier, stale, invalid], next)
      const [withoutEvidence] = getTrainStationTimings([station], suspect)
      expect(withoutEvidence.status).toBe('no-data')
      expect(withoutEvidence.delayMinutes).toBeUndefined()
      const clean = getTrainStationTimings([station], [near])
      expect(clean[0]).toMatchObject({ status: 'on-time', delayMinutes: 2 })
      expect(getTrainStationTimings([station], shuffled([near, ...suspect], next))).toEqual(clean)
    },
  )
})
