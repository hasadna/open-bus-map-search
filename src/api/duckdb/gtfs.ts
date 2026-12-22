import {
  type GtfsAgenciesListGetRequest,
  type GtfsAgencyPydanticModel,
  GtfsAgencyPydanticModelFromJSON,
  type GtfsRidesListGetRequest,
  type GtfsRideStopsListGetRequest,
  type GtfsRideStopWithRelatedPydanticModel,
  GtfsRideStopWithRelatedPydanticModelFromJSON,
  type GtfsRideWithRelatedPydanticModel,
  GtfsRideWithRelatedPydanticModelFromJSON,
  type GtfsRoutePydanticModel,
  GtfsRoutePydanticModelFromJSON,
  type GtfsRoutesListGetRequest,
  type GtfsStopPydanticModel,
  GtfsStopPydanticModelFromJSON,
  type GtfsStopsGetGetRequest,
} from '@hasadna/open-bus-api-client'
import type { CivilDate } from 'src/model/time/civilDate'
import { type DayFiles, daysBetween, MAX_DAYS, readDays } from './bucket'
import type { JsonRow } from './rows'
import {
  apiDay,
  inIntegers,
  inStrings,
  like,
  listValues,
  orderByClause,
  pageClause,
  sortKeys,
  sqlDate,
  sqlInstant,
  sqlString,
  UnsupportedRequest,
  whereClause,
} from './sql'
import { dayOfNaturalId, type Entity, isSurrogateId, naturalId, surrogateId } from './surrogateIds'

export interface QueryPlan<R> {
  /** The day files the query reads. If the bucket lacks one, the request goes to the API. */
  files: DayFiles[]
  sql: string
  toResult: (rows: JsonRow[]) => R
}

/** A Stride API operation answered from the bucket. */
export interface Operation<P, R> {
  name: string
  /** Whether the request holds an id issued by this layer, which the API cannot resolve. */
  carriesSurrogateIds: (params: P) => boolean
  /** Throws `UnsupportedRequest` when it cannot answer the way the API would. An answer known
   *  without a query, such as the empty one for a reversed date range, comes as `result`. */
  plan: (params: P) => QueryPlan<R> | { result: R }
}

const ROUTE_FIELDS = [
  'date',
  'line_ref',
  'operator_ref',
  'route_short_name',
  'route_long_name',
  'route_mkt',
  'route_direction',
  'route_alternative',
  'agency_name',
  'route_type',
]
const ROUTE_TEXT_FIELDS = ROUTE_FIELDS.slice(3)
const RIDE_FIELDS = ['gtfs_route_id', 'journey_ref', 'start_time', 'end_time']
const STOP_FIELDS = ['date', 'code', 'lat', 'lon', 'name', 'city']
const RIDE_STOP_FIELDS = [
  'gtfs_stop_id',
  'gtfs_ride_id',
  'arrival_time',
  'departure_time',
  'stop_sequence',
  'pickup_type',
  'drop_off_type',
  'shape_dist_traveled',
]

const columns = (alias: string, fields: string[], prefix = '') =>
  fields.map((field) => (prefix ? `${alias}.${field} AS ${prefix}${field}` : `${alias}.${field}`))

const sortable = (alias: string, fields: string[], text = false) =>
  Object.fromEntries(fields.map((field) => [field, { sql: [`${alias}.${field}`], text }]))

function withSurrogateIds(row: JsonRow, entities: Record<string, Entity>) {
  const result = { ...row }
  for (const [column, entity] of Object.entries(entities)) {
    const value = row[column]
    if (typeof value === 'string') result[column] = surrogateId(entity, value)
  }
  return result
}

function resolve(entity: Entity, id: number) {
  if (!isSurrogateId(id)) throw new UnsupportedRequest(`${entity} ${id} is a Stride API id`)
  return naturalId(entity, id)
}

const resolveList = (entity: Entity, ids: string) =>
  listValues(ids).map((id) => {
    if (!Number.isInteger(Number(id))) throw new UnsupportedRequest(`${entity} id "${id}"`)
    return resolve(entity, Number(id))
  })

const listCarriesSurrogateIds = (ids?: string) =>
  ids?.split(',').some((id) => isSurrogateId(Number(id))) ?? false

const rangeDays = (from?: Date, to?: Date) =>
  from && to ? daysBetween(apiDay(from), apiDay(to)) : undefined

function keyDays(keys: string[]) {
  const days = [...new Set(keys.map(dayOfNaturalId))].sort()
  if (days.length > MAX_DAYS) throw new UnsupportedRequest(`ids from more than ${MAX_DAYS} days`)
  return days
}

interface RouteFilters {
  dateFrom?: Date
  dateTo?: Date
  lineRefs?: string
  operatorRefs?: string
  routeShortName?: string
  routeLongNameContains?: string
  routeMkt?: string
  routeDirection?: string
  routeAlternative?: string
  agencyName?: string
  routeType?: string
}

function routeConditions(alias: string, filters: RouteFilters) {
  const equals = (field: string, value?: string) =>
    value == null ? undefined : `${alias}.${field} = ${sqlString(value)}`
  return [
    filters.dateFrom && `${alias}.date >= ${sqlDate(apiDay(filters.dateFrom))}`,
    filters.dateTo && `${alias}.date <= ${sqlDate(apiDay(filters.dateTo))}`,
    filters.lineRefs == null ? undefined : inIntegers(`${alias}.line_ref`, filters.lineRefs),
    filters.operatorRefs == null
      ? undefined
      : inIntegers(`${alias}.operator_ref`, filters.operatorRefs),
    equals('route_short_name', filters.routeShortName),
    filters.routeLongNameContains == null
      ? undefined
      : like(`${alias}.route_long_name`, `%${filters.routeLongNameContains}%`),
    equals('route_mkt', filters.routeMkt),
    equals('route_direction', filters.routeDirection),
    equals('route_alternative', filters.routeAlternative),
    equals('agency_name', filters.agencyName),
    equals('route_type', filters.routeType),
  ]
}

const relatedRouteFilters = (
  params: GtfsRidesListGetRequest | GtfsRideStopsListGetRequest,
): RouteFilters => ({
  dateFrom: params.gtfsRouteDateFrom,
  dateTo: params.gtfsRouteDateTo,
  lineRefs: params.gtfsRouteLineRefs,
  operatorRefs: params.gtfsRouteOperatorRefs,
  routeShortName: params.gtfsRouteRouteShortName,
  routeLongNameContains: params.gtfsRouteRouteLongNameContains,
  routeMkt: params.gtfsRouteRouteMkt,
  routeDirection: params.gtfsRouteRouteDirection,
  routeAlternative: params.gtfsRouteRouteAlternative,
  agencyName: params.gtfsRouteAgencyName,
  routeType: params.gtfsRouteRouteType,
})

/** Production lists agencies from its routes table, not from GTFS agency.txt. */
export const gtfsAgencies: Operation<GtfsAgenciesListGetRequest, GtfsAgencyPydanticModel[]> = {
  name: 'gtfsAgenciesListGet',
  carriesSurrogateIds: () => false,
  plan(params) {
    const days = rangeDays(params.dateFrom, params.dateTo)
    if (!days) throw new UnsupportedRequest('agencies without a date range')
    if (days.length === 0) return { result: [] }
    const routes: DayFiles = { dataset: 'gtfs_route', days }
    const order = [
      ...sortKeys({ sql: ['date'] }, false),
      ...sortKeys({ sql: ['agency_name'], text: true }, false),
    ]
    return {
      files: [routes],
      sql: [
        'SELECT date, operator_ref, agency_name',
        `FROM ${readDays(routes)}`,
        whereClause([`date >= ${sqlDate(days[0])}`, `date <= ${sqlDate(days[days.length - 1])}`]),
        'GROUP BY date, operator_ref, agency_name',
        `ORDER BY ${order.join(', ')}`,
        pageClause(params.limit, params.offset, Number.MAX_SAFE_INTEGER),
      ].join('\n'),
      toResult: (rows) => rows.map(GtfsAgencyPydanticModelFromJSON),
    }
  },
}

const ROUTE_SORT = {
  // Production issues route ids in (date, line_ref) order.
  id: { sql: ['r.date', 'r.line_ref'] },
  ...sortable('r', ['date', 'line_ref', 'operator_ref']),
  ...sortable('r', ROUTE_TEXT_FIELDS, true),
}

export const gtfsRoutes: Operation<GtfsRoutesListGetRequest, GtfsRoutePydanticModel[]> = {
  name: 'gtfsRoutesListGet',
  carriesSurrogateIds: () => false,
  plan(params) {
    if (params.getCount) throw new UnsupportedRequest('getCount')
    const days = rangeDays(params.dateFrom, params.dateTo)
    if (!days) throw new UnsupportedRequest('routes without a date range')
    if (days.length === 0) return { result: [] }
    const routes: DayFiles = { dataset: 'gtfs_route', days }
    return {
      files: [routes],
      sql: [
        `SELECT ${columns('r', ['id', ...ROUTE_FIELDS]).join(', ')}`,
        `FROM ${readDays(routes)} AS r`,
        whereClause(routeConditions('r', params)),
        orderByClause(params.orderBy ?? 'id asc', ROUTE_SORT),
        pageClause(params.limit, params.offset),
      ].join('\n'),
      toResult: (rows) =>
        rows.map((row) =>
          GtfsRoutePydanticModelFromJSON(withSurrogateIds(row, { id: 'gtfs_route' })),
        ),
    }
  },
}

const RIDE_SORT = {
  id: { sql: ['r.id'] },
  gtfs_route_id: ROUTE_SORT.id,
  journey_ref: { sql: ['r.journey_ref'], text: true },
  ...sortable('r', ['start_time', 'end_time']),
}

export const gtfsRides: Operation<GtfsRidesListGetRequest, GtfsRideWithRelatedPydanticModel[]> = {
  name: 'gtfsRidesListGet',
  carriesSurrogateIds: (params) => params.gtfsRouteId != null && isSurrogateId(params.gtfsRouteId),
  plan(params) {
    if (params.getCount) throw new UnsupportedRequest('getCount')
    const route = params.gtfsRouteId == null ? undefined : resolve('gtfs_route', params.gtfsRouteId)
    const days = route
      ? keyDays([route])
      : rangeDays(params.gtfsRouteDateFrom, params.gtfsRouteDateTo)
    if (!days) throw new UnsupportedRequest('rides without a route id or a route date range')
    if (days.length === 0) return { result: [] }
    const rides: DayFiles = { dataset: 'gtfs_ride', days }
    const routes: DayFiles = { dataset: 'gtfs_route', days }
    return {
      files: [rides, routes],
      sql: [
        `SELECT ${[...columns('r', ['id', ...RIDE_FIELDS]), ...columns('rt', ROUTE_FIELDS, 'gtfs_route__')].join(', ')}`,
        `FROM ${readDays(rides)} AS r`,
        `JOIN ${readDays(routes)} AS rt ON rt.id = r.gtfs_route_id`,
        whereClause([
          route === undefined ? undefined : `r.gtfs_route_id = ${sqlString(route)}`,
          params.journeyRefPrefix == null
            ? undefined
            : like('r.journey_ref', `${params.journeyRefPrefix}%`),
          params.startTimeFrom && `r.start_time >= ${sqlInstant(params.startTimeFrom)}`,
          // Production applies start_time_to to the ride's end, not its start.
          params.startTimeTo && `r.end_time <= ${sqlInstant(params.startTimeTo)}`,
          ...routeConditions('rt', relatedRouteFilters(params)),
        ]),
        orderByClause(params.orderBy ?? 'id asc', RIDE_SORT),
        pageClause(params.limit, params.offset),
      ].join('\n'),
      toResult: (rows) =>
        rows.map((row) =>
          GtfsRideWithRelatedPydanticModelFromJSON(
            withSurrogateIds(row, { id: 'gtfs_ride', gtfs_route_id: 'gtfs_route' }),
          ),
        ),
    }
  },
}

/** Production refuses a ride-stop query without an arrival window of at most 30 days, unless
 *  it names exactly one ride; its check truncates, so 30 days and a second still pass. */
function requireBoundedArrivalWindow(params: GtfsRideStopsListGetRequest) {
  if (params.gtfsRideIds && !params.gtfsRideIds.includes(',')) return
  const { arrivalTimeFrom: from, arrivalTimeTo: to } = params
  if (!from || !to)
    throw new UnsupportedRequest('arrival_time_from and arrival_time_to are required')
  if (Math.floor((to.getTime() - from.getTime()) / 86_400_000) > 30) {
    throw new UnsupportedRequest('Time range is longer than 30 days')
  }
}

const RIDE_STOP_SORT = {
  id: { sql: ['rs.gtfs_ride_id', 'rs.stop_sequence'] },
  gtfs_stop_id: { sql: ['gs.date', 'gs.code'] },
  gtfs_ride_id: { sql: ['rs.gtfs_ride_id'] },
  ...sortable('rs', RIDE_STOP_FIELDS.slice(2)),
}

export const gtfsRideStops: Operation<
  GtfsRideStopsListGetRequest,
  GtfsRideStopWithRelatedPydanticModel[]
> = {
  name: 'gtfsRideStopsListGet',
  carriesSurrogateIds: (params) =>
    listCarriesSurrogateIds(params.gtfsRideIds) ||
    listCarriesSurrogateIds(params.gtfsStopIds) ||
    (params.gtfsRideGtfsRouteId != null && isSurrogateId(params.gtfsRideGtfsRouteId)),
  plan(params) {
    if (params.getCount) throw new UnsupportedRequest('getCount')
    requireBoundedArrivalWindow(params)
    const rides =
      params.gtfsRideIds == null ? undefined : resolveList('gtfs_ride', params.gtfsRideIds)
    const stops =
      params.gtfsStopIds == null ? undefined : resolveList('gtfs_stop', params.gtfsStopIds)
    const route =
      params.gtfsRideGtfsRouteId == null
        ? undefined
        : resolve('gtfs_route', params.gtfsRideGtfsRouteId)
    const keys = [...(rides ?? []), ...(stops ?? []), ...(route === undefined ? [] : [route])]
    const days: CivilDate[] | undefined =
      keys.length > 0 ? keyDays(keys) : rangeDays(params.gtfsRouteDateFrom, params.gtfsRouteDateTo)
    if (!days) throw new UnsupportedRequest('ride stops without ids or a route date range')
    if (days.length === 0) return { result: [] }
    const rideStopFiles: DayFiles = { dataset: 'gtfs_ride_stop', days }
    const rideFiles: DayFiles = { dataset: 'gtfs_ride', days }
    const stopFiles: DayFiles = { dataset: 'gtfs_stop', days }
    const routeFiles: DayFiles = { dataset: 'gtfs_route', days }
    if (params.gtfsStopCode != null && !Number.isInteger(params.gtfsStopCode)) {
      throw new UnsupportedRequest(`stop code ${params.gtfsStopCode}`)
    }
    return {
      files: [rideStopFiles, rideFiles, stopFiles, routeFiles],
      sql: [
        `SELECT ${[
          ...columns('rs', ['id', ...RIDE_STOP_FIELDS]),
          ...columns('gr', RIDE_FIELDS, 'gtfs_ride__'),
          ...columns('gs', STOP_FIELDS, 'gtfs_stop__'),
          ...columns('grt', ROUTE_FIELDS, 'gtfs_route__'),
        ].join(', ')}`,
        `FROM ${readDays(rideStopFiles)} AS rs`,
        `JOIN ${readDays(rideFiles)} AS gr ON gr.id = rs.gtfs_ride_id`,
        `JOIN ${readDays(stopFiles)} AS gs ON gs.id = rs.gtfs_stop_id`,
        `JOIN ${readDays(routeFiles)} AS grt ON grt.id = gr.gtfs_route_id`,
        whereClause([
          params.arrivalTimeFrom && `rs.arrival_time >= ${sqlInstant(params.arrivalTimeFrom)}`,
          params.arrivalTimeTo && `rs.arrival_time <= ${sqlInstant(params.arrivalTimeTo)}`,
          stops?.length ? inStrings('rs.gtfs_stop_id', stops) : undefined,
          rides?.length ? inStrings('rs.gtfs_ride_id', rides) : undefined,
          route === undefined ? undefined : `gr.gtfs_route_id = ${sqlString(route)}`,
          params.gtfsRideJourneyRefPrefix == null
            ? undefined
            : like('gr.journey_ref', `${params.gtfsRideJourneyRefPrefix}%`),
          params.gtfsRideStartTimeFrom &&
            `gr.start_time >= ${sqlInstant(params.gtfsRideStartTimeFrom)}`,
          // As on rides, the start_time_to bound applies to the ride's end.
          params.gtfsRideStartTimeTo && `gr.end_time <= ${sqlInstant(params.gtfsRideStartTimeTo)}`,
          params.gtfsStopDateFrom && `gs.date >= ${sqlDate(apiDay(params.gtfsStopDateFrom))}`,
          params.gtfsStopDateTo && `gs.date <= ${sqlDate(apiDay(params.gtfsStopDateTo))}`,
          params.gtfsStopCode == null ? undefined : `gs.code = ${params.gtfsStopCode}`,
          params.gtfsStopCity == null ? undefined : `gs.city = ${sqlString(params.gtfsStopCity)}`,
          ...routeConditions('grt', relatedRouteFilters(params)),
        ]),
        orderByClause(params.orderBy ?? 'id asc', RIDE_STOP_SORT),
        pageClause(params.limit, params.offset),
      ].join('\n'),
      toResult: (rows) =>
        rows.map((row) =>
          GtfsRideStopWithRelatedPydanticModelFromJSON(
            withSurrogateIds(row, {
              id: 'gtfs_ride_stop',
              gtfs_stop_id: 'gtfs_stop',
              gtfs_ride_id: 'gtfs_ride',
              gtfs_ride__gtfs_route_id: 'gtfs_route',
            }),
          ),
        ),
    }
  },
}

export const gtfsStop: Operation<GtfsStopsGetGetRequest, GtfsStopPydanticModel> = {
  name: 'gtfsStopsGetGet',
  carriesSurrogateIds: (params) => isSurrogateId(params.id),
  plan(params) {
    const stop = resolve('gtfs_stop', params.id)
    const stops: DayFiles = { dataset: 'gtfs_stop', days: keyDays([stop]) }
    return {
      files: [stops],
      sql: [
        `SELECT ${['id', ...STOP_FIELDS].join(', ')}`,
        `FROM ${readDays(stops)}`,
        `WHERE id = ${sqlString(stop)}`,
      ].join('\n'),
      toResult: (rows) => {
        if (rows.length !== 1) throw new Error(`gtfs stop ${stop}: ${rows.length} rows`)
        return GtfsStopPydanticModelFromJSON({ ...rows[0], id: params.id })
      },
    }
  },
}
