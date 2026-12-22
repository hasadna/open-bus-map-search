import { Configuration, FetchError } from '@hasadna/open-bus-api-client'
import { civilDate, civilDateToApiDate } from 'src/model/time/civilDate'
import { setDuckdbDataLayerSelected } from './selection'
import { DuckdbGtfsApi } from './strideApis'
import { surrogateId } from './surrogateIds'

const runtime = vi.hoisted(() => ({
  missingDayFiles: vi.fn<(files: unknown[]) => Promise<string[]>>(),
  queryRows: vi.fn<(sql: string) => Promise<Record<string, unknown>[]>>(),
}))
vi.mock('./runtime', () => runtime)

const API_ROUTE = {
  id: 10121534,
  date: '2026-12-20',
  line_ref: 1,
  operator_ref: 25,
  route_short_name: '1',
}
const BUCKET_ROUTE = { ...API_ROUTE, id: '2026-12-20:1' }

const fetchApi = vi.fn<typeof fetch>()
const api = new DuckdbGtfsApi(new Configuration({ basePath: 'https://stride.example', fetchApi }))

const day = civilDateToApiDate(civilDate('2026-12-20')!)
const routesOfTheDay = { dateFrom: day, dateTo: day, operatorRefs: '25' }

beforeEach(() => {
  fetchApi.mockImplementation(() =>
    Promise.resolve(
      new Response(JSON.stringify([API_ROUTE]), {
        headers: { 'Content-Type': 'application/json' },
      }),
    ),
  )
  runtime.missingDayFiles.mockResolvedValue([])
  runtime.queryRows.mockResolvedValue([BUCKET_ROUTE])
})

afterEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
})

describe('DuckdbGtfsApi', () => {
  it('asks the API when the data layer is not selected', async () => {
    const [route] = await api.gtfsRoutesListGet(routesOfTheDay)
    expect(route.id).toBe(10121534)
    expect(runtime.queryRows).not.toHaveBeenCalled()
  })

  describe('when selected', () => {
    beforeEach(() => setDuckdbDataLayerSelected(true))

    it('answers from the bucket', async () => {
      const [route] = await api.gtfsRoutesListGet(routesOfTheDay)
      expect(route.id).toBe(surrogateId('gtfs_route', '2026-12-20:1'))
      expect(route.date).toEqual(new Date('2026-12-20'))
      expect(runtime.queryRows.mock.calls[0][0]).toContain('r.operator_ref IN (25)')
      expect(fetchApi).not.toHaveBeenCalled()
    })

    it('asks the API for a day the bucket does not have', async () => {
      runtime.missingDayFiles.mockResolvedValue([
        's3://databus-duckdb/gtfs_route/2026/12/20.parquet',
      ])
      const [route] = await api.gtfsRoutesListGet(routesOfTheDay)
      expect(route.id).toBe(10121534)
      expect(runtime.queryRows).not.toHaveBeenCalled()
    })

    it('asks the API for a request it cannot answer the same way', async () => {
      await api.gtfsRoutesListGet({ ...routesOfTheDay, orderBy: 'route_name asc' })
      expect(fetchApi).toHaveBeenCalledOnce()
      expect(runtime.missingDayFiles).not.toHaveBeenCalled()
    })

    it('asks the API when DuckDB fails', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      runtime.queryRows.mockRejectedValue(new Error('HTTP 503'))
      const [route] = await api.gtfsRoutesListGet(routesOfTheDay)
      expect(route.id).toBe(10121534)
      expect(warn).toHaveBeenCalledOnce()
    })

    it('answers a reversed range without reading anything', async () => {
      const dayBefore = civilDateToApiDate(civilDate('2026-12-19')!)
      await expect(api.gtfsRoutesListGet({ dateFrom: day, dateTo: dayBefore })).resolves.toEqual([])
      expect(runtime.missingDayFiles).not.toHaveBeenCalled()
      expect(fetchApi).not.toHaveBeenCalled()
    })

    it('rejects an aborted request the way the api-client does', async () => {
      const controller = new AbortController()
      controller.abort()
      const request = api.gtfsRoutesListGet(routesOfTheDay, { signal: controller.signal })
      await expect(request).rejects.toBeInstanceOf(FetchError)
      await expect(request).rejects.toHaveProperty('cause.name', 'AbortError')
      expect(runtime.queryRows).not.toHaveBeenCalled()
    })
  })

  describe('a request naming ids issued by the data layer', () => {
    const stopId = surrogateId('gtfs_stop', '2026-12-20:38841')
    const stopRow = {
      id: '2026-12-20:38841',
      date: '2026-12-20',
      code: 38841,
      name: 'א',
      city: 'ב',
    }

    it('is answered from the bucket even after the layer is switched off', async () => {
      runtime.queryRows.mockResolvedValue([stopRow])
      await expect(api.gtfsStopsGetGet({ id: stopId })).resolves.toMatchObject({
        id: stopId,
        code: 38841,
      })
      expect(fetchApi).not.toHaveBeenCalled()
    })

    it('fails rather than sending the id to the API', async () => {
      runtime.missingDayFiles.mockResolvedValue([
        's3://databus-duckdb/gtfs_stop/2026/12/20.parquet',
      ])
      await expect(api.gtfsStopsGetGet({ id: stopId })).rejects.toThrow(/has no/)
      runtime.missingDayFiles.mockResolvedValue([])
      runtime.queryRows.mockRejectedValue(new Error('HTTP 503'))
      await expect(api.gtfsStopsGetGet({ id: stopId })).rejects.toThrow('HTTP 503')
      await expect(api.gtfsStopsGetGet({ id: -999999 })).rejects.toThrow(/not a gtfs_stop id/)
      expect(fetchApi).not.toHaveBeenCalled()
    })
  })
})
