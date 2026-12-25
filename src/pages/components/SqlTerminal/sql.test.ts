import { formatCell, setupStatements, suggest, wordAt } from './sql'

describe('setupStatements', () => {
  const statements = setupStatements('https://example.org/duckdb-extensions')
  const views = statements.filter((statement) => statement.startsWith('CREATE VIEW'))

  it('loads extensions from the given repository before creating the views', () => {
    expect(statements[0]).toBe(
      "SET custom_extension_repository = 'https://example.org/duckdb-extensions'",
    )
    expect(statements.indexOf('LOAD httpfs')).toBeLessThan(statements.indexOf(views[0]))
  })

  it('exposes each pipeline dataset as a view over all of its YYYY/MM/DD.parquet days', () => {
    const datasets = [
      'gtfs_agency',
      'gtfs_calendar',
      'gtfs_ride',
      'gtfs_ride_stop',
      'gtfs_route',
      'gtfs_routes',
      'gtfs_stop',
      'gtfs_stop_mot_id',
      'gtfs_stop_times',
      'gtfs_stops',
      'gtfs_trips',
      'siri_ride',
      'siri_ride_durations',
      'siri_ride_gtfs_ride',
      'siri_ride_stop',
      'siri_ride_stop_gtfs_stop',
      'siri_route',
      'siri_stop',
      'siri_vehicle_location',
      'siri_vehicle_location_distance_from_gtfs_stop',
    ]
    expect(views).toEqual(
      datasets.map(
        (name) =>
          `CREATE VIEW ${name} AS SELECT * FROM read_parquet('s3://databus-duckdb/${name}/*/*/*.parquet')`,
      ),
    )
  })
})

describe('formatCell', () => {
  it('prints NULL for missing values', () => {
    expect(formatCell(null, 'Utf8')).toBe('NULL')
    expect(formatCell(undefined, 'Utf8')).toBe('NULL')
  })

  it('prints timestamps as ISO instants and dates as calendar days', () => {
    const ms = Date.UTC(2026, 10, 28, 21, 30)
    expect(formatCell(ms, 'Timestamp<MICROSECOND, UTC>')).toBe('2026-11-28T21:30:00.000Z')
    expect(formatCell(Date.UTC(2026, 10, 28), 'Date32<DAY>')).toBe('2026-11-28')
  })

  it('prints bigints and nested values without throwing', () => {
    expect(formatCell(12345678901234567890n, 'Int64')).toBe('12345678901234567890')
    expect(formatCell({ id: 1n, tags: ['a'] }, 'Struct')).toBe('{"id":"1","tags":["a"]}')
  })

  it('prints plain numbers as they are', () => {
    expect(formatCell(32.07, 'Float64')).toBe('32.07')
  })
})

describe('wordAt', () => {
  it('finds the identifier being typed before the caret', () => {
    expect(wordAt('SELECT line_r FROM x', 13)).toEqual({ start: 7, prefix: 'line_r' })
    expect(wordAt('SELECT ', 7)).toEqual({ start: 7, prefix: '' })
    expect(wordAt('count(veh', 9)).toEqual({ start: 6, prefix: 'veh' })
  })

  it('stays fast on a long word that ends before the caret', { timeout: 1000 }, () => {
    const text = `SELECT '${'a'.repeat(100_000)}' `
    expect(wordAt(text, text.length)).toEqual({ start: text.length, prefix: '' })
  })
})

describe('suggest', () => {
  const candidates = {
    columns: ['line_ref', 'latitude', 'longitude'],
    functions: ['last', 'list', 'lower'],
  }

  it('offers columns before keywords before functions, ignoring case', () => {
    expect(suggest('L', candidates)).toEqual([
      'latitude',
      'line_ref',
      'longitude',
      'LEFT',
      'LIKE',
      'LIMIT',
      'last',
      'list',
      'lower',
    ])
  })

  it('offers the view names', () => {
    expect(suggest('siri_v', candidates)).toEqual([
      'siri_vehicle_location',
      'siri_vehicle_location_distance_from_gtfs_stop',
    ])
  })

  it('offers nothing for an empty prefix or a word already complete', () => {
    expect(suggest('', candidates)).toEqual([])
    expect(suggest('line_ref', candidates)).toEqual([])
  })
})
