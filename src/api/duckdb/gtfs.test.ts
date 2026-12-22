import { civilDate, civilDateToApiDate } from 'src/model/time/civilDate'
import {
  gtfsAgencies,
  gtfsRides,
  gtfsRideStops,
  gtfsRoutes,
  gtfsStop,
  type Operation,
  type QueryPlan,
} from './gtfs'
import { UnsupportedRequest } from './sql'
import { surrogateId } from './surrogateIds'

const apiDate = (value: string) => civilDateToApiDate(civilDate(value)!)

function planOf<P, R>(operation: Operation<P, R>, params: P): QueryPlan<R> {
  const plan = operation.plan(params)
  if ('result' in plan) throw new Error('expected a query')
  return plan
}

const ROUTE_ROW = {
  id: '2026-12-20:1',
  date: '2026-12-20',
  line_ref: 1,
  operator_ref: 25,
  route_short_name: '1',
  route_long_name: 'ת. רכבת יבנה מערב-יבנה<->ת. רכבת יבנה מזרח-יבנה-1#',
  route_mkt: '67001',
  route_direction: '1',
  route_alternative: '#',
  agency_name: 'אלקטרה אפיקים',
  route_type: '3',
}

describe('gtfsAgencies', () => {
  it('groups the routes of each day, as production does', () => {
    const plan = planOf(gtfsAgencies, {
      dateFrom: apiDate('2026-12-20'),
      dateTo: apiDate('2026-12-20'),
      limit: 100000,
    })
    expect(plan.files).toEqual([{ dataset: 'gtfs_route', days: ['2026-12-20'] }])
    expect(plan.sql).toBe(
      [
        'SELECT date, operator_ref, agency_name',
        "FROM read_parquet(['s3://databus-duckdb/gtfs_route/2026/12/20.parquet'])",
        "WHERE date >= DATE '2026-12-20'\n  AND date <= DATE '2026-12-20'",
        'GROUP BY date, operator_ref, agency_name',
        "ORDER BY date ASC NULLS LAST, translate(lower(regexp_replace(agency_name, '[^\\p{L}\\p{N}]', '', 'g')), 'ךםןףץ', 'כמנפצ') ASC NULLS LAST, agency_name ASC NULLS LAST",
        'LIMIT 100000',
      ].join('\n'),
    )
  })

  it('reads one file per day of the range, across a month boundary', () => {
    const plan = planOf(gtfsAgencies, {
      dateFrom: apiDate('2026-11-29'),
      dateTo: apiDate('2026-12-02'),
    })
    expect(plan.files[0].days).toEqual(['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02'])
    expect(plan.sql).toContain("WHERE date >= DATE '2026-11-29'\n  AND date <= DATE '2026-12-02'")
    expect(plan.sql).toMatch(/LIMIT 100$/)
  })

  it('answers a reversed range with nothing, without a query', () => {
    expect(
      gtfsAgencies.plan({ dateFrom: apiDate('2026-12-20'), dateTo: apiDate('2026-12-19') }),
    ).toEqual({ result: [] })
  })

  it('leaves an open range to the API', () => {
    expect(() => gtfsAgencies.plan({ dateFrom: apiDate('2026-12-20') })).toThrow(UnsupportedRequest)
  })

  it('maps rows to the client model', () => {
    const plan = planOf(gtfsAgencies, {
      dateFrom: apiDate('2026-12-20'),
      dateTo: apiDate('2026-12-20'),
    })
    expect(plan.toResult([{ date: '2026-12-20', operator_ref: 3, agency_name: 'אגד' }])).toEqual([
      { date: new Date('2026-12-20'), operatorRef: 3, agencyName: 'אגד' },
    ])
  })
})

describe('gtfsRoutes', () => {
  it('filters one operator and line number on one day', () => {
    const plan = planOf(gtfsRoutes, {
      routeShortName: '1',
      operatorRefs: '25',
      dateFrom: apiDate('2026-12-20'),
      dateTo: apiDate('2026-12-20'),
      limit: 15000,
    })
    expect(plan.sql).toBe(
      [
        'SELECT r.id, r.date, r.line_ref, r.operator_ref, r.route_short_name, r.route_long_name, r.route_mkt, r.route_direction, r.route_alternative, r.agency_name, r.route_type',
        "FROM read_parquet(['s3://databus-duckdb/gtfs_route/2026/12/20.parquet']) AS r",
        "WHERE r.date >= DATE '2026-12-20'",
        "  AND r.date <= DATE '2026-12-20'",
        '  AND r.operator_ref IN (25)',
        "  AND r.route_short_name = '1'",
        'ORDER BY r.date ASC NULLS LAST, r.line_ref ASC NULLS LAST',
        'LIMIT 15000',
      ].join('\n'),
    )
  })

  it('takes a date parameter as the UTC day the api-client sends', () => {
    const plan = planOf(gtfsRoutes, {
      dateFrom: new Date('2026-12-20T23:30:00Z'),
      dateTo: new Date('2026-12-20T23:30:00Z'),
    })
    expect(plan.files[0].days).toEqual(['2026-12-20'])
  })

  it('sorts by name, then by id descending, and pages', () => {
    const plan = planOf(gtfsRoutes, {
      operatorRefs: '2',
      lineRefs: '1,2,3',
      routeLongNameContains: 'מודיעין',
      dateFrom: apiDate('2026-12-19'),
      dateTo: apiDate('2026-12-20'),
      orderBy: 'route_long_name asc',
      limit: 10000,
      offset: 10000,
    })
    expect(plan.files).toEqual([{ dataset: 'gtfs_route', days: ['2026-12-19', '2026-12-20'] }])
    expect(plan.sql).toContain('  AND r.line_ref IN (1, 2, 3)')
    expect(plan.sql).toContain("  AND r.route_long_name LIKE '%מודיעין%' ESCAPE '\\'")
    expect(plan.sql).toContain(
      "ORDER BY translate(lower(regexp_replace(r.route_long_name, '[^\\p{L}\\p{N}]', '', 'g')), 'ךםןףץ', 'כמנפצ') ASC NULLS LAST, " +
        'r.route_long_name ASC NULLS LAST, r.date DESC NULLS FIRST, r.line_ref DESC NULLS FIRST',
    )
    expect(plan.sql).toMatch(/LIMIT 10000 OFFSET 10000$/)
  })

  it('leaves counts and unknown sort fields to the API', () => {
    const day = { dateFrom: apiDate('2026-12-20'), dateTo: apiDate('2026-12-20') }
    expect(() => gtfsRoutes.plan({ ...day, getCount: true })).toThrow(UnsupportedRequest)
    expect(() => gtfsRoutes.plan({ ...day, orderBy: 'agency asc' })).toThrow(UnsupportedRequest)
    expect(() => gtfsRoutes.plan({ ...day, limit: 15001 })).toThrow(UnsupportedRequest)
  })

  it('issues a numeric id per route, the same one every time', () => {
    const plan = planOf(gtfsRoutes, {
      dateFrom: apiDate('2026-12-20'),
      dateTo: apiDate('2026-12-20'),
    })
    const [route] = plan.toResult([{ ...ROUTE_ROW, route_type: null }])
    expect(route).toEqual({
      id: surrogateId('gtfs_route', '2026-12-20:1'),
      date: new Date('2026-12-20'),
      lineRef: 1,
      operatorRef: 25,
      routeShortName: '1',
      routeLongName: ROUTE_ROW.route_long_name,
      routeMkt: '67001',
      routeDirection: '1',
      routeAlternative: '#',
      agencyName: 'אלקטרה אפיקים',
      routeType: undefined,
    })
    expect(route.id).toBeLessThan(0)
    expect(plan.toResult([ROUTE_ROW])[0].id).toBe(route.id)
  })
})

describe('gtfsRides', () => {
  const routeId = surrogateId('gtfs_route', '2026-12-20:26984')

  it('reads only the day of a route issued by this layer', () => {
    const params = {
      gtfsRouteId: routeId,
      startTimeFrom: new Date('2026-12-19T06:30:00Z'),
      startTimeTo: new Date('2026-12-21T06:30:00Z'),
      limit: 1,
      orderBy: 'start_time',
    }
    expect(gtfsRides.carriesSurrogateIds(params)).toBe(true)
    const plan = planOf(gtfsRides, params)
    expect(plan.files).toEqual([
      { dataset: 'gtfs_ride', days: ['2026-12-20'] },
      { dataset: 'gtfs_route', days: ['2026-12-20'] },
    ])
    expect(plan.sql).toContain(
      "FROM read_parquet(['s3://databus-duckdb/gtfs_ride/2026/12/20.parquet']) AS r\n" +
        "JOIN read_parquet(['s3://databus-duckdb/gtfs_route/2026/12/20.parquet']) AS rt ON rt.id = r.gtfs_route_id",
    )
    expect(plan.sql).toContain(
      [
        "WHERE r.gtfs_route_id = '2026-12-20:26984'",
        "  AND r.start_time >= TIMESTAMPTZ '2026-12-19T06:30:00.000Z'",
        "  AND r.end_time <= TIMESTAMPTZ '2026-12-21T06:30:00.000Z'",
      ].join('\n'),
    )
    expect(plan.sql).toContain(
      'ORDER BY r.start_time ASC NULLS LAST, r.id DESC NULLS FIRST\nLIMIT 1',
    )
  })

  it('leaves a route id issued by the API to the API', () => {
    const params = { gtfsRouteId: 10121534 }
    expect(gtfsRides.carriesSurrogateIds(params)).toBe(false)
    expect(() => gtfsRides.plan(params)).toThrow(UnsupportedRequest)
  })

  it('selects days from the route date range when no route is named', () => {
    const plan = planOf(gtfsRides, {
      gtfsRouteDateFrom: apiDate('2026-12-19'),
      gtfsRouteDateTo: apiDate('2026-12-20'),
      gtfsRouteOperatorRefs: '25',
      gtfsRouteRouteShortName: '1',
    })
    expect(plan.files[0].days).toEqual(['2026-12-19', '2026-12-20'])
    expect(plan.sql).toContain("  AND rt.date <= DATE '2026-12-20'\n  AND rt.operator_ref IN (25)")
  })

  it('maps related route fields and issues ids for the ride and its route', () => {
    const plan = planOf(gtfsRides, { gtfsRouteId: routeId })
    const [ride] = plan.toResult([
      {
        id: '2026-12-20:47065891_201226',
        gtfs_route_id: '2026-12-20:26984',
        journey_ref: '47065891_201226',
        start_time: '2026-12-20T16:45:00.000Z',
        end_time: '2026-12-20T17:50:59.000Z',
        ...Object.fromEntries(
          Object.entries(ROUTE_ROW)
            .filter(([key]) => key !== 'id')
            .map(([key, value]) => [`gtfs_route__${key}`, value]),
        ),
      },
    ])
    expect(ride.id).toBe(surrogateId('gtfs_ride', '2026-12-20:47065891_201226'))
    expect(ride.gtfsRouteId).toBe(routeId)
    expect(ride.startTime).toEqual(new Date('2026-12-20T16:45:00Z'))
    expect(ride.gtfsRouteDate).toEqual(new Date('2026-12-20'))
    expect(ride.gtfsRouteLineRef).toBe(1)
  })
})

describe('gtfsRideStops', () => {
  const rideId = surrogateId('gtfs_ride', '2026-12-20:585052695_201226')
  const routeId = surrogateId('gtfs_route', '2026-12-20:26984')
  const stopId = surrogateId('gtfs_stop', '2026-12-20:38831')

  it('lists the stops of one ride without an arrival window, joined to their ride, stop and route', () => {
    const plan = planOf(gtfsRideStops, { gtfsRideIds: String(rideId) })
    expect(plan.files.map(({ dataset }) => dataset)).toEqual([
      'gtfs_ride_stop',
      'gtfs_ride',
      'gtfs_stop',
      'gtfs_route',
    ])
    expect(plan.files.every(({ days }) => days.join() === '2026-12-20')).toBe(true)
    expect(plan.sql).toContain(
      [
        'AS rs',
        "JOIN read_parquet(['s3://databus-duckdb/gtfs_ride/2026/12/20.parquet']) AS gr ON gr.id = rs.gtfs_ride_id",
        "JOIN read_parquet(['s3://databus-duckdb/gtfs_stop/2026/12/20.parquet']) AS gs ON gs.id = rs.gtfs_stop_id",
        "JOIN read_parquet(['s3://databus-duckdb/gtfs_route/2026/12/20.parquet']) AS grt ON grt.id = gr.gtfs_route_id",
        "WHERE rs.gtfs_ride_id IN ('2026-12-20:585052695_201226')",
        'ORDER BY rs.gtfs_ride_id ASC NULLS LAST, rs.stop_sequence ASC NULLS LAST',
        'LIMIT 100',
      ].join('\n'),
    )
  })

  it('finds when a route is planned to call at a stop within a window', () => {
    const plan = planOf(gtfsRideStops, {
      gtfsRideGtfsRouteId: routeId,
      gtfsStopIds: String(stopId),
      arrivalTimeFrom: new Date('2026-12-20T06:00:00Z'),
      arrivalTimeTo: new Date('2026-12-20T14:00:00Z'),
      orderBy: 'arrival_time asc',
    })
    expect(plan.sql).toContain(
      [
        "WHERE rs.arrival_time >= TIMESTAMPTZ '2026-12-20T06:00:00.000Z'",
        "  AND rs.arrival_time <= TIMESTAMPTZ '2026-12-20T14:00:00.000Z'",
        "  AND rs.gtfs_stop_id IN ('2026-12-20:38831')",
        "  AND gr.gtfs_route_id = '2026-12-20:26984'",
        'ORDER BY rs.arrival_time ASC NULLS LAST, rs.gtfs_ride_id DESC NULLS FIRST, rs.stop_sequence DESC NULLS FIRST',
      ].join('\n'),
    )
  })

  it('pages through a day of train stops by route', () => {
    const plan = planOf(gtfsRideStops, {
      getCount: false,
      arrivalTimeFrom: new Date('2026-12-19T22:00:00Z'),
      arrivalTimeTo: new Date('2026-12-21T03:00:00Z'),
      gtfsRouteDateFrom: apiDate('2026-12-20'),
      gtfsRouteDateTo: apiDate('2026-12-20'),
      gtfsRouteLineRefs: '19970,19971',
      gtfsRouteOperatorRefs: '2',
      orderBy: 'arrival_time asc',
      limit: 10000,
      offset: 10000,
    })
    expect(plan.files[0]).toEqual({ dataset: 'gtfs_ride_stop', days: ['2026-12-20'] })
    expect(plan.sql).toContain(
      [
        "  AND grt.date >= DATE '2026-12-20'",
        "  AND grt.date <= DATE '2026-12-20'",
        '  AND grt.line_ref IN (19970, 19971)',
        '  AND grt.operator_ref IN (2)',
      ].join('\n'),
    )
    expect(plan.sql).toMatch(/LIMIT 10000 OFFSET 10000$/)
  })

  it('applies the API guard on the arrival window', () => {
    const twoRides = `${rideId},${rideId}`
    expect(() => gtfsRideStops.plan({ gtfsRideIds: twoRides })).toThrow(UnsupportedRequest)
    const from = new Date('2026-12-01T00:00:00Z')
    const thirtyDaysAndASecond = new Date(from.getTime() + (30 * 86400 + 1) * 1000)
    const thirtyOneDays = new Date(from.getTime() + 31 * 86400 * 1000)
    expect(() =>
      gtfsRideStops.plan({
        gtfsRideIds: twoRides,
        arrivalTimeFrom: from,
        arrivalTimeTo: thirtyDaysAndASecond,
      }),
    ).not.toThrow()
    expect(() =>
      gtfsRideStops.plan({
        gtfsRideIds: twoRides,
        arrivalTimeFrom: from,
        arrivalTimeTo: thirtyOneDays,
      }),
    ).toThrow(UnsupportedRequest)
  })

  it('tells ids it issued from the API ones', () => {
    expect(gtfsRideStops.carriesSurrogateIds({ gtfsRideIds: String(rideId) })).toBe(true)
    expect(gtfsRideStops.carriesSurrogateIds({ gtfsStopIds: `123,${stopId}` })).toBe(true)
    expect(gtfsRideStops.carriesSurrogateIds({ gtfsRideIds: '166887321' })).toBe(false)
    expect(() => gtfsRideStops.plan({ gtfsRideIds: '166887321' })).toThrow(UnsupportedRequest)
  })

  it('issues the same ids the ride and stop lookups use', () => {
    const plan = planOf(gtfsRideStops, { gtfsRideIds: String(rideId) })
    const [stop] = plan.toResult([
      {
        id: '2026-12-20:585052695_201226:56',
        gtfs_stop_id: '2026-12-20:38831',
        gtfs_ride_id: '2026-12-20:585052695_201226',
        arrival_time: '2026-12-20T14:47:50.000Z',
        departure_time: '2026-12-20T14:47:50.000Z',
        stop_sequence: 56,
        pickup_type: 1,
        drop_off_type: 0,
        shape_dist_traveled: 32055,
        gtfs_ride__gtfs_route_id: '2026-12-20:26984',
        gtfs_stop__date: '2026-12-20',
        gtfs_stop__code: 38831,
        gtfs_stop__lat: 31.86,
        gtfs_stop__lon: 34.82,
        gtfs_stop__name: 'האירוס/הכלנית',
        gtfs_stop__city: 'קרית עקרון',
      },
    ])
    expect(stop.gtfsRideId).toBe(rideId)
    expect(stop.gtfsStopId).toBe(stopId)
    expect(stop.gtfsRideGtfsRouteId).toBe(routeId)
    expect(stop.id).toBeLessThan(0)
    expect(stop.arrivalTime).toEqual(new Date('2026-12-20T14:47:50Z'))
    expect(stop.gtfsStopCode).toBe(38831)
  })
})

describe('gtfsStop', () => {
  const stopId = surrogateId('gtfs_stop', '2026-12-20:38841')

  it('looks a stop up in the file of its day', () => {
    const plan = planOf(gtfsStop, { id: stopId })
    expect(plan.sql).toBe(
      [
        'SELECT id, date, code, lat, lon, name, city',
        "FROM read_parquet(['s3://databus-duckdb/gtfs_stop/2026/12/20.parquet'])",
        "WHERE id = '2026-12-20:38841'",
      ].join('\n'),
    )
    const row = {
      id: '2026-12-20:38841',
      date: '2026-12-20',
      code: 38841,
      lat: 31.865222,
      lon: 34.818957,
      name: 'האירוס/הכלנית',
      city: 'קרית עקרון',
    }
    expect(plan.toResult([row])).toEqual({
      id: stopId,
      date: new Date('2026-12-20'),
      code: 38841,
      lat: 31.865222,
      lon: 34.818957,
      name: 'האירוס/הכלנית',
      city: 'קרית עקרון',
    })
    expect(() => plan.toResult([])).toThrow()
  })

  it('leaves a Stride stop id to the API', () => {
    expect(gtfsStop.carriesSurrogateIds({ id: 51308044 })).toBe(false)
    expect(() => gtfsStop.plan({ id: 51308044 })).toThrow(UnsupportedRequest)
  })
})
