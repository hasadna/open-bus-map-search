import { type CivilDate, civilDate } from 'src/model/time/civilDate'

export type Entity = 'gtfs_route' | 'gtfs_ride' | 'gtfs_ride_stop' | 'gtfs_stop'

const idByKey = new Map<string, number>()
const keyById = new Map<number, { entity: Entity; natural: string }>()

/**
 * The bucket keys rows with strings such as `2026-12-20:1`, while the api-client types every
 * id as a number. The numbers issued here are negative, so they can never be mistaken for a
 * Stride id, which is positive, and they are only valid for the life of the page.
 */
export function surrogateId(entity: Entity, natural: string) {
  const key = `${entity}|${natural}`
  let id = idByKey.get(key)
  if (id === undefined) {
    id = -(idByKey.size + 1)
    idByKey.set(key, id)
    keyById.set(id, { entity, natural })
  }
  return id
}

export const isSurrogateId = (id: number) => id < 0

export function naturalId(entity: Entity, id: number) {
  const entry = keyById.get(id)
  if (entry?.entity !== entity) {
    throw new Error(`${id} is not a ${entity} id issued by the DuckDB data layer in this page`)
  }
  return entry.natural
}

/** A GTFS key starts with the day of the file it came from, as in `2026-12-20:1`. */
export function dayOfNaturalId(natural: string): CivilDate {
  const day = civilDate(natural.slice(0, 10))
  if (!day || natural[10] !== ':') throw new Error(`unexpected GTFS key "${natural}"`)
  return day
}
