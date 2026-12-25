#!/usr/bin/env node
/**
 * Build a Terrain from a surveyor's DXF and inject it into an Ownplan project save.
 * UNIVERSAL ENGINE — all site/exporter specifics (layer names, grids, exclusions,
 * boundary polygon) live in a JSON config produced per survey;
 * scripts/dxf-survey-profile.mjs drafts that config for an unknown DXF.
 *
 * Usage:
 *   node scripts/dxf-terrain-import.mjs --config <site-config.json> \
 *     --base live|<save.json> --out <out-save.json> [--ref <terrainName>] [--dxf <override>]
 *
 * `--base live` loads the latest save from a local `wrangler dev`
 * (http://localhost:8787); set `liveUrl` in the config to use another server.
 *
 * Validate: TERRAIN_VALIDATE_SAVE=<out> npx vitest run tests/terrainImportValidate.test.ts
 *
 * Method (each rule earned by calibration against a manually drafted reference):
 *  1. Contour labels FIRST: grid-multiple values sitting ON a contour polyline —
 *     extract before spot matching or spots steal shared values.
 *  2. Spots: remaining values greedily 1:1-matched to survey markers.
 *  3. Exclusions: code-tagged non-ground readings + config excludePoints (floor
 *     levels etc. — human-confirmed, they are rarely tagged in the file).
 *  4. Unlabeled contours: endpoint continuation across label gaps, else grid-aware
 *     sequence stepping between the two nearest labeled neighbours.
 *  5. Boundary vertices: snap to a surveyed spot when one is close, else local
 *     least-squares plane fit CLAMPED to the surveyed elevation range.
 *  6. Contour ends that stop short of the boundary extend along their end tangent
 *     (try both the literal last segment and a long-tail direction — DXF ends carry
 *     mm-scale noise fragments — take the shorter boundary hit; skip if another
 *     contour blocks the ray).
 *  7. Outlier scan: report spots far off the contour-implied surface — building
 *     levels hide there; ASK the user, never silently keep or drop.
 */
import { readFileSync, writeFileSync } from 'fs';
import { execFileSync } from 'child_process';

// ---------- CLI + config ----------
const argv = process.argv.slice(2);
const opt = (flag, dflt) => {
  const i = argv.indexOf(flag);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const CONFIG = opt('--config', null);
if (!CONFIG) { console.error('missing --config <site.json> (draft one with scripts/dxf-survey-profile.mjs)'); process.exit(1); }
const cfg = JSON.parse(readFileSync(CONFIG, 'utf8'));
const DXF = opt('--dxf', cfg.dxf);
const BASE = opt('--base', 'live');
const OUT = opt('--out', null);
const REF = opt('--ref', null);
if (!OUT) { console.error('missing --out <save.json>'); process.exit(1); }
const TH = cfg.thresholds ?? {};
const th = (k, d) => TH[k] ?? d;
const SCALE = cfg.valueScale ?? 1000; // text value (m) -> model units (mm)
const VALUE_RE = new RegExp(cfg.valuePattern ?? '^\\d{1,4}[.,]\\d{1,3}$');
const NON_GROUND = cfg.nonGroundCodes ? new RegExp(cfg.nonGroundCodes, 'i') : null;
const LIVE_URL = cfg.liveUrl ?? 'http://localhost:8787/api/load-latest';

// ---------- DXF group-code parse ----------
const dxfLines = readFileSync(DXF, 'utf8').split(/\r\n|\n/);
const pairs = [];
for (let i = 0; i + 1 < dxfLines.length; i += 2) pairs.push([parseInt(dxfLines[i], 10), dxfLines[i + 1]]);
let secStart = -1, secEnd = -1;
for (let i = 0; i < pairs.length; i++) {
  if (pairs[i][0] === 2 && pairs[i][1] === 'ENTITIES' && pairs[i - 1] && pairs[i - 1][1] === 'SECTION') secStart = i + 1;
  else if (secStart >= 0 && pairs[i][0] === 0 && pairs[i][1] === 'ENDSEC') { secEnd = i; break; }
}
const entities = [];
{
  let cur = null;
  for (let i = secStart; i < secEnd; i++) {
    const [code, value] = pairs[i];
    if (code === 0) { if (cur) entities.push(cur); cur = { type: value, pairs: [] }; }
    else if (cur) cur.pairs.push([code, value]);
  }
  if (cur) entities.push(cur);
}
const get = (e, c) => { const p = e.pairs.find(p => p[0] === c); return p ? p[1] : undefined; };
const getAll = (e, c) => e.pairs.filter(p => p[0] === c).map(p => p[1]);
const stripMtext = s =>
  s.replace(/\\A\d+;/g, '').replace(/\{\\p[^;]*;/g, '').replace(/\\f[^;]*;/g, '')
   .replace(/\\W[\d.]+;/g, '').replace(/\\[A-Za-z][^;\\{}]*;?/g, '').replace(/[{}]/g, '').trim();

// ---------- markers (style from config) ----------
const markers = [];
{
  const style = cfg.layers.markerStyle ?? 'line-cross';
  const layer = cfg.layers.markers;
  if (style === 'line-cross') {
    const ls = entities.filter(e => e.type === 'LINE' && get(e, 8) === layer)
      .map(e => ({ x1: +get(e, 10), y1: +get(e, 20), x2: +get(e, 11), y2: +get(e, 21) }));
    const used = new Array(ls.length).fill(false);
    const mid = l => ({ x: (l.x1 + l.x2) / 2, y: (l.y1 + l.y2) / 2 });
    for (let i = 0; i < ls.length; i++) {
      if (used[i]) continue;
      const mi = mid(ls[i]);
      const cluster = [mi]; used[i] = true;
      for (let j = i + 1; j < ls.length; j++) {
        if (used[j]) continue;
        const mj = mid(ls[j]);
        if (Math.hypot(mi.x - mj.x, mi.y - mj.y) < th('markerCluster', 50)) { cluster.push(mj); used[j] = true; }
      }
      markers.push({
        x: cluster.reduce((s, p) => s + p.x, 0) / cluster.length,
        y: cluster.reduce((s, p) => s + p.y, 0) / cluster.length,
      });
    }
  } else if (style === 'point') {
    for (const e of entities) if (e.type === 'POINT' && get(e, 8) === layer) markers.push({ x: +get(e, 10), y: +get(e, 20) });
  } else if (style === 'circle') {
    for (const e of entities) if (e.type === 'CIRCLE' && get(e, 8) === layer) markers.push({ x: +get(e, 10), y: +get(e, 20) });
  } else {
    console.error(`unknown markerStyle "${style}"`); process.exit(1);
  }
}

// ---------- texts: values + codes ----------
const allTexts = entities.filter(e => (e.type === 'MTEXT' || e.type === 'TEXT') && get(e, 8) === cfg.layers.elevationText).map(e => ({
  x: +get(e, 10), y: +get(e, 20),
  text: e.type === 'MTEXT' ? stripMtext(getAll(e, 1).join('') + getAll(e, 3).join('')) : (get(e, 1) ?? '').trim(),
}));
const isNum = t => VALUE_RE.test(t.text);
const valueOf = t => parseFloat(t.text.replace(',', '.'));
const codeTexts = allTexts.filter(t => !isNum(t));
let texts = allTexts.filter(isNum).filter(t => {
  if (!NON_GROUND) return true;
  let code = null, cd = Infinity;
  for (const c of codeTexts) { const d = Math.hypot(c.x - t.x, c.y - t.y); if (d < cd) { cd = d; code = c.text; } }
  if (cd < th('codeSearch', 400) && NON_GROUND.test(code)) {
    console.log(`excluding ${t.text}@(${t.x.toFixed(0)},${t.y.toFixed(0)}) — code ${code}`);
    return false;
  }
  return true;
});

// ---------- contour polylines ----------
const distToPoly = (px, py, pts) => {
  let best = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [x1, y1] = pts[i], [x2, y2] = pts[i + 1];
    const dx = x2 - x1, dy = y2 - y1, len2 = dx * dx + dy * dy;
    let t = len2 ? ((px - x1) * dx + (py - y1) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    best = Math.min(best, Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy)));
  }
  return best;
};
const contourLayers = new Map(cfg.layers.contours.map(c => typeof c === 'string' ? [c, 'minor'] : [c.layer, c.role]));
const polys = entities.filter(e => e.type === 'LWPOLYLINE' && contourLayers.has(get(e, 8))).map(e => ({
  role: contourLayers.get(get(e, 8)),
  pts: getAll(e, 10).map((x, i) => [+x, +getAll(e, 20)[i]]),
})).filter(p => {
  const xs = p.pts.map(q => q[0]), ys = p.pts.map(q => q[1]);
  const diag = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  if (diag < 100) { console.log(`dropping degenerate contour (${diag.toFixed(0)} long, ${p.pts.length} pts)`); return false; }
  return true;
});

// ---------- contour labels FIRST ----------
const GRID = cfg.contourGrid ?? { interval: 250, majorEvery: 500 };
const isGridValue = t => (Math.round(valueOf(t) * SCALE) % GRID.interval) === 0;
for (const p of polys) p.labels = [];
const labelUsed = new Set();
texts.forEach((t, ti) => {
  if (!isGridValue(t)) return;
  let best = null, bestD = Infinity;
  for (const p of polys) {
    const d = distToPoly(t.x, t.y, p.pts);
    if (d < bestD) { bestD = d; best = p; }
  }
  if (bestD < th('labelOnLine', 100)) { best.labels.push({ z: valueOf(t) * SCALE, d: bestD }); labelUsed.add(ti); }
});

// ---------- spots: greedy 1:1 marker<->text ----------
const spotTexts = texts.filter((_, ti) => !labelUsed.has(ti));
const cand = [];
for (let m = 0; m < markers.length; m++)
  for (let t = 0; t < spotTexts.length; t++) {
    const d = Math.hypot(markers[m].x - spotTexts[t].x, markers[m].y - spotTexts[t].y);
    if (d < th('textToMarker', 2000)) cand.push([d, m, t]);
  }
cand.sort((a, b) => a[0] - b[0]);
const mUsed = new Set(), tUsed = new Set(), spots = [];
for (const [d, m, t] of cand) {
  if (mUsed.has(m) || tUsed.has(t)) continue;
  mUsed.add(m); tUsed.add(t);
  spots.push({ x: markers[m].x, y: markers[m].y, z: valueOf(spotTexts[t]) * SCALE, d });
}
for (const ex of cfg.excludePoints ?? []) {
  const i = spots.findIndex(s => Math.abs(s.z - ex.z) < 1 && Math.hypot(s.x - ex.x, s.y - ex.y) < 800);
  if (i >= 0) { const s = spots.splice(i, 1)[0]; console.log(`excluding ${s.z / SCALE} @ (${s.x.toFixed(0)},${s.y.toFixed(0)}) — ${ex.why}`); }
  else console.log(`NOTE: configured exclusion not found in data: ${JSON.stringify(ex)}`);
}
const leftover = spotTexts.filter((_, i) => !tUsed.has(i));
console.log(`spots: ${spots.length}; unmatched markers ${markers.length - mUsed.size}; leftover texts ${leftover.length}${leftover.length ? ' -> ' + leftover.map(t => t.text).join(',') : ''}`);

// ---------- contour z: label -> continuation -> sequence step ----------
for (const p of polys) {
  const zs = [...new Set(p.labels.map(l => l.z))];
  p.z = p.labels.length ? p.labels.sort((a, b) => a.d - b.d)[0].z : null;
  p.zSource = p.z !== null ? 'label' : null;
  if (zs.length > 1) console.log(`CONFLICTING labels on one contour: ${zs.join(',')} — took nearest`);
}
const ends = p => [p.pts[0], p.pts[p.pts.length - 1]];
const onGrid = (z, role) => role === 'major'
  ? z % GRID.majorEvery === 0
  : (z % GRID.interval === 0 && z % GRID.majorEvery !== 0);
for (const p of polys) {
  if (p.z !== null) continue;
  let cont = null, contD = Infinity;
  for (const q of polys) {
    if (q === p || q.zSource !== 'label') continue;
    for (const a of ends(p)) for (const b of ends(q)) {
      const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (d < contD) { contD = d; cont = q; }
    }
  }
  if (cont && contD < th('continuationGap', 1500)) {
    p.z = cont.z; p.zSource = `continuation of ${cont.z / SCALE} (gap ${contD.toFixed(0)})`;
    continue;
  }
  const mid = p.pts[Math.floor(p.pts.length / 2)];
  const byDist = polys.filter(q => q !== p && q.zSource === 'label')
    .map(q => ({ q, d: distToPoly(mid[0], mid[1], q.pts) })).sort((a, b) => a.d - b.d);
  const c1 = byDist[0];
  const c2 = byDist.find(c => c.q.z !== c1.q.z);
  if (!c1 || !c2) { console.log('cannot infer a contour elevation (too few labeled contours) — left null, review!'); continue; }
  const p1 = c1.q.pts[Math.floor(c1.q.pts.length / 2)];
  const dP1toC2 = distToPoly(p1[0], p1[1], c2.q.pts);
  let est;
  if (dP1toC2 < c2.d) {
    const stepDir = Math.sign(c1.q.z - c2.q.z);
    est = c1.q.z + stepDir * GRID.interval;
    while (!onGrid(est, p.role)) est += stepDir * GRID.interval;
  } else {
    est = Math.round((c1.q.z + (c2.q.z - c1.q.z) * c1.d / (c1.d + c2.d)) / GRID.interval) * GRID.interval;
    while (!onGrid(est, p.role)) est += Math.sign(c2.q.z - c1.q.z) * GRID.interval;
  }
  p.z = est;
  p.zSource = `sequence step (nearest labeled ${c1.q.z / SCALE}@${c1.d.toFixed(0)}, then ${c2.q.z / SCALE}@${c2.d.toFixed(0)})`;
}
polys.forEach((p, i) => console.log(`  contour #${i} ${p.role} verts=${p.pts.length} z=${p.z} (${p.zSource})`));

// ---------- outlier scan ----------
{
  const cverts = polys.filter(p => p.z !== null).flatMap(p => p.pts.map(([x, y]) => [x, y, p.z]));
  for (const s of spots) {
    const near = cverts.map(v => ({ z: v[2], d: Math.max(100, Math.hypot(v[0] - s.x, v[1] - s.y)) }))
      .sort((a, b) => a.d - b.d).slice(0, 6);
    if (!near.length || near[0].d > 6000) continue;
    const est = near.reduce((a, v) => a + v.z / v.d, 0) / near.reduce((a, v) => a + 1 / v.d, 0);
    if (Math.abs(s.z - est) > 600)
      console.log(`OUTLIER? spot ${s.z / SCALE} @ (${s.x.toFixed(0)},${s.y.toFixed(0)}) vs contour-implied ~${(est / SCALE).toFixed(2)} — building level? kerb drop? ASK before shipping`);
  }
}

// ---------- boundary ----------
const allData = [...spots.map(s => [s.x, s.y, s.z]), ...polys.filter(p => p.z !== null).flatMap(p => p.pts.map(([x, y]) => [x, y, p.z]))];
const zAt = (x, y) => {
  let snap = null, snapD = Infinity;
  for (const s of spots) { const d = Math.hypot(s.x - x, s.y - y); if (d < snapD) { snapD = d; snap = s; } }
  if (snapD < th('spotSnap', 1200)) return snap.z;
  const near = allData.map(p => ({ p, d: Math.hypot(p[0] - x, p[1] - y) })).sort((a, b) => a.d - b.d).slice(0, 12).map(n => n.p);
  let Sxx = 0, Sxy = 0, Syy = 0, Sx = 0, Sy = 0, Sz = 0, Sxz = 0, Syz = 0;
  for (const [px, py, pz] of near) {
    const dx = px - x, dy = py - y;
    Sxx += dx * dx; Sxy += dx * dy; Syy += dy * dy;
    Sx += dx; Sy += dy; Sz += pz; Sxz += dx * pz; Syz += dy * pz;
  }
  const n = near.length;
  const det = Sxx * (Syy * n - Sy * Sy) - Sxy * (Sxy * n - Sy * Sx) + Sx * (Sxy * Sy - Syy * Sx);
  const zMin = Math.min(...allData.map(p => p[2])), zMax = Math.max(...allData.map(p => p[2]));
  if (Math.abs(det) > 1e-3) {
    const c = (Sxx * (Syy * Sz - Sy * Syz) - Sxy * (Sxy * Sz - Sy * Sxz) + Sx * (Sxy * Syz - Syy * Sxz)) / det;
    return Math.max(zMin, Math.min(zMax, Math.round(c)));
  }
  const idw = near.map(p => ({ z: p[2], d: Math.max(100, Math.hypot(p[0] - x, p[1] - y)) }));
  return Math.round(idw.reduce((a, p) => a + p.z / p.d, 0) / idw.reduce((a, p) => a + 1 / p.d, 0));
};
let hull;
if (cfg.boundary.mode === 'polygon') {
  hull = cfg.boundary.vertices.map(([x, y]) => [x, y]);
} else {
  const pts = [...allData].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  for (const p of [...pts].reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  hull = [...lower.slice(0, -1), ...upper.slice(0, -1)].map(([x, y]) => [x, y]);
}
hull = hull.map(([x, y]) => [x, y, zAt(x, y)]);
const area2 = hull.reduce((a, v, i) => { const w = hull[(i + 1) % hull.length]; return a + v[0] * w[1] - w[0] * v[1]; }, 0);
if (area2 < 0) hull.reverse();
console.log(`boundary (${cfg.boundary.mode}): ${hull.length} verts, area ${(Math.abs(area2) / 2 / 1e6).toFixed(0)} (model units² /1e6), z ${Math.min(...hull.map(v => v[2]))}..${Math.max(...hull.map(v => v[2]))}`);

// ---------- extend contour ends to the boundary ----------
const segRayHit = (E, D, a, b) => {
  const ex = b[0] - a[0], ey = b[1] - a[1];
  const den = D[0] * ey - D[1] * ex;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((a[0] - E[0]) * ey - (a[1] - E[1]) * ex) / den;
  const u = ((a[0] - E[0]) * D[1] - (a[1] - E[1]) * D[0]) / den;
  return t > 1 && u >= 0 && u <= 1 ? t : null;
};
const boundarySegs = hull.map((v, i) => [v, hull[(i + 1) % hull.length]]);
let extended = 0;
for (const p of polys) {
  if (p.z === null) continue;
  for (const endIdx of [0, 1]) {
    const pts = p.pts;
    if (pts.length < 2) continue;
    const E = endIdx === 0 ? pts[0] : pts[pts.length - 1];
    const perp0 = Math.min(...boundarySegs.map(([a, b]) => {
      const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
      let t = l2 ? ((E[0] - a[0]) * dx + (E[1] - a[1]) * dy) / l2 : 0;
      t = Math.max(0, Math.min(1, t));
      return Math.hypot(E[0] - (a[0] + t * dx), E[1] - (a[1] + t * dy));
    }));
    if (perp0 < 50) continue;
    const TAIL = th('tangentTail', 1200);
    const cands = [];
    {
      const P1 = endIdx === 0 ? pts[1] : pts[pts.length - 2];
      const l1 = Math.hypot(E[0] - P1[0], E[1] - P1[1]);
      if (l1 > 1) cands.push([(E[0] - P1[0]) / l1, (E[1] - P1[1]) / l1]);
      let acc = 0, prev = E, P2 = P1;
      const idx = endIdx === 0
        ? Array.from({ length: pts.length - 1 }, (_, k) => k + 1)
        : Array.from({ length: pts.length - 1 }, (_, k) => pts.length - 2 - k);
      for (const i of idx) {
        acc += Math.hypot(pts[i][0] - prev[0], pts[i][1] - prev[1]);
        prev = pts[i]; P2 = pts[i];
        if (acc >= TAIL) break;
      }
      const l2 = Math.hypot(E[0] - P2[0], E[1] - P2[1]);
      if (l2 > 1) cands.push([(E[0] - P2[0]) / l2, (E[1] - P2[1]) / l2]);
    }
    let tB = Infinity, D = null;
    for (const C of cands) {
      let t0 = Infinity;
      for (const [a, b] of boundarySegs) {
        const t = segRayHit(E, C, a, b);
        if (t !== null && t < t0) t0 = t;
      }
      if (t0 > th('extensionMax', 2600) || t0 >= tB) continue;
      let blocked = false;
      for (const q of polys) {
        if (q === p) continue;
        for (let i = 0; i + 1 < q.pts.length && !blocked; i++) {
          const t = segRayHit(E, C, q.pts[i], q.pts[i + 1]);
          if (t !== null && t < t0) blocked = true;
        }
        if (blocked) break;
      }
      if (!blocked) { tB = t0; D = C; }
    }
    if (!D) continue;
    const hit = [E[0] + tB * D[0], E[1] + tB * D[1]];
    if (endIdx === 0) pts.unshift(hit); else pts.push(hit);
    extended++;
    console.log(`extended z=${p.z / SCALE} end (${E[0].toFixed(0)},${E[1].toFixed(0)}) -> boundary (${hit[0].toFixed(0)},${hit[1].toFixed(0)}), +${tB.toFixed(0)}`);
  }
}
console.log(`${extended} contour ends extended`);

// ---------- load base save, assemble, inject ----------
let baseJson;
if (BASE === 'live') {
  const backup = OUT.replace(/\.json$/, '') + '.base.json';
  execFileSync('curl.exe', ['-s', LIVE_URL, '-o', backup]);
  baseJson = readFileSync(backup, 'utf8');
  console.log(`fetched live save -> backup kept at ${backup}`);
  // The request is anonymous, so since K-45 B this is the PUBLIC DEMO, never a
  // signed-in user's private project (which their Save now writes).
  console.log('NOTE: --base live is the public demo. To build on a private project, pass --base <save.json>;');
  console.log('      deliver by Load + Save (private) or File > Publish as Public Demo (visitors).');
} else {
  baseJson = readFileSync(BASE, 'utf8');
}
const project = JSON.parse(baseJson);
const model = project.models[project.activeSpaceId] ?? project.models.space_model;
let counter = 0;
const ts = Date.now().toString(36);
const makeId = prefix => `${prefix}_${ts}_${(counter++).toString(36)}`;
for (const [id, t] of Object.entries(model.terrains)) {
  if (t.name === cfg.terrain.name) { delete model.terrains[id]; console.log(`replaced existing terrain "${cfg.terrain.name}"`); }
}
let layerId = Object.values(model.layers).find(l => l.name === cfg.terrain.layerName)?.id;
if (!layerId) { layerId = makeId('layer'); model.layers[layerId] = { id: layerId, name: cfg.terrain.layerName }; }
const terrainId = makeId('terrain');
const terrain = { id: terrainId, name: cfg.terrain.name, boundary: hull, points: {}, contours: {}, regions: {}, layerId };
for (const s of spots) {
  const id = makeId('spot');
  terrain.points[id] = { id, position: [s.x, s.y, s.z] };
}
for (const p of polys) {
  if (p.z === null) { console.log('skipping contour with unresolved elevation'); continue; }
  const id = makeId('contour');
  terrain.contours[id] = { id, points: p.pts.map(([x, y]) => [x, y, p.z]) };
}
model.terrains[terrainId] = terrain;
writeFileSync(OUT, JSON.stringify(project));
console.log(`\nterrain "${cfg.terrain.name}": ${Object.keys(terrain.points).length} spots, ${Object.keys(terrain.contours).length} contours, boundary ${hull.length} verts`);
console.log(`written ${OUT}`);

// ---------- optional cross-check vs a reference terrain ----------
if (REF) {
  const ref = Object.values(model.terrains).find(t => t.name === REF);
  if (!ref) console.log(`--ref "${REF}": not found in base save`);
  else {
    let match = 0, mismatch = 0;
    for (const p of polys) {
      if (p.z === null) continue;
      let best = null, bestScore = Infinity;
      for (const mc of Object.values(ref.contours)) {
        const s = p.pts.reduce((acc, [x, y]) => acc + distToPoly(x, y, mc.points), 0) / p.pts.length;
        if (s < bestScore) { bestScore = s; best = mc; }
      }
      if (!best) continue;
      const refZ = best.points[0][2];
      if (refZ === p.z) match++;
      else { mismatch++; console.log(`Z MISMATCH vs ${REF}: mine ${p.z} ~ ref ${refZ} (geom dist ${bestScore.toFixed(0)})`); }
    }
    console.log(`cross-check vs "${REF}": ${match} contours agree, ${mismatch} differ`);
  }
}
