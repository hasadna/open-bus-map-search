import duckdb, json, os, sys
raw_dir, out_dir, day = sys.argv[1], sys.argv[2], sys.argv[3]
c = duckdb.connect()
c.sql(f"""
create table t as
select * replace (
  (recorded_at_time::timestamptz at time zone 'UTC') as recorded_at_time,
  (siri_ride__scheduled_start_time::timestamptz at time zone 'UTC') as siri_ride__scheduled_start_time,
  distance_from_siri_ride_stop_meters::bigint as distance_from_siri_ride_stop_meters)
from read_json('{raw_dir}/*.jsonl', format='newline_delimited')
qualify row_number() over (partition by id) = 1
""")
print(c.sql("select count(*), min(recorded_at_time), max(recorded_at_time) from t").fetchall())
layouts = {'by_line': 'siri_route__line_ref, recorded_at_time', 'by_ride': 'siri_ride__id, recorded_at_time', 'by_vehicle': 'siri_ride__vehicle_ref, recorded_at_time', 'by_time': 'recorded_at_time'}
rg = int(os.environ.get('RG', '16384'))
manifest = {'siri_vehicle_locations': {}}
for name, order in layouts.items():
    rel = f'siri_vehicle_locations/{name}/date={day}.parquet'
    path = os.path.join(out_dir, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    c.sql(f"copy (select * from t order by {order}) to '{path}' (format parquet, compression zstd, row_group_size {rg})")
    manifest['siri_vehicle_locations'][name] = {day: rel}
    print(name, round(os.path.getsize(path) / 1e6, 1), 'MB')
with open(os.path.join(out_dir, 'manifest.json'), 'w') as f:
    json.dump(manifest, f, indent=1)
