"""Tests for tools/import_v1.py (Can Buddy v1 -> Can Buddy 2).  Run: python3 -m unittest discover tests"""
import json, os, subprocess, sys, tempfile, unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
IMPORTER = os.path.join(ROOT, 'tools', 'import_v1.py')

def visit(ts, action, status, **kw): return {'ts': ts, 'action': action, 'status': status, **kw}
INIT = visit('2026-04-02T14:51:20.000Z', 'initial', 'not-visited')

V1 = {'currentMapName': 'Zone #2', 'savedMaps': {'Zone #2': {'name': 'Zone #2', 'homeHouseId': None, 'homeCoords': {}, 'houses': [
    # gave cans, then v1's automatic "come back" tap 13 s later (same visit), with a return date
    {'id': 'h_gave', 'address': '1622 Acorn Lane', 'lat': 0.001, 'lng': 0.001, 'status': 'come-back',
     'comeBackDate': '2026-11-29', 'everDonated': True, 'notes': '',
     'visits': [INIT, visit('2026-11-15T20:00:00.000Z', 'got-cans', 'come-back', bags=2),
                visit('2026-11-15T20:00:13.000Z', 'status-change', 'come-back')]},
    # v1 shows "don't return" but its history never logged it
    {'id': 'h_dnr', 'address': '1619 Birch Lane', 'lat': 0.001, 'lng': 0.001, 'status': 'dont-return', 'notes': '',
     'visits': [visit('2026-06-01T20:00:00.000Z', 'status-change', 'no-answer')]},
    # v1 shows gray (not visited) but has an old knock and no reset entry
    {'id': 'h_gray', 'address': '1616 Birch Lane', 'lat': 0.001, 'lng': 0.001, 'status': 'not-visited', 'notes': '',
     'visits': [visit('2026-05-01T20:00:00.000Z', 'status-change', 'no-answer')]},
    # gave before v1 kept a log
    {'id': 'h_pre', 'address': '1623 Acorn Lane', 'lat': 0.001, 'lng': 0.001, 'status': 'no-answer', 'everDonated': True,
     'notes': '', 'visits': [visit('2026-07-01T20:00:00.000Z', 'status-change', 'no-answer')]},
    # note with red emoji squares; address written with an abbreviation
    {'id': 'h_note', 'address': '1618 Acorn Ln', 'lat': 0.001, 'lng': 0.001, 'status': 'not-visited',
     'notes': 'Cans at side gate 🟥🟥🟥', 'visits': [INIT]},
    # reset in the middle of the history
    {'id': 'h_reset', 'address': '1625 Acorn Lane', 'lat': 0.001, 'lng': 0.001, 'status': 'no-answer', 'notes': '',
     'visits': [visit('2026-05-01T20:00:00.000Z', 'got-cans', 'come-back', bags=1),
                visit('2026-06-01T20:00:00.000Z', 'reset', 'not-visited'),
                visit('2026-07-01T20:00:00.000Z', 'status-change', 'no-answer')]},
    # empty duplicate pin far from any house: skipped
    {'id': 'h_dup', 'address': 'Unknown', 'lat': 1.0, 'lng': 1.0, 'status': 'not-visited', 'notes': '', 'visits': [INIT]},
]}}}

def run_import(data):
    with tempfile.TemporaryDirectory() as d:
        src, out = os.path.join(d, 'v1.json'), os.path.join(d, 'out.json')
        with open(src, 'w') as f: json.dump(data, f)
        r = subprocess.run([sys.executable, '-I', IMPORTER, src, out], capture_output=True, text=True)
        if r.returncode: raise AssertionError(r.stderr)
        with open(out) as f: return json.load(f), r.stdout

class ImportV1(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.out, cls.log = run_import(V1)
        cls.visits = {}
        for v in cls.out['visits']: cls.visits.setdefault(v['house_id'], []).append(v)
        cls.houses = {h['id']: h for h in cls.out['houses']}

    def test_backup_format(self):
        self.assertEqual(self.out['app'], 'canbuddy')
        for t in ('houses', 'visits', 'notes', 'areas'): self.assertIn(t, self.out)

    def test_matches_by_address_including_abbreviations(self):
        self.assertIn('1622-acorn-lane', self.visits)
        self.assertEqual(self.out['notes'][0]['house_id'], '1618-acorn-lane')   # "1618 Acorn Ln"

    def test_got_cans_becomes_gave_with_bags_and_return_date(self):
        vs = self.visits['1622-acorn-lane']
        self.assertEqual(len(vs), 1, 'the automatic "come back" tap seconds later is the same visit')
        self.assertEqual(vs[0]['outcome'], 'gave')
        self.assertEqual(vs[0]['bags'], 2)
        self.assertEqual(vs[0]['return_date'], '2026-11-29')

    def test_initial_entries_are_not_visits(self):
        self.assertNotIn('1618-acorn-lane', self.visits)

    def test_current_v1_status_wins_when_history_is_missing_it(self):
        self.assertEqual(self.visits['1619-birch-lane'][-1]['outcome'], 'dnr')
        self.assertIn('reset_at', self.houses['1616-birch-lane'])               # gray in v1 -> reset after the old knock
        self.assertGreater(self.houses['1616-birch-lane']['reset_at'], self.visits['1616-birch-lane'][-1]['at'])

    def test_gave_before_logging_still_counts_as_a_giver(self):
        vs = self.visits['1623-acorn-lane']
        self.assertEqual(vs[0]['outcome'], 'gave')
        self.assertLess(vs[0]['at'], vs[1]['at'])
        self.assertEqual(vs[-1]['outcome'], 'no_answer')

    def test_emoji_squares_become_a_note_flag(self):
        n = self.out['notes'][0]
        self.assertEqual(n['text'], 'Cans at side gate')
        self.assertEqual(n['level'], 3)

    def test_reset_is_kept_and_later_visits_follow_it(self):
        h = self.houses['1625-acorn-lane']
        self.assertTrue(h['reset_at'].startswith('2026-06-01'))
        self.assertEqual([v['outcome'] for v in self.visits['1625-acorn-lane']], ['gave', 'no_answer'])

    def test_empty_duplicate_pins_are_skipped(self):
        self.assertIn('skipped_empty_duplicates: 1', self.log)
        self.assertFalse(any(h['id'].startswith('v1-') for h in self.out['houses']))

    def test_answered_flag(self):
        for v in self.out['visits']:
            self.assertEqual(v['answered'], v['outcome'] != 'no_answer')

    def test_running_twice_gives_the_same_ids(self):
        again, _ = run_import(V1)
        self.assertEqual(sorted(v['id'] for v in again['visits']), sorted(v['id'] for v in self.out['visits']))
        self.assertEqual(sorted(n['id'] for n in again['notes']), sorted(n['id'] for n in self.out['notes']))

if __name__ == '__main__':
    unittest.main()
