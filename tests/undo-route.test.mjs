// Undo history and route planning.
import './helpers/fake-idb.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { S, logVisit, logFlyer, deleteVisit, setHouse, saveNote, statusOf, undoLog, undo } from '../js/model.js';
import { planRoute, walkMeters, walkPath, distancesFrom, scoreHouse, suggestRoute, improveOrder, fitPace } from '../js/route.js';

// A tiny neighbourhood: Main St runs east-west (y=0) from x=0 to x=400; Side St runs north from x=200.
const house = (id, x, y, street) => ({ id, num: id, street, x, y, rx: x, ry: y });
S.area = { origin: [0, 0], m: [80000, 110574], streets: [
  { n: 'Main St', c: 3, p: [0, 0, 100, 0, 200, 0, 300, 0, 400, 0] },
  { n: 'Side St', c: 3, p: [200, 0, 200, 100, 200, 200] },
] };
const H = [house('a', 50, 12, 'Main St'), house('b', 150, 12, 'Main St'), house('c', 250, 12, 'Main St'),
  house('d', 350, 12, 'Main St'), house('e', 212, 150, 'Side St'), house('home', 10, -12, 'Main St')];
function reset() {
  S.houses = new Map(H.map(h => [h.id, { ...h }]));
  S.overlay = new Map(); S.visits = new Map(); S.allVisits = []; S.notes = new Map(); S.status.clear();
  undoLog.length = 0;
}
const today = '2099-01-01';

// ---------- undo ----------
test('undo a logged visit', async () => {
  reset();
  await logVisit('a', { outcome: 'gave', bags: 2 });
  assert.equal(statusOf(S.houses.get('a'), today).key, 'giver');
  assert.equal(undoLog.length, 1);
  await undo(undoLog[0]);
  assert.equal(statusOf(S.houses.get('a'), today).key, 'unvisited');
  assert.equal(undoLog.length, 0, 'undoing does not add a new entry');
});

test('undo a deleted visit brings it back', async () => {
  reset();
  const v = await logVisit('b', { outcome: 'no_answer' });
  await deleteVisit(v);
  assert.equal(statusOf(S.houses.get('b'), today).knocks, 0);
  await undo(undoLog[undoLog.length - 1]);
  assert.equal(statusOf(S.houses.get('b'), today).knocks, 1);
});

test('undo a house setting restores the previous value', async () => {
  reset();
  await setHouse('c', { text_customer: true });
  assert.equal(S.houses.get('c').text_customer, true);
  await undo(undoLog[undoLog.length - 1]);
  assert.equal(S.houses.get('c').text_customer, false);
});

test('undo "They texted" removes it from the Due list again', async () => {
  reset();
  await setHouse('d', { text_customer: true, return_date: today, return_set_at: '2098-12-31T00:00:00.000Z', last_text_at: '2098-12-31T00:00:00.000Z', text_count: 1 });
  assert.equal(statusOf(S.houses.get('d'), today).due, 0);
  await undo(undoLog[undoLog.length - 1]);
  const h = S.houses.get('d');
  assert.equal(statusOf(h, today).due, null);
  assert.equal(h.text_count, 0);
});

test('undo note add, edit and delete', async () => {
  reset();
  await saveNote('a', null, { text: 'dog', level: 2 });
  const n = S.notes.get('a')[0];
  await saveNote('a', n, { text: 'big dog', level: 3 });
  assert.equal(n.text, 'big dog');
  await undo(undoLog[undoLog.length - 1]);           // undo the edit
  assert.equal(n.text, 'dog'); assert.equal(n.level, 2);
  await undo(undoLog[undoLog.length - 1]);           // undo the add
  assert.equal(n.deleted, true);
});

test('labels say what will be undone', async () => {
  reset();
  await logVisit('a', { outcome: 'come_back' });
  assert.match(undoLog[0].label, /Come back later · a Main St/);
});

// ---------- route ----------
test('walking distance follows the streets (plus driveways)', () => {
  reset();
  const m = walkMeters(S.houses.get('a'), S.houses.get('d'));
  assert.ok(Math.abs(m - (300 + 30)) < 1, `got ${m}`);
  const toSide = walkMeters(S.houses.get('b'), S.houses.get('e'));   // 50 along Main + 150 up Side St
  assert.ok(Math.abs(toSide - (50 + 150 + 30)) < 1, `got ${toSide}`);
});

test('the walking path runs along the street, not across yards', () => {
  reset();
  const p = walkPath(S.houses.get('b'), S.houses.get('e'));
  assert.ok(p.some(([x, y]) => x === 200 && y === 0), 'passes the corner of Main & Side');
});

test('stops are put in walking order from home', () => {
  reset();
  const shuffled = ['d', 'b', 'c', 'a'].map(id => S.houses.get(id));
  const plan = planRoute(shuffled, S.houses.get('home'), null);
  assert.deepEqual(plan.stops.map(h => h.id), ['a', 'b', 'c', 'd']);
});

test('a round trip with a side street comes out as short as possible', () => {
  reset();
  const all = ['d', 'e', 'a', 'c', 'b'].map(id => S.houses.get(id));
  const plan = planRoute(all, S.houses.get('home'), S.houses.get('home'));
  // best possible: out along Main St to d (340 m), up and back Side St (300 m), back home (340 m) = 980 m + 6 driveways x 30 m
  assert.ok(Math.abs(plan.meters - 1160) < 1, `got ${plan.meters} m, order ${plan.stops.map(h => h.id)}`);
  assert.equal(plan.legs.length, 6);
});

test('a bad starting order gets fixed (2-opt)', () => {
  reset();
  // zig-zag input; nearest-neighbour + 2-opt must not zig-zag
  const plan = planRoute(['b', 'd', 'a', 'c'].map(id => S.houses.get(id)), null, null);
  const ids = plan.stops.map(h => h.id).join('');
  assert.ok(ids === 'abcd' || ids === 'dcba', ids);
});

test('route length equals the sum of its legs', () => {
  reset();
  const plan = planRoute(['a', 'c', 'e'].map(id => S.houses.get(id)), S.houses.get('home'), null);
  assert.ok(Math.abs(plan.meters - plan.legs.reduce((t, m) => t + m, 0)) < 1e-6);
});

// ---------- one-pass distances ----------
test('one-pass distances match one-at-a-time distances', () => {
  reset();
  const hs = ['a', 'b', 'c', 'd', 'e'].map(id => S.houses.get(id));
  const fast = distancesFrom(S.houses.get('home'), hs);
  hs.forEach((h, i) => assert.ok(Math.abs(fast[i] - walkMeters(S.houses.get('home'), h)) < 1e-6));
});

// ---------- priorities ----------
const T = '2026-11-22';
const st = o => ({ key: 'unvisited', giver: false, gives: 0, bags: 0, knocks: 0, answers: 0, last: null, due: null, ...o });
const lastOn = day => ({ at: `${day}T18:00:00.000Z` });
test('texted beats overdue beats due-soon beats check-ins beats new houses', () => {
  const h = { id: 'x' };
  const texted = scoreHouse({ ...h, last_text_at: '2026-11-22T08:00:00.000Z' }, st({ key: 'giver_scheduled', giver: true, gives: 3, bags: 6, last: lastOn('2026-11-10'), due: 0 }), T);
  const overdue = scoreHouse(h, st({ key: 'giver_scheduled', giver: true, gives: 3, bags: 6, last: lastOn('2026-11-01'), due: 7 }), T);
  const soon = scoreHouse(h, st({ key: 'giver_scheduled', giver: true, gives: 3, bags: 6, last: lastOn('2026-11-10'), due: -2 }), T);
  const check = scoreHouse(h, st({ key: 'giver_no_answer', giver: true, gives: 3, bags: 6, last: lastOn('2026-10-20') }), T);
  const fresh = scoreHouse(h, st({}), T);
  assert.deepEqual([texted.kind, overdue.kind, soon.kind, check.kind, fresh.kind], ['texted', 'due', 'soon', 'check', 'new']);
  assert.ok(texted.score > overdue.score && overdue.score > soon.score && soon.score > check.score && check.score > fresh.score);
});
test('more overdue and bigger givers rank higher', () => {
  const g = (due, bags) => scoreHouse({ id: 'x' }, st({ key: 'giver_scheduled', giver: true, gives: 2, bags, last: lastOn('2026-11-01'), due }), T).score;
  assert.ok(g(10, 4) > g(2, 4));
  assert.ok(g(5, 8) > g(5, 2));
});
test('never suggested: do-not-return, no thanks, home, knocked today, never-answers, scheduled later', () => {
  const none = (h, o) => assert.equal(scoreHouse({ id: 'x', ...h }, st(o), T), null);
  none({}, { key: 'dnr' });
  none({}, { key: 'no_thanks', knocks: 1, answers: 1, last: lastOn('2026-10-01') });
  none({ is_home: true }, {});
  none({}, { key: 'no_answer', knocks: 1, last: lastOn(T) });
  none({}, { key: 'no_answer', knocks: 6, answers: 0, last: lastOn('2026-10-01') });
  none({}, { key: 'giver_scheduled', giver: true, gives: 1, last: lastOn('2026-11-20'), due: -10 });
});

// ---------- time budget ----------
test('a short outing keeps the most valuable stops and fits the time', () => {
  reset();
  const H2 = S.houses;
  const cands = [
    { h: H2.get('d'), score: 300, kind: 'texted', stopMin: 4 },
    { h: H2.get('a'), score: 12, kind: 'new', stopMin: 2.5 },
    { h: H2.get('b'), score: 12, kind: 'new', stopMin: 2.5 },
    { h: H2.get('e'), score: 160, kind: 'due', stopMin: 4 },
  ];
  // d + e and back home takes ~21.7 min walking; 24 min leaves no room for the low-value new houses
  const plan = suggestRoute(cands, H2.get('home'), H2.get('home'), 24, 1.3);
  const ids = plan.stops.map(h => h.id);
  assert.ok(ids.includes('d') && ids.includes('e'), `got ${ids}`);
  assert.ok(plan.seconds <= 24 * 60, `took ${plan.seconds}s`);
  // and with only 18 minutes it still keeps the texted house
  const short = suggestRoute(cands, H2.get('home'), H2.get('home'), 18, 1.3);
  assert.ok(short.stops.some(h => h.id === 'd'));
  assert.ok(short.seconds <= 18 * 60);
});
test('a long outing takes every worthwhile stop', () => {
  reset();
  const cands = ['a', 'b', 'c', 'd', 'e'].map(id => ({ h: S.houses.get(id), score: 20, kind: 'new', stopMin: 2.5 }));
  const plan = suggestRoute(cands, S.houses.get('home'), S.houses.get('home'), 240, 1.3);
  assert.equal(plan.stops.length, 5);
});
test('the bike covers more stops than walking in the same time', () => {
  reset();
  const cands = ['a', 'b', 'c', 'd', 'e'].map(id => ({ h: S.houses.get(id), score: 20, kind: 'new', stopMin: 1 }));
  const walk = suggestRoute(cands, S.houses.get('home'), S.houses.get('home'), 12, 1.3);
  const bike = suggestRoute(cands, S.houses.get('home'), S.houses.get('home'), 12, 3.5);
  assert.ok(bike.stops.length > walk.stops.length, `walk ${walk.stops.length}, bike ${bike.stops.length}`);
});

// ---------- order improvement and pace ----------
test('order improvement untangles a scrambled line of stops', () => {
  const xs = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110];        // stops along a straight road
  const D = xs.map(a => xs.map(b => Math.abs(a - b)));
  const order = [5, 2, 9, 1, 7, 3, 10, 4, 8, 6];                       // 0 = start, 11 = finish (fixed)
  const len = improveOrder(order, 0, 11, D);
  assert.deepEqual(order, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(len, 110);
});
test('order improvement with open ends finds the straight walk', () => {
  const xs = [30, 0, 50, 10, 40, 20];
  const D = xs.map(a => xs.map(b => Math.abs(a - b)));
  const order = [0, 1, 2, 3, 4, 5];
  assert.equal(improveOrder(order, -1, -1, D), 50);
});
test('pace fitting recovers his walking speed and stop times', () => {
  // made-up outings at 10 min/km, 1.2 min per knock, 5 min per pickup
  const rows = [[3, 20, 5], [5, 40, 10], [2, 15, 3], [6, 30, 12], [4, 25, 8], [1.5, 10, 2], [7, 50, 9], [3.5, 18, 7], [2.5, 22, 4]]
    .map(([km, knocks, picks]) => ({ km, knocks, picks, min: 10 * km + 1.2 * knocks + 5 * picks }));
  const p = fitPace(rows);
  assert.ok(Math.abs(p.speed - 1000 / 600) < 0.01, `speed ${p.speed}`);
  assert.ok(Math.abs(p.knockMin - 1.2) < 0.01 && Math.abs(p.pickupMin - 5) < 0.01);
  assert.equal(fitPace(rows.slice(0, 5)), null, 'needs at least 8 outings');
});

test('each "Left a flyer" tap saves right away, counts up, and can be undone', async () => {
  reset();
  await logFlyer('a'); await logFlyer('a');
  assert.equal(statusOf(S.houses.get('a'), today).flyers, 2);
  assert.equal(statusOf(S.houses.get('a'), today).knocks, 0);
  assert.match(undoLog[undoLog.length - 1].label, /Flyer left · a Main St/);
  await undo(undoLog[undoLog.length - 1]);
  assert.equal(statusOf(S.houses.get('a'), today).flyers, 1);
});
