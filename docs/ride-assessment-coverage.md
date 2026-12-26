# Ride assessment coverage

A passing detector test does not say how much of a real archive the detector can assess. The Stride Lite status page describes per-day downloads, pipeline health and volume. The single-line GPS strip shows reporting gaps for a selected trace. Neither is a detector's assessment denominator.

The pure `summarizeRideAssessmentCoverage` helper in `src/model/diagnostics/rideAssessmentCoverage.ts` provides a third, smaller diagnostic: count what a detector can assess in an **explicitly selected cohort**, why it abstains, and how many assignments have basic linked-archive evidence. It has no network calls or UI dependencies beyond the existing GPS model/helpers.

## Input and denominator

Pass one inspection per distinct positive SIRI assignment ID, using the ride-list metadata and the raw, bounded GPS response from the **same backend**. Keep missing and failed fetches in the input instead of dropping them. Record the date/line/time/window or other selection, backend, and whether enumeration was truncated. If a response contains exactly the requested limit, the archive is treated as capped, even if duplicate rows collapse below that limit.

The denominator is **enumerated SIRI assignments**, not scheduled GTFS trips, unique vehicles, passenger journeys, or all service in the selected period. Two assignments sharing a GTFS trip or departure time remain two distinct entries. Trips not present in the SIRI listing cannot be counted by this report. Duplicate or invalid SIRI IDs must be resolved before reporting a cohort; the helper rejects them. A truncated, duration-selected or otherwise pre-screened cohort cannot support a population-wide coverage claim.

## The two readings

- **Archive readiness** is only a conservative data preflight: at least two usable timestamps, a coherent assignment, consistent stored link metadata, and first/last archive row IDs present at the corresponding boundary timestamps in an uncapped response. It is not a classifier: there is no trip-plan, stop matching, speed, peer/snapshot, or actual-operation claim. The evidence counts are independent and may overlap. Two usable timestamps do not necessarily imply movement or dense reporting. The link and boundary metadata counts describe identifiers on the ride-list row, not a validated match.
- **Assessment coverage** represents outcomes from the detector itself. A returned determinate detector outcome is `assessed` (not necessarily a positive flag); an abstention is `unknown` with a stable reason code. No outcome supplied means `not-assessed`. Keep error and cancellation reasons distinct when adapting the detector's result. A reporting discrepancy such as an assessed result despite an archive that failed this preflight remains visible in `assessedWithoutReadyArchive`, rather than silently changing the detector's outcome.

Both sections provide disjoint primary unknown reasons whose counts sum to their unknown total. Archive readiness uses the first failed check: fetch state, cap, empty archive, assignment consistency, fix validity/ambiguity/count, stored link, then archive boundaries. Several simultaneous problems therefore appear under one primary readiness reason; the independent evidence counters complement it. Missing links do **not** distinguish delayed processing from missing matches; use a backend-specific detector reason only if established separately.

A zero-sized cohort returns a null assessment fraction. Do not interpret abstention as absence of a service issue or a passing service-compliance assessment.

## Example offline use

Import the generated API client types and pass already deserialized rows, before display deduplication. The report deliberately omits raw GPS points, ride IDs, vehicle references and plans, so it can be logged as aggregated counts. Use stable, non-identifying reason codes and a selection description without personal or vehicle identifiers; don't copy raw errors or payloads into reason strings.

```ts
import { summarizeRideAssessmentCoverage } from 'src/model/diagnostics/rideAssessmentCoverage'

const report = summarizeRideAssessmentCoverage(
  {
    backend: 'stride-lite',
    selection: 'Line 15, selected archived departures on 2026-12-22',
    truncated: false,
  },
  [
    {
      ride: { id: 1 },
      archive: { status: 'not-requested' },
      assessment: { status: 'unknown', reason: 'link-pending' },
    },
  ],
)

// total: 1; archive.unknownReasons: { 'not-requested': 1 }
// assessment.assessed: 0; assessment.unknownReasons: { 'link-pending': 1 }
```

An adapter for a partial-route detector could map candidate and endpoints-observed results to `assessed`, insufficient results to `unknown` with their exact reason, and request failures to `unknown` with an error code. The helper does not import or implement that detector.

Exercise the synthetic cohort, cap, missing metadata, conflicting fixes/boundaries, duplicate assignments, and abstention cases without a live API:

```sh
npx vitest run src/model/diagnostics/rideAssessmentCoverage.test.ts
```
