import { addDays, type CivilDate } from 'src/model/time/civilDate'
import { sqlString, UnsupportedRequest } from './sql'

export const BUCKET = 's3://databus-duckdb'

export const BUCKET_DAY_FILES = `${BUCKET}/*/*/*/*.parquet`

export function connectionSetupStatements(extensionRepository: string) {
  return [
    `SET custom_extension_repository = '${extensionRepository}'`,
    'LOAD httpfs',
    "SET s3_region = 'us-east-1'",
    "SET s3_url_style = 'vhost'",
  ]
}

export type Dataset = 'gtfs_route' | 'gtfs_ride' | 'gtfs_ride_stop' | 'gtfs_stop'

export interface DayFiles {
  dataset: Dataset
  days: CivilDate[]
}

export const dayFile = (dataset: Dataset, day: CivilDate) =>
  `${BUCKET}/${dataset}/${day.replaceAll('-', '/')}.parquet`

/**
 * Names the day files outright rather than going through a view over every day: such a view
 * makes DuckDB list the dataset and read the footer of each of its files before it can filter.
 */
export const readDays = ({ dataset, days }: DayFiles) =>
  `read_parquet([${days.map((day) => sqlString(dayFile(dataset, day))).join(', ')}])`

/** Each day is another file to download, so longer ranges stay with the API. */
export const MAX_DAYS = 31

/** Both ends included; empty when `from` is after `to`. */
export function daysBetween(from: CivilDate, to: CivilDate) {
  const days: CivilDate[] = []
  for (let day = from; day <= to; day = addDays(day, 1)) {
    if (days.length === MAX_DAYS) throw new UnsupportedRequest(`more than ${MAX_DAYS} days`)
    days.push(day)
  }
  return days
}

export const missingFiles = (available: ReadonlySet<string>, needed: DayFiles[]) =>
  needed.flatMap(({ dataset, days }) =>
    days.map((day) => dayFile(dataset, day)).filter((file) => !available.has(file)),
  )
