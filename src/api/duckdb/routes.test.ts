import { describe, expect, it } from 'vitest'
import { gtfs } from './gtfs'
import { siri } from './siri'

describe('Stride list queries', () => {
  it('batches map rides in a projected location scan and caps each ride separately', () => {
    const { sql, values } = siri['/single_line_map/locations'](
      new URLSearchParams({
        siri_rides__ids: '2262;5;2026-12-15-37517515,2262;5;2026-12-15-585258376',
        recorded_at_time_from: '2026-12-15T12:00:00Z',
        recorded_at_time_to: '2026-12-15T12:01:00Z',
        lon__greater_or_equal: '34',
        lon__lower_or_equal: '36.3',
        lat__greater_or_equal: '29',
        lat__lower_or_equal: '33.5',
      }),
    )
    expect(sql).toContain('WHERE location.siri_ride_id IN (?,?)')
    expect(sql).toContain('PARTITION BY location.siri_ride_id')
    expect(sql).toContain('<= 10000')
    expect(sql).not.toMatch(/join\s/i)
    expect(values).toEqual([
      '2262;5;2026-12-15-37517515',
      '2262;5;2026-12-15-585258376',
      '2026-12-15T12:00:00Z',
      '2026-12-15T12:01:00Z',
      34,
      36.3,
      29,
      33.5,
    ])
  })

  it('queries raw vehicle locations with ride details without reading ride stops', () => {
    const params = new URLSearchParams({
      recorded_at_time_from: '2026-12-15T12:00:00Z',
      recorded_at_time_to: '2026-12-15T12:01:00Z',
    })
    const { sql, values } = siri['/siri_vehicle_locations/list'](params)
    expect(sql).toContain('join siri_ride on siri_ride.id = siri_vehicle_location.siri_ride_id')
    expect(sql).not.toContain('join siri_ride_stop ')
    expect(sql).toContain('siri_ride__scheduled_start_time')
    expect(values).toEqual(['2026-12-15T12:00:00Z', '2026-12-15T12:01:00Z', 100, 0])
  })

  it('accepts the operator picker limit for a single date', () => {
    const params = new URLSearchParams('date_from=2026-12-15&date_to=2026-12-15&limit=100000')
    expect(gtfs['/gtfs_agencies/list'](params).values).toEqual([
      '2026-12-15',
      '2026-12-15',
      100000,
      0,
    ])
  })

  it('binds related filters and applies a stable sort', () => {
    const { sql, values } = gtfs['/gtfs_rides/list'](
      new URLSearchParams({
        gtfs_route__line_refs: '1,2',
        journey_ref_prefix: "x' OR TRUE",
        order_by: 'start_time desc',
        limit: '5',
        offset: '1',
      }),
    )
    expect(sql).not.toContain("x' OR TRUE")
    expect(sql).toContain('gtfs_route.line_ref in (?,?)')
    expect(sql).toContain('gtfs_ride."start_time" desc nulls first, gtfs_ride.id desc')
    expect(values).toEqual(["x' OR TRUE%", '1', '2', 5, 1])
  })

  it('counts all matching rides without pagination', () => {
    const { sql, values } = siri['/siri_rides/list'](
      new URLSearchParams('get_count=true&vehicle_refs=4,5&limit=1'),
    )
    expect(sql).toContain('count(*)')
    expect(sql).not.toContain('limit')
    expect(values).toEqual(['4', '5'])
  })

  it.each(['limit=15001', 'offset=-1', 'order_by=id desc,random()', 'order_by=unknown'])(
    'rejects invalid parameters %s',
    (input) => {
      expect(() => siri['/siri_routes/list'](new URLSearchParams(input))).toThrow(RangeError)
    },
  )
})

describe('Stride route contracts', () => {
  const routes = { ...gtfs, ...siri }
  const resources = [
    'gtfs_route',
    'gtfs_stop',
    'gtfs_ride',
    'gtfs_ride_stop',
    'siri_route',
    'siri_stop',
    'siri_snapshot',
    'siri_ride',
    'siri_ride_stop',
    'siri_vehicle_location',
  ]
  it.each(resources)('binds the requested %s ID and requires it', (table) => {
    const get = routes['/' + table + 's/get']
    const { sql, values } = get(new URLSearchParams({ id: 'ride-3' }))
    expect(sql).toContain('from ' + table + ' where id = ?')
    expect(values).toEqual(['ride-3'])
    expect(() => get(new URLSearchParams())).toThrow(RangeError)
  })

  it.each(resources)('returns the first page of %s records by default', (table) => {
    const list = routes['/' + table + 's/list']
    const { sql, values } = list(new URLSearchParams())
    expect(sql).toContain('from ' + table + ' ')
    expect(sql).toContain('limit ? offset ?')
    expect(values).toEqual([100, 0])
  })

  it('selects distinct agencies within the date range', () => {
    const { sql, values } = gtfs['/gtfs_agencies/list'](
      new URLSearchParams('date_from=2026-12-12&date_to=2026-12-14'),
    )
    expect(sql).toContain('select distinct date, operator_ref, agency_name from gtfs_route')
    expect(values).toEqual(['2026-12-12', '2026-12-14', 100, 0])
  })
})
