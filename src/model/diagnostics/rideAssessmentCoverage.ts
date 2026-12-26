import type {
  SiriRideWithRelatedPydanticModel,
  SiriVehicleLocationWithRelatedPydanticModel,
} from '@hasadna/open-bus-api-client'
import { locationFixKey, toPoint } from 'src/pages/components/map-related/map-types'
import { distinctPingCount } from 'src/pages/components/utils/gpsCoverage'

type Location = SiriVehicleLocationWithRelatedPydanticModel
type Ride = Pick<
  SiriRideWithRelatedPydanticModel,
  'id' | 'gtfsRideId' | 'firstVehicleLocationId' | 'lastVehicleLocationId'
>

export type ArchiveFetch =
  | { status: 'not-requested' | 'request-failed' }
  | { status: 'returned'; rows: readonly Location[]; limit: number }

export type AssessmentOutcome = { status: 'assessed' } | { status: 'unknown'; reason: string }

export type ArchivedRideInspection = {
  ride: Ride
  archive: ArchiveFetch
  assessment?: AssessmentOutcome
}

export type CohortScope = {
  backend: 'stride' | 'stride-lite'
  selection: string
  truncated: boolean
}

type ArchiveReason =
  | 'not-requested'
  | 'request-failed'
  | 'capped'
  | 'no-pings'
  | 'assignment-mismatch'
  | 'invalid-fix'
  | 'ambiguous-fix'
  | 'too-few-fixes'
  | 'missing-link'
  | 'conflicting-link'
  | 'missing-boundaries'
  | 'conflicting-boundaries'

type ArchiveReadiness = { status: 'ready' } | { status: 'unknown'; reason: ArchiveReason }

const validId = (id: unknown): id is number =>
  typeof id === 'number' && Number.isSafeInteger(id) && id > 0

const validFix = (row: Location) => {
  const {
    loc: [lat, lon],
    recordedAtTime,
  } = toPoint(row)
  return (
    recordedAtTime !== undefined &&
    Number.isFinite(recordedAtTime) &&
    recordedAtTime > 0 &&
    row.lat != null &&
    row.lon != null &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lon) <= 180 &&
    (lat !== 0 || lon !== 0)
  )
}

const unknown = (reason: ArchiveReason): ArchiveReadiness => ({ status: 'unknown', reason })

function inspectArchive(
  ride: Ride,
  archive: ArchiveFetch,
  distinctFixes: number,
): ArchiveReadiness {
  if (archive.status !== 'returned') return unknown(archive.status)
  const { rows, limit } = archive
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Archive limit must be positive')
  // A cap applies to raw archive rows, not to the smaller set of deduplicated fixes.
  if (rows.length >= limit) return unknown('capped')
  if (!rows.length) return unknown('no-pings')
  if (
    rows.some((row) => row.siriRideId !== ride.id) ||
    new Set(rows.map((row) => row.siriRideVehicleRef)).size > 1
  ) {
    return unknown('assignment-mismatch')
  }
  if (rows.some((row) => !validFix(row))) return unknown('invalid-fix')
  if (new Set(rows.map(locationFixKey)).size > distinctFixes) return unknown('ambiguous-fix')
  if (distinctFixes < 2) return unknown('too-few-fixes')

  const linkIds = new Set(
    [ride.gtfsRideId, ...rows.map((row) => row.siriRideGtfsRideId)].filter(validId),
  )
  if (linkIds.size > 1) return unknown('conflicting-link')
  if (!validId(ride.gtfsRideId) || rows.some((row) => !validId(row.siriRideGtfsRideId))) {
    return unknown('missing-link')
  }

  const first = ride.firstVehicleLocationId
  const last = ride.lastVehicleLocationId
  if (
    !validId(first) ||
    !validId(last) ||
    rows.some(
      (row) =>
        !validId(row.siriRideFirstVehicleLocationId) || !validId(row.siriRideLastVehicleLocationId),
    )
  ) {
    return unknown('missing-boundaries')
  }
  if (
    first === last ||
    rows.some(
      (row) =>
        row.siriRideFirstVehicleLocationId !== first || row.siriRideLastVehicleLocationId !== last,
    )
  ) {
    return unknown('conflicting-boundaries')
  }

  // Boundary IDs belong to raw rows and can be re-emissions of the same GPS fix.
  const ordered = [...rows].sort((a, b) => toPoint(a).recordedAtTime! - toPoint(b).recordedAtTime!)
  const earliest = toPoint(ordered[0]).recordedAtTime
  const latest = toPoint(ordered.at(-1)!).recordedAtTime
  if (
    !ordered.some((row) => row.id === first && toPoint(row).recordedAtTime === earliest) ||
    !ordered.some((row) => row.id === last && toPoint(row).recordedAtTime === latest)
  ) {
    return unknown('conflicting-boundaries')
  }

  return { status: 'ready' }
}

function reasonCounts(reasons: readonly string[]): Record<string, number> {
  const counts = new Map<string, number>()
  for (const reason of reasons) counts.set(reason, (counts.get(reason) ?? 0) + 1)
  return Object.fromEntries(counts)
}

/**
 * Aggregate a selected cohort of SIRI assignments, not scheduled trips or passengers.
 * Archive readiness is only a coarse linked-trip-data preflight. An actual detector
 * outcome is supplied separately; an unrun detector never counts as assessed.
 */
export function summarizeRideAssessmentCoverage(
  scope: CohortScope,
  inspections: readonly ArchivedRideInspection[],
) {
  const ids = inspections.map(({ ride }) => ride.id)
  if (ids.some((id) => !validId(id)) || new Set(ids).size !== ids.length) {
    throw new Error('Expected one inspection per positive, distinct SIRI ride ID')
  }
  const total = inspections.length
  const archiveReasons: ArchiveReason[] = []
  const assessmentReasons: string[] = []
  let withPings = 0
  let withTwoUsableFixes = 0
  let withLinkMetadata = 0
  let withBoundaryMetadata = 0
  let assessedWithoutReadyArchive = 0

  for (const { ride, archive, assessment } of inspections) {
    const rows = archive.status === 'returned' ? archive.rows : []
    const distinctFixes = distinctPingCount(rows.filter(validFix).map(toPoint))
    if (rows.length) withPings++
    if (distinctFixes >= 2) withTwoUsableFixes++
    if (validId(ride.gtfsRideId)) withLinkMetadata++
    if (validId(ride.firstVehicleLocationId) && validId(ride.lastVehicleLocationId)) {
      withBoundaryMetadata++
    }

    const readiness = inspectArchive(ride, archive, distinctFixes)
    if (readiness.status === 'unknown') archiveReasons.push(readiness.reason)
    if (assessment?.status !== 'assessed') {
      assessmentReasons.push(assessment?.reason || 'not-assessed')
    } else if (readiness.status === 'unknown') {
      assessedWithoutReadyArchive++
    }
  }

  const assessed = total - assessmentReasons.length
  return {
    scope,
    unit: 'siri-assignment' as const,
    total,
    evidence: { withPings, withTwoUsableFixes, withLinkMetadata, withBoundaryMetadata },
    archive: {
      ready: total - archiveReasons.length,
      unknown: archiveReasons.length,
      unknownReasons: reasonCounts(archiveReasons),
    },
    assessment: {
      assessed,
      unknown: assessmentReasons.length,
      assessedFraction: total ? assessed / total : null,
      unknownReasons: reasonCounts(assessmentReasons),
      assessedWithoutReadyArchive,
    },
  }
}
