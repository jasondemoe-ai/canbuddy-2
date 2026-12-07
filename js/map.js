// Our own map: streets + house symbols drawn on a canvas. No map service, no tiles, works offline.
// House numbers are drawn by us, so they never disappear when the map moves or zooms.
import { S, STATUSES, NOTE_LEVELS, statusOf, ymd, shortStreet } from './model.js';

const STREET_W = { 1: 15, 2: 12, 3: 9, 4: 5, 5: 1.5 };
const RING = '#e6007e';           // due / overdue ring
const NUMBER_SCALE = 2.8;         // px per meter where house numbers appear

export class MapView {
  constructor(canvas, opts) {
    this.c = canvas; this.ctx = canvas.getContext('2d'); this.opts = opts;
    this.cx = 600; this.cy = 400; this.s = 0.85;     // start in the middle of the area
    this.houses = []; this.mode = 'normal'; this.selected = null; this.loc = null;
    this.showAreas = true; this.rect = null; this.dirty = true;
    this.route = null;      // {pts: [[x,y]...] display coords, order: Map(houseId -> stop number), done: Set(houseId)}
    this.dim = null;        // optional (house, status) => true to fade houses that don't match the filter
    this.pointers = new Map();
    this.resize();
    window.addEventListener('resize', () => this.resize());
    this.bind();
    const loop = () => { if (this.dirty) { this.dirty = false; this.draw(); } requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  }

  resize() {
    const r = this.c.getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = r.width; this.h = r.height;
    this.c.width = Math.round(r.width * this.dpr); this.c.height = Math.round(r.height * this.dpr);
    this.dirty = true;
  }
  redraw() { this.dirty = true; }
  setHouses(list) { this.houses = list; this._ver = (this._ver || 0) + 1; this.dirty = true; }
  setMode(m) { this.mode = m; this.rect = null; this.dirty = true; }

  toScreen(x, y) { return [(x - this.cx) * this.s + this.w / 2, -(y - this.cy) * this.s + this.h / 2]; }
  toWorld(sx, sy) { return [(sx - this.w / 2) / this.s + this.cx, -(sy - this.h / 2) / this.s + this.cy]; }

  center(x, y, s) { this.cx = x; this.cy = y; if (s) this.s = s; this.clamp(); this.dirty = true; }
  fit(x1, y1, x2, y2, pad = 30) {
    const w = Math.abs(x2 - x1) || 50, h = Math.abs(y2 - y1) || 50;
    this.center((x1 + x2) / 2, (y1 + y2) / 2, Math.min((this.w - pad * 2) / w, (this.h - pad * 2) / h));
  }
  clamp() { this.s = Math.max(0.12, Math.min(this.s, 6)); }
  zoomAt(sx, sy, f) {
    const [wx, wy] = this.toWorld(sx, sy);
    this.s *= f; this.clamp();
    const [nx, ny] = this.toWorld(sx, sy);
    this.cx += wx - nx; this.cy += wy - ny; this.dirty = true;
  }

  // ---------- input ----------
  bind() {
    const c = this.c;
    document.addEventListener('gesturestart', e => e.preventDefault());
    c.addEventListener('pointerdown', e => {
      c.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
      if (this.pointers.size === 1) {
        this.down = { x: e.offsetX, y: e.offsetY, t: Date.now(), moved: false };
        if (this.mode === 'rect') { const [wx, wy] = this.toWorld(e.offsetX, e.offsetY); this.rect = [wx, wy, wx, wy]; }
      } else if (this.down) this.down.moved = true;
      this.pinch = null;
    });
    c.addEventListener('pointermove', e => {
      const p = this.pointers.get(e.pointerId); if (!p) return;
      const nx = e.offsetX, ny = e.offsetY;
      if (this.pointers.size === 1) {
        if (this.down && Math.hypot(nx - this.down.x, ny - this.down.y) > 8) this.down.moved = true;
        if (this.mode === 'rect' && this.rect) {
          const [wx, wy] = this.toWorld(nx, ny); this.rect[2] = wx; this.rect[3] = wy; this.dirty = true;
        } else if (this.down && this.down.moved) {
          this.cx -= (nx - p.x) / this.s; this.cy += (ny - p.y) / this.s; this.dirty = true;
        }
      } else if (this.pointers.size === 2) {
        this.gesturing = true;
        p.x = nx; p.y = ny;
        const [a, b] = [...this.pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        if (this.pinch) {
          this.zoomAt(mx, my, d / this.pinch.d);
          this.cx -= (mx - this.pinch.mx) / this.s; this.cy += (my - this.pinch.my) / this.s;
        }
        this.pinch = { d, mx, my };
        return;
      }
      p.x = nx; p.y = ny;
    });
    const up = e => {
      if (!this.pointers.has(e.pointerId)) return;
      this.pointers.delete(e.pointerId);
      if (this.pointers.size > 0) { this.pinch = null; return; }
      if (this.gesturing) { this.gesturing = false; this.dirty = true; }
      const d = this.down; this.down = null;
      if (this.mode === 'rect' && this.rect) {
        const r = this.rect; this.rect = null; this.dirty = true;
        const [ax, ay] = this.toScreen(r[0], r[1]), [bx, by] = this.toScreen(r[2], r[3]);
        if (Math.abs(ax - bx) > 20 && Math.abs(ay - by) > 20) this.opts.onRect(r);
        return;
      }
      if (!d || d.moved || e.type === 'pointercancel' || Date.now() - d.t > 600) return;
      this.tap(e.offsetX, e.offsetY);
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', e => {
      e.preventDefault(); this.gesturing = true; this.zoomAt(e.offsetX, e.offsetY, Math.exp(-e.deltaY * 0.002));
      clearTimeout(this._wheelT); this._wheelT = setTimeout(() => { this.gesturing = false; this.dirty = true; }, 200);
    }, { passive: false });
  }

  tap(sx, sy) {
    const [wx, wy] = this.toWorld(sx, sy);
    if (this.mode === 'add') return this.opts.onTapEmpty(wx, wy);
    const h = this.hit(sx, sy);
    const now = Date.now();
    if (h) { this.lastTap = 0; return this.opts.onTapHouse(h); }
    if (this.lastTap && now - this.lastTap < 350) { this.lastTap = 0; this.zoomAt(sx, sy, 2); return; }
    this.lastTap = now;
    this.opts.onTapEmpty(wx, wy);
  }

  hit(sx, sy) {
    for (let i = (this._labelHits || []).length - 1; i >= 0; i--) {   // labels drawn last are on top
      const [h, x1, y1, x2, y2] = this._labelHits[i];
      if (sx >= x1 - 3 && sx <= x2 + 3 && sy >= y1 - 3 && sy <= y2 + 3) return h;
    }
    let best = null, bd = Infinity;
    const r = this.markerSize() + 8;
    const maxD = Math.max(r, 20);
    for (const h of this.houses) {
      const [x, y] = this.toScreen(h.x, h.y);
      const d = Math.hypot(x - sx, y - sy);
      if (d < bd) { bd = d; best = h; }
    }
    return bd <= maxD ? best : null;
  }

  markerSize() { return this.s >= NUMBER_SCALE ? 12 : Math.max(3, Math.min(8, this.s * 3.2)); }

  // ---------- drawing ----------
  draw() {
    const g = this.ctx, dpr = this.dpr;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#eceee8'; g.fillRect(0, 0, this.w, this.h);
    this.drawStreets(g);
    if (this.showAreas) this.drawAreas(g);
    if (this.route) this.drawRoute(g);
    this.drawHouses(g);
    if (this.s >= 0.7) this.drawStreetLabels(g);
    if (this.loc) this.drawLocation(g);
    if (this.rect) {
      const [ax, ay] = this.toScreen(this.rect[0], this.rect[1]), [bx, by] = this.toScreen(this.rect[2], this.rect[3]);
      g.fillStyle = 'rgba(61,123,245,.12)'; g.strokeStyle = '#3d7bf5'; g.lineWidth = 2; g.setLineDash([6, 4]);
      g.fillRect(ax, ay, bx - ax, by - ay); g.strokeRect(ax, ay, bx - ax, by - ay); g.setLineDash([]);
    }
  }

  viewBox(margin = 60) {
    const [x1, y1] = this.toWorld(-margin, this.h + margin), [x2, y2] = this.toWorld(this.w + margin, -margin);
    return [x1, y1, x2, y2];
  }

  drawStreets(g) {
    const [x1, y1, x2, y2] = this.viewBox(40);
    const vis = S.area.streets.filter(st => st.c < 5 || this.s > 0.8).filter(st => {
      if (!st.b) {  // bounding box, computed once
        const p = st.p; let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
        for (let i = 0; i < p.length; i += 2) { a = Math.min(a, p[i]); c = Math.max(c, p[i]); b = Math.min(b, p[i + 1]); d = Math.max(d, p[i + 1]); }
        st.b = [a, b, c, d];
      }
      return !(st.b[2] < x1 || st.b[0] > x2 || st.b[3] < y1 || st.b[1] > y2);
    });
    this._visStreets = vis;
    g.lineCap = 'round'; g.lineJoin = 'round';
    const path = st => {
      g.beginPath();
      const p = st.p;
      for (let i = 0; i < p.length; i += 2) {
        const [sx, sy] = this.toScreen(p[i], p[i + 1]);
        i ? g.lineTo(sx, sy) : g.moveTo(sx, sy);
      }
    };
    for (const pass of [0, 1]) {
      for (const st of vis) {
        if (st.c === 5) continue;
        const w = Math.max(st.c === 4 ? 1 : 2, STREET_W[st.c] * this.s);
        path(st);
        g.strokeStyle = pass ? (st.c <= 2 ? '#fff6dc' : '#ffffff') : (st.c <= 2 ? '#e0c98a' : '#cfd3d9');
        g.lineWidth = pass ? w : w + 2;
        g.stroke();
      }
    }
    g.setLineDash([3, 3]); g.strokeStyle = '#a9b49c'; g.lineWidth = 1;
    for (const st of vis) if (st.c === 5) { path(st); g.stroke(); }
    g.setLineDash([]);
  }

  drawStreetLabels(g) {
    const placed = [], seen = new Map();
    const size = this.s >= 2 ? 13 : 11;
    g.font = `600 ${size}px -apple-system, system-ui, sans-serif`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    const streets = (this._visStreets || []).filter(s => s.n && s.c < 5).sort((a, b) => a.c - b.c);
    for (const st of streets) {
      const label = shortStreet(st.n);
      const tw = g.measureText(label).width + 10;
      const p = st.p;
      // longest on-screen segment of this way
      let best = null, bl = 0;
      for (let i = 0; i + 3 < p.length; i += 2) {
        const [ax, ay] = this.toScreen(p[i], p[i + 1]), [bx, by] = this.toScreen(p[i + 2], p[i + 3]);
        const l = Math.hypot(bx - ax, by - ay);
        const mx = (ax + bx) / 2, my = (ay + by) / 2;
        if (mx < 0 || my < 0 || mx > this.w || my > this.h) continue;
        if (l > bl) { bl = l; best = [ax, ay, bx, by]; }
      }
      if (!best || bl < tw) continue;
      const [ax, ay, bx, by] = best, mx = (ax + bx) / 2, my = (ay + by) / 2;
      const prev = seen.get(st.n) || [];
      if (prev.some(([px, py]) => Math.hypot(px - mx, py - my) < 220)) continue;
      const box = [mx - tw / 2, my - tw / 2, mx + tw / 2, my + tw / 2];
      const ang = Math.atan2(by - ay, bx - ax);
      const half = Math.abs(Math.cos(ang)) * tw / 2 + 8, halfY = Math.abs(Math.sin(ang)) * tw / 2 + 8;
      box[0] = mx - half; box[2] = mx + half; box[1] = my - halfY; box[3] = my + halfY;
      if (placed.some(b => !(box[2] < b[0] || box[0] > b[2] || box[3] < b[1] || box[1] > b[3]))) continue;
      placed.push(box); prev.push([mx, my]); seen.set(st.n, prev);
      let a = ang; if (a > Math.PI / 2) a -= Math.PI; if (a < -Math.PI / 2) a += Math.PI;
      g.save(); g.translate(mx, my); g.rotate(a);
      g.lineWidth = 3.5; g.strokeStyle = 'rgba(255,255,255,.95)'; g.strokeText(label, 0, 0);
      g.fillStyle = '#4a5260'; g.fillText(label, 0, 0);
      g.restore();
    }
  }

  drawAreas(g) {
    g.textAlign = 'left'; g.textBaseline = 'top';
    for (const a of S.areas) {
      if (a.deleted) continue;
      const [ax, ay] = this.toScreen(Math.min(a.x1, a.x2), Math.max(a.y1, a.y2));
      const [bx, by] = this.toScreen(Math.max(a.x1, a.x2), Math.min(a.y1, a.y2));
      const zone = a.kind === 'zone';
      g.strokeStyle = a.color || (zone ? '#6b3df5' : '#0f8f7a');
      g.lineWidth = zone ? 3 : 1.5; g.setLineDash(zone ? [] : [6, 4]);
      g.strokeRect(ax, ay, bx - ax, by - ay); g.setLineDash([]);
      g.font = `700 ${zone ? 13 : 11}px -apple-system, system-ui, sans-serif`;
      const tw = g.measureText(a.name).width;
      g.fillStyle = g.strokeStyle; g.fillRect(ax, ay, tw + 10, zone ? 19 : 16);
      g.fillStyle = '#fff'; g.fillText(a.name, ax + 5, ay + 3);
    }
  }

  drawHouses(g) {
    const [x1, y1, x2, y2] = this.viewBox(30);
    const today = ymd();
    const big = this.s >= NUMBER_SCALE;
    const items = [];
    for (const h of this.houses) {
      if (h.x < x1 || h.x > x2 || h.y < y1 || h.y > y2) continue;
      const st = statusOf(h, today);
      if (h.is_home) { items.push([4, h, st, false]); continue; }
      const faded = this.dim ? this.dim(h, st) : false;
      const order = faded ? -1 : st.key === 'unvisited' ? 0 : st.due != null && st.due >= 0 ? 3 : st.key === 'dnr' ? 2 : 1;
      items.push([order, h, st, faded]);
    }
    items.sort((a, b) => a[0] - b[0]);
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = '700 10.5px -apple-system, system-ui, sans-serif';
    // Houses stay exactly where they are. When numbers would crowd, a label moves to the nearest open spot
    // and a thin line points back to the house (a small dot marks the house itself).
    let place = null;
    if (big) {
      const stale = !this._place || this._place.s !== this.s || this._place.ver !== this._ver || this._place.day !== today;
      if (stale && !this.gesturing) this._place = { s: this.s, ver: this._ver, day: today, map: this.placeAll(g, today) };
      place = this._place ? this._place.map : null;
    }
    this._labelHits = [];
    if (place) {
      for (const [, h, st, faded] of items) {
        const L = place.get(h); if (!L || (!L.dx && !L.dy) || faded) continue;
        const [x, y] = this.toScreen(h.x, h.y), sty = STATUSES[st.key];
        const lx = x + L.dx, ly = y + L.dy;
        const ex = Math.max(lx - L.w, Math.min(lx + L.w, x)), ey = Math.max(ly - L.t, Math.min(ly + L.b, y));
        g.beginPath(); g.moveTo(x, y); g.lineTo(ex, ey); g.lineWidth = 1.2; g.strokeStyle = '#5b6270'; g.stroke();
        g.beginPath(); g.arc(x, y, 3.5, 0, Math.PI * 2); g.fillStyle = sty.fill; g.fill(); g.lineWidth = 1; g.strokeStyle = sty.stroke; g.stroke();
      }
    }
    for (const [, h, st, faded] of items) {
      let [x, y] = this.toScreen(h.x, h.y);
      if (place && place.get(h)) { const L = place.get(h); x += L.dx; y += L.dy; this._labelHits.push([h, x - L.w, y - L.t, x + L.w, y + L.b]); }
      const sty = STATUSES[st.key];
      if (h.is_home) { drawHome(g, x, y, big, h.num, h === this.selected); continue; }
      if (faded) {   // doesn't match the filter: small, faint dot only
        g.globalAlpha = 0.22; g.beginPath(); g.arc(x, y, big ? 5 : 3, 0, Math.PI * 2); g.fillStyle = sty.fill; g.fill(); g.globalAlpha = 1;
        continue;
      }
      let rw, rh;
      if (big) { const tw = g.measureText(h.num).width; rw = Math.max(11, tw / 2 + 4); rh = 9.5; if (sty.shape === 'circle') rw = Math.max(rw, 11); }
      else { rw = rh = this.markerSize(); }

      const due = st.due != null && st.due >= 0;
      if (due) {  // priority ring
        g.beginPath(); roundRect(g, x - rw - 4, y - rh - 4, (rw + 4) * 2, (rh + 4) * 2, sty.shape === 'circle' ? rh + 4 : 5);
        g.lineWidth = big ? 3.5 : 2.5; g.strokeStyle = RING; g.stroke();
      }
      g.beginPath();
      if (sty.shape === 'circle') roundRect(g, x - rw, y - rh, rw * 2, rh * 2, rh);
      else if (sty.shape === 'dnr') { if (big) rh += 1.5; octagon(g, x, y, rw + (big ? 1 : 0.5), rh + (big ? 0 : 0.5)); }
      else roundRect(g, x - rw, y - rh, rw * 2, rh * 2, big ? 1.5 : 1);
      g.fillStyle = sty.fill; g.fill();
      if (sty.shape === 'dnr' && big && h !== this.selected) {  // stop sign: dark edge with a white rim inside
        g.lineWidth = 4; g.strokeStyle = '#5a000c'; g.stroke();
        g.lineWidth = 1.8; g.strokeStyle = '#fff'; g.stroke();
      } else { g.lineWidth = h === this.selected ? 3 : sty.shape === 'circle' ? 1.2 : 1.8; g.strokeStyle = h === this.selected ? '#111' : sty.stroke; g.stroke(); }

      if (st.key === 'dnr' && !big) {
        g.beginPath(); g.moveTo(x - rw * .6, y - rh * .6); g.lineTo(x + rw * .6, y + rh * .6);
        g.moveTo(x + rw * .6, y - rh * .6); g.lineTo(x - rw * .6, y + rh * .6);
        g.strokeStyle = '#fff'; g.lineWidth = 1.6; g.stroke();
      }
      if (big) {
        g.fillStyle = st.key === 'unvisited' ? '#2b3038' : st.key === 'no_answer' || st.key === 'giver_no_answer' ? '#3b2600' : '#fff';
        g.fillText(h.num, x, y + 0.5);
        if (due) {
          const txt = st.due === 0 ? 'today' : `+${st.due}d`;
          g.font = '700 9.5px -apple-system, system-ui, sans-serif';
          const tw = g.measureText(txt).width + 8;
          g.beginPath(); roundRect(g, x - tw / 2, y + rh + 4, tw, 13, 6.5); g.fillStyle = RING; g.fill();
          g.fillStyle = '#fff'; g.fillText(txt, x, y + rh + 10.5);
          g.font = '700 10.5px -apple-system, system-ui, sans-serif';
        }
      }
      if (st.noteLevel > 0) {  // note flag, top-right corner
        const fx = x + rw - 1, fy = y - rh - 1, fs = big ? 8 : 5;
        g.beginPath(); g.moveTo(fx - fs, fy); g.lineTo(fx + 2, fy); g.lineTo(fx + 2, fy + fs + 2); g.closePath();
        g.fillStyle = NOTE_LEVELS[st.noteLevel].color; g.fill(); g.lineWidth = 1; g.strokeStyle = '#222'; g.stroke();
      }
      if (h.text_customer && big) badge(g, x + rw + 1, y + rh + 1, '#18a558', 'T');
      const stop = this.route && this.route.order.get(h.id);
      if (stop) {   // route stop number, top-left
        const done = this.route.done.has(h.id), r = big ? 9 : 7;
        const bx = x - rw - (big ? 4 : 2), by = y - rh - (big ? 4 : 2);
        g.beginPath(); g.arc(bx, by, r, 0, Math.PI * 2); g.fillStyle = done ? '#8a9099' : '#0b57d0'; g.fill();
        g.lineWidth = 1.5; g.strokeStyle = '#fff'; g.stroke();
        g.save(); g.font = `800 ${big ? 10 : 8}px -apple-system, system-ui, sans-serif`; g.fillStyle = '#fff';
        g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(done ? '✓' : String(stop), bx, by + 0.5); g.restore();
      }
    }
  }

  // Greedy label placement: most important houses first (due, do-not-return, visited, then unvisited).
  // Each label tries its own spot, then rings of spots around it, and takes the first that doesn't overlap.
  placeAll(g, today) {
    const items = [];
    for (const h of this.houses) {
      const st = statusOf(h, today);
      if (h.is_home) { items.push([4, h, st, false]); continue; }
      const faded = this.dim ? this.dim(h, st) : false;
      items.push([faded ? -1 : st.key === 'unvisited' ? 0 : st.due != null && st.due >= 0 ? 3 : st.key === 'dnr' ? 2 : 1, h, st, faded]);
    }
    const sc = this.s, toPx = (x, y) => [x * sc, -y * sc];          // like toScreen, without the panning
    return this.placeLabels(g, items, toPx, S.area.streets);
  }

  placeLabels(g, items, toPx, streetList) {
    const out = new Map(), grid = new Map(), C = 40;
    const boxes = [];
    const key = (i, j) => i + ',' + j;
    const fits = (x1, y1, x2, y2) => {
      for (let i = Math.floor(x1 / C); i <= Math.floor(x2 / C); i++) for (let j = Math.floor(y1 / C); j <= Math.floor(y2 / C); j++)
        for (const b of grid.get(key(i, j)) || []) if (!(x2 <= b[0] || x1 >= b[2] || y2 <= b[1] || y1 >= b[3])) return false;
      return true;
    };
    const add = b => { boxes.push(b);
      for (let i = Math.floor(b[0] / C); i <= Math.floor(b[2] / C); i++) for (let j = Math.floor(b[1] / C); j <= Math.floor(b[3] / C); j++) {
        const k = key(i, j); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(b); } };
    // streets on screen, so moved labels can stay off them when there's room
    const roads = [], rgrid = new Map();
    for (const st of streetList) {
      if (st.c > 4) continue;
      const half = Math.max(2, STREET_W[st.c] * this.s / 2) + 1, p = st.p;
      for (let k = 0; k + 3 < p.length; k += 2) {
        const [ax, ay] = toPx(p[k], p[k + 1]), [bx, by] = toPx(p[k + 2], p[k + 3]);
        const r = roads.length; roads.push([ax, ay, bx, by, half]);
        for (let i = Math.floor(Math.min(ax, bx) / C); i <= Math.floor(Math.max(ax, bx) / C); i++)
          for (let j = Math.floor(Math.min(ay, by) / C); j <= Math.floor(Math.max(ay, by) / C); j++) { const k2 = key(i, j); if (!rgrid.has(k2)) rgrid.set(k2, []); rgrid.get(k2).push(r); }
      }
    }
    const onRoad = (x1, y1, x2, y2) => {
      const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2, hw = (x2 - x1) / 2, hh = (y2 - y1) / 2;
      for (let i = Math.floor(x1 / C); i <= Math.floor(x2 / C); i++) for (let j = Math.floor(y1 / C); j <= Math.floor(y2 / C); j++)
        for (const r of rgrid.get(key(i, j)) || []) {
          const [ax, ay, bx, by, half] = roads[r];
          // sample the segment: any point within the box grown by the road's half-width?
          const n = Math.max(2, Math.ceil(Math.hypot(bx - ax, by - ay) / 8));
          for (let q = 0; q <= n; q++) { const px = ax + (bx - ax) * q / n, py = ay + (by - ay) * q / n;
            if (Math.abs(px - cx) <= hw + half && Math.abs(py - cy) <= hh + half) return true; }
        }
      return false;
    };
    const ANG = [0, Math.PI, -Math.PI / 2, Math.PI / 2, -Math.PI / 4, -3 * Math.PI / 4, Math.PI / 4, 3 * Math.PI / 4,
      -Math.PI / 8, Math.PI / 8, 7 * Math.PI / 8, -7 * Math.PI / 8, -3 * Math.PI / 8, 3 * Math.PI / 8, 5 * Math.PI / 8, -5 * Math.PI / 8];
    const RAD = [26, 38, 52, 68, 86, 106];
    this._labelStats = { placed: 0, moved: 0, stuck: 0 };
    const todo = items.filter(it => !it[3]).slice().sort((a, b) => b[0] - a[0]);   // faded houses get no label
    for (const [, h, st] of todo) {
      const [x, y] = toPx(h.x, h.y);
      const tw = g.measureText(h.num).width;
      const due = st.due != null && st.due >= 0;
      const w = Math.max(11, tw / 2 + 4) + 5, t = 9.5 + 5, b = 9.5 + (due ? 18 : 5);   // half-width, above, below
      let dx = 0, dy = 0, ok = fits(x - w, y - t, x + w, y + b);
      if (!ok) {
        // nearest free spot wins; among spots equally close, one off the street is preferred
        outer: for (const r of RAD) for (const avoidRoads of [true, false]) for (const a of ANG) {
          const cx = x + Math.cos(a) * r * 1.25, cy = y + Math.sin(a) * r;
          if (fits(cx - w, cy - t, cx + w, cy + b) && !(avoidRoads && onRoad(cx - w + 5, cy - t + 5, cx + w - 5, cy + b - 5))) { dx = cx - x; dy = cy - y; ok = true; break outer; }
        }
      }
      this._labelStats.placed++; if (dx || dy) this._labelStats.moved++; if (!ok) this._labelStats.stuck++;
      add([x + dx - w, y + dy - t, x + dx + w, y + dy + b]);
      out.set(h, { dx, dy, w: w - 5, t: t - 5, b: b - 5 });
    }
    return out;
  }

  drawRoute(g) {
    const p = this.route.pts;
    if (!p || p.length < 2) return;
    g.beginPath();
    p.forEach(([x, y], i) => { const [sx, sy] = this.toScreen(x, y); i ? g.lineTo(sx, sy) : g.moveTo(sx, sy); });
    g.lineCap = 'round'; g.lineJoin = 'round';
    // one solid line (with a soft halo): walking out and back along a street looks the same as walking it once
    g.lineWidth = Math.max(6, 3.5 * this.s); g.strokeStyle = 'rgba(11,87,208,.22)'; g.stroke();
    g.lineWidth = 2.5; g.strokeStyle = '#0b57d0'; g.stroke();
    // direction arrows about every 90 px along the line
    const sp = p.map(([x, y]) => this.toScreen(x, y));
    let acc = 45; g.fillStyle = '#0b57d0';
    for (let i = 1; i < sp.length; i++) {
      const [x1, y1] = sp[i - 1], [x2, y2] = sp[i], L = Math.hypot(x2 - x1, y2 - y1);
      if (L < 0.5) continue;
      while (acc <= L) {
        const t = acc / L, x = x1 + t * (x2 - x1), y = y1 + t * (y2 - y1), ux = (x2 - x1) / L, uy = (y2 - y1) / L;
        if (x > -10 && y > -10 && x < this.w + 10 && y < this.h + 10) {
          g.beginPath(); g.moveTo(x + ux * 6, y + uy * 6); g.lineTo(x - ux * 4 - uy * 5, y - uy * 4 + ux * 5); g.lineTo(x - ux * 4 + uy * 5, y - uy * 4 - ux * 5); g.closePath();
          g.fillStyle = '#fff'; g.fill(); g.lineWidth = 1.5; g.strokeStyle = '#0b57d0'; g.stroke();
        }
        acc += 90;
      }
      acc -= L;
    }
  }

  drawLocation(g) {
    const [x, y] = this.toScreen(this.loc.x, this.loc.y);
    const acc = Math.max(8, this.loc.acc * this.s);
    g.beginPath(); g.arc(x, y, acc, 0, Math.PI * 2); g.fillStyle = 'rgba(0,122,255,.12)'; g.fill();
    g.beginPath(); g.arc(x, y, 7, 0, Math.PI * 2); g.fillStyle = '#007aff'; g.fill();
    g.lineWidth = 2.5; g.strokeStyle = '#fff'; g.stroke();
  }
}

// stop-sign shape for do-not-return houses (stretches sideways to fit the house number)
function octagon(g, x, y, rw, rh) {
  const c = Math.min(rw, rh) * 0.42;
  g.moveTo(x - rw + c, y - rh); g.lineTo(x + rw - c, y - rh); g.lineTo(x + rw, y - rh + c); g.lineTo(x + rw, y + rh - c);
  g.lineTo(x + rw - c, y + rh); g.lineTo(x - rw + c, y + rh); g.lineTo(x - rw, y + rh - c); g.lineTo(x - rw, y - rh + c); g.closePath();
}
// home: a green house shape (roof + walls) with the number
function drawHome(g, x, y, big, num, selected) {
  const w = big ? 17 : 8, h = big ? 12 : 6, roof = big ? 9 : 5;
  g.beginPath();
  g.moveTo(x, y - h - roof); g.lineTo(x + w, y - h + 1); g.lineTo(x + w, y + h); g.lineTo(x - w, y + h); g.lineTo(x - w, y - h + 1); g.closePath();
  g.fillStyle = '#18a558'; g.fill(); g.lineWidth = selected ? 3 : 1.5; g.strokeStyle = selected ? '#111' : '#0d6b37'; g.stroke();
  if (big) { g.save(); g.font = '800 10.5px -apple-system, system-ui, sans-serif'; g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(num, x, y + 2); g.restore(); }
}

function roundRect(g, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}
function badge(g, x, y, color, txt) {
  g.beginPath(); g.arc(x, y, 6.5, 0, Math.PI * 2); g.fillStyle = color; g.fill();
  g.lineWidth = 1.2; g.strokeStyle = '#fff'; g.stroke();
  g.save(); g.font = '800 8px -apple-system, system-ui, sans-serif'; g.fillStyle = '#fff'; g.fillText(txt, x, y + 0.5); g.restore();
}
