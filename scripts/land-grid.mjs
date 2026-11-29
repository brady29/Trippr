// Regenerate apps/web/src/lib/geo/land-data.ts (run from a folder with these packages installed):
//   npm i world-atlas@2.0.2 topojson-client@3.1.0 && node land-grid.mjs
// then paste land.txt into LAND_RLE.
// Rasterises Natural Earth land (50m) to a 0.5° grid, rows from 80°N down to 60°S, run-length encoded.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { feature } from 'topojson-client';

const topo = JSON.parse(readFileSync(createRequire(import.meta.url).resolve('world-atlas/land-50m.json'), 'utf8'));
const land = feature(topo, topo.objects.land);
const rings = [];
for (const f of land.features) {
  const g = f.geometry;
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
  for (const p of polys) for (const r of p) rings.push(r);
}
const STEP = 0.5, N = 80, S = -60, W = 720;
const rows = [];
for (let lat = N - STEP / 2; lat > S; lat -= STEP) {
  const xs = [];
  for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [x1, y1] = r[i], [x2, y2] = r[j];
    if ((y1 > lat) !== (y2 > lat)) xs.push(x1 + ((lat - y1) * (x2 - x1)) / (y2 - y1));
  }
  xs.sort((a, b) => a - b);
  const row = new Uint8Array(W);
  for (let k = 0; k + 1 < xs.length; k += 2) {
    const a = Math.max(0, Math.ceil((xs[k] + 180) / STEP - 0.5)), b = Math.min(W - 1, Math.floor((xs[k + 1] + 180) / STEP - 0.5));
    for (let c = a; c <= b; c++) row[c] = 1;
  }
  // Runs alternate sea, land, sea... starting with sea; each run in base 36, separated by '.'
  const runs = []; let cur = 0, n = 0;
  for (const v of row) { if (v === cur) n++; else { runs.push(n); cur = v; n = 1; } }
  runs.push(n);
  rows.push(runs.map((x) => x.toString(36)).join('.'));
}
const enc = rows.join('|');
const landCells = rows.length;
writeFileSync('land.txt', enc);
console.log('rows', landCells, 'bytes', enc.length);
