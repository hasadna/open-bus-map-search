import {
  FetchError,
  type GtfsAgenciesListGetRequest,
  GtfsApi,
  type GtfsRidesListGetRequest,
  type GtfsRideStopsListGetRequest,
  type GtfsRoutesListGetRequest,
  type GtfsStopsGetGetRequest,
  type InitOverrideFunction,
} from '@hasadna/open-bus-api-client'
import {
  gtfsAgencies,
  gtfsRides,
  gtfsRideStops,
  gtfsRoutes,
  gtfsStop,
  type Operation,
} from './gtfs'
import type { JsonRow } from './rows'
import { isDuckdbDataLayerSelected } from './selection'
import { UnsupportedRequest } from './sql'

type Init = RequestInit | InitOverrideFunction | undefined

function throwIfAborted(init: Init) {
  const signal = typeof init === 'object' ? init.signal : undefined
  if (!signal?.aborted) return
  const reason: unknown = signal.reason
  throw new FetchError(
    reason instanceof Error ? reason : new DOMException('Aborted', 'AbortError'),
    'The request was aborted',
  )
}

/**
 * Answers from the bucket when the data layer is selected and it can answer the way the API
 * would; otherwise asks the API. A request naming ids issued by this layer has no API to fall
 * back to, so for it every failure is an error.
 */
export async function serve<P, R>(
  operation: Operation<P, R>,
  params: P,
  init: Init,
  viaApi: () => Promise<R>,
): Promise<R> {
  const required = operation.carriesSurrogateIds(params)
  if (!required && !isDuckdbDataLayerSelected()) return viaApi()

  let plan: ReturnType<Operation<P, R>['plan']>
  try {
    plan = operation.plan(params)
  } catch (error) {
    if (error instanceof UnsupportedRequest && !required) return viaApi()
    throw error
  }
  if ('result' in plan) return plan.result

  throwIfAborted(init)
  let rows: JsonRow[] | undefined
  try {
    const runtime = await import('./runtime')
    const missing = await runtime.missingDayFiles(plan.files)
    if (missing.length > 0 && required) {
      throw new Error(`${operation.name}: the bucket has no ${missing.join(', ')}`)
    }
    if (missing.length === 0) rows = await runtime.queryRows(plan.sql)
  } catch (error) {
    if (required) throw error
    console.warn(`${operation.name}: DuckDB failed, asking the Stride API instead`, error)
  }
  throwIfAborted(init)
  return rows === undefined ? viaApi() : plan.toResult(rows)
}

/** The generated GTFS client, with the operations the bucket can answer routed through DuckDB. */
export class DuckdbGtfsApi extends GtfsApi {
  override gtfsAgenciesListGet(params: GtfsAgenciesListGetRequest = {}, init?: Init) {
    return serve(gtfsAgencies, params, init, () => super.gtfsAgenciesListGet(params, init))
  }

  override gtfsRoutesListGet(params: GtfsRoutesListGetRequest = {}, init?: Init) {
    return serve(gtfsRoutes, params, init, () => super.gtfsRoutesListGet(params, init))
  }

  override gtfsRidesListGet(params: GtfsRidesListGetRequest = {}, init?: Init) {
    return serve(gtfsRides, params, init, () => super.gtfsRidesListGet(params, init))
  }

  override gtfsRideStopsListGet(params: GtfsRideStopsListGetRequest = {}, init?: Init) {
    return serve(gtfsRideStops, params, init, () => super.gtfsRideStopsListGet(params, init))
  }

  override gtfsStopsGetGet(params: GtfsStopsGetGetRequest, init?: Init) {
    return serve(gtfsStop, params, init, () => super.gtfsStopsGetGet(params, init))
  }
}
