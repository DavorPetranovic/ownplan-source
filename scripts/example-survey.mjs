#!/usr/bin/env node
/**
 * Writes the bundled example survey (src/state/dxf/example/SURVEY.dxf): a
 * synthetic detail and level survey of an invented site. Every boundary,
 * bearing, distance, level and label below is made up; the ground is an
 * analytic surface, so the contours, spot levels and the terrain they describe
 * agree with each other. Deterministic: the same script writes the same bytes.
 *
 * The drawing exercises the DXF paths the app supports: per-layer pen colours,
 * LINE / LWPOLYLINE (with bulges) / ARC / CIRCLE, MTEXT with formatting codes,
 * POINT markers, INSERTs of a line block and of a text-only block, and a
 * DIMENSION drawn through its anonymous block. Units are millimetres.
 *
 *   node scripts/example-survey.mjs [out.dxf]
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = process.argv[2] ?? path.join(ROOT, 'src', 'state', 'dxf', 'example', 'SURVEY.dxf');

// ---------- the invented site ----------

/**
 * Ground level (mm) at plan point (x, y): RL 10.00 (assumed datum) at the
 * south-west lot corner, rising to the rear with a slight cross-fall to the
 * east and a soft swell.
 */
const ground = (x, y) => 10000 + 0.06 * y - 0.015 * x + 220 * Math.sin(x / 6100) * Math.sin(y / 8300);

/** Lot corners, anticlockwise from the south-west corner (mm): 18 m frontage, 36 m deep. */
const LOT = [
  [0, 0],
  [18000, 0],
  [18000, 36000],
  [0, 36000],
];

/** Seeded PRNG (mulberry32), so the spot jitter is the same every run. */
const rng = (() => {
  let a = 0x5eed1234;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
})();

// ---------- DXF writer ----------

const out = [];
const g = (code, value) => {
  out.push(String(code).padStart(3, ' '), String(value));
};
const num = (v) => (Number.isInteger(v) ? `${v}.0` : String(Math.round(v * 1e6) / 1e6));

const LAYERS = [
  ['0', 7],
  ['BOUNDARY', 5],
  ['BOUNDARY_BEARING', 5],
  ['BOUNDARY_DISTANCE', 5],
  ['CONTOUR_MAJOR', 161],
  ['CONTOUR_MINOR', 211],
  ['CONTOUR_LABEL', 161],
  ['SPOT_LEVEL', 7],
  ['SPOT_MARK', 49],
  ['GROUND_POINT', 30],
  ['BUILDING', 250],
  ['RIDGELINE', 6],
  ['FENCE', 154],
  ['KERB', 7],
  ['GUTTER', 39],
  ['PAVING', 8],
  ['TREE', 75],
  ['SERVICES', 1],
  ['TEXT', 1],
  ['TITLE', 7],
  ['DIMENSION', 7],
];

/** Common entity head: type, layer and an optional colour override. */
const head = (type, layer, color) => {
  g(0, type);
  g(8, layer);
  if (color != null) g(62, color);
};
const line = (layer, [x1, y1], [x2, y2], color) => {
  head('LINE', layer, color);
  g(10, num(x1)); g(20, num(y1)); g(30, '0.0');
  g(11, num(x2)); g(21, num(y2)); g(31, '0.0');
};
/** pts: [x, y] or [x, y, bulge]. */
const lwpoly = (layer, pts, closed, opts = {}) => {
  head('LWPOLYLINE', layer, opts.color);
  if (opts.ltype) g(6, opts.ltype);
  g(90, pts.length);
  g(70, closed ? 1 : 0);
  g(43, '0.0');
  for (const [x, y, b] of pts) {
    g(10, num(x)); g(20, num(y));
    if (b) g(42, num(b));
  }
};
const circle = (layer, [x, y], r, color) => {
  head('CIRCLE', layer, color);
  g(10, num(x)); g(20, num(y)); g(30, '0.0'); g(40, num(r));
};
const arc = (layer, [x, y], r, a0, a1, color) => {
  head('ARC', layer, color);
  g(10, num(x)); g(20, num(y)); g(30, '0.0'); g(40, num(r)); g(50, num(a0)); g(51, num(a1));
};
const point = (layer, [x, y]) => {
  head('POINT', layer);
  g(10, num(x)); g(20, num(y)); g(30, '0.0');
};
/** MTEXT; `rot` in degrees, `attach` 1..9 (top-left .. bottom-right). */
const mtext = (layer, [x, y], height, text, { rot = 0, attach = 1, width = 0, color, align = 'l' } = {}) => {
  head('MTEXT', layer, color);
  g(10, num(x)); g(20, num(y)); g(30, '0.0');
  g(40, num(height)); g(41, num(width)); g(71, attach); g(72, 1);
  g(1, `\\A1;{\\pq${align};\\fArial|b0|i0|c0|p0;\\W1.000000;${text}}`);
  g(7, 'Standard');
  const r = (rot * Math.PI) / 180;
  g(11, num(Math.cos(r))); g(21, num(Math.sin(r))); g(31, '0.0');
};
const insert = (layer, name, [x, y], { rot = 0, scale = 1 } = {}) => {
  head('INSERT', layer);
  g(2, name);
  g(10, num(x)); g(20, num(y)); g(30, '0.0');
  if (scale !== 1) { g(41, num(scale)); g(42, num(scale)); g(43, num(scale)); }
  if (rot) g(50, num(rot));
};

// ---------- geometry helpers ----------

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const mul = (a, k) => [a[0] * k, a[1] * k];
const len = (a) => Math.hypot(a[0], a[1]);
const unit = (a) => mul(a, 1 / len(a));
const perpRight = (a) => [a[1], -a[0]];
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const m3 = (v) => (v / 1000).toFixed(2);

/** Surveyor's bearing of a -> b: clockwise from north, as D°MM'SS". */
const bearing = (a, b) => {
  const d = sub(b, a);
  let deg = (Math.atan2(d[0], d[1]) * 180) / Math.PI;
  if (deg < 0) deg += 360;
  let s = Math.round(deg * 3600);
  const D = Math.floor(s / 3600); s -= D * 3600;
  const M = Math.floor(s / 60); s -= M * 60;
  return `${D}°${String(M).padStart(2, '0')}'${String(s).padStart(2, '0')}"`;
};
/** Text angle that reads left to right along a -> b. */
const readable = (a, b) => {
  let r = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
  if (r > 90) r -= 180;
  if (r <= -90) r += 180;
  return r;
};
const inLot = ([x, y]) => {
  let inside = false;
  for (let i = 0, j = LOT.length - 1; i < LOT.length; j = i++) {
    const [xi, yi] = LOT[i];
    const [xj, yj] = LOT[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

// ---------- contours (marching squares over the analytic ground) ----------

const contours = () => {
  const X0 = -6000, X1 = 24000, Y0 = -4000, Y1 = 40000, STEP = 400;
  const nx = Math.round((X1 - X0) / STEP), ny = Math.round((Y1 - Y0) / STEP);
  const z = [];
  for (let j = 0; j <= ny; j++) {
    z.push([]);
    for (let i = 0; i <= nx; i++) z[j].push(ground(X0 + i * STEP, Y0 + j * STEP));
  }
  let lo = Infinity, hi = -Infinity;
  for (const row of z) for (const v of row) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  const result = [];
  for (let level = Math.ceil(lo / 250) * 250; level <= hi; level += 250) {
    // Segments per cell, keyed by the grid edge each end lies on, then chained.
    const at = (i0, j0, i1, j1) => {
      const a = z[j0][i0], b = z[j1][i1];
      const t = (level - a) / (b - a);
      return { key: `${i0},${j0},${i1},${j1}`, p: [X0 + (i0 + (i1 - i0) * t) * STEP, Y0 + (j0 + (j1 - j0) * t) * STEP] };
    };
    const segs = [];
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const c = [z[j][i], z[j][i + 1], z[j + 1][i + 1], z[j + 1][i]].map((v) => v >= level);
        const edges = [
          [i, j, i + 1, j],
          [i + 1, j, i + 1, j + 1],
          [i, j + 1, i + 1, j + 1],
          [i, j, i, j + 1],
        ];
        const cross = [];
        if (c[0] !== c[1]) cross.push(edges[0]);
        if (c[1] !== c[2]) cross.push(edges[1]);
        if (c[3] !== c[2]) cross.push(edges[2]);
        if (c[0] !== c[3]) cross.push(edges[3]);
        if (cross.length === 2) segs.push([at(...cross[0]), at(...cross[1])]);
        else if (cross.length === 4) {
          segs.push([at(...cross[0]), at(...cross[1])]);
          segs.push([at(...cross[2]), at(...cross[3])]);
        }
      }
    }
    const byKey = new Map();
    for (const s of segs) for (const e of s) (byKey.get(e.key) ?? byKey.set(e.key, []).get(e.key)).push(s);
    const used = new Set();
    for (const s of segs) {
      if (used.has(s)) continue;
      used.add(s);
      const chain = [s[0], s[1]];
      for (const dir of [1, -1]) {
        for (;;) {
          const end = dir === 1 ? chain[chain.length - 1] : chain[0];
          const next = (byKey.get(end.key) ?? []).find((t) => !used.has(t));
          if (!next) break;
          used.add(next);
          const other = next[0].key === end.key ? next[1] : next[0];
          if (dir === 1) chain.push(other);
          else chain.unshift(other);
        }
      }
      // Thin the chain: keep every second vertex, and both ends.
      const pts = chain.map((e) => e.p).filter((_, k, a) => k % 2 === 0 || k === a.length - 1);
      if (pts.length >= 2) result.push({ level, pts });
    }
  }
  return result;
};

// ---------- HEADER, TABLES, BLOCKS ----------

g(0, 'SECTION'); g(2, 'HEADER');
g(9, '$ACADVER'); g(1, 'AC1015');
g(9, '$INSUNITS'); g(70, 4);
g(9, '$EXTMIN'); g(10, '-16000.0'); g(20, '-10000.0'); g(30, '0.0');
g(9, '$EXTMAX'); g(10, '34000.0'); g(20, '44000.0'); g(30, '0.0');
g(0, 'ENDSEC');

g(0, 'SECTION'); g(2, 'TABLES');
g(0, 'TABLE'); g(2, 'LTYPE'); g(70, 2);
g(0, 'LTYPE'); g(2, 'Continuous'); g(70, 0); g(3, 'Solid line'); g(72, 65); g(73, 0); g(40, '0.0');
g(0, 'LTYPE'); g(2, 'DASHED'); g(70, 0); g(3, '__ __ __'); g(72, 65); g(73, 2); g(40, '600.0'); g(49, '400.0'); g(49, '-200.0');
g(0, 'ENDTAB');
g(0, 'TABLE'); g(2, 'LAYER'); g(70, LAYERS.length);
for (const [name, color] of LAYERS) {
  g(0, 'LAYER'); g(2, name); g(70, 0); g(62, color); g(6, name === 'RIDGELINE' || name === 'GUTTER' ? 'DASHED' : 'Continuous');
}
g(0, 'ENDTAB');
g(0, 'TABLE'); g(2, 'STYLE'); g(70, 1);
g(0, 'STYLE'); g(2, 'Standard'); g(70, 0); g(40, '0.0'); g(41, '1.0'); g(3, 'arial.ttf');
g(0, 'ENDTAB');
g(0, 'ENDSEC');

// Dimension of the dwelling's south wall, drawn through its anonymous block.
const DWELL = [
  [4000, 10000],
  [13000, 10000],
  [13000, 16000],
  [10000, 16000],
  [10000, 21000],
  [4000, 21000],
];
const dimA = DWELL[0], dimB = DWELL[1];
const dimOff = mul(unit(perpRight(sub(dimB, dimA))), 900);
const dimA2 = add(dimA, dimOff), dimB2 = add(dimB, dimOff);

g(0, 'SECTION'); g(2, 'BLOCKS');
g(0, 'BLOCK'); g(8, '0'); g(2, '*Model_Space'); g(70, 0); g(10, '0.0'); g(20, '0.0'); g(30, '0.0'); g(3, '*Model_Space'); g(0, 'ENDBLK'); g(8, '0');
g(0, 'BLOCK'); g(8, '0'); g(2, '*Paper_Space'); g(70, 0); g(10, '0.0'); g(20, '0.0'); g(30, '0.0'); g(3, '*Paper_Space'); g(0, 'ENDBLK'); g(8, '0');
// A spot-level cross (line work only).
g(0, 'BLOCK'); g(8, '0'); g(2, 'SPOT'); g(70, 0); g(10, '0.0'); g(20, '0.0'); g(30, '0.0'); g(3, 'SPOT');
line('0', [-120, -120], [120, 120]);
line('0', [-120, 120], [120, -120]);
g(0, 'ENDBLK'); g(8, '0');
// A text-only block: a tree tag.
g(0, 'BLOCK'); g(8, '0'); g(2, 'TREETAG'); g(70, 0); g(10, '0.0'); g(20, '0.0'); g(30, '0.0'); g(3, 'TREETAG');
mtext('0', [0, 0], 250, 'TREE', { attach: 2, align: 'c' });
g(0, 'ENDBLK'); g(8, '0');
// The dimension's graphics, in world coordinates.
g(0, 'BLOCK'); g(8, '0'); g(2, '*D1'); g(70, 1); g(10, '0.0'); g(20, '0.0'); g(30, '0.0'); g(3, '*D1');
line('0', dimA, add(dimA, mul(dimOff, 1.15)));
line('0', dimB, add(dimB, mul(dimOff, 1.15)));
line('0', dimA2, dimB2);
for (const [p, d] of [[dimA2, unit(sub(dimB2, dimA2))], [dimB2, unit(sub(dimA2, dimB2))]]) {
  const n = perpRight(d);
  line('0', add(p, add(mul(d, -100), mul(n, -100))), add(p, add(mul(d, 100), mul(n, 100))));
}
mtext('0', add(lerp(dimA2, dimB2, 0.5), mul(unit(dimOff), 120)), 250, String(Math.round(len(sub(dimB, dimA)))), { rot: readable(dimA, dimB), attach: 8, align: 'c' });
g(0, 'ENDBLK'); g(8, '0');
g(0, 'ENDSEC');

// ---------- ENTITIES ----------

g(0, 'SECTION'); g(2, 'ENTITIES');

// Boundary, bearings outside and distances inside each side.
for (let i = 0; i < LOT.length; i++) {
  const a = LOT[i], b = LOT[(i + 1) % LOT.length];
  line('BOUNDARY', a, b);
  const mid = lerp(a, b, 0.5);
  const outward = unit(perpRight(sub(b, a)));
  const rot = readable(a, b);
  mtext('BOUNDARY_BEARING', add(mid, mul(outward, 450)), 400, bearing(a, b), { rot, attach: 5, align: 'c' });
  mtext('BOUNDARY_DISTANCE', add(mid, mul(outward, -450)), 400, m3(len(sub(b, a))), { rot, attach: 5, align: 'c' });
}
mtext('TEXT', [9000, 25000], 450, 'LOT B', { attach: 5, align: 'c' });
mtext('TEXT', [9000, 39000], 350, 'LOT C', { attach: 5, align: 'c' });
mtext('TEXT', [-8000, 30000], 350, 'LOT A', { attach: 5, align: 'c' });
mtext('TEXT', [26000, 30000], 350, 'LOT D', { attach: 5, align: 'c' });

// Fences just inside the boundary, except along the street.
for (let i = 1; i < LOT.length; i++) {
  const a = LOT[i], b = LOT[(i + 1) % LOT.length];
  const inward = mul(unit(perpRight(sub(b, a))), -150);
  line('FENCE', add(a, inward), add(b, inward));
}
mtext('FENCE', [9000, 35600], 220, 'TIMBER PALING FENCE 1.8 HIGH', { rot: readable(LOT[2], LOT[3]), attach: 8, align: 'c' });

// The street to the south: kerb, gutter, footpath, a kerb return.
line('KERB', [-16000, -5000], [34000, -5000]);
line('GUTTER', [-16000, -5400], [34000, -5400]);
line('PAVING', [-16000, -1500], [34000, -1500]);
arc('KERB', [26000, -2000], 3000, 180, 270);
mtext('TEXT', [9000, -7500], 600, 'EXAMPLE STREET', { attach: 5, align: 'c' });
mtext('TEXT', [9000, -3200], 220, 'CONCRETE FOOTPATH', { attach: 5, align: 'c' });

// Existing dwelling: outline, ridge (with a bulged return), labels and a dimension.
lwpoly('BUILDING', DWELL, true);
lwpoly('RIDGELINE', [[5500, 13000], [11500, 13000, 0.25], [7000, 17000], [7000, 19500]], false);
mtext('BUILDING', [7000, 12000], 300, 'WEATHERBOARD COTTAGE\\PFFL ' + m3(ground(7000, 13000) + 600), { attach: 5, align: 'c' });
mtext('RIDGELINE', [8500, 13100], 220, 'RIDGE RL ' + m3(ground(7000, 13000) + 5400), { attach: 8, align: 'c' });
head('DIMENSION', 'DIMENSION');
g(2, '*D1');
g(10, num(dimA2[0])); g(20, num(dimA2[1])); g(30, '0.0');
g(11, num(lerp(dimA2, dimB2, 0.5)[0])); g(21, num(lerp(dimA2, dimB2, 0.5)[1])); g(31, '0.0');
g(70, 33); g(1, '<>'); g(71, 5);
g(13, num(dimA[0])); g(23, num(dimA[1])); g(33, '0.0');
g(14, num(dimB[0])); g(24, num(dimB[1])); g(34, '0.0');

// A rear shed, the driveway along the west boundary and the neighbouring dwellings.
const SHED = [[11000, 28000], [15500, 28000], [15500, 31500], [11000, 31500]];
lwpoly('BUILDING', SHED, true);
mtext('BUILDING', [13250, 29750], 260, 'METAL SHED\\PFFL ' + m3(ground(13250, 29750) + 100), { attach: 5, align: 'c' });
lwpoly('PAVING', [[600, -1500], [600, 9000], [3400, 9000], [3400, -1500]], false);
mtext('PAVING', [2000, 4000], 220, 'GRAVEL DRIVEWAY', { rot: 90, attach: 5, align: 'c' });
lwpoly('BUILDING', [[21000, 7000], [29000, 7000], [29000, 19000], [21000, 19000]], true);
mtext('BUILDING', [25000, 13000], 260, 'SINGLE STOREY\\PTIMBER DWELLING\\PRIDGE RL ' + m3(ground(25000, 13000) + 5000), { attach: 5, align: 'c' });
lwpoly('BUILDING', [[-12000, 9000], [-3500, 9000], [-3500, 23000], [-12000, 23000]], true);
mtext('BUILDING', [-7750, 18000], 260, 'TWO STOREY\\PBRICK DWELLING\\PRIDGE RL ' + m3(ground(-7750, 16000) + 7800), { attach: 5, align: 'c' });
mtext('TEXT', [-7750, 12000], 200, 'WINDOW\\PWT ' + m3(ground(-3500, 12000) + 2100) + ' WB ' + m3(ground(-3500, 12000) + 1000), { attach: 5, align: 'c', color: 6 });

// Trees: trunk, canopy and a text-only tag block.
const TREES = [[15000, 6000, 2400], [3000, 27000, 3000], [15500, 23000, 1800], [6000, 33000, 2200]];
for (const [x, y, r] of TREES) {
  circle('TREE', [x, y], 150);
  circle('TREE', [x, y], r);
  insert('TREE', 'TREETAG', [x, y + 400]);
  mtext('TREE', [x, y - 300], 180, `S${Math.round((2 * r) / 1000)} H${Math.round(r / 300)}`, { attach: 2, align: 'c' });
}

// Services: a sewer line across the rear with manholes, and a water meter.
line('SERVICES', [-2000, 34000], [20000, 34000]);
for (const p of [[1500, 34000], [16500, 34000]]) {
  circle('SERVICES', p, 450);
  mtext('SERVICES', add(p, [0, 650]), 200, 'SMH IL ' + m3(ground(...p) - 1500), { attach: 8, align: 'c' });
}
circle('SERVICES', [5000, -800], 200);
mtext('SERVICES', [5000, -450], 160, 'WM', { attach: 8, align: 'c' });

// Contours with labels on the majors.
const cs = contours();
for (const { level, pts } of cs) {
  const major = level % 1000 === 0;
  lwpoly(major ? 'CONTOUR_MAJOR' : 'CONTOUR_MINOR', pts, false);
  if (major && pts.length >= 6) {
    const k = Math.floor(pts.length / 2);
    mtext('CONTOUR_LABEL', pts[k], 220, (level / 1000).toFixed(1), { rot: readable(pts[k - 1], pts[k + 1]), attach: 5, align: 'c' });
  }
}

// Spot levels on a jittered grid inside the lot, plus ground shots as POINTs.
for (let y = 1500; y < 36000; y += 3500) {
  for (let x = 1000; x < 18000; x += 3200) {
    const p = [x + (rng() - 0.5) * 1200, y + (rng() - 0.5) * 1200];
    if (!inLot(p)) continue;
    insert('SPOT_MARK', 'SPOT', p, { rot: 0 });
    mtext('SPOT_LEVEL', add(p, [150, 150]), 220, m3(ground(...p)), { attach: 7 });
  }
}
for (let k = 0; k < 40; k++) {
  const p = [rng() * 18000, rng() * 36000];
  if (inLot(p)) point('GROUND_POINT', p);
}

// Datum, north point and title.
mtext('TEXT', [-15500, 36000], 300, 'RL 10.00 (ASSUMED) AT SW LOT CORNER', { attach: 1 });
mtext('TEXT', [-15500, 35500], 300, 'BM NAIL IN KERB', { attach: 1 });
const NP = [28000, 38000];
line('TITLE', add(NP, [0, -1500]), add(NP, [0, 1500]));
line('TITLE', add(NP, [0, 1500]), add(NP, [-450, 300]));
line('TITLE', add(NP, [0, 1500]), add(NP, [450, 300]));
arc('TITLE', NP, 900, 0, 360 - 1e-6);
mtext('TITLE', add(NP, [0, 1900]), 300, 'N', { attach: 8, align: 'c' });
mtext('TITLE', [-15500, 43000], 500, 'DETAIL AND LEVEL SURVEY', { attach: 1 });
mtext('TITLE', [-15500, 42200], 280, 'SYNTHETIC EXAMPLE DATA: AN INVENTED SITE, NOT A REAL SURVEY', { attach: 1 });
mtext('TITLE', [-15500, 41600], 280, 'LEVELS IN METRES, DIMENSIONS IN MILLIMETRES, CONTOURS AT 0.25 m', { attach: 1 });

g(0, 'ENDSEC');
g(0, 'EOF');

writeFileSync(OUT, out.join('\r\n') + '\r\n', 'utf8');
console.log(`wrote ${OUT}: ${out.length / 2} group pairs, ${cs.length} contours`);
