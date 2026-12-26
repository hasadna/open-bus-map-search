import {
  fetchStrideLiteStatus,
  isStrideLiteSelected,
  strideLiteApiBasePath,
} from 'src/api/strideLite'
import { addDays, civilDate } from 'src/model/time/civilDate'
import type { Point } from 'src/pages/components/map-related/map-types'

const validId = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0

/** Only a coherent, entirely unlinked assignment may receive an explicit missing/pending
 * explanation. Never reinterpret conflicting/invalid links or fabricate an association. */
export function unlinkedAssociation(positions: Point[]): { journeyRef?: string } | undefined {
  if (!positions.length || positions.some((p) => !p.point || p.point.siriRideGtfsRideId != null))
    return undefined
  const rides = new Set(positions.map((p) => p.point?.siriRideId))
  const vehicles = new Set(positions.map((p) => p.point?.siriRideVehicleRef))
  const journeys = new Set(positions.map((p) => p.point?.siriRideJourneyRef))
  if (rides.size !== 1 || !validId([...rides][0]) || vehicles.size !== 1 || journeys.size !== 1)
    return undefined
  return { journeyRef: [...journeys][0] }
}

/** Stride Lite links the date embedded in journey_ref, not the local scheduled date.
 * An unscheduled reinforcement trip (journey_ref suffix 0) is never labeled pending. */
export function journeyLinkDate(journeyRef?: string) {
  const match = journeyRef?.match(/^(\d{4}-\d{2}-\d{2})-(\d+)$/)
  return match && !/^0+$/.test(match[2]) ? civilDate(match[1]) : null
}

export function unlinkedReason(
  journeyRef: string | undefined,
  newestSeenSnapshot: string | null | undefined,
): 'pending-link' | 'missing-link' {
  const day = journeyLinkDate(journeyRef)
  const match = newestSeenSnapshot?.match(/^(\d{4})\/(\d{2})\/(\d{2})\/(?:[01]\d|2[0-3])\/[0-5]\d$/)
  const seenDay = match ? civilDate(`${match[1]}-${match[2]}-${match[3]}`) : null
  // ingest/gtfs-link.sql requires journey day+2 <= max enriched snapshot day.
  // /status.newest_snapshot is the newest SEEN snapshot (api/src/status.ts), an
  // upper bound on enrichment. If even this upper bound is too early, the
  // assignment is not yet eligible; otherwise readiness remains unknown.
  return day && seenDay && addDays(day, 2) > seenDay ? 'pending-link' : 'missing-link'
}

/** At most one bounded /status request; production Stride has no such endpoint.
 * A failed, cancelled, malformed or switched-backend response cannot establish pending. */
export async function newestSeenSnapshotForLinking(
  signal: AbortSignal,
  basePath = strideLiteApiBasePath(),
): Promise<string | null> {
  signal.throwIfAborted()
  if (!isStrideLiteSelected() || strideLiteApiBasePath() !== basePath) return null
  try {
    const status = await fetchStrideLiteStatus(
      AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
    )
    signal.throwIfAborted()
    return isStrideLiteSelected() && strideLiteApiBasePath() === basePath
      ? status.newestSnapshot
      : null
  } catch {
    signal.throwIfAborted()
    return null
  }
}
