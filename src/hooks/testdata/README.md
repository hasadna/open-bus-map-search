# Fixed archive replays

`rehovot-loop-2026-12-22.json` is a reduced, anonymized record of the two
December 22, 2026 observations raised in
[#1989's review](https://github.com/hasadna/open-bus-map-search/pull/1989#issuecomment-7969421775):
Egged (operator 3), Rehovot circular line 15, route key `16015-3-#`,
line ref 11650, scheduled starts **06:45 and 09:50 Israel time**.

On December 23 the existing public Stride and Stride Lite APIs returned these
four response sets. Observed facts retained in the fixture:

| Backend     | Departure | Archive rows | Unique fixes | Longest reporting gap | GTFS link in ride and pings |
| ----------- | --------- | -----------: | -----------: | --------------------: | --------------------------- |
| Stride Lite | 06:45     |          107 |          103 |                 323 s | null                        |
| Stride Lite | 09:50     |           36 |           32 |                 335 s | null                        |
| Stride      | 06:45     |           96 |           92 |                 438 s | present                     |
| Stride      | 09:50     |           22 |           22 |                 450 s | present                     |

The matching scheduled departures' 64-stop plans were available on each
backend; their endpoint stop codes differ, but their coordinates are only about
54 m apart. The planned schedule is identical relative to departure time for
the four plans. A plan existing does **not** imply the archive is linked to it,
and a reporting gap does **not** establish whether a bus served passengers.
This replay does not assert any trip shortened its route or violated a contract.

## Source and reduction

These are data-derived fixtures, not a full raw archive export. Source endpoints:
`/gtfs_routes/list`, `/siri_rides/list`, `/siri_vehicle_locations/list`,
`/gtfs_rides/list`, and `/gtfs_ride_stops/list`. The two route IDs are distinct
across backends, and were identified using their route metadata and service date,
not the printed line number alone. The Stride Lite location queries used the
map's date window and Israel bounding box; Stride narrow queries used exact
SIRI ride IDs. Both were restricted to the two departures. Full raw payloads
are not included.

- All vehicle references, internal ride/plan/route/location IDs and individual
  journey refs are synthetic, including the archived first/last ID references.
  All other internal and vehicle-identifying fields (e.g. snapshot IDs) are omitted.
- Longitude is shifted by a constant 0.1 degree in both locations and stops. It
  preserves relative geometry but does not reproduce the original GPS track's
  absolute positions. This is not a route to display to users.
- Each case stores a minimal ride, a plan and shared ping fields (using API wire
  names, including real null/missing link patterns). `fixes` entries are
  `[synthetic location ID, seconds from scheduled start, latitude, shifted longitude]`.
  The four plans share a stop template; arrival/departure are seconds relative
  to each plan's start. The expansion in the test restores ISO UTC timestamps
  and feeds the generated API client's actual JSON decoders.
- Expected counts/gaps are fixed from the captured responses, not recomputed at
  assertion time. This retains the duplicates and the observed irregular timing.

## Running and adding replays

```sh
npx vitest run src/hooks/useSingleLineData.replay.test.tsx
```

The replay is part of the existing Vitest CI suite. It exercises the actual
single-line map data hook, generated response decoders, GTFS stop mapping,
deduplication, deep links and GPS coverage helpers. No public API calls, extra
dependencies or API credentials are necessary; only API methods are mocked.
The representative plan drawn by the current map is deliberately not treated
as proof of an exact GTFS association.

When adding a fixture, capture the source backend, service date and route
identity, document what actually happened in the response, remove vehicle
identifiers and unrelated fields, preserve missing or conflicting values, and
check an observable behavior through existing application code. Do not edit an
expected result just to make a failing replay green.
