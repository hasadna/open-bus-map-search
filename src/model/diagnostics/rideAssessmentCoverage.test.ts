import type {
  SiriRideWithRelatedPydanticModel,
  SiriVehicleLocationWithRelatedPydanticModel,
} from '@hasadna/open-bus-api-client'
import {
  type ArchivedRideInspection,
  type ArchiveFetch,
  type CohortScope,
  summarizeRideAssessmentCoverage,
} from './rideAssessmentCoverage'

const scope: CohortScope = {
  backend: 'stride-lite',
  selection: 'Selected circular-route departures; synthetic cohort',
  truncated: true,
}

const baseTime = Date.parse('2026-12-22T04:45:00Z')

const ride = (id: number): SiriRideWithRelatedPydanticModel => ({
  id,
  gtfsRideId: id + 100,
  firstVehicleLocationId: id * 10,
  lastVehicleLocationId: id * 10 + 2,
})
const ping = (
  id: number,
  offset: number,
  overrides: Partial<SiriVehicleLocationWithRelatedPydanticModel> = {},
): SiriVehicleLocationWithRelatedPydanticModel => ({
  id: id * 10 + offset,
  siriRideId: id,
  siriRideGtfsRideId: id + 100,
  siriRideFirstVehicleLocationId: id * 10,
  siriRideLastVehicleLocationId: id * 10 + 2,
  siriRideVehicleRef: 'synthetic-vehicle',
  recordedAtTime: new Date(baseTime + (offset === 2 ? 90_000 : 0)),
  lat: 31.89,
  lon: 34.78 + (offset === 2 ? 0.001 : 0),
  ...overrides,
})
const returned = (
  rows: SiriVehicleLocationWithRelatedPydanticModel[],
  limit = 100,
): ArchiveFetch => ({ status: 'returned', rows, limit })

const inspect = (
  id: number,
  overrides: Partial<ArchivedRideInspection> = {},
): ArchivedRideInspection => ({
  ride: ride(id),
  // First physical fix is present twice; last archived endpoint is represented by a raw ID.
  archive: returned([ping(id, 2), ping(id, 1), ping(id, 0)]),
  ...overrides,
})

describe('summarizeRideAssessmentCoverage', () => {
  it('reports assessed and unknown separately from archive readiness on an explicit cohort', () => {
    const report = summarizeRideAssessmentCoverage(scope, [
      inspect(1, { assessment: { status: 'assessed' } }),
      inspect(2, { assessment: { status: 'unknown', reason: 'circular' } }),
      inspect(3, {
        ride: { ...ride(3), gtfsRideId: undefined },
        archive: returned([
          ping(3, 0, { siriRideGtfsRideId: undefined }),
          ping(3, 2, { siriRideGtfsRideId: undefined }),
        ]),
        assessment: { status: 'unknown', reason: 'pending-link' },
      }),
      inspect(4, { archive: { status: 'request-failed' } }),
      inspect(5),
    ])
    expect(report).toEqual({
      scope,
      unit: 'siri-assignment',
      total: 5,
      evidence: {
        withPings: 4,
        withTwoUsableFixes: 4,
        withLinkMetadata: 4,
        withBoundaryMetadata: 5,
      },
      archive: {
        ready: 3,
        unknown: 2,
        unknownReasons: { 'missing-link': 1, 'request-failed': 1 },
      },
      assessment: {
        assessed: 1,
        unknown: 4,
        assessedFraction: 0.2,
        unknownReasons: { circular: 1, 'pending-link': 1, 'not-assessed': 2 },
        assessedWithoutReadyArchive: 0,
      },
    })
  })

  it('does not turn an empty cohort into a 0% or 100% assessment rate', () => {
    const { total, assessment, archive } = summarizeRideAssessmentCoverage(scope, [])
    expect(total).toBe(0)
    expect(assessment.assessedFraction).toBeNull()
    expect(assessment.unknownReasons).toEqual({})
    expect(archive).toEqual({ ready: 0, unknown: 0, unknownReasons: {} })
  })

  it('requires one distinct positive assignment ID per inspection', () => {
    expect(() => summarizeRideAssessmentCoverage(scope, [inspect(1), inspect(1)])).toThrow(
      /distinct SIRI ride ID/,
    )
    expect(() => summarizeRideAssessmentCoverage(scope, [inspect(0)])).toThrow(
      /distinct SIRI ride ID/,
    )
    expect(() =>
      summarizeRideAssessmentCoverage(scope, [inspect(1, { ride: { id: undefined } })]),
    ).toThrow(/distinct SIRI ride ID/)
  })

  it('keeps separate SIRI assignments linked to the same scheduled ride in the denominator', () => {
    const report = summarizeRideAssessmentCoverage(scope, [
      inspect(1, { assessment: { status: 'assessed' } }),
      inspect(2, {
        ride: { ...ride(2), gtfsRideId: 101 },
        archive: returned([
          ping(2, 0, { siriRideGtfsRideId: 101 }),
          ping(2, 2, { siriRideGtfsRideId: 101 }),
        ]),
        assessment: { status: 'unknown', reason: 'ambiguous-assignment' },
      }),
    ])
    expect(report.total).toBe(2)
    expect(report.archive.ready).toBe(2)
    expect(report.assessment.assessedFraction).toBe(0.5)
  })

  it('reports coverage contradictions instead of silently treating incomplete data as ready', () => {
    const report = summarizeRideAssessmentCoverage(scope, [
      inspect(1, { archive: { status: 'not-requested' }, assessment: { status: 'assessed' } }),
    ])
    expect(report.archive.unknownReasons).toEqual({ 'not-requested': 1 })
    expect(report.assessment.assessedWithoutReadyArchive).toBe(1)
  })

  it.each([
    ['capped', inspect(1, { archive: returned([ping(1, 0), ping(1, 1), ping(1, 2)], 3) })],
    ['no-pings', inspect(1, { archive: returned([]) })],
    ['too-few-fixes', inspect(1, { archive: returned([ping(1, 0), ping(1, 1)]) })],
    [
      'invalid-fix',
      inspect(1, { archive: returned([ping(1, 0, { lat: undefined }), ping(1, 2)]) }),
    ],
    [
      'invalid-fix',
      inspect(1, {
        archive: returned([ping(1, 0, { recordedAtTime: new Date(NaN) }), ping(1, 2)]),
      }),
    ],
    [
      'ambiguous-fix',
      inspect(1, { archive: returned([ping(1, 0), ping(1, 1, { lon: 34.9 }), ping(1, 2)]) }),
    ],
    [
      'assignment-mismatch',
      inspect(1, { archive: returned([ping(1, 0), ping(1, 2, { siriRideId: 2 })]) }),
    ],
    [
      'assignment-mismatch',
      inspect(1, {
        archive: returned([ping(1, 0), ping(1, 2, { siriRideVehicleRef: 'another-vehicle' })]),
      }),
    ],
    [
      'conflicting-link',
      inspect(1, { archive: returned([ping(1, 0), ping(1, 2, { siriRideGtfsRideId: 999 })]) }),
    ],
    [
      'missing-link',
      inspect(1, {
        archive: returned([ping(1, 0), ping(1, 2, { siriRideGtfsRideId: undefined })]),
      }),
    ],
    ['missing-boundaries', inspect(1, { ride: { ...ride(1), firstVehicleLocationId: undefined } })],
    [
      'conflicting-boundaries',
      inspect(1, {
        archive: returned([ping(1, 0, { siriRideFirstVehicleLocationId: 88 }), ping(1, 2)]),
      }),
    ],
    ['conflicting-boundaries', inspect(1, { archive: returned([ping(1, 1), ping(1, 2)]) })],
    [
      'conflicting-boundaries',
      inspect(1, {
        archive: returned([ping(1, 0, { id: 12 }), ping(1, 2, { id: 10 })]),
      }),
    ],
  ] as const)('retains %s as an explicit unknown reason', (reason, input) => {
    const report = summarizeRideAssessmentCoverage(scope, [input])
    expect(report.archive).toEqual({ ready: 0, unknown: 1, unknownReasons: { [reason]: 1 } })
    expect(report.assessment.assessed).toBe(0)
    expect(report.assessment.unknownReasons).toEqual({ 'not-assessed': 1 })
  })

  it('rejects an invalid request limit rather than claiming completeness', () => {
    expect(() =>
      summarizeRideAssessmentCoverage(scope, [inspect(1, { archive: returned([], 0) })]),
    ).toThrow(/Archive limit/)
  })
})
