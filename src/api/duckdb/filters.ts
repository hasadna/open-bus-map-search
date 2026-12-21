import type { Query } from './query'

export type Routes = Record<string, (params: URLSearchParams) => Query>

export function wantsCount(params: URLSearchParams) {
  return /^(true|1|yes|on)$/i.test(params.get('get_count') ?? '')
}

export function page(params: URLSearchParams, maxLimit = 15000, defaultLimit = 100) {
  const limit = Number(params.get('limit') ?? defaultLimit)
  const offset = Number(params.get('offset') ?? 0)
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > maxLimit ||
    !Number.isSafeInteger(offset) ||
    offset < 0
  ) {
    throw new RangeError('Invalid limit or offset')
  }
  return [limit, offset]
}

function orderBy(params: URLSearchParams, table: string, columns: string[]) {
  const defaultOrder = ['siri_ride_stop', 'gtfs_stop'].includes(table) ? 'id desc' : 'id asc'
  const order = table === 'gtfs_stop' ? defaultOrder : (params.get('order_by') ?? defaultOrder)
  const fields = order
    .split(',')
    .filter((part) => part.trim())
    .map((part) => {
      const [name, direction = 'asc', extra] = part.trim().toLowerCase().split(/\s+/)
      if (!columns.includes(name) || !['asc', 'desc'].includes(direction) || extra) {
        throw new RangeError('Invalid order_by')
      }
      return `${table}."${name}" ${direction} nulls ${direction === 'asc' ? 'last' : 'first'}`
    })
  if (!fields.some((field) => field.startsWith(`${table}."id"`))) fields.push(`${table}.id desc`)
  return fields.join(', ')
}

interface Related {
  joins: string
  extra?: string
  fields: Record<string, string>
}

export function endpoints(
  table: string,
  fields: string,
  filters: string,
  related?: Related,
): Routes {
  const columns = fields.split(' ')
  const projection = columns.map((name) => `${table}."${name}"`)
  if (related?.extra) projection.push(related.extra)
  for (const [source, names] of Object.entries(related?.fields ?? {})) {
    const prefix = source === 'siri_vehicle_location' ? 'nearest_siri_vehicle_location' : source
    for (const name of names.split(' '))
      projection.push(`${source}."${name}" as ${prefix}__${name}`)
  }

  return {
    [`/${table}s/get`]: (params) => {
      const id = params.get('id')
      if (!id) throw new RangeError('Invalid id')
      return {
        sql: `select ${columns.map((name) => `"${name}"`).join(',')} from ${table} where id = ?`,
        values: [id],
      }
    },
    [`/${table}s/list`]: (params) => {
      const where: string[] = []
      const values: Query['values'] = []
      for (const key of filters.split(/\s+/)) {
        const raw = params.get(key)
        if (!raw) continue
        const list = /(_refs|_ids|__ids|^codes)$/.test(key)
        const name = key
          .replace(/(__greater_or_equal|__lower_or_equal|_from|_to|_prefix|_contains)$/, '')
          .replace('schedualed', 'scheduled')
          .replace(/^siri_(route|ride)s__/, 'siri_$1__')
          .replace(/^siri_vehicle_location_ids$/, 'ids')
        const parts = (list ? name.slice(0, -1) : name).split('__')
        const field = parts.length === 1 ? `${table}.${parts[0]}` : parts.join('.')
        if (list) {
          const items = raw.split(',').map((value) => value.trim())
          if (items.length > 1000) throw new RangeError('Too many items')
          where.push(`${field} in (${items.map(() => '?').join(',')})`)
          values.push(...items)
        } else if (key.endsWith('_contains') || key.endsWith('_prefix')) {
          where.push(`cast(${field} as varchar) like ?`)
          values.push((key.endsWith('_contains') ? '%' : '') + raw + '%')
        } else {
          const operator = /(_from|__greater_or_equal)$/.test(key)
            ? '>='
            : /(_to|__lower_or_equal)$/.test(key)
              ? '<='
              : '='
          const targets = name === 'gtfs_date' ? ['gtfs_stop.date', 'gtfs_route.date'] : [field]
          for (const target of targets) {
            where.push(`${target} ${operator} ?`)
            values.push(raw)
          }
        }
      }
      const count = wantsCount(params)
      let sql = `select ${count ? 'count(*) as count' : projection.join(', ')} from ${table} ${related?.joins ?? ''}`
      if (where.length) sql += ' where ' + where.join(' and ')
      if (!count) {
        sql += ` order by ${orderBy(params, table, columns)} limit ? offset ?`
        values.push(...page(params))
      }
      return { sql, values }
    },
  }
}

export function prefixed(table: string, filters: string) {
  return filters
    .split(/\s+/)
    .map((filter) => `${table}__${filter}`)
    .join(' ')
}
