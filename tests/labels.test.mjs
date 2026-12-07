// House labels on the real map: houses stay put, crowded numbers move to a free spot nearby.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { S } from '../js/model.js';
import { MapView } from '../js/map.js';

const area = JSON.parse(readFileSync(new URL('../data/area.json', import.meta.url)));
S.area = area;
const houses = area.houses.map(([id, num, street, x, y]) => ({ id, num, street, x, y }));
const g = { measureText: t => ({ width: String(t).length * 6.3 }) };       // ~ the app's 10.5px bold font
const st = due => ({ key: 'no_answer', due });

function place(scale, dueEvery = 0) {
  const view = Object.create(MapView.prototype);
  view.s = scale;
  const items = houses.map((h, i) => [dueEvery && i % dueEvery === 0 ? 3 : 1, h, st(dueEvery && i % dueEvery === 0 ? 2 : null), false]);
  const out = view.placeLabels(g, items, (x, y) => [x * scale, -y * scale], area.streets);
  return { out, stats: view._labelStats };
}

for (const scale of [2.8, 3, 4.5]) {
  test(`no two house labels overlap at zoom ${scale} (houses at their real positions)`, () => {
    const { out, stats } = place(scale, 7);                    // every 7th house also shows a due tag
    assert.equal(stats.stuck, 0, 'every label found a free spot');
    const boxes = houses.map(h => { const L = out.get(h); const x = h.x * scale + L.dx, y = -h.y * scale + L.dy;
      return [x - L.w, y - L.t, x + L.w, y + L.b]; });
    const grid = new Map(); let overlaps = 0;
    boxes.forEach((b, i) => {
      const k = Math.floor(b[0] / 60) + ',' + Math.floor(b[1] / 60);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const kk = (Math.floor(b[0] / 60) + dx) + ',' + (Math.floor(b[1] / 60) + dy);
        for (const j of grid.get(kk) || []) { const c = boxes[j]; if (b[2] > c[0] && b[0] < c[2] && b[3] > c[1] && b[1] < c[3]) overlaps++; }
      }
      if (!grid.has(k)) grid.set(k, []); grid.get(k).push(i);
    });
    assert.equal(overlaps, 0);
  });
}

test('most labels stay right on their house; moved ones stay close', () => {
  const { out } = place(3);
  const moved = houses.filter(h => { const L = out.get(h); return L.dx || L.dy; });
  assert.ok(moved.length / houses.length < 0.35, `${moved.length} of ${houses.length} moved`);
  const far = moved.filter(h => { const L = out.get(h); return Math.hypot(L.dx, L.dy) > 110; });
  assert.equal(far.length, 0);
});

test('the map file keeps houses at their real positions', () => {
  for (const h of area.houses) { assert.equal(h[3], h[5]); assert.equal(h[4], h[6]); }
  assert.equal('warp' in area, false);
});
