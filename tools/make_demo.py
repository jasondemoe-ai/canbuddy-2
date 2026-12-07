#!/usr/bin/env python3
"""Build the made-up demo neighborhood (data/area.json) and demo history (demo/demo-backup.json).

Every street, house, visit and dollar is invented, and the map sits at latitude 0, longitude 0 in the ocean.
The real app uses a private map file in the same format. Run: python3 tools/make_demo.py [today, e.g. 2026-12-07]
"""
import datetime as dt, json, math, os, random, sys, uuid
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
rnd = random.Random(7)
AVES = ['Acorn Lane', 'Birch Lane', 'Cedar Avenue', 'Dogwood Avenue', 'Elder Way', 'Fern Avenue', 'Ginkgo Lane', 'Hazel Avenue', 'Ivy Way']
CROSS = ['Robin Street', 'Sparrow Street', 'Finch Street', 'Heron Street', 'Wren Street', 'Plover Street', 'Osprey Street']
W, H, GAP_X, GAP_Y = 1200, 800, 200, 100
bend = lambda x, y: (x + 14 * math.sin(y / 170), y + 11 * math.sin(x / 210))      # gentle curves
ipt = lambda x, y: tuple(round(v) for v in bend(x, y))
park = lambda x, y: 400 < x < 600 and 290 < y < 510

streets, houses = [], []
for r, name in enumerate(AVES):
    y, p = r * GAP_Y, []
    for x in range(0, W + 1, 20): p += ipt(x, y)
    si = len(streets); streets.append({'n': name, 'c': 2 if r in (0, len(AVES) - 1) else 3, 'p': p})
    n = 0
    for x in range(30, W, 20):
        if x % GAP_X < 30 or x % GAP_X > 170: continue
        for side in (1, -1):
            num = (1602 if side > 0 else 1601) + 2 * n
            if park(x, y + side * 14): continue
            hx, hy = (round(v, 1) for v in bend(x + (3 if side < 0 else -3), y + side * 16))
            houses.append([f"{num}-{name.lower().replace(' ', '-')}", str(num), name, hx, hy, hx, hy, si])
        n += 1
for c, name in enumerate(CROSS):
    x, p = c * GAP_X, []
    for y in range(0, H + 1, 20): p += ipt(x, y)
    streets.append({'n': name, 'c': 2 if c in (0, len(CROSS) - 1) else 3, 'p': p})
area = {'v': 2, 'origin': [0, 0], 'm': [111320, 110574], 'source': 'Made-up demo neighborhood', 'streets': streets, 'houses': houses}

# ---- pretend history
today = dt.date.fromisoformat(sys.argv[1]) if len(sys.argv) > 1 else dt.date.today()
uid = lambda: str(uuid.UUID(int=rnd.getrandbits(128), version=4))
iso = lambda t: t.strftime('%Y-%m-%dT%H:%M:%S.000Z')
out = {'app': 'canbuddy', 'v': 1, 'exported_at': iso(dt.datetime.combine(today, dt.time(20)))}
for t in ('houses', 'visits', 'notes', 'areas', 'sessions', 'cashins'): out[t] = []
days = [today - dt.timedelta(days=d) for d in range(150, 0, -6)]
worked = [h for h in houses if h[3] < 1010 and rnd.random() < .9]
by_day = {}
for h in worked:
    kind = rnd.choices(['giver', 'quiet', 'later', 'no', 'dnr'], [30, 38, 12, 14, 6])[0]
    for d in sorted(rnd.sample(days, rnd.randint(1, 4))): by_day.setdefault(d, []).append((h, kind))
for d in sorted(by_day):
    group = sorted(by_day[d], key=lambda g: (g[0][7], g[0][3]))[:70]
    start = dt.datetime.combine(d, dt.time(21)); t = start
    for h, kind in group:
        t += dt.timedelta(seconds=rnd.randint(45, 130))
        o = {'giver': rnd.choices(['gave', 'no_answer', 'come_back'], [6, 3, 1])[0], 'quiet': 'no_answer', 'later': 'come_back', 'no': 'no_thanks', 'dnr': 'dnr'}[kind]
        ret = None
        if o == 'gave' and rnd.random() < .4 or o == 'come_back': ret = str(d + dt.timedelta(days=rnd.choice([14, 21, 28, 45])))
        out['visits'].append({'id': uid(), 'house_id': h[0], 'address': f'{h[1]} {h[2]}', 'at': iso(t), 'outcome': o, 'answered': o != 'no_answer',
                              'bags': rnd.choice([1, 1, 2, 3]) if o == 'gave' else None, 'return_date': ret, 'flyer': False, 'deleted': False, 'updated_at': iso(t)})
        if o == 'gave' and rnd.random() < .06:
            out['notes'].append({'id': uid(), 'house_id': h[0], 'text': rnd.choice(['Bags by the side gate', 'Friendly dog', 'Best after 4']), 'level': rnd.choice([0, 1, 2]),
                                 'created_at': iso(t), 'deleted': False, 'updated_at': iso(t)})
    out['sessions'].append({'id': uid(), 'started_at': iso(start), 'ended_at': iso(t), 'paused_ms': 0, 'paused_at': None, 'steps': len(group) * 45, 'deleted': False, 'updated_at': iso(t)})
for k, d in enumerate(days[3::6]):
    amt = [96.0, 118.5, 87.0, 132.0, 104.5][k % 5]
    out['cashins'].append({'id': uid(), 'day': str(d), 'since': None, 'amount': amt, 'kept': round(amt * .6, 2), 'cans': int(amt * 10), 'note': None, 'deleted': False,
                           'updated_at': iso(dt.datetime.combine(d, dt.time(23)))})
for path, data in (('data/area.json', area), ('demo/demo-backup.json', out)):
    full = os.path.join(ROOT, path); os.makedirs(os.path.dirname(full), exist_ok=True)
    with open(full, 'w') as f: json.dump(data, f, separators=(',', ':'))
print(len(houses), 'houses,', len(streets), 'streets,', len(out['visits']), 'visits')
