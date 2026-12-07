import { formatCell, setupStatements, suggest, VEHICLE_LOCATIONS_VIEW, wordAt } from './sql'

describe('setupStatements', () => {
  it('loads extensions from the given repository before creating the view', () => {
    const statements = setupStatements('https://example.org/duckdb-extensions')
    expect(statements[0]).toBe(
      "SET custom_extension_repository = 'https://example.org/duckdb-extensions'",
    )
    expect(statements.indexOf('LOAD httpfs')).toBeLessThan(statements.length - 1)
    expect(statements.at(-1)).toContain(`CREATE VIEW ${VEHICLE_LOCATIONS_VIEW}`)
    expect(statements.at(-1)).toContain("read_parquet('s3://databus-duckdb/transit_*.parquet')")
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

  it('offers the view name', () => {
    expect(suggest('siri', candidates)).toEqual([VEHICLE_LOCATIONS_VIEW])
  })

  it('offers nothing for an empty prefix or a word already complete', () => {
    expect(suggest('', candidates)).toEqual([])
    expect(suggest('line_ref', candidates)).toEqual([])
  })
})
