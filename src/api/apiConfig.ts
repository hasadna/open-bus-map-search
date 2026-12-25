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
import { setStrideLiteApiBasePath, strideApiBasePath } from './strideLite'
import { strideParquetFetch } from './strideParquet/fetchApi'

export const STRIDE_API_BASE_PATH = strideApiBasePath()
export const STRIDE_API_CONFIG = new Configuration({
  basePath: STRIDE_API_BASE_PATH,
  fetchApi: strideParquetFetch,
})

/** Apply a runtime backend change to the shared config used by all generated API clients. */
export const applyStrideApiBasePath = (basePath?: string): void => {
  if (basePath !== undefined) setStrideLiteApiBasePath(basePath)
  STRIDE_API_CONFIG.config = new Configuration({
    basePath: strideApiBasePath(),
    fetchApi: strideParquetFetch,
  })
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
