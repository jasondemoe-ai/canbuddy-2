// App data and the rules that turn visit history into a map symbol.
import { db, uuid, TABLES } from './db.js';

export const isKnock = v => v.outcome !== 'flyer';
export const OUTCOMES = {
  no_answer: { label: 'No answer', answered: false },
  gave:      { label: 'Gave cans', answered: true },
  come_back: { label: 'Come back later', answered: true },
  no_thanks: { label: 'No thanks', answered: true },
  dnr:       { label: 'Do not return', answered: true },
  flyer:     { label: 'Flyer left', answered: false },   // a flyer drop: dated, but not a knock and doesn't change the symbol
};

// key -> how it is drawn (see map.js) and described
export const STATUSES = {
  unvisited:       { label: 'Not visited',                     shape: 'circle', fill: '#b9bec6', stroke: '#8a9099' },
  no_answer:       { label: 'No answer (never gave)',          shape: 'circle', fill: '#f5a623', stroke: '#b9770e' },
  scheduled:       { label: 'Come back (never gave yet)',      shape: 'circle', fill: '#3d7bf5', stroke: '#1f4fb3' },
  no_thanks:       { label: 'No thanks',                       shape: 'circle', fill: '#5d6470', stroke: '#3a3f47' },
  giver_no_answer: { label: 'Gave before, no answer last time', shape: 'square', fill: '#f5a623', stroke: '#b9770e' },
  giver_scheduled: { label: 'Gave, return scheduled',          shape: 'square', fill: '#3d7bf5', stroke: '#1f4fb3' },
  giver:           { label: 'Gave, no return date',            shape: 'square', fill: '#3d7bf5', stroke: '#1f4fb3' },
  giver_no_thanks: { label: 'Gave before, said no last time',  shape: 'square', fill: '#5d6470', stroke: '#3a3f47' },
  dnr:             { label: 'Do not return (stop sign)',                 shape: 'dnr',    fill: '#d0021b', stroke: '#7a0010' },
};

export const NOTE_LEVELS = [
  { label: 'Plain', color: '' },
  { label: 'Good to know', color: '#f8d33a' },
  { label: 'Important', color: '#f5841f' },
  { label: 'Must know', color: '#e0222f' },
];

const ABBR = { Street: 'St', Drive: 'Dr', Avenue: 'Ave', Court: 'Ct', Lane: 'Ln', Circle: 'Cir', Place: 'Pl',
  Road: 'Rd', Loop: 'Loop', Way: 'Way', Alley: 'Aly', Crossing: 'Xing', North: 'N', South: 'S', East: 'E', West: 'W' };
export const shortStreet = s => (s || '').split(' ').map(w => ABBR[w] || w).join(' ');

// ---------- dates (local time, YYYY-MM-DD) ----------
export function ymd(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
export function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return ymd(new Date(y, m - 1, d + n));
}
export function daysBetween(a, b) { // b - a in whole days
  const [y1, m1, d1] = a.split('-').map(Number), [y2, m2, d2] = b.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}
export const nowIso = () => new Date().toISOString();

// The cloud returns timestamps as "2026-11-22T07:55:08.372+00:00"; the phone writes "2026-11-22T07:55:08.372Z".
// The app compares timestamps as text, so everything is stored in the phone's format.
const TIME_FIELDS = ['at', 'updated_at', 'created_at', 'reset_at', 'dnr_cleared_at', 'return_set_at', 'last_text_at',
  'started_at', 'ended_at', 'paused_at'];
export function normTimes(row) {
  for (const k of TIME_FIELDS) {
    const v = row[k];
    if (typeof v === 'string' && v && !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v)) {
      const d = new Date(v);
      if (!isNaN(d)) row[k] = d.toISOString();
    }
  }
  return row;
}

// ---------- state ----------
export const S = {
  area: null,          // {origin, m, streets, houses}
  houses: new Map(),   // id -> merged house {id,num,street,x,y, ...overlay}
  overlay: new Map(),  // id -> houses-table row
  visits: new Map(),   // house_id -> [visit] sorted by at
  allVisits: [],
  notes: new Map(),    // house_id -> [note]
  areas: [],           // zones and sectors
  sessions: [],        // outings started with the session timer
  cashins: [],         // money from returning cans
  status: new Map(),   // cache id -> status
};

const listeners = new Set();
export const onChange = fn => listeners.add(fn);
function changed(what) { for (const fn of listeners) fn(what); }

// The map is stretched where it was crowded (display only). Real meters are kept for distance and GPS.
function interp(k, v, from, to) {
  if (!k) return v;
  const n = k.length;
  if (v <= k[0][from]) return k[0][to] + (v - k[0][from]);
  if (v >= k[n - 1][from]) return k[n - 1][to] + (v - k[n - 1][from]);
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (k[m][from] <= v) lo = m; else hi = m; }
  const a = k[lo], b = k[hi], d = b[from] - a[from] || 1;
  return a[to] + (v - a[from]) * (b[to] - a[to]) / d;
}
export const warp = (x, y) => { const w = S.area.warp || {}; return [interp(w.x, x, 0, 1), interp(w.y, y, 0, 1)]; };
export const unwarp = (x, y) => { const w = S.area.warp || {}; return [interp(w.x, x, 1, 0), interp(w.y, y, 1, 0)]; };
export function realToLatLon(x, y) {
  const [lat0, lon0] = S.area.origin, [mx, my] = S.area.m;
  return [+(lat0 + y / my).toFixed(6), +(lon0 + x / mx).toFixed(6)];
}
export const toLatLon = (x, y) => realToLatLon(...unwarp(x, y));   // display coords -> lat/lon
export function fromLatLon(lat, lon) {                              // lat/lon -> display coords
  const [lat0, lon0] = S.area.origin, [mx, my] = S.area.m;
  return warp((lon - lon0) * mx, (lat - lat0) * my);
}
function latLonToReal(lat, lon) { const [lat0, lon0] = S.area.origin, [mx, my] = S.area.m; return [(lon - lon0) * mx, (lat - lat0) * my]; }

export async function load() {
  S.area = await fetch('data/area.json').then(r => r.json());
  for (const [id, num, street, x, y, rx, ry, si] of S.area.houses)
    S.houses.set(id, { id, num, street, x, y, rx: rx == null ? x : rx, ry: ry == null ? y : ry, si: si == null || si < 0 ? null : si });
  const [houses, visits, notes, areas, sessions, cashins] = (await Promise.all(TABLES.map(t => db.all(t)))).map(rows => rows.map(normTimes));
  S.sessions = sessions; S.cashins = cashins;
  for (const h of houses) applyOverlay(h);
  S.allVisits = visits;
  rebuildVisits();
  for (const n of notes) addToList(S.notes, n.house_id, n);
  S.areas = areas;
  S.status.clear();
}

function applyOverlay(h) {
  S.overlay.set(h.id, h);
  const base = S.houses.get(h.id);
  if (base) Object.assign(base, overlayFields(h));
  else if (h.custom) {
    const [rx, ry] = h.lat != null ? latLonToReal(h.lat, h.lon) : [h.x, h.y];
    S.houses.set(h.id, { id: h.id, num: h.num, street: h.street, x: h.x, y: h.y, rx, ry, ...overlayFields(h) });
  }
}
const overlayFields = h => ({ zone_id: h.zone_id, sector_id: h.sector_id, text_customer: !!h.text_customer,
  reset_at: h.reset_at, dnr_cleared_at: h.dnr_cleared_at, return_date: h.return_date, return_set_at: h.return_set_at,
  hidden: !!h.hidden || !!h.deleted, custom: !!h.custom, last_text_at: h.last_text_at || null, text_count: h.text_count || 0, is_home: !!h.is_home });

function addToList(map, key, row) { if (!map.has(key)) map.set(key, []); map.get(key).push(row); }
function rebuildVisits() {
  S.visits.clear();
  S.allVisits.sort((a, b) => a.at < b.at ? -1 : 1);
  for (const v of S.allVisits) if (!v.deleted) addToList(S.visits, v.house_id, v);
}

// Called by sync when rows arrive from the cloud.
export function mergeRemote(table, rows) {
  if (!rows.length) return;
  rows.forEach(normTimes);
  if (table === 'houses') for (const h of rows) applyOverlay(h);
  if (table === 'visits') {
    const byId = new Map(S.allVisits.map(v => [v.id, v]));
    for (const r of rows) byId.set(r.id, r);
    S.allVisits = [...byId.values()]; rebuildVisits();
  }
  if (table === 'notes') {
    const all = new Map(); for (const list of S.notes.values()) for (const n of list) all.set(n.id, n);
    for (const r of rows) all.set(r.id, r);
    S.notes.clear(); for (const n of all.values()) addToList(S.notes, n.house_id, n);
  }
  if (table === 'cashins') {
    const byId = new Map(S.cashins.map(a => [a.id, a]));
    for (const r of rows) byId.set(r.id, r);
    S.cashins = [...byId.values()];
  }
  if (table === 'sessions') {
    const byId = new Map(S.sessions.map(a => [a.id, a]));
    for (const r of rows) byId.set(r.id, r);
    S.sessions = [...byId.values()];
  }
  if (table === 'areas') {
    const byId = new Map(S.areas.map(a => [a.id, a]));
    for (const r of rows) byId.set(r.id, r);
    S.areas = [...byId.values()];
  }
  S.status.clear();
  changed('remote');
}

// ---------- status ----------
export function statusOf(h, today = ymd()) {
  const cacheKey = h.id;
  const c = S.status.get(cacheKey);
  if (c && c.today === today) return c;

  const every = S.visits.get(h.id) || [];
  const all = every.filter(isKnock);                      // flyer drops don't count as knocks
  const vs = h.reset_at ? all.filter(v => v.at > h.reset_at) : all;
  const fly = every.filter(v => v.flyer);
  const st = { today, flyers: fly.length, lastFlyer: fly.length ? fly[fly.length - 1].at : null, knocks: vs.length, answers: 0, gives: 0, bags: 0, lastGave: null, lastAnswered: null,
    last: vs[vs.length - 1] || null, schedule: null, due: null, key: 'unvisited', giver: false };
  let dnrAt = null;
  for (const v of vs) {
    if (v.answered) { st.answers++; st.lastAnswered = v.at; }
    if (v.outcome === 'gave') { st.gives++; st.bags += v.bags || 0; st.lastGave = v.at; }
    if (v.outcome === 'dnr') dnrAt = v.at;
  }
  st.giver = st.gives > 0;

  // Return date comes from the latest visit, unless it was changed by hand afterwards.
  st.schedule = st.last ? st.last.return_date || null : null;
  if (h.return_set_at && (!st.last || h.return_set_at > st.last.at)) st.schedule = h.return_date || null;
  if (st.schedule) st.due = daysBetween(st.schedule, today); // >= 0: due today / overdue

  const o = st.last && st.last.outcome;
  if (dnrAt && !(h.dnr_cleared_at && h.dnr_cleared_at > dnrAt)) st.key = 'dnr';
  else if (!st.last && !st.schedule) st.key = 'unvisited';
  else if (st.giver) st.key = st.schedule ? 'giver_scheduled' : o === 'no_answer' ? 'giver_no_answer' : o === 'no_thanks' ? 'giver_no_thanks' : 'giver';
  else st.key = st.schedule ? 'scheduled' : o === 'no_thanks' ? 'no_thanks' : o === 'no_answer' ? 'no_answer' : o === 'dnr' ? 'no_thanks' : 'no_answer';
  if (st.key === 'dnr') st.due = null;

  const ns = (S.notes.get(h.id) || []).filter(n => !n.deleted);
  st.noteLevel = ns.reduce((m, n) => Math.max(m, n.level || 0), 0);
  st.hasNotes = ns.length > 0;
  S.status.set(cacheKey, st);
  return st;
}

// ---------- zones & sectors ----------
// Home is stored in the (private) database, not in the app's public code.
export function homeHouse() { for (const h of S.overlay.values()) if (h.is_home && !h.deleted) return S.houses.get(h.id) || null; return null; }

export const zones = () => S.areas.filter(a => a.kind === 'zone' && !a.deleted).sort(byName);
export const sectors = () => S.areas.filter(a => a.kind === 'sector' && !a.deleted).sort(byName);
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });
const inRect = (h, a) => h.x >= Math.min(a.x1, a.x2) && h.x <= Math.max(a.x1, a.x2) && h.y >= Math.min(a.y1, a.y2) && h.y <= Math.max(a.y1, a.y2);

function areaFor(h, kind) {
  const field = kind + '_id';
  if (h[field] === 'none') return null;
  if (h[field]) { const a = S.areas.find(x => x.id === h[field] && !x.deleted); if (a) return a; }
  const list = kind === 'zone' ? zones() : sectors();
  return list.find(a => inRect(h, a)) || null;
}
export const zoneOf = h => areaFor(h, 'zone');
export const sectorOf = h => areaFor(h, 'sector');

export function visibleHouses(zoneId) {
  const out = [];
  for (const h of S.houses.values()) {
    if (h.hidden) continue;
    if (zoneId) { const z = zoneOf(h); if (!z || z.id !== zoneId) continue; }
    out.push(h);
  }
  return out;
}

// ---------- writes ----------
function stamp(row) { row.updated_at = nowIso(); row._dirty = 1; return row; }

// ---------- undo: every change to visits, house settings and notes can be taken back ----------
export const undoLog = [];            // newest last, this session only
let undoing = false;
function remember(label, houseId, fn) {
  if (undoing) return;
  undoLog.push({ label, houseId, at: Date.now(), fn });
  if (undoLog.length > 30) undoLog.shift();
}
export async function undo(entry) {
  undoing = true;
  try { await entry.fn(); } finally { undoing = false; }
  const i = undoLog.indexOf(entry); if (i >= 0) undoLog.splice(i, 1);
  changed('undo');
}
const addrOf = id => { const h = S.houses.get(id); return h ? `${h.num} ${shortStreet(h.street)}` : 'a house'; };
const HOUSE_LABELS = { reset_at: 'Reset', last_text_at: '"They texted"', text_customer: '"Texts us"', return_date: 'Return date',
  dnr_cleared_at: 'Cleared do-not-return', hidden: 'Hid house', zone_id: 'Zone change', sector_id: 'Sector change' };

async function saveHouse(id, fields) {
  const h = S.houses.get(id);
  const before = S.overlay.get(id) || {};
  const prev = {}; for (const k of Object.keys(fields)) prev[k] = before[k] === undefined ? null : before[k];
  const what = Object.keys(fields).map(k => HOUSE_LABELS[k]).find(Boolean) || 'Change';
  const row = stamp({ ...(S.overlay.get(id) || { id, num: h.num, street: h.street }), ...fields });
  const [lat, lon] = realToLatLon(h.rx, h.ry);
  row.lat = lat; row.lon = lon; row.x = h.x; row.y = h.y;
  await db.put('houses', row);
  applyOverlay(row);
  S.status.delete(id);
  remember(`${what} · ${addrOf(id)}`, id, () => saveHouse(id, prev));
  changed('house');
}
export const setHouse = saveHouse;

export const logFlyer = houseId => logVisit(houseId, { outcome: 'flyer', flyer: true });
export async function logVisit(houseId, { outcome, bags = null, return_date = null, flyer = false }) {
  const h = S.houses.get(houseId);
  const v = stamp({ id: uuid(), house_id: houseId, address: `${h.num} ${h.street}`, at: nowIso(), outcome,
    answered: OUTCOMES[outcome].answered, bags, return_date, flyer: !!flyer, deleted: false });
  await db.put('visits', v);
  S.allVisits.push(v); addToList(S.visits, houseId, v);
  S.status.delete(houseId);
  remember(`${OUTCOMES[outcome].label} · ${addrOf(houseId)}`, houseId, () => updateVisit(v, { deleted: true }));
  changed('visit');
  return v;
}
export async function updateVisit(v, fields) {
  const prev = {}; for (const k of Object.keys(fields)) prev[k] = v[k];
  Object.assign(v, fields); stamp(v);
  await db.put('visits', v);
  rebuildVisits(); S.status.delete(v.house_id);
  remember(`${fields.deleted ? 'Deleted visit' : 'Edited visit'} · ${addrOf(v.house_id)}`, v.house_id, () => updateVisit(v, prev));
  changed('visit');
}
export const deleteVisit = v => updateVisit(v, { deleted: true });

// note: an existing note object, or null for a new one; fields: what to set
export async function saveNote(houseId, note, fields = {}) {
  let n, label;
  if (note) {
    const prev = {}; for (const k of Object.keys(fields)) prev[k] = note[k];
    n = stamp(Object.assign(note, fields));
    label = fields.deleted ? 'Deleted note' : 'Edited note';
    remember(`${label} · ${addrOf(houseId)}`, houseId, () => saveNote(houseId, n, prev));
  } else {
    n = stamp({ id: uuid(), house_id: houseId, created_at: nowIso(), deleted: false, ...fields });
    remember(`Added note · ${addrOf(houseId)}`, houseId, () => saveNote(houseId, n, { deleted: true }));
  }
  await db.put('notes', n);
  const list = S.notes.get(houseId) || [];
  if (!list.includes(n)) addToList(S.notes, houseId, n);
  S.status.delete(houseId); changed('note');
}

export async function saveArea(a) {
  const row = stamp(a.id ? a : { id: uuid(), deleted: false, ...a });
  await db.put('areas', row);
  if (!S.areas.includes(row)) S.areas.push(row);
  changed('area');
  return row;
}

export async function addHouse(num, street, x, y) {
  const id = 'custom-' + uuid().slice(0, 8);
  const [lat, lon] = toLatLon(x, y);
  const row = stamp({ id, num, street, x, y, lat, lon, custom: true });
  await db.put('houses', row);
  applyOverlay(row); changed('house');
  return S.houses.get(id);
}

export function nearestStreet(x, y) {
  let best = null, bd = Infinity;
  for (const s of S.area.streets) {
    if (!s.n) continue;
    const p = s.p;
    for (let i = 0; i + 3 < p.length; i += 2) {
      const d = segDist(x, y, p[i], p[i + 1], p[i + 2], p[i + 3]);
      if (d < bd) { bd = d; best = s.n; }
    }
  }
  return best;
}
export function segDist(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1, l = dx * dx + dy * dy;
  let t = l ? ((px - x1) * dx + (py - y1) * dy) / l : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - x1 - t * dx, py - y1 - t * dy);
}

export function streetNames() {
  const set = new Set();
  for (const h of S.houses.values()) set.add(h.street);
  return [...set].sort();
}

// ---------- sessions (time out in the field) ----------
export const activeSession = () => S.sessions.find(x => !x.ended_at && !x.deleted) || null;

async function saveSession(x) { stamp(x); await db.put('sessions', x); if (!S.sessions.includes(x)) S.sessions.push(x); changed('session'); return x; }
export const startSession = () => saveSession({ id: uuid(), started_at: nowIso(), ended_at: null, paused_ms: 0, paused_at: null, deleted: false });
export function pauseSession(x) { x.paused_at = nowIso(); return saveSession(x); }
export function resumeSession(x) { x.paused_ms += Date.now() - Date.parse(x.paused_at); x.paused_at = null; return saveSession(x); }
export function endSession(x, at) {
  const end = at ? Date.parse(at) : Date.now();
  if (x.paused_at) { x.paused_ms += Math.max(0, end - Date.parse(x.paused_at)); x.paused_at = null; }
  x.ended_at = new Date(end).toISOString();
  return saveSession(x);
}
export const deleteSession = x => saveSession(Object.assign(x, { deleted: true }));
export const setSessionSteps = (x, steps) => saveSession(Object.assign(x, { steps }));

// ---------- cash-ins ----------
export const cashins = () => S.cashins.filter(c => !c.deleted).sort((a, b) => a.day < b.day ? 1 : -1);
export async function saveCashin(c) {
  const row = stamp(c.id ? c : { id: uuid(), deleted: false, ...c });
  await db.put('cashins', row);
  if (!S.cashins.includes(row)) S.cashins.push(row);
  changed('cashin'); return row;
}

// Stats for a time window (a timed session, or an outing rebuilt from the visit log).
export function windowStats(startIso, endIso, pausedMs = 0) {
  const inWin = S.allVisits.filter(v => !v.deleted && v.at >= startIso && v.at <= endIso);
  const vs = inWin.filter(isKnock);
  const ms = Math.max(0, Date.parse(endIso) - Date.parse(startIso) - pausedMs);
  const houses = new Set(vs.map(v => v.house_id));
  const streets = new Set(vs.map(v => (S.houses.get(v.house_id) || {}).street).filter(Boolean));
  const gave = vs.filter(v => v.outcome === 'gave');
  const bags = gave.reduce((t, v) => t + (v.bags || 0), 0);
  const firstEver = vs.filter(v => (S.visits.get(v.house_id) || [])[0] === v).length;
  return { ms, minutes: ms / 60000, stops: vs.length, houses: houses.size, streets: [...streets],
    answered: vs.filter(v => v.answered).length, noAnswer: vs.filter(v => v.outcome === 'no_answer').length,
    gave: gave.length, bags, flyers: inWin.filter(v => v.flyer).length, newHouses: firstEver,
    dnr: vs.filter(v => v.outcome === 'dnr').length,
    minPerStop: vs.length ? ms / 60000 / vs.length : 0, bagsPerHour: ms ? bags / (ms / 3600000) : 0,
    lastVisitAt: inWin.length ? inWin[inWin.length - 1].at : null, visits: inWin };
}
export function sessionStats(x) {
  const end = x.ended_at || nowIso();
  const paused = x.paused_ms + (x.paused_at ? Date.now() - Date.parse(x.paused_at) : 0);
  return windowStats(x.started_at, end, paused);
}

// All outings: timed sessions, plus earlier outings rebuilt from visit times (a 30+ minute gap starts a new one).
export function outings() {
  const timed = S.sessions.filter(x => !x.deleted && x.ended_at).map(x => ({ kind: 'timed', session: x, start: x.started_at, end: x.ended_at, stats: sessionStats(x) }));
  const covered = v => timed.some(o => v.at >= o.start && v.at <= o.end) || (activeSession() && v.at >= activeSession().started_at);
  const auto = [];
  let cur = null;
  for (const v of S.allVisits) {
    if (v.deleted || covered(v)) continue;
    if (cur && Date.parse(v.at) - Date.parse(cur.last) <= 30 * 60000) { cur.last = v.at; cur.n++; }
    else { if (cur) auto.push(cur); cur = { first: v.at, last: v.at, n: 1 }; }
  }
  if (cur) auto.push(cur);
  const rebuilt = auto.filter(o => o.n >= 3).map(o => {
    const end = new Date(Date.parse(o.last) + 2 * 60000).toISOString();   // allow ~2 min for the last stop
    return { kind: 'rebuilt', start: o.first, end, stats: windowStats(o.first, end) };
  }).filter(o => o.stats.minPerStop >= 0.5);   // skip bulk data entry (many houses marked within seconds)
  return [...timed, ...rebuilt].sort((a, b) => a.start < b.start ? 1 : -1);
}
