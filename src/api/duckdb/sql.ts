import { type CivilDate, civilDate } from 'src/model/time/civilDate'

/** A request this layer cannot answer the way the Stride API would. It goes to the API. */
export class UnsupportedRequest extends Error {}

export const sqlString = (value: string) => `'${value.replaceAll("'", "''")}'`

export const sqlDate = (day: CivilDate) => `DATE '${day}'`

export function sqlInstant(instant: Date) {
  if (Number.isNaN(instant.getTime())) throw new UnsupportedRequest('invalid date-time')
  return `TIMESTAMPTZ '${instant.toISOString()}'`
}

/** The day the api-client sends for a date-only parameter: the UTC date of the `Date`. */
export function apiDay(value: Date): CivilDate {
  const day = Number.isNaN(value.getTime()) ? null : civilDate(value.toISOString().slice(0, 10))
  if (!day) throw new UnsupportedRequest('invalid date')
  return day
}

export const MAX_LIST_ITEMS = 1000

/** A comma-separated filter, split the way the Stride API splits it. */
export function listValues(value: string) {
  const values = value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '')
  if (values.length > MAX_LIST_ITEMS) {
    throw new UnsupportedRequest(`more than ${MAX_LIST_ITEMS} items in a list`)
  }
  return values
}

export function inIntegers(column: string, value: string) {
  const values = listValues(value).map(Number)
  if (values.length === 0) return undefined
  if (!values.every(Number.isInteger)) throw new UnsupportedRequest(`${column}: not integers`)
  return `${column} IN (${values.join(', ')})`
}

export const inStrings = (column: string, values: string[]) =>
  `${column} IN (${values.map(sqlString).join(', ')})`

/** PostgreSQL's LIKE escapes with a backslash by default; DuckDB's has no escape unless told. */
export const like = (column: string, pattern: string) =>
  `${column} LIKE ${sqlString(pattern)} ESCAPE '\\'`

export function whereClause(conditions: (string | undefined)[]) {
  const present = conditions.filter((condition) => condition !== undefined)
  return present.length > 0 ? `WHERE ${present.join('\n  AND ')}` : ''
}

export interface SortColumn {
  /** One expression, or several for a key that sorts like a tuple. */
  sql: string[]
  /** Text sorts the way production's PostgreSQL collation does; see `sortKeys`. */
  text?: boolean
}

/**
 * Production sorts text with glibc's collation, which compares letters and digits first,
 * ignoring case and telling no Hebrew final letter from its regular form, and looks at the rest
 * only to break ties. DuckDB compares bytes, so a text key is sorted by its letters and digits
 * folded that way, then by the whole string. NULLs go where PostgreSQL puts them: last when
 * ascending, first when descending.
 */
export function sortKeys({ sql, text }: SortColumn, descending: boolean) {
  const direction = descending ? 'DESC NULLS FIRST' : 'ASC NULLS LAST'
  return sql.flatMap((expression) =>
    text
      ? [
          `translate(lower(regexp_replace(${expression}, '[^\\p{L}\\p{N}]', '', 'g')), 'ךםןףץ', 'כמנפצ') ${direction}`,
          `${expression} ${direction}`,
        ]
      : [`${expression} ${direction}`],
  )
}

/**
 * `order_by` the way the Stride API reads it: comma-separated `field [direction]`, where any
 * direction but `desc` sorts ascending, only the row's own columns can be named, and `id desc`
 * is appended unless `id` is already one of the keys.
 */
export function orderByClause(
  orderBy: string,
  columns: Record<string, SortColumn> & { id: SortColumn },
) {
  const keys: string[] = []
  let ordersById = false
  for (const item of orderBy.split(',')) {
    const words = item.trim().split(/\s+/).filter(Boolean)
    if (words.length === 0) continue
    const [field, direction] = words
    if (words.length > 2 || !Object.hasOwn(columns, field)) {
      throw new UnsupportedRequest(`cannot order by "${item.trim()}"`)
    }
    if (field === 'id') ordersById = true
    keys.push(...sortKeys(columns[field], direction === 'desc'))
  }
  if (!ordersById) keys.push(...sortKeys(columns.id, true))
  return `ORDER BY ${keys.join(', ')}`
}

export const DEFAULT_LIMIT = 100
export const MAX_LIMIT = 15000

/** A missing or zero limit means the API's default of 100 rows. */
export function pageClause(limit?: number, offset?: number, maxLimit = MAX_LIMIT) {
  const rows = limit || DEFAULT_LIMIT
  const skip = offset || 0
  if (!Number.isInteger(rows) || rows < 0 || rows > maxLimit) {
    throw new UnsupportedRequest(`limit ${limit}`)
  }
  if (!Number.isInteger(skip) || skip < 0) throw new UnsupportedRequest(`offset ${offset}`)
  return skip > 0 ? `LIMIT ${rows} OFFSET ${skip}` : `LIMIT ${rows}`
}
