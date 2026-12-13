import json, sys, time, urllib.request, urllib.parse, gzip, os
from datetime import datetime, timedelta, timezone

BASE = 'https://d2uqtzxw09mygh.cloudfront.net/siri_vehicle_locations/list'
PAGE = 15000
out_dir = sys.argv[1]
start = datetime.fromisoformat(sys.argv[2])  # Israel midnight, e.g. 2026-12-10T00:00:00+02:00
end = start + timedelta(days=1)
step = timedelta(minutes=2)

def get(params):
    url = BASE + '?' + urllib.parse.urlencode(params)
    for attempt in range(5):
        try:
            req = urllib.request.Request(url, headers={'Accept-Encoding': 'gzip', 'User-Agent': 'open-bus-poc'})
            with urllib.request.urlopen(req, timeout=120) as r:
                body = r.read()
                if r.headers.get('Content-Encoding') == 'gzip':
                    body = gzip.decompress(body)
                return json.loads(body)
        except Exception as e:
            print('retry', attempt, e, flush=True)
            time.sleep(5 * (attempt + 1))
    raise RuntimeError(url)

t = start
n = 0
while t < end:
    t2 = min(t + step, end)
    path = os.path.join(out_dir, t.strftime('%H%M') + '.jsonl')
    if not os.path.exists(path):
        rows, offset = [], 0
        while True:
            page = get({'recorded_at_time_from': t.isoformat(), 'recorded_at_time_to': t2.isoformat(),
                        'limit': PAGE, 'offset': offset, 'order_by': 'id asc', 'get_count': 'false'})
            rows += page
            if len(page) < PAGE:
                break
            offset += PAGE
        with open(path + '.tmp', 'w') as f:
            for r in rows:
                f.write(json.dumps(r) + '\n')
        os.rename(path + '.tmp', path)
        n += len(rows)
        print(t.strftime('%H:%M'), len(rows), n, flush=True)
    t = t2
print('done', n)
