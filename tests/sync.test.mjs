// Sync merging: what the phone accepts from the cloud, what counts as uploaded, and merging into memory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseRemote, stillUnchanged, clean } from '../js/sync.js';
import { S, mergeRemote, statusOf } from '../js/model.js';

const T1 = '2026-11-22T10:00:00.000Z', T2 = '2026-11-22T11:00:00.000Z', T3 = '2026-11-22T12:00:00.000Z';

test('cloud rows are accepted when this device has no unsynced change', () => {
  const local = new Map([['a', { id: 'a', text: 'old', updated_at: T1, _dirty: 0 }]]);
  const got = chooseRemote(local, [{ id: 'a', text: 'new', updated_at: T2, synced_at: T2 }]);
  assert.equal(got.length, 1);
  assert.equal(got[0].text, 'new');
  assert.equal(got[0]._dirty, 0);
  assert.equal('synced_at' in got[0], false);
});

test('a newer unsynced edit on this device is kept (newest edit wins)', () => {
  const local = new Map([['a', { id: 'a', text: 'mine', updated_at: T3, _dirty: 1 }]]);
  assert.equal(chooseRemote(local, [{ id: 'a', text: 'theirs', updated_at: T2 }]).length, 0);
});

test('an older unsynced edit on this device loses to a newer cloud edit', () => {
  const local = new Map([['a', { id: 'a', text: 'mine', updated_at: T1, _dirty: 1 }]]);
  const got = chooseRemote(local, [{ id: 'a', text: 'theirs', updated_at: T2 }]);
  assert.equal(got[0].text, 'theirs');
});

test('cloud timestamps in "+00:00" format compare correctly against phone timestamps', () => {
  // same moment written two ways must not look newer than the local edit
  const local = new Map([['a', { id: 'a', updated_at: '2026-11-22T11:00:00.500Z', _dirty: 1 }]]);
  assert.equal(chooseRemote(local, [{ id: 'a', updated_at: '2026-11-22T11:00:00.2+00:00' }]).length, 0);
  assert.equal(chooseRemote(local, [{ id: 'a', updated_at: '2026-11-22T11:00:01+00:00' }]).length, 1);
});

test('rows new to this device are always accepted', () => {
  assert.equal(chooseRemote(new Map(), [{ id: 'z', updated_at: T1 }]).length, 1);
});

test('only rows not edited again during the upload are marked synced', () => {
  const uploaded = [{ id: 'a', updated_at: T1 }, { id: 'b', updated_at: T1 }];
  const current = new Map([['a', { id: 'a', updated_at: T1 }], ['b', { id: 'b', updated_at: T2 }]]);  // b edited meanwhile
  assert.deepEqual(stillUnchanged(uploaded, current).map(r => r.id), ['a']);
});

test('uploads contain exactly the database columns, with defaults filled in', () => {
  const row = clean('visits', { id: 'v1', house_id: 'h', at: T1, outcome: 'gave', updated_at: T1, _dirty: 1, extra: 'x' });
  assert.equal('_dirty' in row, false);
  assert.equal('extra' in row, false);
  assert.equal(row.flyer, false);
  assert.equal(row.bags, null);
  assert.equal(row.deleted, false);
});

test('every upload in a batch has the same columns (the cloud requires it)', () => {
  const a = clean('houses', { id: 'a', updated_at: T1 }), b = clean('houses', { id: 'b', text_customer: true, last_text_at: T2, updated_at: T2 });
  assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort());
});

// ---------- merging into what the app shows ----------
function fresh() {
  S.houses = new Map([['h', { id: 'h', num: '1', street: 'Test St', x: 0, y: 0, rx: 0, ry: 0 }]]);
  S.overlay = new Map(); S.visits = new Map(); S.allVisits = []; S.notes = new Map(); S.areas = []; S.status.clear();
}

test('visits from another device show up and change the symbol', () => {
  fresh();
  assert.equal(statusOf(S.houses.get('h'), '2026-11-22').key, 'unvisited');
  mergeRemote('visits', [{ id: 'v1', house_id: 'h', at: '2026-11-20T18:00:00+00:00', outcome: 'gave', answered: true,
    bags: 2, return_date: '2026-11-27', deleted: false, updated_at: '2026-11-20T18:00:00+00:00' }]);
  const st = statusOf(S.houses.get('h'), '2026-11-22');
  assert.equal(st.key, 'giver_scheduled');
  assert.equal(S.allVisits[0].at, '2026-11-20T18:00:00.000Z');   // normalized on the way in
});

test('a visit deleted on another device disappears here', () => {
  fresh();
  const base = { id: 'v1', house_id: 'h', at: T1, outcome: 'gave', answered: true, deleted: false, updated_at: T1 };
  mergeRemote('visits', [base]);
  mergeRemote('visits', [{ ...base, deleted: true, updated_at: T2 }]);
  assert.equal((S.visits.get('h') || []).length, 0);
  assert.equal(statusOf(S.houses.get('h'), '2026-11-22').key, 'unvisited');
});

test('the same visit arriving twice is not counted twice', () => {
  fresh();
  const v = { id: 'v1', house_id: 'h', at: T1, outcome: 'no_answer', answered: false, deleted: false, updated_at: T1 };
  mergeRemote('visits', [v]); mergeRemote('visits', [{ ...v }]);
  assert.equal(statusOf(S.houses.get('h'), '2026-11-22').knocks, 1);
});

test('house settings from another device apply (text customer, return date)', () => {
  fresh();
  mergeRemote('houses', [{ id: 'h', text_customer: true, return_date: '2026-11-22', return_set_at: T2, updated_at: T2 }]);
  const h = S.houses.get('h');
  assert.equal(h.text_customer, true);
  assert.equal(statusOf(h, '2026-11-22').due, 0);
});

test('notes merge by id: an edit replaces the old text, a deletion removes the flag', () => {
  fresh();
  mergeRemote('notes', [{ id: 'n1', house_id: 'h', text: 'dog', level: 3, deleted: false, updated_at: T1 }]);
  assert.equal(statusOf(S.houses.get('h'), '2026-11-22').noteLevel, 3);
  mergeRemote('notes', [{ id: 'n1', house_id: 'h', text: 'dog', level: 3, deleted: true, updated_at: T2 }]);
  assert.equal(S.notes.get('h').length, 1);
  assert.equal(statusOf(S.houses.get('h'), '2026-11-22').noteLevel, 0);
});
