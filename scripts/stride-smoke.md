# Stride API smoke check

The scheduled workflow checks the production Stride and experimental Stride Lite APIs daily.
Maintainers can also dispatch it on `main`. It is not a required PR check: PRs which touch the
script or its configuration run the deterministic offline tests, never a live request.

Local commands (Node 24, no npm install or credentials needed):

```sh
node --test scripts/stride-smoke.test.js # offline
node scripts/stride-smoke.js            # live, up to 7 GET requests
```

The script samples up to eight assignments on public Rehovot Egged line 15 (route ref 11650)
in a two-hour UTC window on the last elapsed Israeli weekday (Sunday–Thursday), and the same
weekday one week earlier. It checks response shape, route and time filters, nullable GTFS and
archive boundary identifiers, and one older linked stop plan per backend if present. It
reports counts, not identities or raw vehicle/ping data. Empty samples, lack of a link,
empty/capped plans, and stale or missing freshness are explicitly unknown or stale, not evidence
of missing service. A transport or field-contract failure marks the job red and continues other
probes. Inspect the Actions run summary for both backend results. No automated issues, messages,
writes to backends, or changes to PR requirements.

Stride Lite's `/status.newest_snapshot` is the latest **seen** archive path, not the latest
enriched snapshot or an assertion that GTFS linking for that date completed; see
[the status implementation](https://github.com/NoamGaash/stride-lite/blob/main/api/src/status.ts)
and
[the GTFS linking job](https://github.com/NoamGaash/stride-lite/blob/main/ingest/gtfs-link.sql).
Production has no equivalent status endpoint. The sampled ride's exact association may
legitimately be null, especially for recent Lite data. An older sample is a useful control,
not proof that either backend is fully enriched. The script does not classify trips, compare
ID namespaces across backends, or attempt to repair data.

The origins must match the two public values in the checked-in `.env`; update the allowlist
if the project's public backend configuration actually changes. Requests are GET-only, row limited, bounded to 25 seconds each, and do not follow redirects or retry.
