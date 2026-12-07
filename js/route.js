// Walking distance between houses along the real street network (no GPS needed).
import { S, ymd, daysBetween } from './model.js';

const DRIVEWAY = 15;      // meters from the street to a front door, each way
const STRIDE = 0.62;      // meters per step
const GR = {}, SNAP = { real: new Map(), disp: new Map() }; // graphs + snaps per mode: 'real' (distance) / 'disp' (drawing)
let G = null;                 // graph for the mode in use
const legCache = new Map();
function useMode(mode) { if (!GR[mode]) build(mode); G = GR[mode]; }

function build(mode) {
  const idx = new Map(), xs = [], ys = [], adj = [], dxs = [], dys = [];
  const node = (x, y, dx, dy) => {
    const k = x + ',' + y;
    let i = idx.get(k);
    if (i === undefined) { i = xs.length; idx.set(k, i); xs.push(x); ys.push(y); dxs.push(dx); dys.push(dy); adj.push([]); }
    return i;
  };
  const segs = [], grid = new Map();
  S.area.streets.forEach((st, stIdx) => {
    const p = mode === 'disp' ? st.p : (st.r || st.p);   // real geometry for distance; drawn geometry for the line
    for (let k = 0; k + 3 < p.length; k += 2) {
      const dp = st.p;    // same vertices on the drawn map
      const a = node(p[k], p[k + 1], dp[k], dp[k + 1]), b = node(p[k + 2], p[k + 3], dp[k + 2], dp[k + 3]);
      const w = Math.hypot(xs[b] - xs[a], ys[b] - ys[a]);
      if (!w) continue;
      adj[a].push(b, w); adj[b].push(a, w);
      const si = segs.length; segs.push([a, b, w, st.n, stIdx]);
      const gx1 = Math.floor(Math.min(xs[a], xs[b]) / 100), gx2 = Math.floor(Math.max(xs[a], xs[b]) / 100);
      const gy1 = Math.floor(Math.min(ys[a], ys[b]) / 100), gy2 = Math.floor(Math.max(ys[a], ys[b]) / 100);
      for (let gx = gx1; gx <= gx2; gx++) for (let gy = gy1; gy <= gy2; gy++) {
        const key = gx + ',' + gy; if (!grid.has(key)) grid.set(key, []); grid.get(key).push(si);
      }
    }
  });
  GR[mode] = { xs, ys, adj, segs, grid, dxs, dys };
}

// nearest point on the street network to a house: {a, b, da, db} (distances along the segment to each end)
function snap(h, mode = 'real') {
  useMode(mode);
  let s = SNAP[mode].get(h.id);
  if (s) return s;
  const hx = mode === 'disp' ? h.x : (h.rx ?? h.x), hy = mode === 'disp' ? h.y : (h.ry ?? h.y);
  const gx = Math.floor(hx / 100), gy = Math.floor(hy / 100);
  // prefer the house's own street (its front door faces it); otherwise the nearest street of any kind
  let best = null, bd = Infinity;
  // 1) the exact street the house is drawn beside (same in both modes, so order and line agree),
  // 2) its own named street, 3) the nearest street of any kind
  const passes = [...(h.si != null ? [{ idx: h.si }] : []), ...(mode === 'disp' ? [] : [{ name: h.street }]), {}];
  for (const pass of passes) {
  for (let r = 0; r <= 2 && !best; r++) {
    for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) {
      for (const si of G.grid.get((gx + i) + ',' + (gy + j)) || []) {
        const [a, b, w, name, stIdx] = G.segs[si];
        if (pass.idx != null && stIdx !== pass.idx) continue;
        if (pass.name != null && name !== pass.name) continue;
        const x1 = G.xs[a], y1 = G.ys[a], dx = G.xs[b] - x1, dy = G.ys[b] - y1;
        const t = Math.max(0, Math.min(1, ((hx - x1) * dx + (hy - y1) * dy) / (w * w)));
        const d = Math.hypot(hx - x1 - t * dx, hy - y1 - t * dy);
        if (d < bd && (pass.idx == null && pass.name == null || d < 150)) { bd = d; best = { a, b, si, da: t * w, db: (1 - t) * w }; }
      }
    }
  }
  if (best) break;
  }
  s = best || { none: true };
  SNAP[mode].set(h.id, s);
  return s;
}

// point on segment `si` at distance `da` from its first end (real meters)
function along(S_, da, onMap) {
  const [a, b, w] = G.segs[S_.si];
  const t = w ? da / w : 0;
  const X = onMap ? G.dxs : G.xs, Y = onMap ? G.dys : G.ys;
  return [X[a] + t * (X[b] - X[a]), Y[a] + t * (Y[b] - Y[a])];
}

// Shortest walk along streets from house A to house B. With wantPath, also returns the points walked (real meters).
function search(hA, hB, wantPath, mode = 'real') {
  const A = snap(hA, mode), B = snap(hB, mode);
  useMode(mode);
  const disp = mode === 'disp';
  const ax = disp ? hA.x : (hA.rx ?? hA.x), ay = disp ? hA.y : (hA.ry ?? hA.y), bx = disp ? hB.x : (hB.rx ?? hB.x), by = disp ? hB.y : (hB.ry ?? hB.y);
  const straight = Math.hypot(ax - bx, ay - by);
  const onMap = wantPath === 'map';
  const direct = onMap ? [[hA.x, hA.y], [hB.x, hB.y]] : [[ax, ay], [bx, by]];
  if (A.none || B.none) return { m: straight * 1.3, pts: direct };
  if (A.si === B.si) return { m: Math.abs(A.da - B.da), pts: wantPath ? [along(A, A.da, onMap), along(B, B.da, onMap)] : null };
  const n = G.xs.length, dist = new Float64Array(n).fill(Infinity), done = new Uint8Array(n);
  const prev = wantPath ? new Int32Array(n).fill(-1) : null;
  const heap = [];
  const push = (i, d, from) => { if (d < dist[i]) { dist[i] = d; if (prev) prev[i] = from; heap.push([d, i]); let c = heap.length - 1; while (c > 0) { const p = (c - 1) >> 1; if (heap[p][0] <= heap[c][0]) break; [heap[p], heap[c]] = [heap[c], heap[p]]; c = p; } } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let c = 0; for (;;) { const l = 2 * c + 1, r = l + 1; let m = c; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === c) break; [heap[m], heap[c]] = [heap[c], heap[m]]; c = m; } } return top; };
  push(A.a, A.da, -1); push(A.b, A.db, -1);
  let best = Infinity, end = -1;
  while (heap.length) {
    const [d, i] = pop();
    if (done[i]) continue; done[i] = 1;
    if (d >= best) break;
    if (i === B.a && d + B.da < best) { best = d + B.da; end = i; }
    if (i === B.b && d + B.db < best) { best = d + B.db; end = i; }
    if (d > straight * 4 + 500) break;          // don't search the whole town
    const e = G.adj[i];
    for (let k = 0; k < e.length; k += 2) push(e[k], d + e[k + 1], i);
  }
  if (best === Infinity) return { m: straight * 1.3, pts: direct };
  let pts = null;
  if (wantPath) {
    const chain = [];
    for (let i = end; i !== -1; i = prev[i]) chain.push(onMap ? [G.dxs[i], G.dys[i]] : [G.xs[i], G.ys[i]]);
    pts = [along(A, A.da, onMap), ...chain.reverse(), along(B, B.da, onMap)];
  }
  return { m: best, pts };
}
const streetMeters = (hA, hB) => search(hA, hB, false).m;

export function walkMeters(hA, hB) {
  if (!hA || !hB || hA === hB) return 0;
  const key = hA.id < hB.id ? hA.id + '|' + hB.id : hB.id + '|' + hA.id;
  let m = legCache.get(key);
  if (m === undefined) { m = streetMeters(hA, hB) + 2 * DRIVEWAY; legCache.set(key, m); }
  return m;
}

// Distance for a list of visits in time order (plus the walk from/to home when a home house is set).
export function routeMeters(visits, homeId) {
  let m = 0, prev = homeId ? S.houses.get(homeId) : null;
  for (const v of visits) {
    const h = S.houses.get(v.house_id);
    if (!h) continue;
    if (prev && prev !== h) m += walkMeters(prev, h);
    prev = h;
  }
  if (homeId && prev) m += walkMeters(prev, S.houses.get(homeId));
  return m;
}

export const metersToMiles = m => m / 1609.34;
export const metersToSteps = m => Math.round(m / STRIDE);

// Walking distances from one house to many others in a single pass (much faster than one at a time).
export function distancesFrom(src, targets) {
  const A = snap(src, 'real'); useMode('real');
  const out = new Array(targets.length);
  const key = t => src.id < t.id ? src.id + '|' + t.id : t.id + '|' + src.id;
  const need = [];
  targets.forEach((t, i) => {
    if (t === src) { out[i] = 0; return; }
    const c = legCache.get(key(t)); if (c !== undefined) { out[i] = c; return; }
    need.push(i);
  });
  if (!need.length) return out;
  if (A.none) { for (const i of need) out[i] = walkMeters(src, targets[i]); return out; }
  const n = G.xs.length, dist = new Float64Array(n).fill(Infinity), done = new Uint8Array(n);
  const heap = [];
  const push = (i, d) => { if (d < dist[i]) { dist[i] = d; heap.push([d, i]); let c = heap.length - 1; while (c > 0) { const p = (c - 1) >> 1; if (heap[p][0] <= heap[c][0]) break; [heap[p], heap[c]] = [heap[c], heap[p]]; c = p; } } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let c = 0; for (;;) { const l = 2 * c + 1, r = l + 1; let m = c; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === c) break; [heap[m], heap[c]] = [heap[c], heap[m]]; c = m; } } return top; };
  const ends = new Set(); const snaps = need.map(i => snap(targets[i], 'real'));
  useMode('real');
  for (const B of snaps) if (!B.none) { ends.add(B.a); ends.add(B.b); }
  push(A.a, A.da); push(A.b, A.db);
  let left = ends.size;
  while (heap.length && left > 0) {
    const [d, i] = pop();
    if (done[i]) continue; done[i] = 1;
    if (ends.has(i)) left--;
    const e = G.adj[i];
    for (let k = 0; k < e.length; k += 2) push(e[k], d + e[k + 1]);
  }
  need.forEach((i, j) => {
    const B = snaps[j], t = targets[i];
    let m;
    if (B.none) m = walkMeters(src, t);
    else {
      m = B.si === A.si ? Math.abs(A.da - B.da) : Math.min(dist[B.a] + B.da, dist[B.b] + B.db);
      if (!isFinite(m)) m = Math.hypot((src.rx ?? src.x) - (t.rx ?? t.x), (src.ry ?? src.y) - (t.ry ?? t.y)) * 1.3;
      m += 2 * DRIVEWAY;
      legCache.set(key(t), m);
    }
    out[i] = m;
  });
  return out;
}

// The walking path between two houses, as real-meter points (from front door to front door).
// mode 'disp' gives the path along the drawn (stretched) map, for drawing the route line.
// ---- drawn-street helpers: a house is drawn beside its street, sometimes slid along it by the tidy layout ----
const polyCache = new Map();
function poly(si) {
  let P = polyCache.get(si);
  if (!P) {
    const p = S.area.streets[si].p, pts = [], cum = [0];
    for (let i = 0; i < p.length; i += 2) pts.push([p[i], p[i + 1]]);
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    P = { pts, cum }; polyCache.set(si, P);
  }
  return P;
}
function projPoly(P, x, y) {           // nearest point on the polyline: {s (distance along), d (distance away)}
  let best = { s: 0, d: Infinity };
  for (let i = 0; i < P.pts.length - 1; i++) {
    const [x1, y1] = P.pts[i], [x2, y2] = P.pts[i + 1], dx = x2 - x1, dy = y2 - y1, l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / l2)) : 0;
    const d = Math.hypot(x - x1 - t * dx, y - y1 - t * dy);
    if (d < best.d) best = { s: P.cum[i] + t * Math.sqrt(l2), d };
  }
  return best;
}
function atPoly(P, s) {
  for (let i = 0; i < P.pts.length - 1; i++) if (P.cum[i + 1] >= s || i === P.pts.length - 2) {
    const l = P.cum[i + 1] - P.cum[i] || 1, t = Math.max(0, Math.min(1, (s - P.cum[i]) / l));
    return [P.pts[i][0] + t * (P.pts[i + 1][0] - P.pts[i][0]), P.pts[i][1] + t * (P.pts[i + 1][1] - P.pts[i][1])];
  }
  return P.pts[0];
}
function subPoly(P, s1, s2) {          // points along the street from s1 to s2 (either direction)
  const out = [atPoly(P, s1)], fwd = s2 >= s1;
  const idx = P.cum.map((c, i) => i).filter(i => fwd ? P.cum[i] > s1 && P.cum[i] < s2 : P.cum[i] < s1 && P.cum[i] > s2);
  if (!fwd) idx.reverse();
  for (const i of idx) out.push(P.pts[i]);
  out.push(atPoly(P, s2));
  return out;
}
// Replace the start of a drawn path with: the point beside the house on its drawn street, then along that street.
function fromHouse(h, pts) {
  if (h.si == null || !pts.length) return pts;
  const P = poly(h.si), a = projPoly(P, h.x, h.y);
  let k = 0;
  while (k + 1 < pts.length && projPoly(P, pts[k + 1][0], pts[k + 1][1]).d < 1) k++;
  const sk = projPoly(P, pts[k][0], pts[k][1]);
  if (sk.d > 1) return pts;                                  // path doesn't start on this street: leave it
  return [...subPoly(P, a.s, sk.s), ...pts.slice(k + 1)];
}

// mode 'disp': the same real walk, drawn on the stretched map (street corner by street corner).
export function walkPath(hA, hB, mode = 'real') {
  const disp = mode === 'disp';
  const r = search(hA, hB, disp ? 'map' : true, 'real');
  const xy = h => disp ? [h.x, h.y] : [h.rx ?? h.x, h.ry ?? h.y];
  let pts = r.pts || [];
  if (disp) { pts = fromHouse(hA, pts); pts = fromHouse(hB, pts.slice().reverse()).reverse(); }
  return [xy(hA), ...pts, xy(hB)];
}

// Make a stop order shorter: Or-opt (move runs of 1-3 stops elsewhere, either direction) and 2-opt
// (reverse a stretch), repeated until nothing helps. `order` (indexes into D) is changed in place.
export function improveOrder(order, s0, f0, D) {
  // q holds the whole walk; -1 marks an open end (walking to/from it costs nothing)
  const q = [s0 >= 0 ? s0 : -1, ...order, f0 >= 0 ? f0 : -1];
  const d = (a, b) => (a < 0 || b < 0) ? 0 : D[a][b];
  const N = q.length;
  let improved = true, rounds = 0;
  while (improved && rounds++ < 60) {
    improved = false;
    // 2-opt: reverse q[i..k]
    for (let i = 1; i < N - 2; i++) for (let k = i + 1; k < N - 1; k++) {
      const delta = d(q[i - 1], q[k]) + d(q[i], q[k + 1]) - d(q[i - 1], q[i]) - d(q[k], q[k + 1]);
      if (delta < -0.5) { for (let a = i, b = k; a < b; a++, b--) [q[a], q[b]] = [q[b], q[a]]; improved = true; }
    }
    // Or-opt: move a run of 1-3 stops to another gap, either way round
    for (let len = 1; len <= 3; len++) for (let i = 1; i + len <= N - 1; i++) {
      const a = q[i], b = q[i + len - 1], prev = q[i - 1], next = q[i + len];
      const gain = d(prev, a) + d(b, next) - d(prev, next);
      let best = -0.5, bj = -1, rev = false;
      for (let j = 0; j < N - 1; j++) {
        if (j >= i - 1 && j <= i + len - 1) continue;          // a gap inside or touching the run
        const x = q[j], y = q[j + 1];
        const fwd = d(x, a) + d(b, y) - d(x, y) - gain, bwd = d(x, b) + d(a, y) - d(x, y) - gain;
        if (fwd < best) { best = fwd; bj = j; rev = false; }
        if (bwd < best) { best = bwd; bj = j; rev = true; }
      }
      if (bj >= 0) {
        const seg = q.splice(i, len); if (rev) seg.reverse();
        const at = bj < i ? bj + 1 : bj + 1 - len;
        q.splice(at, 0, ...seg); improved = true;
      }
    }
  }
  order.splice(0, order.length, ...q.slice(1, -1));
  let t = 0; for (let i = 1; i < N; i++) t += d(q[i - 1], q[i]);
  return t;
}

// Put stops in a short walking order. `start` (and `finish`, e.g. home) are fixed ends; either may be null.
// Nearest-neighbour to begin with, then 2-opt (reverse any stretch that makes the walk shorter).
export function planRoute(stops, start, finish) {
  const nodes = [...(start ? [start] : []), ...stops, ...(finish ? [finish] : [])];
  const n = nodes.length, D = [];
  for (let i = 0; i < n; i++) D.push(Float64Array.from(distancesFrom(nodes[i], nodes)));
  const s0 = start ? 0 : -1, f0 = finish ? n - 1 : -1;
  const free = []; for (let i = 0; i < n; i++) if (i !== s0 && i !== f0) free.push(i);
  // nearest neighbour
  const order = [];
  let cur = s0;
  if (cur < 0) { cur = free.shift(); order.push(cur); }
  const left = new Set(free);
  while (left.size) {
    let best = -1, bd = Infinity;
    for (const j of left) if (D[cur][j] < bd) { bd = D[cur][j]; best = j; }
    order.push(best); left.delete(best); cur = best;
  }
  const full = () => [...(s0 >= 0 ? [s0] : []), ...order, ...(f0 >= 0 ? [f0] : [])];
  const length = seq => { let t = 0; for (let i = 1; i < seq.length; i++) t += D[seq[i - 1]][seq[i]]; return t; };
  let bestLen = improveOrder(order, s0, f0, D);
  // a few extra tries from shuffled starting orders; keep the shortest (repeatable: fixed seed)
  if (order.length > 10) {
    let seed = 12345; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let t = 0; t < 4; t++) {
      const trial = order.slice();
      for (let i = trial.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [trial[i], trial[j]] = [trial[j], trial[i]]; }
      const len = improveOrder(trial, s0, f0, D);
      if (len + 0.5 < bestLen) { bestLen = len; order.splice(0, order.length, ...trial); }
    }
  }
  const seq = full();
  const legs = []; for (let i = 1; i < seq.length; i++) legs.push(D[seq[i - 1]][seq[i]]);
  return { stops: order.map(i => nodes[i]), seq: seq.map(i => nodes[i]), legs, meters: length(seq) };
}

// ---------- suggested route for a time budget ----------
// How much a stop is worth today, and roughly how long it takes. null = don't suggest it.
export function scoreHouse(h, st, today) {
  if (h.is_home || h.hidden || st.key === 'dnr' || st.key === 'no_thanks' || st.key === 'giver_no_thanks') return null;
  const texted = !!(h.last_text_at && (!st.last || h.last_text_at > st.last.at));
  const avg = st.gives ? st.bags / st.gives : 0;
  const since = st.last ? daysBetween(ymd(new Date(st.last.at)), today) : null;
  if (texted) return { score: 300 + avg * 10, kind: 'texted', stopMin: 4 };
  if (since === 0) return null;                                       // already knocked today
  if (st.due != null && st.due >= 0)
    return st.giver ? { score: 150 + Math.min(st.due, 30) * 3 + avg * 15, kind: 'due', stopMin: 4 }
                    : { score: 90 + Math.min(st.due, 30) * 2, kind: 'due', stopMin: 3 };
  if (st.due != null && st.due >= -2) return { score: 60 + avg * 12, kind: 'soon', stopMin: 4 };
  if (st.due != null) return null;                                    // scheduled for later: leave it
  if (st.giver) return since >= 10 ? { score: 40 + avg * 12 + Math.min(since, 60) * 0.5, kind: 'check', stopMin: 3.5 } : null;
  if (st.key === 'unvisited') return { score: 12, kind: 'new', stopMin: 2.5 };
  if (st.knocks >= 4 && st.answers === 0) return null;                // never answers
  return since >= 14 ? { score: 8 + (st.answers ? 4 : 0), kind: 'retry', stopMin: 2.5 } : null;
}

// Pick and order stops worth the most for the time available. cands: [{h, score, kind, stopMin}].
// speed in m/s. Selection uses quick block distances; the final order and times use real street distances.
export function suggestRoute(cands, start, finish, budgetMin, speed) {
  const B = budgetMin * 60;
  const P = h => [h.rx ?? h.x, h.ry ?? h.y];
  const approx = (a, b) => { const [ax, ay] = P(a), [bx, by] = P(b); return Math.abs(ax - bx) + Math.abs(ay - by) + 2 * DRIVEWAY; };
  const route = [];                                  // chosen candidates, in insertion order along the path
  const endsOf = () => [start, ...route.map(c => c.h), finish];
  let walkM = 0, stopS = 0;
  const used = new Set();
  const insertCost = c => {
    const seq = endsOf(); let best = Infinity, at = 0;
    for (let i = 0; i < seq.length - 1; i++) {
      const a = seq[i], b = seq[i + 1];
      const d = (a ? approx(a, c.h) : 0) + (b ? approx(c.h, b) : 0) - (a && b ? approx(a, b) : 0);
      if (d < best) { best = d; at = i; }
    }
    return { dm: best, at };
  };
  for (const phase of [['texted', 'due'], null]) {
    for (;;) {
      let pick = null, pickRatio = -1, pickIns = null;
      for (const c of cands) {
        if (used.has(c) || (phase && !phase.includes(c.kind))) continue;
        const ins = insertCost(c);
        const cost = ins.dm / speed + c.stopMin * 60;
        if (walkM / speed + stopS + cost > B * 1.05) continue;
        const ratio = c.score / cost;
        if (ratio > pickRatio) { pickRatio = ratio; pick = c; pickIns = ins; }
      }
      if (!pick) break;
      route.splice(pickIns.at, 0, pick); used.add(pick);
      walkM += pickIns.dm; stopS += pick.stopMin * 60;
    }
  }
  if (!route.length) return null;
  // real order and distances; drop the least valuable stops until it fits the time
  let chosen = route.slice(), plan, secs;
  for (;;) {
    plan = planRoute(chosen.map(c => c.h), start, finish);
    secs = plan.meters / speed + chosen.reduce((t, c) => t + c.stopMin * 60, 0);
    if (secs <= B || chosen.length <= 1) break;
    chosen.sort((a, b) => a.score - b.score); chosen = chosen.slice(1);
  }
  // leftover time: try the most promising unused stops with real distances
  const usedH = new Set(chosen.map(c => c.h));
  const spare = cands.filter(c => !usedH.has(c.h)).map(c => ({ c, est: c.score / (insertCost(c).dm / speed + c.stopMin * 60) }))
    .sort((a, b) => b.est - a.est).slice(0, 40).map(x => x.c);
  let seq = plan.seq.slice(), added = 0;
  for (const c of spare) {
    if (B - secs < c.stopMin * 60) continue;
    const d = distancesFrom(c.h, seq);
    let best = Infinity, at = -1;
    for (let i = 0; i < seq.length - 1; i++) {
      const dd = d[i] + d[i + 1] - walkMeters(seq[i], seq[i + 1]);
      if (dd < best) { best = dd; at = i; }
    }
    if (!start && !finish) { if (d[0] < best) { best = d[0]; at = -1; } if (d[seq.length - 1] < best) { best = d[seq.length - 1]; at = seq.length - 1; } }
    const cost = best / speed + c.stopMin * 60;
    if (secs + cost <= B) { seq.splice(at + 1, 0, c.h); chosen.push(c); secs += cost; added++; }
  }
  if (added) {
    plan = planRoute(chosen.map(c => c.h), start, finish);
    secs = plan.meters / speed + chosen.reduce((t, c) => t + c.stopMin * 60, 0);
  }
  const byH = new Map(chosen.map(c => [c.h, c]));
  return { ...plan, seconds: secs, picked: plan.stops.map(h => byH.get(h)) };
}

// ---------- real pace, learned from past outings ----------
// Fits  minutes = a * km + b * knocks + c * pickups  over recent outings (time runs first stop -> last stop).
export function fitPace(rows) {
  if (rows.length < 8) return null;
  const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], v = [0, 0, 0];
  for (const r of rows) { const x = [r.km, r.knocks, r.picks]; for (let i = 0; i < 3; i++) { v[i] += x[i] * r.min; for (let j = 0; j < 3; j++) A[i][j] += x[i] * x[j]; } }
  const det = m => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const d = det(A); if (Math.abs(d) < 1e-9) return null;
  const [a, b, c] = [0, 1, 2].map(k => det(A.map((row, i) => row.map((val, j) => j === k ? v[i] : val))) / d);
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
  // sensible limits, in case a few odd outings pull the numbers around
  return { speed: clamp(1000 / (a * 60), 0.9, 2.0), knockMin: clamp(b, 0.7, 4), pickupMin: clamp(c, 2, 9), n: rows.length };
}
