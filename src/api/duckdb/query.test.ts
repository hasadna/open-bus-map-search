import { describe, expect, it, vi } from 'vitest'
import { selectFiles, withSources } from './query'

describe('DuckDB daily files', () => {
  it('filters location files by all parts of a single composite ride ID across midnight', async () => {
    const listing = '<ListBucketResult>' + ['14', '15', '16'].map(day =>
      `<Key>siri_vehicle_location/2026/12/${day}.parquet</Key>`).join('') + '</ListBucketResult>'
    const fetchFiles = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(listing))
    try {
      const sql = 'select * from siri_vehicle_location'
      const params = new URLSearchParams({
        siri_rides__ids: '2262;5;2026-12-15-37517515',
        recorded_at_time_from: '2026-12-14T23:59:00Z',
        recorded_at_time_to: '2026-12-15T00:01:00Z',
      })
      const query = await withSources(sql, params)
      expect(query).toContain("WHERE data_frame_ref = '2026-12-15' AND dated_vehicle_journey_ref = '37517515'")
      expect(query).toContain("AND line_ref = '2262' AND operator_ref = '5'")
      expect(query).toContain('siri_vehicle_location/2026/12/14.parquet')
      expect(query).toContain('siri_vehicle_location/2026/12/15.parquet')
      expect(query).not.toContain('siri_vehicle_location/2026/12/16.parquet')
      params.set('siri_rides__ids', '2262;5;2026-12-15-37517515,2262;5;2026-12-15-585258376')
      expect(await withSources(sql, params)).not.toContain('WHERE data_frame_ref')
    } finally {
      fetchFiles.mockRestore()
    }
  })

  const files = ['12', '13', '14', '15'].map(day => 'gtfs_route/2026/12/' + day + '.parquet')
  const locationFiles = files.map(path => path.replace('gtfs_route', 'siri_vehicle_location'))

  it('reads only the UTC day for a one-minute location request with an offset', () => {
    expect(selectFiles(locationFiles, new URLSearchParams({
      recorded_at_time_from: '2026-12-15T00:00:00+02:00',
      recorded_at_time_to: '2026-12-15T00:01:00+02:00',
    }))).toEqual([locationFiles[2]])
  })

  it('includes both UTC days when the inclusive location range reaches midnight', () => {
    expect(selectFiles(locationFiles, new URLSearchParams({
      recorded_at_time_from: '2026-12-14T23:59:00Z',
      recorded_at_time_to: '2026-12-15T00:00:00Z',
    }))).toEqual(locationFiles.slice(2))
  })

  it('selects only the UTC days in the 24-hour heatmap window', () => {
    expect(selectFiles(locationFiles, new URLSearchParams({
      recorded_from: '2026-12-14T00:00:00+02:00',
    }))).toEqual(locationFiles.slice(1, 3))
  })

  it('includes the next UTC day when the heatmap window ends at midnight', () => {
    expect(selectFiles(locationFiles, new URLSearchParams({
      recorded_from: '2026-12-14T02:00:00+02:00',
    }))).toEqual(locationFiles.slice(2))
  })

  it('limits route queries to the inclusive date range', () => {
    expect(selectFiles(files, new URLSearchParams('date_from=2026-12-13&date_to=2026-12-14')))
      .toEqual(files.slice(1, 3))
  })

  it('uses the service date in a composite key', () => {
    expect(selectFiles(files, new URLSearchParams('id=2026-12-14:138'))).toEqual([files[2]])
  })

  it('includes adjacent files for timestamps near midnight', () => {
    expect(selectFiles(files, new URLSearchParams('start_time_from=2026-12-13T00:00:00Z&start_time_to=2026-12-13T01:00:00Z')))
      .toEqual(files.slice(0, 3))
  })

  it('does not substitute a different day when the requested date is missing', () => {
    expect(selectFiles(files, new URLSearchParams('date_from=2026-12-17'))).toEqual([])
  })
})
