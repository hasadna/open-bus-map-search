import type { Point } from 'src/pages/components/map-related/map-types'
import { journeyLinkDate, unlinkedAssociation, unlinkedReason } from './partialRouteLinkStatus'

describe('exact GTFS link status', () => {
  it.each(['2026-12-22-11237728', '2026-12-22-55364890'])(
    'marks the real line 15 journey %s pending only when even the seen watermark is too early',
    (ref) => {
      expect(journeyLinkDate(ref)).toBe('2026-12-22')
      expect(unlinkedReason(ref, '2026/12/23/09/57')).toBe('pending-link')
      // Seen snapshots are an upper bound, not proof that enrichment caught up.
      expect(unlinkedReason(ref, '2026/12/24/00/00')).toBe('missing-link')
      expect(unlinkedReason(ref, null)).toBe('missing-link')
      expect(unlinkedReason(ref, '2026/12/23/99/99')).toBe('missing-link')
    },
  )
  it('never calls extra/sentinel journeys or invalid dates pending', () => {
    for (const ref of ['2026-12-22-0', '2026-02-30-22', 'not-a-journey', undefined]) {
      expect(unlinkedReason(ref, '2026/12/21/12/00')).toBe('missing-link')
    }
  })
  it('only classifies a coherent, entirely unlinked assignment', () => {
    const point: Point = {
      loc: [31.89, 34.78],
      color: 0,
      point: {
        siriRideId: 157590055,
        siriRideVehicleRef: 'synthetic',
        siriRideJourneyRef: '2026-12-22-11237728',
      },
    }
    expect(unlinkedAssociation([point, point])).toEqual({ journeyRef: '2026-12-22-11237728' })
    expect(
      unlinkedAssociation([
        point,
        { ...point, point: { ...point.point, siriRideGtfsRideId: 165517839 } },
      ]),
    ).toBeUndefined()
    expect(
      unlinkedAssociation([point, { ...point, point: { ...point.point, siriRideId: 157615363 } }]),
    ).toBeUndefined()
  })
})
