#!/usr/bin/env node
/**
 * Profile ANY DXF and propose a survey-import config: which layers hold elevation
 * text, survey markers, contours, boundary candidates; units; contour interval;
 * point-code vocabulary. Contains NO site- or exporter-specific knowledge — it
 * measures the file and reports evidence with confidence notes; a human/agent
 * confirms before the config is used by scripts/dxf-terrain-import.mjs.
 *
 * Usage:
 *   node scripts/dxf-survey-profile.mjs <file.dxf> [--draft <config.draft.json>]
 */
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { dirname } from 'path';

const DXF = process.argv[2];
if (!DXF) { console.error('usage: node scripts/dxf-survey-profile.mjs <file.dxf> [--draft <out.json>]'); process.exit(1); }
const di = process.argv.indexOf('--draft');
const DRAFT = di >= 0 ? process.argv[di + 1] : null;

// ---------- parse ----------
const lines = readFileSync(DXF, 'utf8').split(/\r\n|\n/);
const pairs = [];
for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([parseInt(lines[i], 10), lines[i + 1]]);

// header vars
const header = {};
for (let i = 0; i < pairs.length; i++) {
  if (pairs[i][0] === 9) header[pairs[i][1]] = pairs[i + 1] ? pairs[i + 1][1] : undefined;
  if (pairs[i][0] === 2 && pairs[i][1] === 'ENTITIES') break;
}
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

// ---------- units ----------
const INSUNITS = { 0: 'unitless', 1: 'inches', 2: 'feet', 4: 'mm', 5: 'cm', 6: 'm' };
const unitCode = parseInt(header.$INSUNITS ?? '0', 10);
console.log(`=== ${DXF} ===`);
console.log(`entities: ${entities.length}; $INSUNITS=${unitCode} (${INSUNITS[unitCode] ?? 'unknown'}) — sanity-check against extents below`);

// ---------- histogram type@layer ----------
const hist = {};
for (const e of entities) {
  const k = `${e.type} @ ${get(e, 8)}`;
  hist[k] = (hist[k] || 0) + 1;
}
console.log('\n--- entity histogram (top 30) ---');
Object.entries(hist).sort((a, b) => b[1] - a[1]).slice(0, 30).forEach(([k, v]) => console.log(`${String(v).padStart(6)}  ${k}`));

// ---------- texts per layer: decimal-value density ----------
const texts = entities.filter(e => e.type === 'MTEXT' || e.type === 'TEXT').map(e => ({
  layer: get(e, 8), x: +get(e, 10), y: +get(e, 20),
  text: e.type === 'MTEXT' ? stripMtext(getAll(e, 1).join('') + getAll(e, 3).join('')) : (get(e, 1) ?? '').trim(),
}));
const isDecimal = t => /^\d{1,4}([.,]\d{1,3})?$/.test(t);
const byLayer = {};
for (const t of texts) {
  const b = byLayer[t.layer] ?? (byLayer[t.layer] = { total: 0, decimals: [], others: {} });
  b.total++;
  if (isDecimal(t.text)) b.decimals.push(parseFloat(t.text.replace(',', '.')));
  else if (t.text) b.others[t.text] = (b.others[t.text] || 0) + 1;
}
console.log('\n--- text layers (candidate elevation layers = high decimal density, tight value band) ---');
const elevCandidates = [];
for (const [layer, b] of Object.entries(byLayer)) {
  if (!b.decimals.length) continue;
  const vs = [...b.decimals].sort((a, c) => a - c);
  const spread = vs[vs.length - 1] - vs[0];
  const density = b.decimals.length / b.total;
  const bandTight = spread > 0 && spread < vs[0]; // range smaller than magnitude => looks like RLs, not dims
  console.log(`  ${layer}: ${b.decimals.length}/${b.total} decimal, range ${vs[0]}..${vs[vs.length - 1]}${bandTight ? '  << elevation-like band' : ''}`);
  if (density > 0.5 && bandTight && b.decimals.length >= 10) elevCandidates.push({ layer, values: vs, codes: b.others });
}
elevCandidates.sort((a, b) => b.values.length - a.values.length);

// ---------- contour candidates: layers with many multi-vertex open polylines ----------
const polyByLayer = {};
for (const e of entities) {
  if (e.type !== 'LWPOLYLINE' && e.type !== 'POLYLINE') continue;
  const layer = get(e, 8);
  const xs = getAll(e, 10).map(Number), ys = getAll(e, 20).map(Number);
  if (xs.length < 2) continue;
  const closed = (parseInt(get(e, 70) || '0', 10) & 1) === 1;
  const b = polyByLayer[layer] ?? (polyByLayer[layer] = { count: 0, open: 0, verts: 0, polys: [] });
  b.count++; if (!closed) b.open++; b.verts += xs.length;
  b.polys.push(xs.map((x, i) => [x, ys[i]]));
}
const distToPoly = (px, py, pts) => {
  let best = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [x1, y1] = pts[i], [x2, y2] = pts[i + 1];
    const dx = x2 - x1, dy = y2 - y1, l2 = dx * dx + dy * dy;
    let t = l2 ? ((px - x1) * dx + (py - y1) * dy) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    best = Math.min(best, Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy)));
  }
  return best;
};
console.log('\n--- polyline layers (contour candidates = mostly open, many vertices, labels sit ON them) ---');
const contourCandidates = [];
const allElevTexts = elevCandidates.flatMap(c => texts.filter(t => t.layer === c.layer && isDecimal(t.text)));
for (const [layer, b] of Object.entries(polyByLayer)) {
  let onLine = 0;
  const onValues = new Set();
  for (const t of allElevTexts) {
    const v = parseFloat(t.text.replace(',', '.'));
    for (const p of b.polys) if (distToPoly(t.x, t.y, p) < 100) { onLine++; onValues.add(v); break; }
  }
  const avgV = (b.verts / b.count).toFixed(1);
  console.log(`  ${layer}: ${b.count} polylines (${b.open} open, avg ${avgV} verts), ${onLine} elevation texts ON lines`);
  if (b.open > b.count / 2 && onLine >= 2) contourCandidates.push({ layer, values: [...onValues].sort((a, c) => a - c) });
}
// contour interval from labeled values
let interval = null, majorEvery = null;
{
  // mode (most frequent) of adjacent diffs, per pooled label values — robust against a
  // stray near-duplicate label pair that would wreck a min()
  const mode = ds => {
    const h = {};
    ds.forEach(d => { h[d] = (h[d] || 0) + 1; });
    const best = Object.entries(h).sort((a, b) => b[1] - a[1])[0];
    return best ? +best[0] : null;
  };
  const vals = [...new Set(contourCandidates.flatMap(c => c.values))].sort((a, b) => a - b);
  const diffs = vals.slice(1).map((v, i) => +(v - vals[i]).toFixed(3)).filter(d => d > 0);
  interval = mode(diffs);
  if (contourCandidates.length >= 2) {
    const perLayerMode = contourCandidates.map(c => {
      const d = c.values.slice(1).map((v, i) => +(v - c.values[i]).toFixed(3)).filter(x => x > 0);
      return mode(d);
    }).filter(Boolean);
    if (perLayerMode.length) majorEvery = Math.max(...perLayerMode);
  }
  if (interval) console.log(`  -> inferred contour interval ${interval} (major step ${majorEvery ?? 'n/a'}) — confirm visually`);
}

// ---------- marker candidates ----------
console.log('\n--- marker candidates (crosses = paired short LINEs; also POINT/CIRCLE layers) ---');
const markerCandidates = [];
{
  const lineByLayer = {};
  for (const e of entities) {
    if (e.type !== 'LINE') continue;
    const l = { x1: +get(e, 10), y1: +get(e, 20), x2: +get(e, 11), y2: +get(e, 21) };
    (lineByLayer[get(e, 8)] ?? (lineByLayer[get(e, 8)] = [])).push(l);
  }
  for (const [layer, ls] of Object.entries(lineByLayer)) {
    if (ls.length < 10) continue;
    const lens = ls.map(l => Math.hypot(l.x2 - l.x1, l.y2 - l.y1)).sort((a, b) => a - b);
    const med = lens[Math.floor(lens.length / 2)];
    const uniformShort = lens[Math.floor(lens.length * 0.9)] < med * 1.5; // 90% within 1.5x median
    if (!uniformShort) continue;
    // do midpoints pair up (cross style)?
    const mids = ls.map(l => [(l.x1 + l.x2) / 2, (l.y1 + l.y2) / 2]);
    let paired = 0;
    const used = new Array(mids.length).fill(false);
    for (let i = 0; i < mids.length; i++) {
      if (used[i]) continue;
      for (let j = i + 1; j < mids.length; j++) {
        if (used[j]) continue;
        if (Math.hypot(mids[i][0] - mids[j][0], mids[i][1] - mids[j][1]) < med * 0.2) { paired += 2; used[i] = used[j] = true; break; }
      }
    }
    if (paired / ls.length > 0.7) {
      console.log(`  ${layer}: ${ls.length} uniform short LINEs (median ${med.toFixed(0)}), ${paired / 2} coincident-midpoint pairs -> style "line-cross", ~${paired / 2} markers`);
      markerCandidates.push({ layer, style: 'line-cross', count: paired / 2 });
    }
  }
  for (const type of ['POINT', 'CIRCLE']) {
    const cByLayer = {};
    for (const e of entities) if (e.type === type) cByLayer[get(e, 8)] = (cByLayer[get(e, 8)] || 0) + 1;
    for (const [layer, n] of Object.entries(cByLayer)) {
      if (n < 10) continue;
      console.log(`  ${layer}: ${n} ${type}s -> style "${type.toLowerCase()}"`);
      markerCandidates.push({ layer, style: type.toLowerCase(), count: n });
    }
  }
  const nElev = allElevTexts.length;
  markerCandidates.forEach(m => { m.ratio = nElev / Math.max(1, m.count); });
  markerCandidates.sort((a, b) => Math.abs(a.ratio - 1.2) - Math.abs(b.ratio - 1.2)); // best first
  for (const m of markerCandidates) {
    const verdict = m.ratio >= 0.9 && m.ratio <= 1.5 ? 'plausible marker layer' : 'ratio off — probably NOT the survey markers';
    console.log(`    ${m.layer}: ${m.count} markers vs ${nElev} elevation texts (ratio ${m.ratio.toFixed(2)}) — ${verdict}`);
  }
}

// ---------- point-code vocabulary + boundary hints ----------
console.log('\n--- point-code vocabulary (short non-numeric texts on elevation layers) ---');
for (const c of elevCandidates) {
  const codes = Object.entries(c.codes).filter(([k]) => k.length <= 12).sort((a, b) => b[1] - a[1]);
  if (codes.length) console.log(`  ${c.layer}: ${codes.map(([k, v]) => `${k}(${v})`).join(' ')}`);
  console.log(`    review against the non-ground code ledger (INVERT/IL etc. — see global memory "Survey-processing heuristics")`);
}
console.log('\n--- boundary hints (long-LINE layers; bearing/distance texts mark cadastral layers) ---');
{
  const bearingRe = /\d+°\d+/;
  const bearingLayers = new Set(texts.filter(t => bearingRe.test(t.text)).map(t => t.layer));
  if (bearingLayers.size) console.log(`  bearing-text layers: ${[...bearingLayers].join(', ')} (cadastral labels; the lot lines are usually a sibling layer)`);
  const lineLens = {};
  for (const e of entities) {
    if (e.type !== 'LINE') continue;
    const len = Math.hypot(+get(e, 11) - +get(e, 10), +get(e, 21) - +get(e, 20));
    const b = lineLens[get(e, 8)] ?? (lineLens[get(e, 8)] = { n: 0, max: 0 });
    b.n++; b.max = Math.max(b.max, len);
  }
  Object.entries(lineLens).filter(([, b]) => b.max > 5000 && b.n < 40)
    .forEach(([l, b]) => console.log(`  ${l}: ${b.n} lines, longest ${b.max.toFixed(0)} — possible lot/kerb/boundary layer`));
}

// ---------- draft config ----------
if (DRAFT) {
  const draft = {
    _note: 'DRAFT generated by dxf-survey-profile.mjs — every value below is a PROPOSAL from file evidence. Confirm each before use; fill nulls; then drop the .draft suffix.',
    dxf: DXF.replace(/\\/g, '/'),
    units: INSUNITS[unitCode] ?? null,
    layers: {
      elevationText: elevCandidates[0]?.layer ?? null,
      markers: markerCandidates[0]?.layer ?? null,
      markerStyle: markerCandidates[0]?.style ?? null,
      contours: contourCandidates.map(c => c.layer),
    },
    contourGrid: interval ? { interval: interval * 1000, majorEvery: (majorEvery ?? interval * 2) * 1000, _unit: 'model units (assuming values are metres -> stored x1000)' } : null,
    thresholds: { labelOnLine: 100, textToMarker: 2000, continuationGap: 1500, extensionMax: 2600, markerCluster: 50, _note: 'defaults from the first calibrated survey; re-derive if a reference terrain exists' },
    nonGroundCodes: 'INVERT|^IL$',
    excludePoints: [],
    boundary: { mode: 'hull', _note: 'switch to {"mode":"polygon","vertices":[[x,y],...]} once the site boundary is established' },
    terrain: { name: 'Survey (DXF auto)', layerName: 'Survey (DXF)' },
  };
  mkdirSync(dirname(DRAFT), { recursive: true });
  writeFileSync(DRAFT, JSON.stringify(draft, null, 2));
  console.log(`\ndraft config written: ${DRAFT}`);
}
