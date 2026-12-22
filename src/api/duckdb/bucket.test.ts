import { civilDate } from 'src/model/time/civilDate'
import {
  connectionSetupStatements,
  dayFile,
  daysBetween,
  MAX_DAYS,
  missingFiles,
  readDays,
} from './bucket'
import { UnsupportedRequest } from './sql'

const day = (value: string) => civilDate(value)!

describe('connectionSetupStatements', () => {
  it('points DuckDB at the shipped extensions before loading httpfs', () => {
    expect(connectionSetupStatements('https://example.org/duckdb-extensions')).toEqual([
      "SET custom_extension_repository = 'https://example.org/duckdb-extensions'",
      'LOAD httpfs',
      "SET s3_region = 'us-east-1'",
      "SET s3_url_style = 'vhost'",
    ])
  })
})

describe('day files', () => {
  it('follows the <dataset>/YYYY/MM/DD.parquet layout', () => {
    expect(dayFile('gtfs_route', day('2026-12-20'))).toBe(
      's3://databus-duckdb/gtfs_route/2026/12/20.parquet',
    )
  })

  it('reads exactly the named days', () => {
    expect(readDays({ dataset: 'gtfs_stop', days: [day('2026-12-19'), day('2026-12-20')] })).toBe(
      "read_parquet(['s3://databus-duckdb/gtfs_stop/2026/12/19.parquet', " +
        "'s3://databus-duckdb/gtfs_stop/2026/12/20.parquet'])",
    )
  })
})

describe('daysBetween', () => {
  it('includes both ends and crosses month and year boundaries', () => {
    expect(daysBetween(day('2026-12-30'), day('2027-01-02'))).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
    ])
  })

  it('counts calendar days across a DST change', () => {
    expect(daysBetween(day('2026-03-26'), day('2026-03-28'))).toHaveLength(3)
  })

  it('is empty for a reversed range', () => {
    expect(daysBetween(day('2026-12-20'), day('2026-12-19'))).toEqual([])
  })

  it(`leaves ranges longer than ${MAX_DAYS} days to the API`, () => {
    expect(daysBetween(day('2026-12-01'), day('2026-12-31'))).toHaveLength(MAX_DAYS)
    expect(() => daysBetween(day('2026-12-01'), day('2027-01-01'))).toThrow(UnsupportedRequest)
  })
})

describe('missingFiles', () => {
  it('lists the needed day files the bucket does not have', () => {
    const available = new Set([
      's3://databus-duckdb/gtfs_route/2026/12/20.parquet',
      's3://databus-duckdb/gtfs_ride/2026/12/20.parquet',
    ])
    expect(
      missingFiles(available, [
        { dataset: 'gtfs_route', days: [day('2026-12-20'), day('2026-12-21')] },
        { dataset: 'gtfs_ride', days: [day('2026-12-20')] },
      ]),
    ).toEqual(['s3://databus-duckdb/gtfs_route/2026/12/21.parquet'])
  })
})
