// Background sync with Supabase (plain REST, no SDK). Phone data is the source of truth while offline;
// whenever there's internet, unsynced rows are pushed and newer cloud rows are pulled.
import { db, TABLES } from './db.js';
import { mergeRemote, normTimes } from './model.js';
import { APP_VERSION } from './version.js';

// ---------- error reports: kept on the phone, uploaded with the next sync ----------
const ERR = 'canbuddy.errors';
export function reportError(message, stack, where) {
  try {
    const list = JSON.parse(localStorage.getItem(ERR) || '[]');
    if (list.length && list[list.length - 1].message === String(message)) return;   // don't repeat the same error
    list.push({ at: new Date().toISOString(), message: String(message).slice(0, 500), stack: String(stack || '').slice(0, 2000),
      page: String(where || location.hash || '').slice(0, 200), ua: navigator.userAgent.slice(0, 200), version: APP_VERSION });
    localStorage.setItem(ERR, JSON.stringify(list.slice(-30)));
  } catch {}
}
export const pendingErrors = () => { try { return JSON.parse(localStorage.getItem(ERR) || '[]').length; } catch { return 0; } };

const COLS = {
  houses: { id: null, num: null, street: null, lat: null, lon: null, x: null, y: null, custom: false, zone_id: null,
    sector_id: null, text_customer: false, reset_at: null, dnr_cleared_at: null, return_date: null, return_set_at: null,
    hidden: false, deleted: false, last_text_at: null, text_count: 0, is_home: false, updated_at: null },
  visits: { id: null, house_id: null, address: null, at: null, outcome: null, answered: false, bags: null,
    return_date: null, flyer: false, deleted: false, updated_at: null },
  notes: { id: null, house_id: null, text: '', level: 0, created_at: null, deleted: false, updated_at: null },
  areas: { id: null, kind: null, name: null, color: null, x1: 0, y1: 0, x2: 0, y2: 0, deleted: false, updated_at: null },
  sessions: { id: null, started_at: null, ended_at: null, paused_ms: 0, paused_at: null, steps: null, deleted: false, updated_at: null },
  cashins: { id: null, day: null, since: null, amount: 0, kept: null, cans: null, note: null, deleted: false, updated_at: null },
};

const LS = 'canbuddy.sync';
// Add your own Supabase project in the app (More -> Cloud backup). Without one, everything stays on the device.
const DEFAULTS = { url: '', key: '' };
export const cfg = () => { let c = {}; try { c = JSON.parse(localStorage.getItem(LS)) || {}; } catch {} return { ...DEFAULTS, ...c }; };
const saveCfg = c => localStorage.setItem(LS, JSON.stringify(c));
export const isConfigured = () => { const c = cfg(); return !!(c.url && c.key && c.session); };

const listeners = new Set();
export const onSyncStatus = fn => listeners.add(fn);
let status = { state: 'idle', msg: '', last: null };
function setStatus(s) { status = { ...status, ...s }; for (const fn of listeners) fn(status); }
export const syncStatus = () => status;

export function setConnection(url, key) {
  const c = cfg(); c.url = url.replace(/\/+$/, ''); c.key = key.trim(); saveCfg(c);
}
export function signOut() { const c = cfg(); delete c.session; saveCfg(c); setStatus({ state: 'idle', msg: 'Signed out' }); }

async function auth(grant, body) {
  const c = cfg();
  if (!c.url || !c.key) throw new Error('Add your Supabase project address and key first');
  const r = await fetch(`${c.url}/auth/v1/token?grant_type=${grant}`, {
    method: 'POST', headers: { apikey: c.key, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error_description || j.msg || j.message || `Sign-in failed (${r.status})`);
  c.session = { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Date.now() + (j.expires_in - 60) * 1000,
    email: j.user && j.user.email };
  saveCfg(c);
  return c.session;
}
// The password is sent to Supabase once and never stored; only the session token is kept.
export const signIn = (email, password) => auth('password', { email, password });

// Invite and password-reset emails link back to the app with a session in the URL (#access_token=...&type=invite).
export async function sessionFromLink() {
  const h = new URLSearchParams(location.hash.slice(1));
  if (h.get('error_description')) { history.replaceState(null, '', location.pathname); throw new Error(h.get('error_description').replace(/\+/g, ' ')); }
  if (!h.get('access_token')) return null;
  const c = cfg();
  c.session = { access_token: h.get('access_token'), refresh_token: h.get('refresh_token'),
    expires_at: Date.now() + ((+h.get('expires_in') || 3600) - 60) * 1000 };
  const u = await fetch(`${c.url}/auth/v1/user`, { headers: { apikey: c.key, Authorization: `Bearer ${c.session.access_token}` } }).then(r => r.json()).catch(() => ({}));
  c.session.email = u.email;
  saveCfg(c);
  history.replaceState(null, '', location.pathname);
  return { type: h.get('type'), email: u.email };
}
export async function setPassword(password) {
  const c = cfg();
  const r = await fetch(`${c.url}/auth/v1/user`, { method: 'PUT',
    headers: { apikey: c.key, Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.msg || j.message || j.error_description || `Couldn't set password (${r.status})`);
}
export async function sendReset(email) {
  const c = cfg();
  const r = await fetch(`${c.url}/auth/v1/recover?redirect_to=${encodeURIComponent(location.origin + location.pathname)}`, {
    method: 'POST', headers: { apikey: c.key, 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) });
  if (!r.ok) throw new Error(`Couldn't send reset email (${r.status})`);
}

async function token() {
  const c = cfg();
  if (!c.session) throw new Error('Not signed in');
  if (Date.now() < c.session.expires_at) return c.session.access_token;
  return (await auth('refresh_token', { refresh_token: c.session.refresh_token })).access_token;
}

async function api(path, opts = {}) {
  const c = cfg();
  const r = await fetch(`${c.url}/rest/v1/${path}`, { ...opts,
    headers: { apikey: c.key, Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json', ...(opts.headers || {}) } });
  if (!r.ok) throw new Error(`${path.split('?')[0]}: ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.status === 204 || opts.method === 'POST' ? null : r.json();
}

export function clean(table, row) {
  const out = {};
  for (const [k, d] of Object.entries(COLS[table])) out[k] = row[k] === undefined ? d : row[k];
  return out;
}

// Which pulled cloud rows to accept: everything, except where this device has an unsynced edit that is newer.
export function chooseRemote(local, rows) {
  return rows.map(r => normTimes({ ...r }))
    .filter(r => { const l = local.get(r.id); return !(l && l._dirty && l.updated_at > r.updated_at); })
    .map(r => { const x = { ...r, _dirty: 0 }; delete x.synced_at; return x; });
}
// After an upload: only rows that weren't edited again meanwhile count as synced.
export function stillUnchanged(uploaded, current) {
  return uploaded.filter(r => current.get(r.id) && current.get(r.id).updated_at === r.updated_at);
}

let running = null;
export function syncNow() {
  if (running) return running;
  running = doSync().finally(() => { running = null; });
  return running;
}

async function doSync() {
  if (!isConfigured()) { setStatus({ state: 'off', msg: 'Cloud backup not set up' }); return; }
  if (!navigator.onLine) { setStatus({ state: 'offline', msg: 'Offline – saved on phone' }); return; }
  setStatus({ state: 'syncing', msg: 'Syncing…' });
  try {
    for (const t of TABLES) {
      // push
      const dirty = (await db.all(t)).filter(r => r._dirty);
      for (let i = 0; i < dirty.length; i += 200) {
        const chunk = dirty.slice(i, i + 200);
        await api(`${t}?on_conflict=id`, { method: 'POST', body: JSON.stringify(chunk.map(r => clean(t, r))),
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' } });
        const current = new Map((await db.all(t)).map(r => [r.id, r]));
        const done = stillUnchanged(chunk, current);
        for (const r of done) r._dirty = 0;
        await db.putMany(t, done);
      }
      // pull
      let since = (await db.getMeta('pulled_' + t)) || '1970-01-01T00:00:00Z';
      for (;;) {
        const rows = await api(`${t}?select=*&synced_at=gt.${encodeURIComponent(since)}&order=synced_at.asc&limit=1000`);
        if (!rows.length) break;
        const local = new Map((await db.all(t)).map(r => [r.id, r]));
        const take = chooseRemote(local, rows);
        await db.putMany(t, take);
        mergeRemote(t, take);
        since = rows[rows.length - 1].synced_at;
        await db.setMeta('pulled_' + t, since);
        if (rows.length < 1000) break;
      }
    }
    // upload any error reports (best effort)
    const errs = JSON.parse(localStorage.getItem(ERR) || '[]');
    if (errs.length) {
      try { await api('client_errors', { method: 'POST', body: JSON.stringify(errs), headers: { Prefer: 'return=minimal' } }); localStorage.removeItem(ERR); }
      catch {}
    }
    const last = new Date();
    await db.setMeta('last_sync', last.toISOString());
    setStatus({ state: 'ok', msg: 'Backed up', last });
  } catch (e) {
    setStatus({ state: navigator.onLine ? 'error' : 'offline', msg: navigator.onLine ? e.message : 'Offline – saved on phone' });
  }
}

export async function pendingCount() {
  let n = 0;
  for (const t of TABLES) n += (await db.all(t)).filter(r => r._dirty).length;
  return n;
}

let timer = null;
export function scheduleSync(ms = 4000) { clearTimeout(timer); timer = setTimeout(syncNow, ms); }

export async function startAutoSync() {
  const last = await db.getMeta('last_sync');
  if (last) status.last = new Date(last);
  window.addEventListener('online', () => scheduleSync(1500));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) scheduleSync(1000); });
  setInterval(() => syncNow(), 90 * 1000);
  scheduleSync(1500);
}
