import {
  AggregationsApi,
  ComplaintsApi,
  Configuration,
  GovernmentTransportationApi,
  GtfsApi,
  HealthApi,
  IssuesApi,
  SiriApi,
  UserCasesApi,
} from '@hasadna/open-bus-api-client'
import { setStrideLiteApiBasePath, strideApiBasePath, strideBackend } from './strideLite'

export const STRIDE_API_BASE_PATH = strideApiBasePath()
let requests = new AbortController()

function strideConfiguration() {
  const backend = strideBackend()
  const { signal } = requests
  return new Configuration({
    basePath: strideApiBasePath(),
    fetchApi: async (input, init) => {
      const options = {
        ...init,
        signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
      }
      if (backend !== 'duckdb') return fetch(input, options)
      const { duckdbFetch } = await import('./duckdb/client')
      options.signal.throwIfAborted()
      return duckdbFetch(input instanceof Request ? input.url : String(input), options)
    },
  })
}

export const STRIDE_API_CONFIG = strideConfiguration()

/** Apply a runtime backend change to the shared config used by all generated API clients. */
export const applyStrideApiBasePath = (basePath?: string): void => {
  if (basePath !== undefined) setStrideLiteApiBasePath(basePath)
  requests.abort()
  requests = new AbortController()
  STRIDE_API_CONFIG.config = strideConfiguration()
  window.dispatchEvent(new Event('stride-backend-change'))
}

export const AGGREGATIONS_API = new AggregationsApi(STRIDE_API_CONFIG)
export const GTFS_API = new GtfsApi(STRIDE_API_CONFIG)
export const SIRI_API = new SiriApi(STRIDE_API_CONFIG)
export const USER_CASE_API = new UserCasesApi(STRIDE_API_CONFIG)

const BACKEND_API_BASE_PATH = process.env.VITE_BACKEND_API
const BACKEND_API_CONFIG = new Configuration({ basePath: BACKEND_API_BASE_PATH })

export const HEALTH_API = new HealthApi(BACKEND_API_CONFIG)
export const ISSUES_API = new IssuesApi(BACKEND_API_CONFIG)
export const COMPLAINTS_API = new ComplaintsApi(BACKEND_API_CONFIG)
export const GOVERNMENT_TRANSPORTATION_API = new GovernmentTransportationApi(BACKEND_API_CONFIG)

export const MAX_HITS_COUNT = 16
