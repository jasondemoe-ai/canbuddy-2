#!/usr/bin/env python3
"""Convert a Can Buddy v1 (Lovable) export into a Can Buddy 2 backup file.

Usage:  python3 tools/import_v1.py <v1-export.json> [out.json]
        (default output: v1-import.json in the current folder)

Then in Can Buddy 2: More -> Backup file -> Restore / import file.

The input is the JSON from v1's Backup History -> Export (an object with "savedMaps"),
or a device_data row ({"data": {...}}). Re-running is safe: every record gets a stable id,
so importing a newer export later updates/extends instead of duplicating.
"""
import json, math, os, re, sys, uuid
from datetime import datetime, timezone, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
NS = uuid.UUID('6f1c1f7e-3c55-4b8e-9b51-0c2a1b9d7e11')   # namespace for stable ids
uid = lambda s: str(uuid.uuid5(NS, s))

src = sys.argv[1]
out_path = sys.argv[2] if len(sys.argv) > 2 else 'v1-import.json'
raw = json.load(open(src))
if 'data' in raw and 'savedMaps' in raw['data']: raw = raw['data']
maps = raw['savedMaps']

area = json.load(open(os.path.join(ROOT, 'data', 'area.json')))
LAT0, LON0 = area['origin']; MX, MY = area['m']
xy = lambda lat, lon: ((lon - LON0) * MX, (lat - LAT0) * MY)
latlon = lambda x, y: (round(LAT0 + y / MY, 6), round(LON0 + x / MX, 6))

def slug(num, street): return re.sub(r'[^a-z0-9]+', '-', f'{num} {street}'.lower()).strip('-')
ABBR = {'st': 'street', 'dr': 'drive', 'ave': 'avenue', 'av': 'avenue', 'ct': 'court', 'ln': 'lane', 'pl': 'place',
        'rd': 'road', 'cir': 'circle', 'n': 'north', 's': 'south', 'e': 'east', 'w': 'west'}
def norm_addr(a):
    words = re.sub(r'[.,#]', ' ', (a or '').lower()).split()
    return ' '.join(ABBR.get(w, w) for w in words)

# id -> [id, num, street, x, y] using REAL positions (the drawn map is stretched)
base = {h[0]: [h[0], h[1], h[2], h[5] if len(h) > 6 else h[3], h[6] if len(h) > 6 else h[4]] for h in area['houses']}
by_addr = {norm_addr(f'{h[1]} {h[2]}'): h[0] for h in area['houses']}
# simple grid for nearest-house lookups
GRID = {}
for h in base.values(): GRID.setdefault((int(h[3] // 50), int(h[4] // 50)), []).append(h)
def nearest(x, y, taken, max_d=22):
    best, bd = None, max_d
    gx, gy = int(x // 50), int(y // 50)
    for i in (-1, 0, 1):
        for j in (-1, 0, 1):
            for h in GRID.get((gx + i, gy + j), []):
                d = math.hypot(h[3] - x, h[4] - y)
                if d < bd and h[0] not in taken: best, bd = h, d
    return best

LEVEL = {'🟥': 3, '🔴': 3, '🟧': 2, '🟠': 2, '🟨': 1, '🟡': 1}
def split_note(text):
    lvl = max([LEVEL[c] for c in text if c in LEVEL] or [0])
    clean = re.sub('[' + ''.join(LEVEL) + ']', '', text).strip()
    return clean, lvl

def ts(s): return datetime.fromisoformat(s.replace('Z', '+00:00'))
def iso(d): return d.astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.') + f'{d.microsecond // 1000:03d}Z'

now = iso(datetime.now(timezone.utc))
houses_out, visits_out, notes_out = [], [], []
stats = {'v1_houses': 0, 'matched_address': 0, 'matched_location': 0, 'custom': 0, 'visits': 0,
         'skipped_duplicate_status': 0, 'resets': 0, 'pre_history_givers': 0, 'notes': 0, 'flagged_notes': 0,
         'return_dates': 0, 'dnr': 0}
unmatched = []
taken = set()

for map_name, m in maps.items():
    home_id = m.get('homeHouseId')
    for h in m.get('houses', []):
        stats['v1_houses'] += 1
        vid = h['id']
        addr = (h.get('address') or '').strip()
        lat, lng = h.get('lat'), h.get('lng')
        x, y = xy(lat, lng) if lat is not None else (None, None)

        # ---- match to a Can Buddy 2 house ----
        hid = by_addr.get(norm_addr(addr))
        if hid and hid not in taken: stats['matched_address'] += 1
        else:
            hid = None
            near = nearest(x, y, taken) if x is not None else None
            if near: hid = near[0]; stats['matched_location'] += 1
        custom = None
        real = [v for v in h.get('visits') or [] if v.get('action') != 'initial']
        if not hid and not real and not (h.get('notes') or '').strip():
            stats['skipped_empty_duplicates'] = stats.get('skipped_empty_duplicates', 0) + 1
            continue                              # an empty extra pin with nothing recorded
        if not hid:
            num = (re.match(r'^\s*(\d+)', addr) or re.match(r'^\s*(\d{3,5})', h.get('notes') or '') or [None, '?'])[1]
            street = re.sub(r'^\s*\d+\s*', '', addr) if addr and addr.lower() != 'unknown' else ''
            hid = 'v1-' + re.sub(r'[^a-zA-Z0-9_-]', '', vid)
            custom = {'id': hid, 'num': num, 'street': street or 'Unknown street', 'x': round(x, 1), 'y': round(y, 1),
                      'lat': lat, 'lon': lng, 'custom': True, 'updated_at': now}
            stats['custom'] += 1
            unmatched.append(f'{addr or "(no address)"} @ {lat},{lng}')
        taken.add(hid)
        if custom: num, street = custom['num'], custom['street']
        else: num, street = base[hid][1], base[hid][2]
        address = f'{num} {street}'

        # ---- visits ----
        house_fields = {}
        conv = []
        for v in sorted(h.get('visits') or [], key=lambda v: v['ts']):
            a, s, t = v.get('action'), v.get('status'), ts(v['ts'])
            if a == 'initial': continue
            if a == 'reset' or (a == 'status-change' and s == 'not-visited'):
                house_fields['reset_at'] = iso(t); stats['resets'] += 1; continue
            if a == 'got-cans': outcome = 'gave'
            elif a == 'status-change' and s == 'no-answer': outcome = 'no_answer'
            elif a == 'status-change' and s == 'come-back': outcome = 'come_back'
            elif a == 'status-change' and s == 'dont-return': outcome = 'dnr'
            else: continue
            # v1 often logs "got cans" then a separate "come back" status a few seconds later: same visit.
            if outcome == 'come_back' and conv and conv[-1]['outcome'] == 'gave' and t - ts(conv[-1]['at']) < timedelta(minutes=10):
                stats['skipped_duplicate_status'] += 1; continue
            if outcome == 'dnr': stats['dnr'] += 1
            conv.append({'id': uid(f'{vid}|{v["ts"]}|{a}|{s}'), 'house_id': hid, 'address': address, 'at': iso(t),
                         'outcome': outcome, 'answered': outcome != 'no_answer',
                         'bags': v.get('bags') if outcome == 'gave' else None, 'return_date': None,
                         'flyer': False, 'deleted': False, 'updated_at': iso(t)})

        # gave before v1 kept a visit log
        if h.get('everDonated') and not any(c['outcome'] == 'gave' for c in conv):
            first = ts(conv[0]['at']) if conv else ts('2026-04-01T12:00:00Z')
            t = first - timedelta(minutes=1)
            conv.insert(0, {'id': uid(f'{vid}|pre-history-gave'), 'house_id': hid, 'address': address, 'at': iso(t),
                            'outcome': 'gave', 'answered': True, 'bags': None, 'return_date': None, 'flyer': False,
                            'deleted': False, 'updated_at': iso(t)})
            stats['pre_history_givers'] += 1

        # v1's current status is the final word: sometimes its color changed without a history entry.
        st1 = h.get('status')
        reset_at = house_fields.get('reset_at')
        rel = [c for c in conv if not reset_at or c['at'] > reset_at]
        def add_fix(outcome):
            base_t = max([ts(c['at']) for c in conv] + ([ts(reset_at)] if reset_at else []) or [ts('2026-04-02T12:00:00Z')])
            t = base_t + timedelta(seconds=1)
            conv.append({'id': uid(f'{vid}|status-fix|{outcome}'), 'house_id': hid, 'address': address, 'at': iso(t),
                         'outcome': outcome, 'answered': outcome != 'no_answer', 'bags': None, 'return_date': None,
                         'flyer': False, 'deleted': False, 'updated_at': iso(t)})
            stats['status_fixes'] = stats.get('status_fixes', 0) + 1
        if st1 == 'not-visited':
            if rel: house_fields['reset_at'] = iso(ts(rel[-1]['at']) + timedelta(seconds=1)); stats['status_fixes'] = stats.get('status_fixes', 0) + 1
        elif st1 == 'dont-return':
            if not any(c['outcome'] == 'dnr' for c in rel): add_fix('dnr')
        elif st1 == 'no-answer':
            if not rel or rel[-1]['outcome'] != 'no_answer': add_fix('no_answer')
        elif st1 == 'come-back':
            if not rel or rel[-1]['outcome'] not in ('gave', 'come_back'): add_fix('come_back')

        # current return date
        cbd = h.get('comeBackDate')
        if cbd and h.get('status') == 'come-back':
            stats['return_dates'] += 1
            last = conv[-1] if conv else None
            if last and last['outcome'] in ('gave', 'come_back'): last['return_date'] = cbd[:10]
            else:
                house_fields['return_date'] = cbd[:10]
                house_fields['return_set_at'] = iso((ts(last['at']) if last else ts(now)) + timedelta(seconds=1))

        # do-not-return that v1 later lifted
        dnrs = [c for c in conv if c['outcome'] == 'dnr']
        if dnrs and h.get('status') != 'dont-return':
            after = [c for c in conv if c['at'] > dnrs[-1]['at']]
            house_fields['dnr_cleared_at'] = after[0]['at'] if after else now

        visits_out += conv
        stats['visits'] += len(conv)

        # ---- notes ----
        text = (h.get('notes') or '').strip()
        if text:
            clean, lvl = split_note(text)
            if clean or lvl:
                notes_out.append({'id': uid(f'{vid}|note'), 'house_id': hid, 'text': clean or '(flag)', 'level': lvl,
                                  'created_at': conv[0]['at'] if conv else now, 'deleted': False, 'updated_at': now})
                stats['notes'] += 1; stats['flagged_notes'] += 1 if lvl else 0

        # ---- house row (only when needed) ----
        if custom or house_fields:
            row = custom or {'id': hid, 'num': num, 'street': street, 'x': base[hid][3], 'y': base[hid][4],
                             'lat': latlon(base[hid][3], base[hid][4])[0], 'lon': latlon(base[hid][3], base[hid][4])[1],
                             'updated_at': now}
            row.update(house_fields)
            houses_out.append(row)

out = {'app': 'canbuddy', 'v': 1, 'exported_at': now, 'source': f'canbuddy-v1 ({os.path.basename(src)})',
       'houses': houses_out, 'visits': visits_out, 'notes': notes_out, 'areas': []}
json.dump(out, open(out_path, 'w'), separators=(',', ':'))
for k, v in stats.items(): print(f'{k:>26}: {v}')
if unmatched:
    print('\nAdded as new houses (no match on the map):')
    for u in unmatched[:40]: print('  ', u)
    if len(unmatched) > 40: print(f'   ...and {len(unmatched) - 40} more')
print(f'\nWrote {out_path} ({os.path.getsize(out_path) // 1024} KB)')
