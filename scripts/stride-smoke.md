# Stride API smoke checks and monitoring inventory

Following the review in [#2000](https://github.com/hasadna/open-bus-map-search/pull/2000#issuecomment-8070753933),
GitHub Actions runs only deterministic offline tests on relevant PRs or manual dispatch.
There is no scheduled live workflow. The script remains an opt-in, bounded diagnostic for
maintainers while live monitoring is coordinated with the existing Prometheus/Grafana stack.

Local commands (Node 24, no npm install or credentials needed):

```sh
node --test scripts/stride-smoke.test.js # offline
node scripts/stride-smoke.js            # explicitly invoked live, up to 7 GET requests
```

The diagnostic samples up to eight assignments on public Rehovot Egged line 15 (route ref 11650) in a two-hour UTC window on the last elapsed Israeli weekday (Sunday–Thursday)
and the same weekday one week earlier. It checks response shape, route and time filters,
nullable GTFS and archive boundary identifiers, and one older linked stop plan per backend
if present. It logs counts rather than IDs or vehicle data, and exits nonzero on transport
or field-contract failures while continuing other probes. Empty or capped samples, missing
links, and absent freshness are inconclusive; they do not establish missing service.
The two origins must match the checked-in public `.env`; requests are GET-only, row limited,
bounded to 25 seconds each, and neither follow redirects nor retry.

## Existing monitoring: repository inventory (2026-12-25)

These are source configurations and proposed changes, **not** evidence that a production
scrape is active, a series exists, or an alert currently fires. The deployed dashboards
and rules have not been inspected.

| Deployment                      | Verified public source                                                                                                                                                                                                                                                                                                        | Operational coverage                                                                                                                                                           |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Legacy Stride                   | [Monitoring chart](https://github.com/hasadna/hasadna-k8s/blob/3505b72b2b8361fdd5b9d768a25d2452bdf959c9/apps/monitoring/templates/stride-db-scrape-configs.yaml) defines node and PostgreSQL scrapes; [IaC](https://github.com/hasadna/hasadna-iac/blob/main/modules/openbus/statuscake.tf) defines HTTP availability checks. | Actual target status, source freshness, and linkage alerts unverified.                                                                                                         |
| Existing AWS Stride Lite        | [Deployment notes](https://github.com/NoamGaash/stride-lite/blob/7efd9359d4c7323de7de071528147194f8d3e638/docs/DEPLOYMENT.md); [production check script](https://github.com/NoamGaash/stride-lite/blob/7efd9359d4c7323de7de071528147194f8d3e638/scripts/check-production.sh) checks snapshot age and refresh exceptions.      | Execution and alert ownership unverified.                                                                                                                                      |
| Proposed Hasadna Lite migration | [Kubernetes #56](https://github.com/hasadna/hasadna-k8s/pull/56) and [IaC #5](https://github.com/hasadna/hasadna-iac/pull/5) propose node/ClickHouse scrapes; both are open; app disabled in the proposed chart.                                                                                                              | Not deployed by this PR. Respect target gating feedback and upstream dependency [Lite #95](https://github.com/NoamGaash/stride-lite/pull/95) before enabling the pinned image. |

## Integration plan with existing monitoring

Inventory real series and rules with the monitoring owner for each deployment; record
present, missing, or unverified, plus last sample timestamp and relevant dashboard/alert.
Only add missing signals in the owning backend/monitoring repository. Reuse exporters,
existing scrape jobs and alert routing; do not introduce another scheduler in this frontend.

| Signal                        | Meaning and acceptance criteria                                                                                                                                                                                                                                      |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API availability and contract | Existing HTTP checks or bounded probes; distinguish response/contract errors and target absent/disabled from healthy. A 200 response alone is not data freshness.                                                                                                    |
| Ingestion freshness           | Last successful snapshot load, compared to expected source cadence and grace; distinguish scrape health from source age.                                                                                                                                             |
| Source observation freshness  | Vehicle observation timestamp age independent of latest loaded snapshot. A fresh snapshot of stale observations is not fresh vehicle data.                                                                                                                           |
| Link eligibility and coverage | For each mature GTFS cohort, count distinct planned trips as unlinked, uniquely exactly linked, or multiply linked; reconcile to the planned denominator. Pending eligibility, stale or absent measurements, and unavailable feed identity remain unknown, not zero. |
| Existing operational failures | Reuse recorded ingestion/refresh failures and applicable backend-specific metrics from existing dashboards.                                                                                                                                                          |

Lite's [status implementation](https://github.com/NoamGaash/stride-lite/blob/7efd9359d4c7323de7de071528147194f8d3e638/api/src/status.ts)
uses newest **seen** archive snapshot, not the time of vehicle fixes or completion of
GTFS enrichment. The [server](https://github.com/NoamGaash/stride-lite/blob/7efd9359d4c7323de7de071528147194f8d3e638/api/src/server.ts)
returns JSON from `/ops/metrics`; it is not Prometheus exposition. Use an existing
exporter/probe or add an explicitly reviewed adapter only if the Prometheus inventory
shows a missing signal.

The [health SQL](https://github.com/NoamGaash/stride-lite/blob/7efd9359d4c7323de7de071528147194f8d3e638/ingest/health.sql)
counts SIRI rides with non-null GTFS links and stamps `measured_at`; it often measures
before the [linker](https://github.com/NoamGaash/stride-lite/blob/main/ingest/gtfs-link.sql)
allows a journey day (day + 2 <= enrichment watermark). Even a freshly measured SIRI
link count is not a distinct planned-trip exact-link rate. A pre-watermark zero is pending;
an eligible but not freshly measured cohort is unknown; a freshly measured eligible zero
is an investigation signal. Production Stride lacks the same status endpoint, and
its own association semantics must be verified independently.

Possible implementation, after inventory: expose low-cardinality gauges for data age,
eligible plan counts and unique/multiple/unlinked counts by backend/deployment; include
measurement time and explicit unknown/pending count or state. Keep trip/vehicle IDs in
evidence records, not labels. Test disabled deployment, stale source despite HTTP success,
old fixes in new snapshots, pre-watermark zero, unavailable metrics, and mature
eligible zero before enabling alert rules. No monitoring infrastructure or production
configuration is changed here.
