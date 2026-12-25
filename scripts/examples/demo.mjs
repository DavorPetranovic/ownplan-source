#!/usr/bin/env node
// Writes synthetic example data: the example project (examples/demo.json), an invented house on the invented example survey.
/**
 * "Example House, 1 Example Street, Example Town" (designer Alex Example): a
 * made-up two-storey house on the made-up site of src/state/dxf/example/SURVEY.dxf
 * (written by scripts/example-survey.mjs). Nothing here comes from a real site
 * or building: the lot corners and the ground surface are the survey's own
 * invented values, and every house dimension and level is a round number.
 *
 * The file is a `cad-d-project` save at schema v23 on purpose: the app loads it
 * through the whole migration chain, which tests/docModel.test.ts and
 * tests/docRoundTrip.test.ts exercise. Two spaces: "Model" (terrains, lot
 * boundary, the house as extrusions with subtracted openings, levels, layers,
 * an address label, project info) and "Reference" (the survey DXF as an
 * underlay at its own coordinates, so it lines up with the model, plus two
 * plan views). Deterministic: the same script writes the same bytes.
 *
 *   node scripts/examples/demo.mjs [out.json]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = process.argv[2] ?? path.join(ROOT, 'examples', 'demo.json');
const SURVEY = readFileSync(path.join(ROOT, 'src', 'state', 'dxf', 'example', 'SURVEY.dxf'), 'utf8');

// ---------- the invented site (same values as scripts/example-survey.mjs) ----------

/** Ground level (mm) at plan point (x, y), as drawn by the example survey. */
const ground = (x, y) => 10000 + 0.06 * y - 0.015 * x + 220 * Math.sin(x / 6100) * Math.sin(y / 8300);

/** Lot corners, anticlockwise from the south-west corner (mm), as on the survey. */
const LOT = [
  [0, 0],
  [18000, 0],
  [18000, 36000],
  [0, 36000],
];

/** Neighbouring dwellings, as outlined on the survey. */
const EAST_HOUSE = [[21000, 7000], [29000, 7000], [29000, 19000], [21000, 19000]];
/** The east neighbour's lot, from the shared boundary to an invented rear corner. */
const EAST_LOT = [[18000, 0], [30000, 0], [30000, 36000], [18000, 36000]];

const r1 = (v) => Math.round(v);
const r100 = (v) => Math.round(v / 100) * 100;

const inPoly = (poly, [x, y]) => {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

/** Contours of the ground every 250 mm, cut to the runs that lie inside the lot. */
const contours = () => {
  const X0 = -200, X1 = 18200, Y0 = -200, Y1 = 36200, STEP = 400;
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
    const at = (i0, j0, i1, j1) => {
      const a = z[j0][i0], b = z[j1][i1];
      const t = (level - a) / (b - a);
      return {
        key: `${Math.min(i0, i1)},${Math.min(j0, j1)},${i0 === i1 ? 'v' : 'h'}`,
        p: [X0 + (i0 + (i1 - i0) * t) * STEP, Y0 + (j0 + (j1 - j0) * t) * STEP],
      };
    };
    const segs = [];
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const corners = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]];
        const cross = [];
        for (let k = 0; k < 4; k++) {
          const [ia, ja] = corners[k];
          const [ib, jb] = corners[(k + 1) % 4];
          if ((z[ja][ia] >= level) !== (z[jb][ib] >= level)) cross.push(at(ia, ja, ib, jb));
        }
        if (cross.length === 2) segs.push(cross);
        else if (cross.length === 4) segs.push([cross[0], cross[1]], [cross[2], cross[3]]);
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
      // Every second point is enough at this grid; keep the ends.
      const pts = chain.map((e) => e.p).filter((_, k, a) => k % 2 === 0 || k === a.length - 1);
      // Split into the runs inside the lot.
      let run = [];
      const flush = () => {
        if (run.length >= 3) result.push({ level, pts: run });
        run = [];
      };
      for (const p of pts) {
        if (inPoly(LOT, p)) run.push(p);
        else flush();
      }
      flush();
    }
  }
  return result;
};

// ---------- ids and the model scaffolding ----------

const counters = new Map();
const id = (prefix) => {
  const n = (counters.get(prefix) ?? 0) + 1;
  counters.set(prefix, n);
  return `${prefix}_ex_${n}`;
};

const PENS = {
  'pen-fine': { id: 'pen-fine', name: 'Fine', color: '#000000', weight: 0.13 },
  'pen-medium': { id: 'pen-medium', name: 'Medium', color: '#000000', weight: 0.25 },
  'pen-heavy': { id: 'pen-heavy', name: 'Heavy', color: '#000000', weight: 0.5 },
  'pen-extra': { id: 'pen-extra', name: 'Extra Heavy', color: '#000000', weight: 0.7 },
};
const REF_PENS = {
  'pen-fine': { id: 'pen-fine', name: 'Fine', color: '#1e293b', weight: 0.13 },
  'pen-medium': { id: 'pen-medium', name: 'Medium', color: '#1e293b', weight: 0.25 },
  'pen-heavy': { id: 'pen-heavy', name: 'Heavy', color: '#0f172a', weight: 0.5 },
  'pen-extra': { id: 'pen-extra', name: 'Extra Heavy', color: '#000000', weight: 0.7 },
};

/** A v23 model with the default styles and every collection present. */
const baseModel = (pens) => ({
  version: 5,
  edges: {},
  profiles: {},
  parameters: {},
  links: {},
  glues: {},
  extrusions: {},
  walls: {},
  solidOps: {},
  groups: {},
  layers: {},
  levels: { 'level-0': { id: 'level-0', name: 'Level 0', elevation: 0 } },
  pens,
  lineTypes: {
    'line-solid': { id: 'line-solid', name: 'Solid', segments: [], scale: 'paper', round: 0 },
    'line-dashed': { id: 'line-dashed', name: 'Dashed', segments: [{ dash: 1.5, gap: 1 }], scale: 'paper', round: 0 },
    'line-dotted': { id: 'line-dotted', name: 'Dotted', segments: [{ dash: 0.2, gap: 0.8 }], scale: 'paper', round: 1 },
    'line-center': { id: 'line-center', name: 'Center', segments: [{ dash: 6, gap: 1.5 }, { dash: 1, gap: 1.5 }], scale: 'paper', round: 0 },
    'line-hidden': { id: 'line-hidden', name: 'Hidden', segments: [{ dash: 0.8, gap: 0.7 }], scale: 'paper', round: 0 },
  },
  materials: { 'mat-default': { id: 'mat-default', name: 'Default', color: '#94a3b8', roughness: 0.9, metalness: 0 } },
  fills: {
    'fill-solid': { id: 'fill-solid', name: 'Solid', pattern: 'solid', color: '#cbd5e1' },
    'fill-hatch': { id: 'fill-hatch', name: 'Hatch 45°', pattern: 'hatch45', color: '#475569' },
    'fill-concrete': { id: 'fill-concrete', name: 'Concrete', pattern: 'concrete', color: '#64748b' },
    'fill-earth': { id: 'fill-earth', name: 'Earth', pattern: 'earth', color: '#92765a' },
  },
  hatchPatterns: {
    'hp-grid': { id: 'hp-grid', name: 'Grid', families: [{ angle: 0, spacing: 300 }, { angle: 90, spacing: 300 }] },
    'hp-diagonal-grid': { id: 'hp-diagonal-grid', name: 'Diagonal grid', families: [{ angle: 45, spacing: 250 }, { angle: -45, spacing: 250 }] },
    'hp-timber': { id: 'hp-timber', name: 'Timber', families: [{ angle: 45, spacing: 140 }, { angle: 45, spacing: 140, offset: 45 }] },
    'hp-dashed-45': { id: 'hp-dashed-45', name: 'Dashed 45°', families: [{ angle: 45, spacing: 220, dash: [120, 80] }] },
  },
  views: {},
  sheets: {},
  annotations: {},
  references: {},
  terrains: {},
  projectInfo: {
    'pi-name': { id: 'pi-name', name: 'Project Name', value: '' },
    'pi-client': { id: 'pi-client', name: 'Client', value: '' },
    'pi-address': { id: 'pi-address', name: 'Project Address', value: '' },
    'pi-architect': { id: 'pi-architect', name: 'Architect', value: '' },
  },
  textStyles: { 'text-default': { id: 'text-default', name: 'Default', height: 250, color: '#1e293b' } },
});

// ---------- Model ----------

const m = baseModel(PENS);

m.parameters = {
  param_ex_wall: { id: 'param_ex_wall', name: 'External wall', value: 250, unit: 'mm' },
  param_ex_slab: { id: 'param_ex_slab', name: 'Floor slab', value: 200, unit: 'mm' },
};

const LAYER_BOUNDARIES = 'layer_ex_boundaries';
const LAYER_SITE = 'layer_ex_site';
const LAYER_NEIGHBOUR = 'layer_ex_neighbour';
m.layers = {
  [LAYER_BOUNDARIES]: { id: LAYER_BOUNDARIES, name: 'Boundaries' },
  [LAYER_SITE]: { id: LAYER_SITE, name: 'Site' },
  [LAYER_NEIGHBOUR]: { id: LAYER_NEIGHBOUR, name: 'Neighbour' },
};

// Levels: the survey datum (RL 10.00, assumed) and three storeys of round RLs.
const GROUND_FLOOR = 11000;
const FIRST_FLOOR = 14000;
const ROOF = 16800;
m.levels = {
  'level-0': { id: 'level-0', name: 'DATUM', elevation: 0 },
  level_ex_gf: { id: 'level_ex_gf', name: 'GROUND FLOOR', elevation: GROUND_FLOOR },
  level_ex_ff: { id: 'level_ex_ff', name: 'FIRST FLOOR', elevation: FIRST_FLOOR },
  level_ex_roof: { id: 'level_ex_roof', name: 'ROOF', elevation: ROOF },
};

/** An open polyline profile on level 0, shown on every storey. */
const openPath = (name, pts, style = {}) => {
  const profileId = id('profile');
  const edgeIds = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const edgeId = id('edge');
    m.edges[edgeId] = { id: edgeId, start: pts[i].map(r1), end: pts[i + 1].map(r1), profileId, ...style };
    edgeIds.push(edgeId);
  }
  m.profiles[profileId] = { id: profileId, name, type: 'openPath', edgeIds, levelId: 'level-0', levelScope: 'all' };
  return profileId;
};

/** A closed polygon profile. */
const closedProfile = (name, pts) => {
  const profileId = id('profile');
  const edgeIds = [];
  for (let i = 0; i < pts.length; i++) {
    const edgeId = id('edge');
    m.edges[edgeId] = { id: edgeId, start: pts[i].map(r1), end: pts[(i + 1) % pts.length].map(r1), profileId };
    edgeIds.push(edgeId);
  }
  m.profiles[profileId] = { id: profileId, name, type: 'closedProfile', edgeIds };
  return profileId;
};

const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

/** An extruded region between two absolute heights; optional rectangular holes. */
const solid = (name, outer, base, top, holes = []) => {
  const extrusionId = id('extrusion');
  m.extrusions[extrusionId] = {
    id: extrusionId,
    name,
    type: 'extrudeRegion',
    outerProfileId: closedProfile(`${name} outline`, outer),
    holeProfileIds: holes.map((h, i) => closedProfile(`${name} hole ${i + 1}`, h)),
    height: top - base,
    baseOffset: base,
  };
  return extrusionId;
};

const subtract = (targetId, operatorId) => {
  const opId = id('solidop');
  m.solidOps[opId] = { id: opId, operation: 'subtract', targetId, operatorIds: [operatorId] };
};

// Lot boundary (one polyline per side) and the building setback line, in two groups.
const sides = LOT.map((a, i) => openPath(`Boundary ${i + 1}`, [a, LOT[(i + 1) % LOT.length]], { penId: 'pen-heavy', lineTypeId: 'line-center' }));
const setback = openPath('Building setback', [[900, 30000], [900, 6000], [17100, 6000], [17100, 30000]], { penId: 'pen-fine', lineTypeId: 'line-dashed' });
m.groups = {
  group_ex_lot: { id: 'group_ex_lot', name: 'Lot boundary', transform: { position: [0, 0], rotation: 0 }, memberIds: sides, layerId: LAYER_BOUNDARIES },
  group_ex_setback: { id: 'group_ex_setback', name: 'Setbacks', transform: { position: [0, 0], rotation: 0 }, memberIds: [setback], layerId: LAYER_BOUNDARIES },
};

// The house: an 11 x 12 m ground floor, a first floor over its rear 7 m,
// flat roofs, 250 mm walls and a few openings cut out of the wall rings.
const HX0 = 3500, HX1 = 14500, HY0 = 8000, HY1 = 20000, FY0 = 13000, W = 250;
const gfSlab = solid('Ground floor slab', rect(HX0, HY0, HX1, HY1), GROUND_FLOOR - 500, GROUND_FLOOR);
const gfWalls = solid('Ground floor walls', rect(HX0, HY0, HX1, HY1), GROUND_FLOOR, FIRST_FLOOR - 200, [rect(HX0 + W, HY0 + W, HX1 - W, HY1 - W)]);
const ffSlab = solid('First floor slab', rect(HX0, HY0, HX1, HY1), FIRST_FLOOR - 200, FIRST_FLOOR);
const ffWalls = solid('First floor walls', rect(HX0, FY0, HX1, HY1), FIRST_FLOOR, ROOF, [rect(HX0 + W, FY0 + W, HX1 - W, HY1 - W)]);
const roof = solid('Roof', rect(HX0 - 450, FY0 - 450, HX1 + 450, HY1 + 450), ROOF, ROOF + 300);
void gfSlab; void ffSlab; void roof;

const SILL_GF = GROUND_FLOOR + 900, HEAD_GF = GROUND_FLOOR + 2100;
const SILL_FF = FIRST_FLOOR + 900, HEAD_FF = FIRST_FLOOR + 2100;
const cuts = [
  [gfWalls, 'Front door', rect(7000, HY0 - 100, 7900, HY0 + W + 100), GROUND_FLOOR, HEAD_GF],
  [gfWalls, 'Living window', rect(9500, HY0 - 100, 13000, HY0 + W + 100), SILL_GF, HEAD_GF],
  [gfWalls, 'Rear sliding door', rect(6000, HY1 - W - 100, 9600, HY1 + 100), GROUND_FLOOR, HEAD_GF],
  [gfWalls, 'Kitchen window', rect(HX1 - W - 100, 15000, HX1 + 100, 17400), SILL_GF, HEAD_GF],
  [gfWalls, 'Study window', rect(HX0 - 100, 10000, HX0 + W + 100, 11800), SILL_GF, HEAD_GF],
  [ffWalls, 'Bedroom 1 window', rect(5000, FY0 - 100, 7400, FY0 + W + 100), SILL_FF, HEAD_FF],
  [ffWalls, 'Bedroom 2 window', rect(10000, HY1 - W - 100, 12400, HY1 + 100), SILL_FF, HEAD_FF],
];
for (const [target, name, outline, base, top] of cuts) subtract(target, solid(name, outline, base, top));

// Terrains: the site from the survey's ground surface, the east neighbour's roof and its ground.
const terrainBoundary = (pts, zOf) => pts.map(([x, y]) => [x, y, zOf(x, y)]);
const siteContours = {};
for (const { level, pts } of contours()) {
  const cid = id('contour');
  siteContours[cid] = { id: cid, points: pts.map(([x, y]) => [r1(x), r1(y), level]), closed: false };
}
m.terrains = {
  terrain_ex_site: {
    id: 'terrain_ex_site',
    name: 'Site',
    boundary: terrainBoundary(LOT, (x, y) => r1(ground(x, y))),
    points: {},
    contours: siteContours,
    layerId: LAYER_SITE,
    regions: {},
  },
  terrain_ex_east: {
    id: 'terrain_ex_east',
    name: 'Neighbour roof east',
    boundary: terrainBoundary(EAST_HOUSE, (x, y) => r100(ground(x, y) + 2700)),
    points: {},
    contours: {},
    regions: {},
    layerId: LAYER_NEIGHBOUR,
  },
  terrain_ex_east_lot: {
    id: 'terrain_ex_east_lot',
    name: 'Neighbour ground east',
    boundary: terrainBoundary(EAST_LOT, (x, y) => r1(ground(x, y))),
    points: {},
    contours: {},
    regions: {},
    layerId: LAYER_NEIGHBOUR,
  },
};

m.annotations = {
  text_ex_address: { id: 'text_ex_address', kind: 'text', position: [9000, -9000], text: '{{Project Address}}', styleId: 'text-default', space: 'model' },
};

m.projectInfo = {
  'pi-name': { id: 'pi-name', name: 'Project Name', value: 'Example House' },
  'pi-client': { id: 'pi-client', name: 'Client', value: 'Sam Example' },
  'pi-address': { id: 'pi-address', name: 'Project Address', value: '1 Example Street, Example Town' },
  'pi-architect': { id: 'pi-architect', name: 'Architect', value: 'Alex Example' },
};

// ---------- Reference: the survey DXF at its own coordinates, and two plan views ----------

const ref = baseModel(REF_PENS);
ref.references = {
  ref_example_plan: {
    id: 'ref_example_plan',
    name: 'Survey',
    kind: 'dxf',
    fileName: 'SURVEY.dxf',
    size: SURVEY.length,
    addedAt: 0,
    placement: { x: 0, y: 0, scale: 1, rotation: 0 },
  },
};
ref.views = {
  view_ex_boundaries: { id: 'view_ex_boundaries', name: 'Boundaries', kind: 'plan', levelId: 'level-0', scale: 100, hiddenDxfLayers: {} },
  view_ex_boundaries_plus: { id: 'view_ex_boundaries_plus', name: 'B+', kind: 'plan', levelId: 'level-0', scale: 100 },
};

const project = {
  format: 'cad-d-project',
  version: 23,
  activeSpaceId: 'space_model',
  spaceOrder: ['space_model', 'space_reference'],
  spaces: {
    space_model: { id: 'space_model', name: 'Model', kind: '2d3d', traceRef: { spaceId: 'space_reference', color: '#e08a3c', enabled: false } },
    space_reference: { id: 'space_reference', name: 'Reference', kind: '2d' },
  },
  models: { space_model: m, space_reference: ref },
};

writeFileSync(OUT, JSON.stringify(project, null, 2) + '\n', 'utf8');
const n = (o) => Object.keys(o).length;
console.log(
  `wrote ${path.relative(ROOT, OUT)}: ${n(m.extrusions)} extrusions, ${n(m.solidOps)} solid ops, ` +
    `${n(siteContours)} contours, ${n(m.levels)} levels`,
);
