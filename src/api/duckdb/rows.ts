export type JsonRow = Record<string, unknown>

/** An Arrow value as the Stride API would have written it in its JSON response, so the
 *  api-client's own `*FromJSON` mappers can turn rows into models. */
export function toJsonValue(value: unknown, arrowType: string): unknown {
  if (value === null || value === undefined) return null
  if (typeof value === 'bigint') return Number(value)
  const millis = value instanceof Date ? value.getTime() : value
  if (typeof millis === 'number' && arrowType.startsWith('Timestamp')) {
    return new Date(millis).toISOString()
  }
  if (typeof millis === 'number' && arrowType.startsWith('Date')) {
    return new Date(millis).toISOString().slice(0, 10)
  }
  return value
}
