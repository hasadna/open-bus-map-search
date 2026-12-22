# DuckDB data layer

Answers some of the site's Stride API requests from the pipeline's Parquet bucket,
`s3://databus-duckdb/<dataset>/YYYY/MM/DD.parquet`, using the same DuckDB-wasm instance as the
SQL console. Callers don't change: `GTFS_API` in `src/api/apiConfig.ts` is a `DuckdbGtfsApi`, the
generated `GtfsApi` with the operations below overridden. No page writes SQL or creates an
engine of its own.

The layer is **off by default**. To try it in a browser:

```js
localStorage.setItem('duckdbDataLayer', 'true') // then reload
localStorage.removeItem('duckdbDataLayer') // back to the API, then reload
```

While it is on, React Query keeps nothing across visits, because the ids it issues are only
valid in the page that issued them (see [Ids](#ids)).

## How a request is answered

`serve()` in `strideApis.ts`:

1. With the layer off, the request goes to the API, unless it names an id the layer issued.
2. The operation plans its SQL (`gtfs.ts`). If it cannot answer the way the API would, for
   example an `order_by` on a field it does not sort by, it throws `UnsupportedRequest`. The
   request then goes to the API.
3. If the bucket lacks a day file the query needs, the request goes to the API. The bucket is
   listed once and listed again after an hour.
4. The query runs on the layer's own connection to the shared engine (`runtime.ts`, loaded on
   first use). If DuckDB fails, the layer logs a warning and the request goes to the API.
5. Rows are mapped through the api-client's own `*FromJSON` functions, so callers get the
   models they already get from the API.

A request that names an id issued by the layer has no API to fall back to. For such a request,
every one of the cases above is an error.

## Operations

These are the Stride operations the site calls, and whether the layer answers them.

| Operation                                                                       | Called from                                                                                             | DuckDB | Answered when                                                                          |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------ | -------------------------------------------------------------------------------------- |
| `GTFS_API.gtfsAgenciesListGet`                                                  | `agencyList.ts`                                                                                         | ✅     | `date_from` and `date_to` are given                                                    |
| `GTFS_API.gtfsRoutesListGet`                                                    | `gtfsService.ts` (`getRoutesAsync`, `getAllRoutesList`, `getRoutesByLineRef`), `train/useTrainData.ts`  | ✅     | `date_from` and `date_to` are given, without `get_count`                               |
| `GTFS_API.gtfsRidesListGet`                                                     | `gtfsService.ts` (`getStopsForRouteAsync`)                                                              | ✅     | it names a route id the layer issued, or gives a `gtfs_route__date` range              |
| `GTFS_API.gtfsRideStopsListGet`                                                 | `gtfsService.ts` (`getStopsForRouteAsync`, `getGtfsStopHitTimesAsync`), `train/useTrainData.ts`         | ✅     | it names ride, stop or route ids the layer issued, or gives a `gtfs_route__date` range |
| `GTFS_API.gtfsStopsGetGet`                                                      | `gtfsService.ts` (`getStopsForRouteAsync`)                                                              | ✅     | the id was issued by the layer                                                         |
| `SIRI_API.siriRidesListGet`                                                     | `siriService.ts`, `hooks/useSingleLineData.ts`, `vehicle/index.tsx`                                     | ❌     | never, see below                                                                       |
| `SIRI_API.siriVehicleLocationsListGet`                                          | `siriService.ts`, `hooks/useSingleLineData.ts`, `hooks/useVehicleLocations.ts`, `train/useTrainData.ts` | ❌     | never, see below                                                                       |
| `SIRI_API.velocityAggregationSiriVelocityAggregationSiriVelocityAggregationGet` | `velocityHeatmap/useVelocityAggregationData.ts`                                                         | ❌     | never, see below                                                                       |
| `AGGREGATIONS_API.byGtfsRidesAggGroupByGet`                                     | `groupByService.ts`                                                                                     | ❌     | never, see below                                                                       |
| `USER_CASE_API.ridesExecutionListGet`                                           | `gapsService.ts`                                                                                        | ❌     | never, see below                                                                       |

Even for a supported operation, these requests go to the API:

- `get_count`
- ordering by a field of a related row (`gtfs_route__…`)
- comma-separated lists of more than 1,000 items
- `limit` above 15,000, except for agencies, which the API does not cap either
- more than 31 days, since each day is another file per dataset

The SIRI operations and the aggregations stay on the API for now:

- The bucket's `siri_vehicle_location` is the raw SIRI feed. It has no row id and its
  coordinates are text. It also lacks the derived fields the API returns and the site filters
  or sorts on, such as `siri_ride_stop_id` and `distance_from_siri_ride_stop_meters`.
- The aggregations are views over SIRI rides matched to GTFS rides, built inside Stride's
  database.
- `siri_route` was incomplete for some days in December 2026: 113 rows on 2026-12-14 and 11 on
  2026-12-15, against about 6,500 on other days.

## Ids

The bucket keys rows with strings such as `2026-12-20:1` (`<day>:<line_ref>` for a route), while
the api-client types every id as a number. The layer issues a **negative** number for each key
it returns (`surrogateIds.ts`). The sign tells which side issued an id:

- A request carrying a negative id always comes to the layer.
- A request carrying a positive id, which Stride issued, always goes to the API.

As a result, a page whose data came partly from each side still sends every id back to its
source. The day in each key also selects which files a follow-up query reads.

These numbers differ from production's ids, and they change on every reload. For routes,
sorting by `id` gives the same order as production, which numbers routes by `(date, line_ref)`.
For rides and ride stops, it follows the bucket's keys rather than production's insertion order.
None of the current callers depends on that order across rides.

## Compared with production

On 2026-12-20, the site's own requests were sent through this layer and through the production
API, and the answers were compared:

- agencies for one day and for a week
- routes as `getRoutesAsync`, `getAllRoutesList` and `getRoutesByLineRef` ask for them
- the train page's routes and ride stops
- a route's first ride, its stops, stop lookups, and planned times at a stop

Every request returned the same rows, in the same order, except for these differences in the
data itself:

- **`journey_ref`**: the trip number matches, but the date suffix can differ. For rides of
  2026-12-20, the bucket has `…_201226` where production mostly has `…_191226`.
- **`shape_dist_traveled`**: the bucket keeps `0` where production stores null. The
  `if not row['shape_dist_traveled']` check in hasadna/open-bus-gtfs-etl's
  `load_stop_times_to_db.py` treats 0 as missing.
- **`route_short_name`**: for routes without a short name, including every train route,
  production has the text `NaN` and the bucket has null.

The site reads only one of these fields from GTFS rows, `route_short_name`, in `BusToolTip`.
That component shows `NaN` for a missing route number either way. For such a route, its "show
on line map" link carries no line number, where it used to carry `NaN`.

Production sorts text with PostgreSQL's glibc collation. `sortKeys()` in `sql.ts` emulates it:

- It compares letters and digits first, ignoring case and treating each Hebrew final letter as
  its regular form.
- It uses the full string only to break ties.

On all 6,508 routes of that day, sorting by `route_long_name`, `route_short_name`, `route_mkt`
or `agency_name` gave the same order as production.

The same queries return identical results in DuckDB-wasm, which this build ships without ICU,
and in native DuckDB 1.5.4.

## Cost

Each day of each dataset is one file, and DuckDB reads only the row groups and columns a query
needs. It keeps what it read for the rest of the page.

The exception is the 71 MiB day file of `gtfs_ride_stop`, which is not sorted by ride. Finding
the stops of one ride therefore reads about 27 MiB of it. In one run from a CI runner, a cold
load of the station-stops page took about 19 s through the layer, against about 8 s through
stride-lite, the site's default API. Writing `gtfs_ride_stop` sorted by `gtfs_ride_id` would let DuckDB skip most row groups.
That change belongs in the pipeline that fills the bucket.

## Files

- `engine.ts`: the page's one DuckDB-wasm instance, shared with the SQL console. Each of them
  opens its own connection.
- `runtime.ts`: the layer's connection, the bucket listing, and Arrow rows turned into the JSON
  the API would send. It is imported only when the layer first runs a query.
- `strideApis.ts`: `DuckdbGtfsApi` and the routing between the layer and the API.
- `gtfs.ts`: one `Operation` per supported endpoint, holding its SQL and its mapping.
- `sql.ts`, `bucket.ts`, `rows.ts`, `surrogateIds.ts`: SQL fragments that follow the API's
  rules, the bucket layout, value conversion, and ids.
- `selection.ts`: the opt-in.

To support another operation:

1. Write an `Operation` that throws `UnsupportedRequest` for anything it cannot answer the way
   the API does.
2. Route the client method through `serve()`.
3. Test the plan's SQL and mapping as `gtfs.test.ts` does.
