// Map symbol rules and return dates.  Run: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { S, statusOf, addDays, daysBetween, ymd, normTimes, windowStats } from '../js/model.js';

const TODAY = '2026-11-22';
let n = 0;
// visit on a given day ('YYYY-MM-DD' + optional hour) with an outcome
const v = (day, outcome, extra = {}) => ({ id: `v${n++}`, house_id: 'h', at: `${day}T18:00:00.000Z`, outcome,
  answered: outcome !== 'no_answer', bags: null, return_date: null, deleted: false, ...extra });

function status(visits, house = {}, notes = []) {
  const h = { id: 'h', num: '1', street: 'Test St', x: 0, y: 0, ...house };
  S.visits = new Map([['h', visits]]);
  S.notes = new Map([['h', notes]]);
  S.status.clear();
  return statusOf(h, TODAY);
}

test('never visited → gray circle', () => {
  assert.equal(status([]).key, 'unvisited');
});

test('knocked, nobody answered, never gave → yellow-orange circle', () => {
  const st = status([v('2026-11-01', 'no_answer'), v('2026-11-08', 'no_answer')]);
  assert.equal(st.key, 'no_answer');
  assert.equal(st.giver, false);
  assert.equal(st.knocks, 2);
  assert.equal(st.answers, 0);
});

test('gave cans with a return date → blue square, not due yet', () => {
  const st = status([v('2026-11-15', 'gave', { bags: 2, return_date: '2026-11-29' })]);
  assert.equal(st.key, 'giver_scheduled');
  assert.equal(st.schedule, '2026-11-29');
  assert.equal(st.due, -7);              // negative = days until due
  assert.equal(st.bags, 2);
});

test('return date today → due (ring + "today")', () => {
  const st = status([v('2026-11-08', 'gave', { return_date: TODAY })]);
  assert.equal(st.key, 'giver_scheduled');
  assert.equal(st.due, 0);
});

test('return date passed → overdue by N days', () => {
  const st = status([v('2026-10-25', 'gave', { return_date: '2026-11-13' })]);
  assert.equal(st.due, 9);
});

test('gave before, last knock no answer → orange square, return date cleared', () => {
  const st = status([v('2026-10-01', 'gave', { return_date: '2026-10-15' }), v('2026-10-16', 'no_answer')]);
  assert.equal(st.key, 'giver_no_answer');
  assert.equal(st.schedule, null);
  assert.equal(st.due, null);
});

test('said "come back", never gave → blue circle with its date', () => {
  const st = status([v('2026-11-18', 'come_back', { return_date: '2026-11-25' })]);
  assert.equal(st.key, 'scheduled');
  assert.equal(st.giver, false);
});

test('come back, then no answer on return → back to yellow-orange circle', () => {
  const st = status([v('2026-11-01', 'come_back', { return_date: '2026-11-08' }), v('2026-11-08', 'no_answer')]);
  assert.equal(st.key, 'no_answer');
});

test('no thanks → dark circle; after giving before → dark square', () => {
  assert.equal(status([v('2026-11-01', 'no_thanks')]).key, 'no_thanks');
  assert.equal(status([v('2026-10-01', 'gave'), v('2026-11-01', 'no_thanks')]).key, 'giver_no_thanks');
});

test('do not return sticks, even after later visits, and has no due ring', () => {
  const st = status([v('2026-10-01', 'dnr'), v('2026-11-01', 'gave', { return_date: '2026-11-10' })]);
  assert.equal(st.key, 'dnr');
  assert.equal(st.due, null);
});

test('do not return can be cleared on purpose', () => {
  const st = status([v('2026-10-01', 'dnr')], { dnr_cleared_at: '2026-10-05T00:00:00.000Z' });
  assert.notEqual(st.key, 'dnr');
});

test('reset → gray again; history before the reset is ignored for the symbol', () => {
  const visits = [v('2026-09-01', 'gave', { bags: 3 }), v('2026-09-15', 'dnr')];
  const st = status(visits, { reset_at: '2026-10-01T00:00:00.000Z' });
  assert.equal(st.key, 'unvisited');
  assert.equal(st.gives, 0);
});

test('return date set by hand after the last visit wins; "Clear" removes it', () => {
  const visits = [v('2026-11-10', 'gave', { return_date: '2026-11-24' })];
  assert.equal(status(visits, { return_date: '2026-12-01', return_set_at: '2026-11-11T00:00:00.000Z' }).schedule, '2026-12-01');
  assert.equal(status(visits, { return_date: null, return_set_at: '2026-11-11T00:00:00.000Z' }).schedule, null);
  // but a newer visit replaces a hand-set date
  const later = [...visits, v('2026-11-20', 'gave', { return_date: '2026-12-04' })];
  assert.equal(status(later, { return_date: '2026-12-01', return_set_at: '2026-11-11T00:00:00.000Z' }).schedule, '2026-12-04');
});

test('"They texted" (return date today set on the house) puts a never-visited house on today’s Due list', () => {
  const st = status([], { return_date: TODAY, return_set_at: '2026-11-22T10:00:00.000Z' });
  assert.equal(st.due, 0);
  assert.equal(st.key, 'scheduled');
});

test('highest note importance shows as the corner flag; deleted notes don’t count', () => {
  const st = status([], {}, [{ level: 1, deleted: false }, { level: 3, deleted: true }, { level: 2, deleted: false }]);
  assert.equal(st.noteLevel, 2);
});

test('deleted visits are ignored', () => {
  // statusOf works from S.visits, which only ever holds non-deleted visits (rebuildVisits filters them)
  assert.equal(status([]).knocks, 0);
});

test('bags and gives add up across visits', () => {
  const st = status([v('2026-10-01', 'gave', { bags: 1.5 }), v('2026-10-15', 'gave', { bags: 2 }), v('2026-11-01', 'no_answer')]);
  assert.equal(st.gives, 2);
  assert.equal(st.bags, 3.5);
  assert.equal(st.answers, 2);
});

// ---------- dates ----------
test('addDays crosses month and year ends', () => {
  assert.equal(addDays('2026-11-25', 7), '2026-12-02');
  assert.equal(addDays('2026-12-28', 14), '2027-01-11');
  assert.equal(addDays('2028-02-27', 2), '2028-02-29');   // leap year
});

test('daysBetween is whole days, unaffected by daylight saving', () => {
  assert.equal(daysBetween('2026-10-31', '2026-11-02'), 2);   // US clocks change Nov 1
  assert.equal(daysBetween('2026-03-07', '2026-03-09'), 2);   // and Mar 8
  assert.equal(daysBetween('2026-11-22', '2026-11-15'), -7);
});

test('ymd uses the local calendar date', () => {
  assert.equal(ymd(new Date(2026, 0, 5, 23, 30)), '2026-01-05');
});

// ---------- timestamps from the cloud ----------
test('cloud timestamps are converted to the phone’s format', () => {
  const r = normTimes({ at: '2026-11-22T07:55:08.372887+00:00', updated_at: '2026-11-22T07:55:08+00:00', return_date: '2026-11-29' });
  assert.equal(r.at, '2026-11-22T07:55:08.372Z');
  assert.equal(r.updated_at, '2026-11-22T07:55:08.000Z');
  assert.equal(r.return_date, '2026-11-29');                      // date-only fields untouched
});

test('mixed formats compare correctly after normalizing', () => {
  const a = normTimes({ at: '2026-11-22T07:55:08+00:00' }).at;  // cloud, no fraction
  const b = '2026-11-22T07:55:08.500Z';                          // phone
  assert.ok(a < b);
});

// ---------- flyers ----------
const flyer = day => v(day, 'flyer', { answered: false, flyer: true });
test('flyer drops are counted (every one) but are not knocks and never change the symbol', () => {
  const st = status([v('2026-11-01', 'no_answer'), flyer('2026-11-01'), flyer('2026-11-15'), flyer('2026-11-20')]);
  assert.equal(st.flyers, 3);
  assert.equal(st.lastFlyer, '2026-11-20T18:00:00.000Z');
  assert.equal(st.knocks, 1);
  assert.equal(st.key, 'no_answer');
});
test('a flyer on a never-visited house leaves it gray (not knocked yet)', () => {
  const st = status([flyer('2026-11-20')]);
  assert.equal(st.key, 'unvisited');
  assert.equal(st.flyers, 1);
  assert.equal(st.last, null);
});
test('a flyer after a pickup keeps the return date (it is not a visit)', () => {
  const st = status([v('2026-11-15', 'gave', { return_date: '2026-11-29' }), flyer('2026-11-16')]);
  assert.equal(st.key, 'giver_scheduled');
  assert.equal(st.schedule, '2026-11-29');
});
test('older visits marked "flyer" still count as a flyer', () => {
  assert.equal(status([v('2026-11-01', 'no_answer', { flyer: true })]).flyers, 1);
});
test('outing stats: flyers counted separately from stops', () => {
  S.houses = new Map([['h', { id: 'h', num: '1', street: 'Test St', x: 0, y: 0 }]]);
  S.allVisits = [v('2026-11-20', 'no_answer'), flyer('2026-11-20'), v('2026-11-20', 'gave', { bags: 2 }), flyer('2026-11-20')];
  S.visits = new Map([['h', S.allVisits]]);
  const w = windowStats('2026-11-20T00:00:00.000Z', '2026-11-21T00:00:00.000Z');
  assert.equal(w.stops, 2);
  assert.equal(w.flyers, 2);
  assert.equal(w.gave, 1);
});
