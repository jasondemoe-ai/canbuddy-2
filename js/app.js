import { S, STATUSES, OUTCOMES, NOTE_LEVELS, load, onChange, statusOf, zones, sectors, zoneOf, sectorOf, visibleHouses,
  logVisit, logFlyer, isKnock, deleteVisit, saveNote, setHouse, saveArea, addHouse, nearestStreet, streetNames, shortStreet, fromLatLon,
  ymd, addDays, daysBetween, nowIso, warp, activeSession, startSession, pauseSession, resumeSession, endSession, deleteSession,
  sessionStats, windowStats, outings, setSessionSteps, cashins, saveCashin, undoLog, undo, unwarp, homeHouse } from './model.js';
import { routeMeters, metersToMiles, metersToSteps, planRoute, walkPath, scoreHouse, suggestRoute, fitPace } from './route.js';
import { APP_VERSION } from './version.js';
import { MapView } from './map.js';
import * as sync from './sync.js';
import { db, TABLES } from './db.js';

const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const addr = h => `${h.num} ${shortStreet(h.street)}`;
const fmtDate = d => { const [y, m, dd] = d.split('-').map(Number); return new Date(y, m - 1, dd).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }); };
const fmtShort = iso => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const fmtBags = b => { if (!b) return '0'; const w = Math.floor(b), h = b - w >= 0.5; return w ? `${w}${h ? '½' : ''}` : '½'; };
const bagsText = b => `${fmtBags(b)} bag${b > 1 ? 's' : ''}`;
const agoDays = iso => daysBetween(ymd(new Date(iso)), ymd());
const agoText = iso => { if (!iso) return 'never'; const d = agoDays(iso); return d === 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`; };
const symHtml = (key, ring) => { const s = STATUSES[key]; return `<span class="sym ${s.shape}${ring ? ' ring' : ''}" style="background:${s.fill};border-color:${s.stroke}"></span>`; };
const isDue = st => st.due != null && st.due >= 0;

const pref = {
  get: (k, d) => { try { const v = localStorage.getItem('canbuddy.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set: (k, v) => localStorage.setItem('canbuddy.' + k, JSON.stringify(v)),
};

let map, current = null, view = 'map';
let zoneFilter = pref.get('zone', '');

// ---------------- boot ----------------
async function boot() {
  window.addEventListener('error', e => sync.reportError(e.message, e.error && e.error.stack, `${(e.filename || '').split('/').pop()}:${e.lineno} ${location.hash}`));
  window.addEventListener('unhandledrejection', e => sync.reportError(e.reason && e.reason.message || e.reason, e.reason && e.reason.stack, 'promise'));
  await load();
  map = new MapView($('#map'), { onTapHouse: openHouse, onTapEmpty, onRect });
  // saved map position (older versions saved unstretched coordinates)
  const v2 = pref.get('view2'), v1 = pref.get('view');
  if (v2) map.center(v2.x, v2.y, v2.s);
  else { const [x, y] = warp(v1 ? v1.x : 600, v1 ? v1.y : 400); map.center(x, y, v1 ? v1.s : map.s); }
  setInterval(() => { pref.set('view2', { x: map.cx, y: map.cy, s: map.s }); }, 3000);
  map.showAreas = pref.get('showAreas', true);
  $('#fabAreas').classList.toggle('on', map.showAreas);
  refreshZoneSel(); refreshMap();
  onChange(what => { updateUndoBtn(); if (what === 'undo') { if (current) renderSheet(); } if (what === 'session' || what === 'visit' || what === 'remote') renderSessBar(); refreshMap(); if (what === 'area') refreshZoneSel(); if (current && what !== 'area') renderSheet(); if (view !== 'map') renderView(); sync.scheduleSync(); updateSyncBtn(); });
  bindChrome();
  loadRoute(); updateUndoBtn();
  setTimeout(learnPace, 8000);
  renderSessBar(); setInterval(tickSessBar, 1000);
  handleAuthLink();
  sync.onSyncStatus(updateSyncBtn);
  sync.startAutoSync();
  updateSyncBtn();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if ('serviceWorker' in navigator) registerSW();
  setInterval(() => { S.status.clear(); refreshMap(); }, 10 * 60 * 1000); // roll over "due today" at midnight
}

// ---------- map filter ----------
let showFilter = pref.get('show', '');
const FILTERS = {
  due: (h, st) => st.due != null && st.due >= 0,
  flyer: h => !h.text_customer && (S.visits.get(h.id) || []).some(v => v.flyer),
  text: h => h.text_customer,
  givers: (h, st) => st.giver,
  unvisited: (h, st) => st.key === 'unvisited',
  ghost: (h, st) => st.knocks >= 3 && st.answers === 0,
};
function applyFilter() {
  const f = FILTERS[showFilter];
  map.dim = f ? (h, st) => !f(h, st) : null;
  $('#showSel').value = showFilter; $('#showSel').classList.toggle('on', !!showFilter);
}

function refreshMap() {
  applyFilter(); updateRouteDone();
  map.setHouses(visibleHouses(zoneFilter));
  const due = visibleHouses(zoneFilter).filter(h => isDue(statusOf(h))).length;
  const b = $('#dueBadge'); b.hidden = !due; b.textContent = due;
}

function refreshZoneSel() {
  const sel = $('#zoneSel'), zs = zones();
  if (zoneFilter && !zs.some(z => z.id === zoneFilter)) zoneFilter = '';
  sel.innerHTML = `<option value="">All zones</option>` + zs.map(z => `<option value="${z.id}">${esc(z.name)}</option>`).join('');
  sel.value = zoneFilter;
}

function bindChrome() {
  $('#zoneSel').onchange = e => {
    zoneFilter = e.target.value; pref.set('zone', zoneFilter); refreshMap();
    const z = zones().find(z => z.id === zoneFilter); if (z) map.fit(z.x1, z.y1, z.x2, z.y2);
    if (view !== 'map') renderView();
  };
  for (const b of document.querySelectorAll('#tabs button')) b.onclick = () => show(b.dataset.view);
  $('#fabLegend').onclick = showLegend;
  $('#showSel').onchange = e => { showFilter = e.target.value; pref.set('show', showFilter); refreshMap(); if (showFilter) toast(`Showing: ${e.target.selectedOptions[0].textContent}`); };
  $('#undoBtn').onclick = showUndo;
  $('#fabAreas').onclick = () => { map.showAreas = !map.showAreas; pref.set('showAreas', map.showAreas); $('#fabAreas').classList.toggle('on', map.showAreas); map.redraw(); };
  $('#fabLocate').onclick = toggleLocate;
  $('#syncBtn').onclick = () => { show('more'); sync.syncNow(); };
  $('#modeDone').onclick = endMode;
  $('#modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });
}

function show(v) {
  view = v;
  for (const b of document.querySelectorAll('#tabs button')) b.classList.toggle('active', b.dataset.view === v);
  for (const s of document.querySelectorAll('.view')) s.classList.toggle('active', s.id === 'view-' + v);
  if (v === 'map') { map.resize(); } else { if (window.innerWidth < 900) closeSheet(); renderView(); }
}
function renderView() {
  if (view === 'due') renderDue(); else if (view === 'areas') renderAreas(); else if (view === 'stats') renderStats(); else if (view === 'more') renderMore();
}

// ---------------- toast & modal ----------------
let toastT;
function toast(msg, action, fn) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(msg)}</span>` + (action ? `<button>${esc(action)}</button>` : '');
  t.hidden = false;
  if (action) t.querySelector('button').onclick = () => { t.hidden = true; fn(); };
  clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, action ? 6000 : 2500);
}
function modal(html, setup) {
  const m = $('#modal'); m.hidden = false; const c = $('.modal-card', m); c.innerHTML = html; if (setup) setup(c); return c;
}
const closeModal = () => { $('#modal').hidden = true; };
function confirmBox(title, body, okLabel, danger) {
  return new Promise(res => {
    modal(`<h3>${esc(title)}</h3><p>${body}</p><div class="row"><button class="btn ghost grow" data-a="no">Cancel</button><button class="btn grow ${danger ? 'danger' : ''}" data-a="ok">${esc(okLabel)}</button></div>`,
      c => { c.querySelector('[data-a=no]').onclick = () => { closeModal(); res(false); }; c.querySelector('[data-a=ok]').onclick = () => { closeModal(); res(true); }; });
  });
}

// ---------------- map modes ----------------
let mode = null;
function startMode(m, msg) {
  mode = m; map.setMode(m.kind); closeSheet(); show('map'); $('#sessBar').hidden = true;
  $('#modeBar').hidden = false; $('#modeBar .msg').textContent = msg;
}
function endMode() { mode = null; map.setMode('normal'); $('#modeBar').hidden = true; $('#sessBar').hidden = false; }

function onTapEmpty(x, y) {
  if (mode && mode.kind === 'add') return addHousePrompt(x, y);
  if (current) closeSheet();
}
async function onRect(r) {
  const kind = mode.areaKind;
  const n = (kind === 'zone' ? zones() : sectors()).length + 1;
  const name = await promptText(kind === 'zone' ? 'Name this zone' : 'Name this sector', kind === 'zone' ? `Zone ${n}` : '', kind === 'sector' ? 'e.g. Cedar to Fern' : '');
  if (name) { await saveArea({ kind, name, x1: r[0], y1: r[1], x2: r[2], y2: r[3] }); toast(`${name} saved`); }
  endMode(); show('areas');
}
function promptText(title, value = '', placeholder = '') {
  return new Promise(res => {
    modal(`<h3>${esc(title)}</h3><input type="text" value="${esc(value)}" placeholder="${esc(placeholder)}"><div class="row" style="margin-top:12px"><button class="btn ghost grow" data-a="no">Cancel</button><button class="btn grow" data-a="ok">Save</button></div>`, c => {
      const i = c.querySelector('input'); setTimeout(() => i.focus(), 50);
      c.querySelector('[data-a=no]').onclick = () => { closeModal(); res(null); };
      c.querySelector('[data-a=ok]').onclick = () => { closeModal(); res(i.value.trim() || null); };
    });
  });
}
function addHousePrompt(x, y) {
  const near = nearestStreet(x, y) || '';
  modal(`<h3>Add a missing house</h3>
    <div class="field"><label>House number</label><input type="text" inputmode="numeric" id="ahNum"></div>
    <div class="field"><label>Street</label><input type="text" id="ahSt" list="ahList" value="${esc(near)}"><datalist id="ahList">${streetNames().map(s => `<option value="${esc(s)}">`).join('')}</datalist></div>
    <div class="row"><button class="btn ghost grow" data-a="no">Cancel</button><button class="btn grow" data-a="ok">Add house</button></div>`, c => {
    setTimeout(() => $('#ahNum').focus(), 50);
    c.querySelector('[data-a=no]').onclick = closeModal;
    c.querySelector('[data-a=ok]').onclick = async () => {
      const num = $('#ahNum').value.trim(), st = $('#ahSt').value.trim();
      if (!num || !st) return;
      closeModal(); const h = await addHouse(num, st, x, y); endMode(); openHouse(h);
    };
  });
}

// ---------------- house sheet ----------------
let draft = null; // {outcome, bags, return_date}

function openHouse(h) {
  if (mode && mode.kind === 'assign') return assignHouse(h);
  if (mode) return;
  current = h; draft = null; map.selected = h; map.redraw();
  $('#sheet').hidden = false; $('#sheet').classList.remove('tall');
  renderSheet();
  $('.sheet-body').scrollTop = 0;
  // keep the house visible above the sheet on phones
  if (window.innerWidth < 900) {
    const [, sy] = map.toScreen(h.x, h.y);
    const sheetTop = map.h * 0.32;
    if (sy > sheetTop - 30) map.center(h.x, h.y - (map.h * 0.34) / map.s);
  }
}
function closeSheet() { current = null; draft = null; map.selected = null; map.redraw(); $('#sheet').hidden = true; }

async function assignHouse(h) {
  const field = mode.target.kind + '_id';
  await setHouse(h.id, { [field]: mode.target.id });
  toast(`${addr(h)} → ${mode.target.name}`);
}

function renderSheet() {
  const h = current; if (!h) return;
  const st = statusOf(h), sty = STATUSES[st.key];
  const z = zoneOf(h), sec = sectorOf(h);
  const notes = (S.notes.get(h.id) || []).filter(n => !n.deleted).sort((a, b) => (b.level - a.level) || (a.created_at < b.created_at ? 1 : -1));
  const flags = notes.filter(n => n.level > 0);
  const visits = (S.visits.get(h.id) || []).slice().reverse();
  const body = $('.sheet-body');

  let html = `<div class="h-head"><div style="flex:1"><h2>${esc(h.num)} ${esc(h.street)}</h2>
      <div class="h-sub">${symHtml(st.key, isDue(st))} ${esc(sty.label)}${z ? ' · ' + esc(z.name) : ''}${sec ? ' · ' + esc(sec.name) : ''}</div></div>
      <button class="x" id="shClose">×</button></div>`;
  const allV = S.visits.get(h.id) || [];
  const lastG = allV.filter(x => x.outcome === 'gave').pop();
  html += `<div class="lasttime">${lastG ? `Last pickup <b>${fmtShort(lastG.at)}</b>${lastG.bags ? ` · <b>${bagsText(lastG.bags)}</b>` : ''}` : 'No pickups yet'}${st.last && st.last !== lastG ? ` · last knock ${fmtShort(st.last.at)}: ${esc(OUTCOMES[st.last.outcome].label.toLowerCase())}` : ''}</div>`;
  html += flags.map(n => `<div class="flag l${n.level}">${esc(n.text)}</div>`).join('');

  if (st.schedule) {
    const d = st.due;
    const when = d > 0 ? `${d} day${d > 1 ? 's' : ''} overdue` : d === 0 ? 'due today' : `in ${-d} day${d < -1 ? 's' : ''}`;
    html += `<div class="ret ${d >= 0 ? 'due' : ''}"><span class="grow">↻ Return ${esc(fmtDate(st.schedule))} · ${when}</span>
      <button class="linkbtn" id="retEdit">Change</button><button class="linkbtn" id="retClear">Clear</button></div>`;
  }

  if (!draft) {
    const textedNow = h.last_text_at && (!st.last || h.last_text_at > st.last.at);
    html += `<button class="btn block texted ${textedNow ? 'on' : ''}" id="tTexted">${textedNow ? `📱 Texted ${fmtShort(h.last_text_at)}: on the Due list` : '📱 They texted: cans ready'}</button>`;
    html += `<div class="toggles">
      <button class="chip" id="tFlyer">📄 Left a flyer${st.flyers ? ` <b>· ${st.flyers}×</b>` : ''}</button>
      <button class="chip ${h.text_customer ? 'on' : ''}" id="tText">📱 Texts us</button>
      ${st.schedule ? '' : '<button class="chip" id="retSet">↻ Set return date</button>'}</div>
      <div class="outcomes">
        <button class="o-gave" data-o="gave">Gave cans</button>
        <button class="o-come_back" data-o="come_back">Come back later</button>
        <button class="o-no_answer" data-o="no_answer">No answer</button>
        <button class="o-no_thanks" data-o="no_thanks">No thanks</button>
        <button class="o-dnr" data-o="dnr">⛔ Do not return</button>
      </div>`;
  } else {
    const o = draft.outcome;
    const bagOpts = [0.5, 1, 1.5, 2, 3, 4];
    const today = ymd();
    const retOpts = [['None', null], ['1 wk', addDays(today, 7)], ['2 wks', addDays(today, 14)], ['3 wks', addDays(today, 21)], ['4 wks', addDays(today, 28)]];
    html += `<div class="step"><h3>${o === 'gave' ? 'Gave cans' : 'Come back later'}</h3>`;
    if (o === 'gave') html += `<div class="lbl">About how many green bags?</div><div class="chips" id="bagChips">
        ${bagOpts.map(b => `<button class="chip ${draft.bags === b ? 'on' : ''}" data-b="${b}">${b === 4 ? '4+' : fmtBags(b)}</button>`).join('')}
        <button class="chip ${draft.bags == null ? 'on' : ''}" data-b="">Skip</button></div>`;
    html += `<div class="lbl">Come back when?</div><div class="chips" id="retChips">
        ${retOpts.map(([l, d]) => `<button class="chip ${draft.return_date === d ? 'on' : ''}" data-d="${d || ''}">${l}</button>`).join('')}
        </div><input type="date" id="retPick" value="${draft.return_date || ''}" min="${today}">
        <div class="toggles"><button class="chip" id="tFlyer">📄 Left a flyer${st.flyers ? ` <b>· ${st.flyers}×</b>` : ''}</button><button class="chip ${h.text_customer ? 'on' : ''}" id="tText">📱 Texts us</button></div>
        <div class="row" style="margin-top:12px"><button class="btn ghost grow" id="dCancel">Cancel</button><button class="btn grow" id="dSave">Save visit</button></div></div>`;
  }

  html += `<div class="facts"><span>Knocked <b>${st.knocks}</b></span><span>Answered <b>${st.answers}</b></span>
    <span>Gave <b>${st.gives}×</b></span><span>Bags <b>${fmtBags(st.bags)}</b></span>
    ${st.lastGave ? `<span>Last gave <b>${fmtShort(st.lastGave)}</b></span>` : ''}
    ${h.text_count ? `<span>Texted <b>${h.text_count}×</b></span>` : ''}
    ${st.flyers ? `<span>Flyers <b>${st.flyers}×</b> (last ${fmtShort(st.lastFlyer)})</span>` : ''}
    ${st.knocks && !st.answers ? `<span><b>Never answered</b></span>` : st.lastAnswered ? `<span>Last answered <b>${fmtShort(st.lastAnswered)}</b></span>` : ''}</div>`;

  html += `<div class="sec"><h3>Notes</h3>${notes.map(n => `<div class="note"><div class="bar" style="background:${NOTE_LEVELS[n.level].color || '#e5e7eb'}"></div>
      <div class="t">${esc(n.text)}<div class="meta">${fmtShort(n.created_at)} · ${NOTE_LEVELS[n.level].label}</div></div>
      <button class="linkbtn" data-edit="${n.id}">Edit</button></div>`).join('') || '<div class="hint">No notes yet.</div>'}
      <button class="btn ghost block" id="addNote" style="margin-top:8px">+ Add note</button></div>`;

  html += `<div class="sec"><h3>Visit history</h3>${visits.map(v => `<div class="visit"><span class="d">${fmtShort(v.at)}</span>
      <span class="o">${v.outcome === 'flyer' ? '📄 ' : ''}${esc(OUTCOMES[v.outcome].label)}${v.bags ? ` · ${fmtBags(v.bags)} bag${v.bags > 1 ? 's' : ''}` : ''}${v.return_date ? ` · back ${fmtShort(v.return_date + 'T12:00')}` : ''}${v.flyer && v.outcome !== 'flyer' ? ' · flyer' : ''}</span>
      <button class="linkbtn" data-del="${v.id}">✕</button></div>`).join('') || '<div class="hint">Never visited.</div>'}
      ${h.reset_at ? `<div class="hint">Reset on ${fmtShort(h.reset_at)} — visits before that don't count toward the symbol.</div>` : ''}</div>`;

  html += `<div class="sec"><h3>House</h3><div class="row" style="flex-wrap:wrap;gap:8px">
      <button class="btn ghost small" id="mvZone">Zone: ${esc(z ? z.name : 'none')}</button>
      <button class="btn ghost small" id="mvSector">Sector: ${esc(sec ? sec.name : 'none')}</button>
      ${st.key === 'dnr' ? '<button class="btn ghost small" id="clrDnr">Clear do-not-return</button>' : ''}
      <button class="btn ghost small" id="setHome">${homeId() === h.id ? '🏠 Home (tap to unset)' : '🏠 Set as home'}</button>
      <button class="btn danger small" id="reset">Reset house</button>
      <button class="btn ghost small" id="hide">Hide (not a house)</button></div></div>`;

  body.innerHTML = html;
  bindSheet(h, st, notes, visits);
}

function bindSheet(h, st, notes, visits) {
  const body = $('.sheet-body');
  $('#shClose').onclick = closeSheet;
  const tf = $('#tFlyer'); if (tf) tf.onclick = async () => {
    await logFlyer(h.id);
    const entry = undoLog[undoLog.length - 1];
    toast(`📄 Flyer saved · ${addr(h)} (${statusOf(h).flyers}×)`, 'Undo', () => entry && undo(entry));
  };
  const tt = $('#tText'); if (tt) tt.onclick = () => setHouse(h.id, { text_customer: !h.text_customer });
  const tx = $('#tTexted'); if (tx) tx.onclick = async () => {
    const already = h.last_text_at && (!st.last || h.last_text_at > st.last.at);
    if (already) return toast('Already on the Due list. Log the pickup when you get there.');
    await setHouse(h.id, { text_customer: true, return_date: ymd(), return_set_at: nowIso(), last_text_at: nowIso(), text_count: (h.text_count || 0) + 1 });
    toast(`${addr(h)} is on today's Due list`);
  };
  for (const b of body.querySelectorAll('[data-o]')) b.onclick = () => chooseOutcome(h, b.dataset.o);
  const rs = $('#retSet'); if (rs) rs.onclick = () => pickReturn(h);
  const re = $('#retEdit'); if (re) re.onclick = () => pickReturn(h, st.schedule);
  const rc = $('#retClear'); if (rc) rc.onclick = () => setHouse(h.id, { return_date: null, return_set_at: nowIso() });
  if (draft) {
    for (const b of body.querySelectorAll('#bagChips [data-b]')) b.onclick = () => { draft.bags = b.dataset.b ? +b.dataset.b : null; renderSheet(); };
    for (const b of body.querySelectorAll('#retChips [data-d]')) b.onclick = () => { draft.return_date = b.dataset.d || null; renderSheet(); };
    $('#retPick').onchange = e => { draft.return_date = e.target.value || null; renderSheet(); };
    $('#dCancel').onclick = () => { draft = null; renderSheet(); };
    $('#dSave').onclick = async () => { const d = draft; draft = null; await saveVisit(h, d); };
  }
  $('#addNote').onclick = () => editNote(h);
  for (const b of body.querySelectorAll('[data-edit]')) b.onclick = () => editNote(h, notes.find(n => n.id === b.dataset.edit));
  for (const b of body.querySelectorAll('[data-del]')) b.onclick = async () => {
    const v = visits.find(x => x.id === b.dataset.del);
    if (await confirmBox('Delete this visit?', `${esc(OUTCOMES[v.outcome].label)} on ${fmtShort(v.at)}.`, 'Delete', true)) deleteVisit(v);
  };
  $('#mvZone').onclick = () => chooseArea(h, 'zone');
  $('#mvSector').onclick = () => chooseArea(h, 'sector');
  const cd = $('#clrDnr'); if (cd) cd.onclick = async () => {
    if (await confirmBox('Clear do-not-return?', 'Only do this if the owner said it\'s OK to come back.', 'Clear it', true)) setHouse(h.id, { dnr_cleared_at: nowIso() });
  };
  $('#setHome').onclick = async () => {
    const on = homeId() !== h.id, old = homeHouse();
    if (on && old && old.id !== h.id) await setHouse(old.id, { is_home: false });
    await setHouse(h.id, { is_home: on }); pref.set('home', '');
    distCache.clear(); toast(on ? 'Home set for every device.' : 'Home unset'); renderSheet();
  };
  $('#reset').onclick = async () => {
    if (await confirmBox('Reset this house?', 'It goes back to gray "not visited". The visit history and notes are kept.', 'Reset', true))
      setHouse(h.id, { reset_at: nowIso(), return_date: null, return_set_at: nowIso() });
  };
  $('#hide').onclick = async () => {
    if (await confirmBox('Hide this from the map?', 'Use this for things that aren\'t houses he visits (businesses, sheds, duplicates). You can undo it from More → Hidden houses.', 'Hide', true)) {
      await setHouse(h.id, { hidden: true }); closeSheet();
    }
  };
}

function chooseOutcome(h, o) {
  if (o === 'gave' || o === 'come_back') { draft = { outcome: o, bags: null, return_date: o === 'come_back' ? addDays(ymd(), 7) : null }; renderSheet(); return; }
  if (o === 'dnr') {
    return confirmBox('Mark DO NOT RETURN?', `${esc(addr(h))} will show as a red square with an X.`, 'Mark it', true).then(ok => ok && saveVisit(h, { outcome: 'dnr' }));
  }
  saveVisit(h, { outcome: o });
}

async function saveVisit(h, d) {
  const v = await logVisit(h.id, d);
  const sb = $('.sheet-body'); if (sb) sb.scrollTop = 0;
  const entry = undoLog[undoLog.length - 1];
  toast(`${addr(h)}: ${OUTCOMES[d.outcome].label}`, 'Undo', () => entry && undo(entry));
}

function pickReturn(h, cur) {
  const today = ymd();
  modal(`<h3>Return date for ${esc(addr(h))}</h3><div class="chips">
      ${[['Today', 0], ['1 wk', 7], ['2 wks', 14], ['3 wks', 21], ['4 wks', 28]].map(([l, n]) => `<button class="chip" data-n="${n}">${l}</button>`).join('')}</div>
      <input type="date" id="rpDate" value="${cur || ''}"><div class="row" style="margin-top:12px"><button class="btn ghost grow" data-a="no">Cancel</button><button class="btn grow" data-a="ok">Save</button></div>`, c => {
    for (const b of c.querySelectorAll('[data-n]')) b.onclick = () => { $('#rpDate').value = addDays(today, +b.dataset.n); };
    c.querySelector('[data-a=no]').onclick = closeModal;
    c.querySelector('[data-a=ok]').onclick = () => { const v = $('#rpDate').value; closeModal(); if (v) setHouse(h.id, { return_date: v, return_set_at: nowIso() }); };
  });
}

function editNote(h, n) {
  let level = n ? n.level : 0;
  modal(`<h3>${n ? 'Edit note' : 'New note'} · ${esc(addr(h))}</h3>
    <textarea id="nText" placeholder="e.g. Cans by the side gate. Dog in back yard.">${esc(n ? n.text : '')}</textarea>
    <div class="lbl" style="margin-top:8px">How important?</div>
    <div class="chips" id="nLv">${NOTE_LEVELS.map((l, i) => `<button class="chip ${i === level ? 'on' : ''}" data-l="${i}" style="${l.color ? `border-left:8px solid ${l.color}` : ''}">${l.label}</button>`).join('')}</div>
    <div class="row">${n ? '<button class="btn danger" data-a="del">Delete</button>' : ''}<button class="btn ghost grow" data-a="no">Cancel</button><button class="btn grow" data-a="ok">Save</button></div>`, c => {
    setTimeout(() => $('#nText').focus(), 50);
    for (const b of c.querySelectorAll('[data-l]')) b.onclick = () => { level = +b.dataset.l; for (const x of c.querySelectorAll('[data-l]')) x.classList.toggle('on', x === b); };
    c.querySelector('[data-a=no]').onclick = closeModal;
    const del = c.querySelector('[data-a=del]'); if (del) del.onclick = () => { closeModal(); saveNote(h.id, n, { deleted: true }); };
    c.querySelector('[data-a=ok]').onclick = () => {
      const text = $('#nText').value.trim(); closeModal(); if (!text) return;
      saveNote(h.id, n || null, { text, level });
    };
  });
}

function chooseArea(h, kind) {
  const list = kind === 'zone' ? zones() : sectors();
  const cur = h[kind + '_id'];
  modal(`<h3>${kind === 'zone' ? 'Zone' : 'Sector'} for ${esc(addr(h))}</h3>
    <div class="chips">${list.map(a => `<button class="chip ${cur === a.id ? 'on' : ''}" data-id="${a.id}">${esc(a.name)}</button>`).join('')}
    <button class="chip ${cur === 'none' ? 'on' : ''}" data-id="none">None</button><button class="chip ${!cur ? 'on' : ''}" data-id="">Automatic (by the drawn box)</button></div>
    ${list.length ? '' : `<p class="hint">No ${kind}s yet. Draw one on the Sectors tab.</p>`}
    <button class="btn ghost block" data-a="no">Close</button>`, c => {
    for (const b of c.querySelectorAll('[data-id]')) b.onclick = () => { closeModal(); setHouse(h.id, { [kind + '_id']: b.dataset.id || null }); };
    c.querySelector('[data-a=no]').onclick = closeModal;
  });
}

function goToHouse(h) {
  show('map');
  map.center(h.x, h.y, Math.max(map.s, 3.2));
  openHouse(h);
}

// ---------------- session timer ----------------
const fmtDur = ms => { const m = Math.floor(ms / 60000), h = Math.floor(m / 60); return h ? `${h}h ${String(m % 60).padStart(2, '0')}m` : `${m} min`; };
const fmtClock = ms => { const t = Math.floor(ms / 1000), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = t % 60; return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`; };
const fmtTime = iso => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const STALE_MS = 90 * 60000;
const homeId = () => { const h = homeHouse(); return h ? h.id : pref.get('home', ''); };
const distCache = new Map();
function outingMeters(o) {
  const key = o.start + '|' + o.stats.stops + '|' + homeId();
  let m = distCache.get(key);
  if (m === undefined) { m = routeMeters(o.stats.visits, homeId()); if (o.end) distCache.set(key, m); }
  return m;
}
const fmtMi = m => `${metersToMiles(m).toFixed(metersToMiles(m) < 10 ? 1 : 0)} mi`;
let staleDismissedAt = 0;

function renderSessBar() {
  const el = $('#sessBar'), x = activeSession();
  if (!x) { el.innerHTML = '<button class="sess-start" id="sStart">▶ Start session</button>'; $('#sStart').onclick = () => startSession().then(() => toast('Session started. Have a good run!')); return; }
  el.innerHTML = `<div class="sess-on ${x.paused_at ? 'paused' : ''}"><div class="grow"><div class="clock" id="sClock"></div><div class="sub" id="sSub"></div></div>
    <button id="sPause" title="${x.paused_at ? 'Resume' : 'Pause'}">${x.paused_at ? '▶' : '❚❚'}</button><button class="end" id="sEnd" title="End session">■</button></div><div id="sStale"></div>`;
  $('#sPause').onclick = () => x.paused_at ? resumeSession(x) : pauseSession(x);
  $('#sEnd').onclick = async () => { if (await confirmBox('End this session?', 'You\'ll see a summary of how it went.', 'End session')) { await endSession(x); showOuting({ kind: 'timed', session: x, start: x.started_at, end: x.ended_at, stats: sessionStats(x) }, true); } };
  tickSessBar();
}
function tickSessBar() {
  const x = activeSession(); if (!x || !$('#sClock')) return;
  const st = sessionStats(x);
  $('#sClock').textContent = x.paused_at ? `Paused · ${fmtClock(st.ms)}` : fmtClock(st.ms);
  const m = st.stops ? routeMeters(st.visits, homeId()) : 0;
  $('#sSub').textContent = `${st.stops} stop${st.stops === 1 ? '' : 's'} · ${bagsText(st.bags)}${st.stops ? ` · ${st.minPerStop.toFixed(1)} min/stop · ${fmtMi(m)}` : ''}`;
  // forgot to end it? (no stops for 90 minutes)
  const lastAt = st.lastVisitAt || x.started_at;
  const stale = !x.paused_at && Date.now() - Date.parse(lastAt) > STALE_MS && Date.now() - staleDismissedAt > STALE_MS;
  const box = $('#sStale');
  if (stale && !box.innerHTML) {
    box.innerHTML = `<div class="sess-stale">Still out? ${st.lastVisitAt ? `Last stop was at <b>${fmtTime(st.lastVisitAt)}</b>.` : 'No stops yet.'}
      <div class="row" style="gap:8px">${st.lastVisitAt ? `<button class="btn small" id="sEndAt">End at ${fmtTime(st.lastVisitAt)}</button>` : ''}<button class="btn ghost small" id="sKeep">Keep going</button></div></div>`;
    const ea = $('#sEndAt'); if (ea) ea.onclick = async () => { await endSession(x, new Date(Date.parse(st.lastVisitAt) + 2 * 60000).toISOString()); showOuting({ kind: 'timed', session: x, start: x.started_at, end: x.ended_at, stats: sessionStats(x) }, true); };
    $('#sKeep').onclick = () => { staleDismissedAt = Date.now(); box.innerHTML = ''; };
  } else if (!stale && box.innerHTML) box.innerHTML = '';
}

function typicalMinPerStop(exclude) {
  const list = outings().filter(o => o !== exclude && o.stats.stops >= 10 && (!exclude || o.start !== exclude.start));
  if (list.length < 2) return null;
  const vals = list.map(o => o.stats.minPerStop).sort((a, b) => a - b);
  return vals[Math.floor(vals.length / 2)];
}
function showOuting(o, justEnded) {
  const st = o.stats, all = outings().filter(x => x.start !== o.start);
  const typ = typicalMinPerStop(o);
  const cheers = [];
  if (st.stops >= 10 && typ) {
    const diff = st.minPerStop - typ;
    cheers.push(Math.abs(diff) < 0.3 ? `Right at your usual pace (${typ.toFixed(1)} min/stop).` : diff < 0 ? `⚡ Faster than usual: ${st.minPerStop.toFixed(1)} vs your typical ${typ.toFixed(1)} min/stop.` : `~A bit slower than usual: ${st.minPerStop.toFixed(1)} vs your typical ${typ.toFixed(1)} min/stop.`);
  }
  if (st.bags && all.every(x => x.stats.bags < st.bags)) cheers.push('🏆 Most bags ever in one outing!');
  if (st.stops && all.every(x => x.stats.stops < st.stops)) cheers.push('🏆 Most stops ever in one outing!');
  const d = new Date(o.start);
  modal(`<h3>${justEnded ? 'Nice work! ' : ''}${d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}</h3>
    <div class="hint">${fmtTime(o.start)} – ${fmtTime(o.end)}${o.kind === 'rebuilt' ? ' · rebuilt from visit times' : ''}</div>
    ${cheers.map(c => c[0] === '~' ? `<div class="cheer meh">${esc(c.slice(1))}</div>` : `<div class="cheer">${esc(c)}</div>`).join('')}
    <div class="bignums">
      <div><b>${fmtDur(st.ms)}</b><span>time out</span></div>
      <div><b>${st.stops}</b><span>stops (${st.houses} houses)</span></div>
      <div><b>${st.stops ? st.minPerStop.toFixed(1) : '–'}</b><span>min per stop</span></div>
      <div><b>${fmtBags(st.bags)}</b><span>bags</span></div>
      <div><b>${st.bagsPerHour ? st.bagsPerHour.toFixed(1) : '0'}</b><span>bags per hour</span></div>
      <div><b>${st.stops ? Math.round(st.answered / st.stops * 100) : 0}%</b><span>answered</span></div>
      <div><b>${st.gave}</b><span>pickups</span></div>
      <div><b>${st.newHouses}</b><span>first-time knocks</span></div>
      <div><b>${fmtMi(outingMeters(o))}</b><span>walked</span></div>
      <div><b>${(o.session && o.session.steps ? o.session.steps : metersToSteps(outingMeters(o))).toLocaleString()}</b><span>${o.session && o.session.steps ? 'steps (Health app)' : '≈ steps'}</span></div>
      <div><b>${st.flyers}</b><span>flyers</span></div>
    </div>
    ${o.kind === 'timed' ? `<div class="row" style="gap:8px;margin-top:4px"><input type="number" inputmode="numeric" id="hSteps" placeholder="Steps from iPhone Health app" value="${o.session.steps || ''}"><button class="btn ghost small" id="hStepsSave">Save</button></div>` : ''}
    <p class="hint">Distance is along the streets between stops${homeId() ? ', from home and back' : ' (tap a house → Set as home to include the walk from home)'}.</p>
    ${st.streets.length ? `<div class="hint">Streets: ${esc(st.streets.map(shortStreet).join(', '))}</div>` : ''}
    <div class="row" style="margin-top:12px;gap:8px">${o.kind === 'timed' && !justEnded ? '<button class="btn danger small" data-a="del">Delete</button>' : ''}<button class="btn grow" data-a="ok">Done</button></div>`, c => {
    c.querySelector('[data-a=ok]').onclick = closeModal;
    const hs = c.querySelector('#hStepsSave');
    if (hs) hs.onclick = async () => { const n = parseInt(c.querySelector('#hSteps').value, 10); await setSessionSteps(o.session, n > 0 ? n : null); toast('Steps saved'); closeModal(); };
    const del = c.querySelector('[data-a=del]');
    if (del) del.onclick = async () => { closeModal(); if (await confirmBox('Delete this session?', 'The visits stay; only the timer record goes.', 'Delete', true)) deleteSession(o.session); };
  });
}

// ---------------- route planning ----------------
let route = null;   // {day, created, ids, legs, meters, startLabel, finish, pts}
function loadRoute() {
  const r = pref.get('route');
  if (r && r.day === ymd() && r.ids.every(id => S.houses.has(id))) setRoute(r, false);
}
function updateRouteDone() {
  if (!route || !map.route) return;
  map.route.done = new Set(route.ids.filter(id => (S.visits.get(id) || []).some(v => v.at > route.created)));
  renderRouteChip();
}
function setRoute(r, save = true) {
  route = r;
  if (save) pref.set('route', r);
  map.route = r ? { pts: r.pts, order: new Map(r.ids.map((id, i) => [id, i + 1])), done: new Set() } : null;
  updateRouteDone(); renderRouteChip(); map.redraw();
}
function renderRouteChip() {
  const el = $('#routeChip');
  if (!route) { el.hidden = true; return; }
  const left = route.ids.length - (map.route ? map.route.done.size : 0);
  el.hidden = false;
  el.innerHTML = `🧭 ${left ? `${left} stop${left === 1 ? '' : 's'} left · ${fmtMi(route.meters)}` : 'Route done! 🎉'}<button id="rcList">List</button><button id="rcClear">✕</button>`;
  $('#rcList').onclick = () => show('due');
  $('#rcClear').onclick = () => { setRoute(null); pref.set('route', null); toast('Route cleared'); if (view === 'due') renderDue(); };
}
function typicalStopMin() { const t = typicalMinPerStop(); return t || 3; }

function routeCard() {
  if (!route) return `<div class="card"><div class="row"><h3 class="grow" style="margin:0">🧭 Today's route</h3><button class="btn small" id="planBtn">Plan route</button></div>
    <p class="hint" style="margin-bottom:0">Tell it how long you’re going out and it picks the best stops: texted houses and overdue pickups first.</p></div>`;
  const done = map.route ? map.route.done : new Set();
  const counts = {}; for (const id of route.ids) { const k = (route.kinds || {})[id]; if (k) counts[k] = (counts[k] || 0) + 1; }
  const mix = Object.entries(counts).map(([k, n]) => `${n} ${KIND_LABEL[k]}`).join(' · ');
  const secs = route.seconds || route.meters / 1.3 + route.ids.length * typicalStopMin() * 60;
  return `<div class="card"><div class="row"><h3 class="grow" style="margin:0">🧭 Today's route</h3><button class="btn ghost small" id="planBtn">Re-plan</button></div>
    <p class="hint">${route.mins ? `Best route for <b>${fmtDur(route.mins * 60000)}</b> ${route.mode === 'bike' ? 'on the bike' : 'walking'}${route.areaLabel ? ` in <b>${esc(route.areaLabel)}</b>` : ''}: ` : ''}${route.ids.length} stops · <b>${fmtMi(route.meters)}</b> · about ${fmtDur(secs * 1000)}<br>
    ${mix ? esc(mix) + '<br>' : ''}From ${esc(route.startLabel)}${route.finish ? ', back home at the end' : ''}.</p>
    <div class="row" style="gap:8px;margin-bottom:6px"><button class="btn small" id="routeMap">Show on map</button><button class="btn ghost small" id="routeClear">Clear</button></div>
    ${route.ids.map((id, i) => { const h = S.houses.get(id), st = statusOf(h), d = done.has(id);
      return `<div class="item" data-h="${id}"><span class="stopn ${d ? 'done' : ''}">${d ? '✓' : i + 1}</span><div class="main"><div class="a">${esc(addr(h))}${h.text_customer ? ' 📱' : ''}</div>
        <div class="s">${esc(stopReason(h, st, (route.kinds || {})[id]))}</div></div>
        <span class="leg">${i === 0 && !route.fromHouse ? '' : '+' + metersToMiles(route.legs[i] || 0).toFixed(2) + ' mi'}</span></div>`; }).join('')}</div>`;
}
function bindRouteCard(el) {
  const pb = el.querySelector('#planBtn'); if (pb) pb.onclick = planDialog;
  const rm = el.querySelector('#routeMap'); if (rm) rm.onclick = () => { show('map'); const pts = route.pts; map.fit(Math.min(...pts.map(p => p[0])), Math.min(...pts.map(p => p[1])), Math.max(...pts.map(p => p[0])), Math.max(...pts.map(p => p[1])), 50); };
  const rc = el.querySelector('#routeClear'); if (rc) rc.onclick = () => { setRoute(null); pref.set('route', null); renderDue(); };
}
const SPEED = { walk: 1.3, bike: 3.5 };      // m/s, used until his own pace is known
const DEFAULT_PACE = { speed: 1.3, knockMin: 2.5, pickupMin: 4, n: 0 };
// chance a stop of each kind turns into a pickup (sets how long it's likely to take)
const PICKUP_CHANCE = { texted: 1, due: 0.8, soon: 0.7, check: 0.4, retry: 0.1, new: 0.1 };
const pace = () => { const p = pref.get('pace'); return p && p.n >= 8 ? p : DEFAULT_PACE; };
// Learn his real pace from the last 30 outings, once a day, a little at a time so the app stays responsive.
function learnPace() {
  const p = pref.get('pace');
  if (p && p.day === ymd()) return;
  const outs = outings().filter(o => o.stats.stops >= 10 && o.stats.minutes >= 20).slice(0, 30);
  const rows = []; let i = 0;
  const step = () => {
    if (i < outs.length) {
      const o = outs[i++];
      rows.push({ km: routeMeters(o.stats.visits, '') / 1000, knocks: o.stats.stops - o.stats.gave, picks: o.stats.gave, min: o.stats.minutes });
      return setTimeout(step, 30);
    }
    const fit = fitPace(rows);
    pref.set('pace', fit ? { ...fit, day: ymd() } : { n: 0, day: ymd() });
  };
  step();
}
const KIND_LABEL = { texted: '📱 texted', due: 'due', soon: 'due soon', check: 'giver to check on', new: 'never knocked', retry: 'try again' };
function stopReason(h, st, kind) {
  const avgBags = st.gives ? Math.round(st.bags / st.gives * 2) / 2 : 0;
  const avg = avgBags > 0 ? ` · usually ${bagsText(avgBags)}` : '';
  const since = st.last ? daysBetween(ymd(new Date(st.last.at)), ymd()) : null;
  switch (kind) {
    case 'texted': return `📱 texted they have cans${avg}`;
    case 'due': return `${st.due > 0 ? `+${st.due}d overdue` : 'due today'}${avg}`;
    case 'soon': return `due in ${-st.due} day${st.due === -1 ? '' : 's'}${avg}`;
    case 'check': return `gave ${st.gives}× · last visit ${since} days ago${avg}`;
    case 'new': return 'never knocked';
    case 'retry': return `${st.answers ? 'answered before' : 'no answer'} · ${since} days ago`;
    default: return st.due > 0 ? `+${st.due}d overdue${avg}` : st.due === 0 ? `due today${avg}` : avg.slice(3);
  }
}

function planDialog() {
  const home = homeId() && S.houses.get(homeId());
  const starts = [...(home ? [['home', '🏠 Home']] : []), ...(map.loc ? [['gps', '📍 Where I am now']] : []), ['first', 'Wherever it starts']];
  const last = pref.get('planPrefs', { mins: 120, mode: 'walk' });
  const times = [[30, '30 min'], [60, '1 h'], [90, '1½ h'], [120, '2 h'], [180, '3 h'], [240, '4 h'], [360, '6 h'], [0, 'Just due houses']];
  modal(`<h3>Plan today's route</h3>
    <div class="lbl">How long are you going out?</div><div class="chips" id="pTime">${times.map(([m, l]) => `<button class="chip ${m === last.mins ? 'on' : ''}" data-m="${m}">${l}</button>`).join('')}</div>
    <div class="lbl">Where</div><div class="chips" id="pWhere">
      <button class="chip ${(last.where || 'best') === 'best' ? 'on' : ''}" data-k="best">⭐ Best for today</button>
      ${zoneFilter ? `<button class="chip ${last.where === 'current' ? 'on' : ''}" data-k="current">${esc((zones().find(z => z.id === zoneFilter) || {}).name || 'This zone')}</button>` : ''}
      <button class="chip ${last.where === 'all' ? 'on' : ''}" data-k="all">All zones</button></div>
    <div class="lbl">Getting around</div><div class="chips" id="pMode"><button class="chip ${last.mode !== 'bike' ? 'on' : ''}" data-k="walk">🚶 Walking</button><button class="chip ${last.mode === 'bike' ? 'on' : ''}" data-k="bike">🚲 Bike</button></div>
    <div class="lbl">Start from</div><div class="chips" id="pStart">${starts.map(([k, l], i) => `<button class="chip ${i === 0 ? 'on' : ''}" data-k="${k}">${l}</button>`).join('')}</div>
    <div id="pIncWrap" ${last.mins ? 'hidden' : ''}><div class="lbl">Include</div><div class="chips" id="pInc"><button class="chip on" data-k="0">Overdue + today</button><button class="chip" data-k="3">+ next 3 days</button><button class="chip" data-k="7">+ next 7 days</button></div></div>
    ${home ? '<div class="toggles"><button class="chip on" id="pBack">🏠 Finish back home</button></div>' : ''}
    <p class="hint">${pace().n ? `Timing from your last ${pace().n} outings: ${(Math.min(pace().speed, 1.6) * 2.237).toFixed(1)} mph walking, ${pace().knockMin.toFixed(1)} min per knock, ${pace().pickupMin.toFixed(1)} min per pickup.` : 'Timing uses standard guesses until you have a few outings.'}</p>
    <p class="hint" id="pHint">${last.mins ? 'Texted houses and overdue pickups come first, then givers you haven’t seen in a while, then new houses along the way.' : 'All due houses, in walking order.'}</p>
    <div class="row" style="margin-top:8px;gap:8px"><button class="btn ghost grow" data-a="no">Cancel</button><button class="btn grow" data-a="ok">Plan it</button></div>`, c => {
    for (const grp of ['#pTime', '#pWhere', '#pMode', '#pStart', '#pInc']) for (const b of c.querySelectorAll(grp + ' .chip')) b.onclick = () => {
      for (const x of c.querySelectorAll(grp + ' .chip')) x.classList.toggle('on', x === b);
      if (grp === '#pTime') {
        const m = +b.dataset.m; c.querySelector('#pIncWrap').hidden = !!m;
        c.querySelector('#pHint').textContent = m ? 'Texted houses and overdue pickups come first, then givers you haven’t seen in a while, then new houses along the way.' : 'All due houses, in walking order.';
      }
    };
    const back = c.querySelector('#pBack'); if (back) back.onclick = () => back.classList.toggle('on');
    c.querySelector('[data-a=no]').onclick = closeModal;
    c.querySelector('[data-a=ok]').onclick = () => {
      const mins = +c.querySelector('#pTime .on').dataset.m, mode = c.querySelector('#pMode .on').dataset.k;
      const whereEl = c.querySelector('#pWhere .on'), where = whereEl ? whereEl.dataset.k : 'best';
      const startK = c.querySelector('#pStart .on').dataset.k, ahead = +c.querySelector('#pInc .on').dataset.k;
      const finishHome = !!(back && back.classList.contains('on'));
      pref.set('planPrefs', { mins, mode, where });
      c.querySelector('[data-a=ok]').textContent = 'Planning…';
      setTimeout(() => { closeModal(); buildRoute({ startK, ahead, finishHome, mins, mode, where }); }, 30);
    };
  });
}
function buildRoute({ startK, ahead, finishHome, mins, mode, where = 'best' }) {
  const P = pace(), today = ymd();
  // his history mixes walking and bike days, so keep walking at a believable pace (3.6 mph at most)
  const speed = mode === 'bike' ? Math.max(P.speed * 1.6, SPEED.bike) : Math.min(P.speed, 1.6);
  const stopFor = kind => P.knockMin + (PICKUP_CHANCE[kind] ?? 0.3) * (P.pickupMin - P.knockMin) + (mode === 'bike' ? 0.5 : 0);
  const home = homeId() && S.houses.get(homeId());
  let start = null, startLabel = 'the first stop';
  if (startK === 'home' && home) { start = home; startLabel = 'home'; }
  if (startK === 'gps' && map.loc) {
    const [rx, ry] = unwarp(map.loc.x, map.loc.y);
    start = { id: 'gps-' + Date.now(), x: map.loc.x, y: map.loc.y, rx, ry, street: null }; startLabel = 'where you were';
  }
  const finish = finishHome && home ? home : null;
  let plan, kinds = {};
  let areaLabel = '';
  if (mins) {   // best route for the time available
    // every scored house, with the zone it's in; texted houses come along wherever they are
    const all = [];
    for (const h of visibleHouses('')) {
      const st = statusOf(h, today), sc = scoreHouse(h, st, today);
      if (sc) { const z = zoneOf(h); all.push({ h, ...sc, stopMin: stopFor(sc.kind), zid: z ? z.id : '' }); }
    }
    const inArea = zid => all.filter(c => c.kind === 'texted' || !zid || c.zid === zid);
    const tryArea = zid => {
      const cands = inArea(zid); if (!cands.length) return null;
      const st0 = start || (!finish ? cands.slice().sort((a, b) => b.score - a.score)[0].h : null);
      const p = suggestRoute(cands, st0, finish, mins, speed);
      return p ? { p, value: p.picked.reduce((t, c) => t + c.score, 0), start: st0 } : null;
    };
    let pick = null;
    if (where === 'all') { pick = tryArea(''); areaLabel = 'all zones'; }
    else if (where === 'current' && zoneFilter) { pick = tryArea(zoneFilter); areaLabel = (zones().find(z => z.id === zoneFilter) || {}).name || ''; }
    else {   // best for today: each zone on its own, and all zones together; keep whichever is worth the most
      for (const z of zones()) { const r = tryArea(z.id); if (r && (!pick || r.value > pick.value)) { pick = r; areaLabel = z.name; } }
      const r = tryArea(''); if (r && (!pick || r.value > pick.value * 1.05)) {   // roaming must be clearly better
        pick = r; const names = [...new Set(r.p.picked.map(c => { const z = zones().find(z => z.id === c.zid); return z ? z.name : null; }).filter(Boolean))];
        areaLabel = names.length ? names.join(' + ') : 'all zones';
      }
    }
    if (!pick) return toast('Not enough time for any stops. Try a longer time.');
    plan = pick.p; if (!start) start = pick.start;
    plan.picked.forEach(c => { kinds[c.h.id] = c.kind; });
  } else {      // all due houses
    let stops = visibleHouses(zoneFilter).map(h => ({ h, st: statusOf(h, today) }))
      .filter(r => !r.h.is_home && r.st.key !== 'dnr' && r.st.due != null && r.st.due >= -ahead).sort((a, b) => b.st.due - a.st.due);
    if (!stops.length) return toast('Nothing due in this zone. Nice!');
    if (stops.length > 40) { toast('Planning the 40 most overdue stops'); stops = stops.slice(0, 40); }
    plan = planRoute(stops.map(r => r.h), start, finish);
    plan.seconds = plan.meters / speed + stops.length * stopFor('due') * 60;
  }
  const ids = plan.stops.map(h => h.id).filter(id => S.houses.has(id));
  let pts = [];
  for (let i = 1; i < plan.seq.length; i++) pts = pts.concat(walkPath(plan.seq[i - 1], plan.seq[i], 'disp'));
  const legs = start ? plan.legs.slice(0, plan.stops.length) : [0, ...plan.legs.slice(0, plan.stops.length - 1)];
  setRoute({ day: today, created: nowIso(), ids, legs, meters: plan.meters, seconds: plan.seconds, startLabel, finish: !!finish,
    fromHouse: !!start && !(start.id === ids[0]), pts, mins, mode, kinds, areaLabel });
  renderDue();
  toast(`${ids.length} stops · ${fmtMi(plan.meters)} · about ${fmtDur(plan.seconds * 1000)}`);
}

// ---------------- undo ----------------
function updateUndoBtn() { const b = $('#undoBtn'); if (b) b.hidden = !undoLog.length; }
function showUndo() {
  const list = undoLog.slice().reverse().slice(0, 12);
  if (!list.length) return toast('Nothing to undo');
  const ago = t => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };
  modal(`<h3>Undo recent changes</h3><p class="hint">Newest first. Changes made since the app was opened.</p>
    ${list.map((e, i) => `<div class="item"><div class="main"><div class="a">${esc(e.label)}</div><div class="s">${ago(e.at)}</div></div><button class="btn ${i === 0 ? '' : 'ghost'} small" data-u="${i}">Undo</button></div>`).join('')}
    <button class="btn ghost block" style="margin-top:10px" data-a="no">Close</button>`, c => {
    c.querySelector('[data-a=no]').onclick = closeModal;
    for (const b of c.querySelectorAll('[data-u]')) b.onclick = async () => { const e = list[+b.dataset.u]; closeModal(); await undo(e); toast(`Undone: ${e.label}`); };
  });
}

// ---------------- legend ----------------
function showLegend() {
  const rows = [
    ['unvisited'], ['no_answer'], ['scheduled'], ['no_thanks'],
    ['giver_scheduled'], ['giver_scheduled', true, 'Return due today or overdue (+days shown when zoomed in)'],
    ['giver_no_answer'], ['giver_no_thanks'], ['dnr'],
  ];
  modal(`<h3>What the symbols mean</h3><p class="hint">■ Square = has given cans before. ● Circle = never has.</p><div class="legend">
    ${rows.map(([k, ring, txt]) => `<div class="li">${symHtml(k, ring)}<span>${esc(txt || STATUSES[k].label)}</span></div>`).join('')}
    <div class="li"><span class="sym home" style="background:#18a558;border-color:#0d6b37"></span><span>Home</span></div>
    <div class="li"><span class="tri" style="color:#f8d33a"></span><span>Corner flag = note (yellow, orange, red by importance)</span></div>
    <div class="li"><span class="sym circle" style="background:#18a558;border-color:#fff;width:14px;height:14px;color:#fff;font-size:9px;text-align:center;line-height:11px;font-weight:800">T</span><span>Texts us when cans are ready</span></div>
    </div><button class="btn block" style="margin-top:14px" data-a="no">Got it</button>`, c => { c.querySelector('[data-a=no]').onclick = closeModal; });
}

// ---------------- location ----------------
let watchId = null, firstFix = false;
function toggleLocate() {
  const b = $('#fabLocate');
  if (watchId != null) { navigator.geolocation.clearWatch(watchId); watchId = null; map.loc = null; map.redraw(); b.classList.remove('on'); return; }
  if (!navigator.geolocation) return toast('Location not available');
  b.classList.add('on'); firstFix = true; toast('Finding you… (can take a minute without cell service)');
  watchId = navigator.geolocation.watchPosition(p => {
    const [x, y] = fromLatLon(p.coords.latitude, p.coords.longitude);
    map.loc = { x, y, acc: p.coords.accuracy };
    if (firstFix) { firstFix = false; map.center(x, y, Math.max(map.s, 3)); }
    map.redraw();
  }, e => { toast('Location: ' + e.message); }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 60000 });
}

// ---------------- Due view ----------------
function renderDue() {
  const today = ymd();
  const rows = visibleHouses(zoneFilter).map(h => ({ h, st: statusOf(h, today) })).filter(r => r.st.schedule && r.st.key !== 'dnr');
  const overdue = rows.filter(r => r.st.due > 0).sort((a, b) => b.st.due - a.st.due);
  const texted = r => r.h.last_text_at && (!r.st.last || r.h.last_text_at > r.st.last.at);
  const todayL = rows.filter(r => r.st.due === 0).sort((a, b) => texted(b) - texted(a));
  const soon = rows.filter(r => r.st.due < 0 && r.st.due >= -7).sort((a, b) => b.st.due - a.st.due);
  const texters = visibleHouses(zoneFilter).filter(h => h.text_customer);
  const item = ({ h, st }) => {
    const sec = sectorOf(h);
    const txt = h.last_text_at && (!st.last || h.last_text_at > st.last.at);
    const pill = txt && st.due != null && st.due >= 0 ? '<span class="pill" style="background:#18a558">📱 texted</span>' : st.due > 0 ? `<span class="pill">+${st.due}d</span>` : st.due === 0 ? '<span class="pill">today</span>' : st.due != null ? `<span class="pill soft">in ${-st.due}d</span>` : '';
    return `<div class="item" data-h="${h.id}">${symHtml(st.key, isDue(st))}<div class="main"><div class="a">${esc(addr(h))}${st.noteLevel ? ` <span style="color:${NOTE_LEVELS[st.noteLevel].color}">◥</span>` : ''}${h.text_customer ? ' 📱' : ''}</div>
      <div class="s">${sec ? esc(sec.name) + ' · ' : ''}${st.gives ? `gave ${st.gives}× · ${bagsText(st.bags)}` : 'not given yet'}${h.text_count ? ` · texted ${h.text_count}×` : ''}</div></div>${pill}</div>`;
  };
  const block = (title, list, empty) => `<div class="card"><h3>${title} <span class="hint">(${list.length})</span></h3>${list.map(item).join('') || `<div class="empty">${empty}</div>`}</div>`;
  const el = $('#view-due');
  const bagsDue = [...overdue, ...todayL].reduce((s, r) => s + (r.st.gives ? r.st.bags / r.st.gives : 0), 0);
  el.innerHTML = `<h2 class="title">Pickups due</h2>${routeCard()}
    ${overdue.length + todayL.length ? `<p class="hint">About ${fmtBags(Math.round(bagsDue * 2) / 2)} bags waiting, based on what these houses usually give.</p>` : ''}
    ${block('Overdue', overdue, 'Nothing overdue 🎉')}${block('Due today', todayL, 'Nothing due today')}${block('Next 7 days', soon, 'Nothing scheduled this week')}
    <div class="card"><h3>Text customers <span class="hint">(${texters.length})</span></h3>${texters.map(h => item({ h, st: statusOf(h, today) })).join('') || '<div class="empty">Tap “Texts us” on a house to add it here.</div>'}</div>`;
  for (const it of el.querySelectorAll('[data-h]')) it.onclick = () => goToHouse(S.houses.get(it.dataset.h));
  bindRouteCard(el);
}

// ---------------- Sectors view ----------------
function areaStats(a) {
  const today = ymd();
  const hs = [...S.houses.values()].filter(h => !h.hidden && (a.kind === 'zone' ? zoneOf(h) : sectorOf(h)) === a);
  let last = null, due = 0, unvisited = 0, givers = 0;
  for (const h of hs) {
    const st = statusOf(h, today);
    if (st.last && (!last || st.last.at > last)) last = st.last.at;
    if (isDue(st)) due++; if (st.key === 'unvisited') unvisited++; if (st.giver) givers++;
  }
  return { n: hs.length, last, due, unvisited, givers };
}
function renderAreas() {
  const el = $('#view-areas');
  const zs = zones(), ss = sectors();
  const row = a => { const s = areaStats(a); return `<div class="item" data-a="${a.id}"><div class="main"><div class="a">${esc(a.name)}</div>
      <div class="s">Last worked <b>${agoText(s.last)}</b> · ${s.n} houses · ${s.givers} givers · ${s.unvisited} not visited</div></div>
      ${s.due ? `<span class="pill">${s.due} due</span>` : ''}<button class="linkbtn" data-edit="${a.id}">Edit</button></div>`; };
  const center = a => [(a.x1 + a.x2) / 2, (a.y1 + a.y2) / 2];
  const inZone = (s, z) => { const [x, y] = center(s); return x >= Math.min(z.x1, z.x2) && x <= Math.max(z.x1, z.x2) && y >= Math.min(z.y1, z.y2) && y <= Math.max(z.y1, z.y2); };
  const loose = ss.filter(s => !zs.some(z => inZone(s, z)));
  el.innerHTML = `<h2 class="title">Zones & sectors</h2>
    <div class="row" style="gap:8px;flex-wrap:wrap;margin-bottom:12px">
      <button class="btn small" id="newZone">+ Draw zone</button><button class="btn small" id="newSector">+ Draw sector</button>
      <button class="btn ghost small" id="assign">Tap houses into a zone/sector</button><button class="btn ghost small" id="addH">+ Add missing house</button></div>
    ${zs.map(z => `<div class="card">${row(z)}${ss.filter(s => inZone(s, z)).map(row).join('')}</div>`).join('')}
    ${loose.length ? `<div class="card"><h3>Sectors outside any zone</h3>${loose.map(row).join('')}</div>` : ''}
    ${zs.length || ss.length ? '' : `<div class="card"><p>Draw Zone 1, 2 and 3 first by dragging a box on the map. Then draw sectors (like <i>Cedar to Fern</i> or <i>Acorn & Birch</i>) inside them.</p><p class="hint">Houses inside a box belong to it automatically. Use “Tap houses” for any that don't fit a box.</p></div>`}`;
  $('#newZone').onclick = () => startMode({ kind: 'rect', areaKind: 'zone' }, 'Drag a box around the zone');
  $('#newSector').onclick = () => startMode({ kind: 'rect', areaKind: 'sector' }, 'Drag a box around the sector');
  $('#addH').onclick = () => startMode({ kind: 'add' }, 'Tap where the missing house is');
  $('#assign').onclick = () => {
    const all = [...zs, ...ss];
    if (!all.length) return toast('Draw a zone or sector first');
    modal(`<h3>Put houses into…</h3><div class="chips">${all.map(a => `<button class="chip" data-id="${a.id}">${esc(a.name)} <span class="hint">${a.kind}</span></button>`).join('')}</div><button class="btn ghost block" data-a="no">Cancel</button>`, c => {
      c.querySelector('[data-a=no]').onclick = closeModal;
      for (const b of c.querySelectorAll('[data-id]')) b.onclick = () => { closeModal(); const t = all.find(a => a.id === b.dataset.id); startMode({ kind: 'assign', target: t }, `Tap houses to put them in ${t.name}`); };
    });
  };
  for (const it of el.querySelectorAll('[data-a]')) it.onclick = e => {
    if (e.target.dataset.edit) return;
    const a = S.areas.find(x => x.id === it.dataset.a); show('map'); map.fit(a.x1, a.y1, a.x2, a.y2);
  };
  for (const b of el.querySelectorAll('[data-edit]')) b.onclick = () => editArea(S.areas.find(x => x.id === b.dataset.edit));
}
function editArea(a) {
  modal(`<h3>Edit ${a.kind}</h3><div class="field"><label>Name</label><input type="text" id="aName" value="${esc(a.name)}"></div>
    <div class="row" style="flex-wrap:wrap;gap:8px"><button class="btn ghost small" data-a="redraw">Redraw box</button><button class="btn danger small" data-a="del">Delete</button></div>
    <div class="row" style="margin-top:12px"><button class="btn ghost grow" data-a="no">Cancel</button><button class="btn grow" data-a="ok">Save</button></div>`, c => {
    c.querySelector('[data-a=no]').onclick = closeModal;
    c.querySelector('[data-a=ok]').onclick = () => { a.name = $('#aName').value.trim() || a.name; closeModal(); saveArea(a); };
    c.querySelector('[data-a=del]').onclick = async () => { closeModal(); if (await confirmBox(`Delete ${a.name}?`, 'Houses stay; they just won\'t belong to it anymore.', 'Delete', true)) saveArea(Object.assign(a, { deleted: true })); };
    c.querySelector('[data-a=redraw]').onclick = () => {
      closeModal(); startMode({ kind: 'rect', areaKind: a.kind }, `Drag the new box for ${a.name}`);
      const orig = onRect;
      map.opts.onRect = async r => { Object.assign(a, { x1: r[0], y1: r[1], x2: r[2], y2: r[3] }); await saveArea(a); map.opts.onRect = orig; endMode(); show('areas'); };
    };
  });
}

// ---------------- Stats view ----------------
let statRange = 30, bestSort = 'gives';
function renderStats() {
  const el = $('#view-stats');
  const since = statRange ? new Date(Date.now() - statRange * 86400000).toISOString() : '';
  const inZone = h => !zoneFilter || (zoneOf(h) && zoneOf(h).id === zoneFilter);
  const inRange = S.allVisits.filter(v => !v.deleted && v.at >= since && S.houses.get(v.house_id) && inZone(S.houses.get(v.house_id)));
  const flyers = inRange.filter(v => v.flyer).length;                  // every flyer drop
  const vs = inRange.filter(isKnock);                                   // knocks only
  const knocks = vs.length, answered = vs.filter(v => v.answered).length, gave = vs.filter(v => v.outcome === 'gave');
  const bags = gave.reduce((s, v) => s + (v.bags || 0), 0);
  const houses = [...S.houses.values()].filter(h => !h.hidden && inZone(h));
  const texters = houses.filter(h => h.text_customer).length;
  const days = new Set(vs.map(v => ymd(new Date(v.at)))).size;

  // best houses (by range)
  const per = new Map();
  for (const v of vs) {
    const p = per.get(v.house_id) || { gives: 0, bags: 0, knocks: 0, answers: 0, last: null };
    p.knocks++; if (v.answered) p.answers++;
    if (v.outcome === 'gave') { p.gives++; p.bags += v.bags || 0; p.last = v.at; }
    per.set(v.house_id, p);
  }
  const best = [...per.entries()].filter(([, p]) => p.gives).map(([id, p]) => ({ h: S.houses.get(id), ...p, avg: p.bags / p.gives, texts: S.houses.get(id).text_count || 0 }));
  best.sort((a, b) => (b[bestSort] || 0) - (a[bestSort] || 0) || b.gives - a.gives);
  const ghosts = houses.map(h => ({ h, st: statusOf(h) })).filter(r => r.st.knocks >= 5 && r.st.answers === 0).sort((a, b) => b.st.knocks - a.st.knocks);

  // weekly bags, last 12 weeks
  const weeks = [];
  const start = new Date(); start.setHours(0, 0, 0, 0); start.setDate(start.getDate() - start.getDay());
  for (let i = 11; i >= 0; i--) { const d = new Date(start); d.setDate(d.getDate() - i * 7); weeks.push({ d, bags: 0, gives: 0 }); }
  for (const v of S.allVisits) {
    if (v.deleted || v.outcome !== 'gave') continue;
    const h = S.houses.get(v.house_id); if (!h || !inZone(h)) continue;
    const t = new Date(v.at);
    for (let i = weeks.length - 1; i >= 0; i--) if (t >= weeks[i].d) { weeks[i].bags += v.bags || 0; weeks[i].gives++; break; }
  }
  const maxW = Math.max(1, ...weeks.map(w => w.bags || w.gives));

  // per sector
  const secRows = sectors().map(a => ({ a, ...areaStats(a), bags: vs.filter(v => v.outcome === 'gave' && sectorOf(S.houses.get(v.house_id)) === a).reduce((s, v) => s + (v.bags || 0), 0) }));

  const th = (k, l) => `<th class="n" data-sort="${k}">${l}${bestSort === k ? ' ▾' : ''}</th>`;
  el.innerHTML = `<h2 class="title">Stats</h2>
    <div class="chips">${[[7, '7 days'], [30, '30 days'], [90, '90 days'], [0, 'All time']].map(([n, l]) => `<button class="chip ${statRange === n ? 'on' : ''}" data-r="${n}">${l}</button>`).join('')}</div>
    <div class="kpis">
      <div class="kpi"><b>${knocks}</b><span>knocks · ${days} days out</span></div>
      <div class="kpi"><b>${knocks ? Math.round(answered / knocks * 100) : 0}%</b><span>answered</span></div>
      <div class="kpi"><b>${gave.length}</b><span>pickups</span></div>
      <div class="kpi"><b>${fmtBags(bags)}</b><span>green bags</span></div>
      <div class="kpi"><b>${texters}</b><span>text customers</span></div>
      <div class="kpi"><b>${flyers}</b><span>flyers left</span></div>
    </div>
    ${cashCard()}
    ${outingsCard()}
    <div class="card"><h3>Bags per week</h3><div class="bars">${weeks.map(w => `<div class="b" style="height:${(w.bags || w.gives) / maxW * 100}%"><span>${w.bags ? fmtBags(w.bags) : w.gives || ''}</span></div>`).join('')}</div>
      <div class="barlbl">${weeks.map(w => `<span>${w.d.getMonth() + 1}/${w.d.getDate()}</span>`).join('')}</div></div>
    <div class="cols">
    <div class="card"><h3>Best houses</h3><div class="tablewrap"><table id="bestT"><tr><th>House</th>${th('gives', 'Gave')}${th('bags', 'Bags')}${th('avg', 'Avg')}${th('knocks', 'Knocks')}${th('texts', 'Texts')}<th>Last gave</th></tr>
      ${best.slice(0, 50).map(r => `<tr data-h="${r.h.id}"><td>${esc(addr(r.h))}${r.h.text_customer ? ' 📱' : ''}</td><td class="n">${r.gives}</td><td class="n">${fmtBags(r.bags)}</td><td class="n">${r.bags ? fmtBags(Math.round(r.avg * 2) / 2) : '–'}</td><td class="n">${r.knocks}</td><td class="n">${r.texts || ''}</td><td>${fmtShort(r.last)}</td></tr>`).join('')}
      </table>${best.length ? '' : '<div class="empty">No pickups in this range yet.</div>'}</div></div>
    <div class="card"><h3>Sectors</h3><div class="tablewrap"><table><tr><th>Sector</th><th>Last worked</th><th class="n">Due</th><th class="n">Givers</th><th class="n">Bags</th><th class="n">Not visited</th></tr>
      ${secRows.map(r => `<tr><td>${esc(r.a.name)}</td><td>${agoText(r.last)}</td><td class="n">${r.due}</td><td class="n">${r.givers}</td><td class="n">${fmtBags(r.bags)}</td><td class="n">${r.unvisited}/${r.n}</td></tr>`).join('')}
      </table>${secRows.length ? '' : '<div class="empty">No sectors drawn yet.</div>'}</div></div>
    </div>
    <div class="card"><h3>Never answered (5+ knocks) <span class="hint">(${ghosts.length})</span></h3><p class="hint">Maybe skip these, or leave a flyer.</p>
      ${ghosts.slice(0, 40).map(({ h, st }) => `<div class="item" data-h="${h.id}"><div class="main"><div class="a">${esc(addr(h))}</div><div class="s">${st.knocks} knocks · last ${fmtShort(st.last.at)}</div></div></div>`).join('') || '<div class="empty">None yet.</div>'}</div>
    <div class="card"><h3>Recent visits</h3><div class="tablewrap"><table><tr><th>When</th><th>House</th><th>Result</th><th class="n">Bags</th><th>Back</th></tr>
      ${inRange.slice(-150).reverse().map(v => `<tr data-h="${v.house_id}"><td>${new Date(v.at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</td><td>${esc(addr(S.houses.get(v.house_id)))}</td><td>${esc(OUTCOMES[v.outcome].label)}${v.flyer ? ' · flyer' : ''}</td><td class="n">${v.bags ? fmtBags(v.bags) : ''}</td><td>${v.return_date ? fmtShort(v.return_date + 'T12:00') : ''}</td></tr>`).join('')}
      </table></div></div>
    <div class="row" style="gap:8px"><button class="btn ghost small" id="csvV">Download visits (CSV)</button><button class="btn ghost small" id="csvH">Download houses (CSV)</button></div>`;
  for (const b of el.querySelectorAll('[data-r]')) b.onclick = () => { statRange = +b.dataset.r; renderStats(); };
  const ca = $('#cashAdd'); if (ca) ca.onclick = () => editCashin();
  for (const r of el.querySelectorAll('[data-cash]')) r.onclick = () => editCashin(S.cashins.find(c => c.id === r.dataset.cash));
  const outs = outings();
  for (const r of el.querySelectorAll('[data-out]')) r.onclick = () => showOuting(outs[+r.dataset.out]);
  for (const b of el.querySelectorAll('[data-sort]')) b.onclick = () => { bestSort = b.dataset.sort; renderStats(); };
  for (const r of el.querySelectorAll('[data-h]')) r.onclick = () => goToHouse(S.houses.get(r.dataset.h));
  $('#csvV').onclick = () => downloadCsv('canbuddy-visits.csv', [['date', 'time', 'house_id', 'address', 'zone', 'sector', 'outcome', 'answered', 'bags', 'return_date', 'flyer'],
    ...S.allVisits.filter(v => !v.deleted).map(v => { const h = S.houses.get(v.house_id) || {}; const d = new Date(v.at); const z = h.id && zoneOf(h), s = h.id && sectorOf(h);
      return [ymd(d), d.toTimeString().slice(0, 5), v.house_id, v.address, z ? z.name : '', s ? s.name : '', v.outcome, v.answered, v.bags || '', v.return_date || '', v.flyer]; })]);
  $('#csvH').onclick = () => downloadCsv('canbuddy-houses.csv', [['house_id', 'number', 'street', 'zone', 'sector', 'status', 'knocks', 'answered', 'times_gave', 'bags', 'last_gave', 'return_date', 'texts_us', 'notes'],
    ...houses.map(h => { const st = statusOf(h), z = zoneOf(h), s = sectorOf(h);
      return [h.id, h.num, h.street, z ? z.name : '', s ? s.name : '', STATUSES[st.key].label, st.knocks, st.answers, st.gives, st.bags, st.lastGave ? ymd(new Date(st.lastGave)) : '', st.schedule || '', h.text_customer,
        (S.notes.get(h.id) || []).filter(n => !n.deleted).map(n => n.text).join(' | ')]; })]);
}
// ---------------- cash-ins ----------------
const money = n => '$' + (Math.round(n * 100) / 100).toFixed(2);
const kept = c => c.kept == null ? +c.amount || 0 : +c.kept;
function cashCard() {
  const list = cashins();
  const tot = a => a.reduce((t, c) => t + (+c.amount || 0), 0), mine = a => a.reduce((t, c) => t + kept(c), 0);
  const today = ymd(), ym = today.slice(0, 7), yr = today.slice(0, 4);
  const mo = list.filter(c => c.day.startsWith(ym)), ye = list.filter(c => c.day.startsWith(yr));
  let hrs = 0, bags = 0, from = '', to = '';
  if (list.length) {
    const outs = outings();
    const firstOut = outs.length ? ymd(new Date(outs[outs.length - 1].start)) : list[list.length - 1].day;
    from = list[list.length - 1].since || firstOut; to = list[0].day;
    const inWin = outs.filter(o => { const d = ymd(new Date(o.start)); return d >= from && d <= to; });
    hrs = inWin.reduce((t, o) => t + o.stats.ms, 0) / 3600000; bags = inWin.reduce((t, o) => t + o.stats.bags, 0);
  }
  const T = tot(list), M = mine(list);
  const row = (label, a, b, cls = '') => `<tr class="${cls}"><td>${label}</td><td class="n">${a}</td><td class="n"><b>${b}</b></td></tr>`;
  return `<div class="card"><div class="row"><h3 class="grow" style="margin:0">💵 Cash-ins</h3><button class="btn small" id="cashAdd">+ Log cash-in</button></div>
    ${list.length ? `<table style="margin-top:8px"><tr><th></th><th class="n">Total</th><th class="n">His share</th></tr>
      ${row('This month', money(tot(mo)), money(mine(mo)))}${row('This year', money(tot(ye)), money(mine(ye)))}${row('All time', money(T), money(M))}
      ${row('Per hour out', hrs ? money(T / hrs) : '–', hrs ? money(M / hrs) : '–')}${row('Per green bag', bags ? money(T / bags) : '–', bags ? money(M / bags) : '–')}</table>
      <p class="hint">He keeps ${T ? Math.round(M / T * 100) : 0}% overall. Rates use ${hrs.toFixed(1)} hours out and ${fmtBags(bags)} bags collected ${fmtDate(from)} – ${fmtDate(to)}.</p>
      <div class="tablewrap"><table><tr><th>Date</th><th class="n">Total</th><th class="n">His share</th><th class="n">Cans</th></tr>
      ${list.slice(0, 30).map(c => `<tr data-cash="${c.id}"><td>${fmtDate(c.day)}</td><td class="n">${money(+c.amount)}</td><td class="n">${money(kept(c))}</td><td class="n">${c.cans || ''}</td></tr>`).join('')}</table></div>`
      : '<p class="hint">Each time you cash in, log the total and the part you keep. The app works out dollars per hour and per bag both ways.</p>'}</div>`;
}
function editCashin(c) {
  const list = cashins();
  const prev = c ? list.find(x => x.day < c.day) : list[0];
  const outs = outings();
  const defSince = c ? (c.since || '') : prev ? prev.day : outs.length ? ymd(new Date(outs[outs.length - 1].start)) : '';
  const share = prev && +prev.amount ? kept(prev) / prev.amount : null;   // last time's split, to pre-fill
  modal(`<h3>${c ? 'Edit cash-in' : 'Log a cash-in'}</h3>
    <div class="field"><label>Date</label><input type="date" id="ciDay" value="${c ? c.day : ymd()}"></div>
    <div class="field"><label>Cans (optional, from the receipt)</label><input type="number" inputmode="numeric" id="ciCans" value="${c && c.cans ? c.cans : ''}"></div>
    <div class="field"><label>Total cash ($)</label><input type="number" inputmode="decimal" step="0.01" id="ciAmt" value="${c ? c.amount : ''}"></div>
    <div class="field"><label>He keeps ($)</label><input type="number" inputmode="decimal" step="0.01" id="ciKept" value="${c && c.kept != null ? c.kept : ''}">
      <div class="hint" id="ciPct">After gas money and helpers' share.</div></div>
    <div class="field"><label>Cans collected since</label><input type="date" id="ciSince" value="${defSince}"><div class="hint">Usually the day of the last cash-in.</div></div>
    <div class="row" style="gap:8px">${c ? '<button class="btn danger" data-a="del">Delete</button>' : ''}<button class="btn ghost grow" data-a="no">Cancel</button><button class="btn grow" data-a="ok">Save</button></div>`, m => {
    const cans = m.querySelector('#ciCans'), amt = m.querySelector('#ciAmt'), kp = m.querySelector('#ciKept'), pct = m.querySelector('#ciPct');
    const showPct = () => { const a = +amt.value, k = +kp.value; pct.textContent = a > 0 && kp.value !== '' ? `He keeps ${Math.round(k / a * 100)}% · others get ${money(Math.max(0, a - k))}` : 'After gas money and helpers\' share.'; };
    const fillKept = () => { if (share != null && +amt.value > 0 && (kp.value === '' || kp.dataset.auto)) { kp.value = (Math.round(amt.value * share * 100) / 100).toFixed(2); kp.dataset.auto = '1'; } showPct(); };
    cans.oninput = () => { if (+cans.value > 0 && (!amt.value || amt.dataset.auto)) { amt.value = (cans.value * 0.10).toFixed(2); amt.dataset.auto = '1'; } fillKept(); };
    amt.oninput = () => { delete amt.dataset.auto; fillKept(); };
    kp.oninput = () => { delete kp.dataset.auto; showPct(); };
    showPct();
    m.querySelector('[data-a=no]').onclick = closeModal;
    const del = m.querySelector('[data-a=del]');
    if (del) del.onclick = async () => { closeModal(); if (await confirmBox('Delete this cash-in?', `${money(+c.amount)} on ${fmtDate(c.day)}.`, 'Delete', true)) saveCashin(Object.assign(c, { deleted: true })); };
    m.querySelector('[data-a=ok]').onclick = async () => {
      const day = m.querySelector('#ciDay').value, a = parseFloat(amt.value), k = parseFloat(kp.value);
      if (!day || !(a >= 0)) return toast('Enter the date and total cash');
      if (!(k >= 0)) return toast('Enter how much he keeps');
      if (k > a) return toast('His share can\'t be more than the total');
      const fields = { day, amount: Math.round(a * 100) / 100, kept: Math.round(k * 100) / 100, cans: parseInt(cans.value, 10) || null, since: m.querySelector('#ciSince').value || null };
      closeModal(); await saveCashin(c ? Object.assign(c, fields) : fields); toast(`${money(fields.amount)} logged · He keeps ${money(fields.kept)}`);
    };
  });
}

function outingsCard() {
  const outs = outings();
  if (!outs.length) return '';
  const weekStart = new Date(); weekStart.setHours(0, 0, 0, 0); weekStart.setDate(weekStart.getDate() - weekStart.getDay());
  const wk = outs.filter(o => new Date(o.start) >= weekStart);
  const wkMs = wk.reduce((t, o) => t + o.stats.ms, 0), wkBags = wk.reduce((t, o) => t + o.stats.bags, 0), wkStops = wk.reduce((t, o) => t + o.stats.stops, 0);
  const wkM = wk.reduce((t, o) => t + outingMeters(o), 0);
  const real = outs.filter(o => o.stats.stops >= 10);
  const best = (f) => real.length ? real.reduce((a, b) => f(b) > f(a) ? b : a) : null;
  const mostBags = best(o => o.stats.bags), mostStops = best(o => o.stats.stops), fastest = best(o => -o.stats.minPerStop);
  const typ = typicalMinPerStop();
  const day = o => new Date(o.start).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return `<div class="card"><h3>Outings</h3>
    <div class="bignums"><div><b>${fmtDur(wkMs)}</b><span>out this week</span></div><div><b>${wkStops}</b><span>stops this week</span></div><div><b>${fmtBags(wkBags)}</b><span>bags this week</span></div></div>
    <div class="bignums" style="margin-top:0"><div><b>${fmtMi(wkM)}</b><span>walked this week</span></div><div><b>${metersToSteps(wkM).toLocaleString()}</b><span>≈ steps this week</span></div><div><b>${wk.length}</b><span>outings this week</span></div></div>
    <p class="hint">${typ ? `Typical pace: <b>${typ.toFixed(1)} min per stop</b>. ` : ''}${mostBags ? `Best: ${fmtBags(mostBags.stats.bags)} bags (${day(mostBags)}), ${mostStops.stats.stops} stops (${day(mostStops)}), fastest ${fastest.stats.minPerStop.toFixed(1)} min/stop (${day(fastest)}).` : ''}</p>
    <div class="tablewrap"><table><tr><th>Day</th><th class="n">Time</th><th class="n">Stops</th><th class="n">Bags</th><th class="n">Mi</th><th class="n">Min/stop</th></tr>
    ${outs.slice(0, 20).map((o, i) => `<tr data-out="${i}"><td>${day(o)} <span class="hint">${fmtTime(o.start)}</span>${o.kind === 'timed' ? '<span class="tag">timed</span>' : ''}</td><td class="n">${fmtDur(o.stats.ms)}</td><td class="n">${o.stats.stops}</td><td class="n">${fmtBags(o.stats.bags)}</td><td class="n">${metersToMiles(outingMeters(o)).toFixed(1)}</td><td class="n">${o.stats.stops ? o.stats.minPerStop.toFixed(1) : '–'}</td></tr>`).join('')}
    </table></div><p class="hint">Older outings are rebuilt from visit times (a 30-minute gap starts a new one). Tap a row for details.</p></div>`;
}
function downloadCsv(name, rows) {
  const csv = rows.map(r => r.map(c => { const s = String(c == null ? '' : c); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(',')).join('\n');
  download(name, csv, 'text/csv');
}
function download(name, text, type) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ---------------- More view ----------------
async function renderMore() {
  const el = $('#view-more');
  const c = sync.cfg(), stt = sync.syncStatus(), pending = await sync.pendingCount();
  const hidden = [...S.houses.values()].filter(h => h.hidden && !h.deleted);
  el.innerHTML = `<h2 class="title">More</h2>
    <div class="card"><h3>☁️ Cloud backup</h3>
      <p>${esc(stt.msg || '')}${stt.last ? ` · last backup ${esc(stt.last.toLocaleString())}` : ''}<br><span class="hint">${pending} change${pending === 1 ? '' : 's'} waiting to upload.</span></p>
      ${c.session ? `<p class="hint">Signed in as ${esc(c.session.email || '')}</p><div class="row" style="gap:8px"><button class="btn" id="syncNow">Back up now</button><button class="btn ghost" id="signOut">Sign out</button></div>`
      : `<div class="field"><label>Email</label><input type="email" id="sbEmail" autocapitalize="off" autocomplete="username"></div>
         <div class="field"><label>Password</label><input type="password" id="sbPass" autocomplete="current-password"></div>
         <div class="row" style="gap:8px"><button class="btn" id="signIn">Sign in & back up</button><button class="linkbtn" id="forgot">Forgot password?</button></div>
         <p class="hint">Sign in once on each device. The password isn't saved in the app.</p>
         <details><summary class="hint">Advanced</summary>
         <div class="field"><label>Supabase project URL</label><input type="url" id="sbUrl" value="${esc(c.url || '')}"></div>
         <div class="field"><label>Supabase publishable key</label><input type="text" id="sbKey" value="${esc(c.key || '')}" autocapitalize="off" autocorrect="off"></div></details>`}
    </div>
    <div class="card"><h3>💾 Backup file</h3><p class="hint">Save everything to a file, or restore from one.</p>
      <div class="row" style="gap:8px;flex-wrap:wrap"><button class="btn ghost small" id="exp">Download backup</button><label class="btn ghost small">Restore / import file<input type="file" id="imp" accept=".json,application/json" hidden></label></div></div>
    <div class="card"><h3>🙈 Hidden houses (${hidden.length})</h3>${hidden.map(h => `<div class="item"><div class="main">${esc(addr(h))}</div><button class="linkbtn" data-unhide="${h.id}">Show again</button></div>`).join('') || '<div class="hint">None.</div>'}</div>
    <div class="card"><h3>ℹ️ About</h3><p class="hint">Can Buddy ${APP_VERSION} · ${S.houses.size} houses${sync.pendingErrors() ? ` · ${sync.pendingErrors()} error report(s) waiting to upload` : ''} · map data © OpenStreetMap contributors.<br>Everything is saved on this device first and works with no internet.</p>
      <button class="btn ghost small" id="legend2">What the symbols mean</button> <button class="btn ghost small" id="reload">Check for update</button></div>`;
  const on = (id, fn) => { const b = $('#' + id); if (b) b.onclick = fn; };
  on('syncNow', () => sync.syncNow().then(renderMore));
  on('signOut', () => { sync.signOut(); renderMore(); });
  on('signIn', async () => {
    const url = $('#sbUrl').value.trim(), key = $('#sbKey').value.trim();
    if (!url || !key) return toast('Enter the project URL and key');
    sync.setConnection(url, key);
    try { await sync.signIn($('#sbEmail').value.trim(), $('#sbPass').value); toast('Signed in'); await sync.syncNow(); } catch (e) { toast(e.message); }
    renderMore();
  });
  on('forgot', async () => {
    const email = $('#sbEmail').value.trim(); if (!email) return toast('Type your email first');
    try { await sync.sendReset(email); toast('Check your email for a reset link'); } catch (e) { toast(e.message); }
  });
  on('exp', exportBackup);
  $('#imp').onchange = e => importBackup(e.target.files[0]);
  on('legend2', showLegend);
  on('reload', () => location.reload());
  for (const b of el.querySelectorAll('[data-unhide]')) b.onclick = () => setHouse(b.dataset.unhide, { hidden: false });
}

async function exportBackup() {
  const out = { app: 'canbuddy', v: 1, exported_at: nowIso() };
  for (const t of TABLES) out[t] = (await db.all(t)).map(r => { const x = { ...r }; delete x._dirty; return x; });
  download(`canbuddy-backup-${ymd()}.json`, JSON.stringify(out), 'application/json');
}
async function importBackup(file) {
  if (!file) return;
  let data; try { data = JSON.parse(await file.text()); } catch { return toast('That file isn\'t a backup'); }
  if (data.app !== 'canbuddy') return toast('Not a Can Buddy 2 backup. (Lovable import comes next.)');
  const n = TABLES.reduce((s, t) => s + (data[t] || []).length, 0);
  if (!await confirmBox('Restore backup?', `${n} records will be merged in. Newer edits win.`, 'Restore')) return;
  for (const t of TABLES) {
    const local = new Map((await db.all(t)).map(r => [r.id, r]));
    const rows = (data[t] || []).filter(r => !local.has(r.id) || local.get(r.id).updated_at < r.updated_at).map(r => ({ ...r, _dirty: 1 }));
    await db.putMany(t, rows);
  }
  location.reload();
}

async function handleAuthLink() {
  let r;
  try { r = await sync.sessionFromLink(); } catch (e) { return toast(e.message); }
  if (!r) return;
  modal(`<h3>${r.type === 'recovery' ? 'Choose a new password' : 'Welcome to Can Buddy!'}</h3>
    <p class="hint">${r.email ? `Signed in as ${esc(r.email)}. ` : ''}Choose a password you'll use to sign in on your devices.</p>
    <div class="field"><label>Password (8+ characters)</label><input type="password" id="np1" autocomplete="new-password"></div>
    <div class="field"><label>Type it again</label><input type="password" id="np2" autocomplete="new-password"></div>
    <button class="btn block" id="npSave">Save password</button><p class="hint" id="npMsg"></p>`, c => {
    $('#npSave').onclick = async () => {
      const a = $('#np1').value, b = $('#np2').value;
      if (a.length < 8) return ($('#npMsg').textContent = 'Use at least 8 characters.');
      if (a !== b) return ($('#npMsg').textContent = "Those don't match.");
      try { await sync.setPassword(a); closeModal(); toast('Password saved. Backing up…'); sync.syncNow(); }
      catch (e) { $('#npMsg').textContent = e.message; }
    };
  });
}

// ---------------- sync button ----------------
async function updateSyncBtn() {
  const b = $('#syncBtn'), s = sync.syncStatus();
  const pending = await sync.pendingCount();
  let cls = s.state, txt;
  if (s.state === 'syncing') txt = 'Syncing';
  else if (s.state === 'off') { cls = pending ? 'pending' : ''; txt = 'On phone'; }
  else if (s.state === 'error') txt = 'Sync error';
  else if (pending) { cls = 'pending'; txt = `${pending} to sync`; }
  else if (s.state === 'ok') txt = 'Backed up';
  else txt = 'Saved';
  b.className = 'sync ' + cls; $('.txt', b).textContent = txt;
}

// ---------------- service worker ----------------
function registerSW() {
  navigator.serviceWorker.register('sw.js').then(reg => {
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w.addEventListener('statechange', () => {
        if (w.state === 'installed' && navigator.serviceWorker.controller) toast('New version ready', 'Reload', () => { w.postMessage('skip'); });
      });
    });
  }).catch(() => {});
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloading) { reloading = true; location.reload(); } });
}

boot().catch(e => { sync.reportError('startup: ' + (e.message || e), e.stack, 'boot'); document.body.innerHTML = `<pre style="padding:20px;white-space:pre-wrap">Can Buddy couldn't start:\n${esc(e.stack || e)}</pre>`; });
