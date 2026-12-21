import {
  type SiriVehicleLocationWithRelatedPydanticModel,
  SiriVehicleLocationWithRelatedPydanticModelFromJSON,
} from '@hasadna/open-bus-api-client'
import { SIRI_API, STRIDE_API_CONFIG } from './apiConfig'
import type { StrideBackend } from './strideLite'

const LOCATION_LIMIT = 10000
const bounds = {
  latGreaterOrEqual: 29,
  latLowerOrEqual: 33.5,
  lonGreaterOrEqual: 34,
  lonLowerOrEqual: 36.3,
}

export async function getSingleLineMapLocations(
  backend: StrideBackend,
  rideIds: string[],
  from: Date,
  to: Date,
  signal: AbortSignal,
) {
  const siriRidesIds = rideIds.join(',')
  if (backend === 'duckdb') {
    const params = new URLSearchParams({
      siri_rides__ids: siriRidesIds,
      recorded_at_time_from: from.toISOString(),
      recorded_at_time_to: to.toISOString(),
      lat__greater_or_equal: String(bounds.latGreaterOrEqual),
      lat__lower_or_equal: String(bounds.latLowerOrEqual),
      lon__greater_or_equal: String(bounds.lonGreaterOrEqual),
      lon__lower_or_equal: String(bounds.lonLowerOrEqual),
    })
    const fetchApi = STRIDE_API_CONFIG.fetchApi
    if (!fetchApi) throw new Error('DuckDB transport is unavailable')
    const response = await fetchApi(`/single_line_map/locations?${params}`, { signal })
    if (!response.ok) throw new Error(`Map locations request failed (${response.status})`)
    const rows = (await response.json()) as unknown[]
    return rows.map(SiriVehicleLocationWithRelatedPydanticModelFromJSON)
  }

  const locations: SiriVehicleLocationWithRelatedPydanticModel[] = []
  const counts = new Map(rideIds.map((id) => [id, 0]))
  for (let offset = 0; ; offset += LOCATION_LIMIT) {
    signal.throwIfAborted()
    const page = await SIRI_API.siriVehicleLocationsListGet(
      {
        siriRidesIds,
        recordedAtTimeFrom: from,
        recordedAtTimeTo: to,
        ...bounds,
        orderBy: 'recorded_at_time asc,id desc',
        limit: LOCATION_LIMIT,
        offset,
        getCount: false,
      },
      { signal },
    )
    for (const location of page) {
      const id = String(location.siriRideId)
      const count = counts.get(id)
      if (count === undefined || count >= LOCATION_LIMIT) continue
      counts.set(id, count + 1)
      locations.push(location)
    }
    if (page.length < LOCATION_LIMIT || [...counts.values()].every((n) => n === LOCATION_LIMIT))
      break
  }
  return locations
}
