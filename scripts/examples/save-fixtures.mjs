#!/usr/bin/env node
// Writes synthetic example data: the old-format save fixtures tests/fixtures/save-v70.json and save-v81.json.
/**
 * Both fixtures hold the same invented "Example House" on the invented 18 x 36 m
 * lot of the bundled example survey (scripts/example-survey.mjs, RL 10.00
 * assumed datum), in the save formats of version 70 and version 81. They exist
 * to test the migration chain and the round trips of old saves, so each keeps
 * its own format: v70 has chained walls, flat stair records and unnumbered
 * sheets; v81 has walls split per segment, a typed door with an override, a
 * level view range, stair height relations, a calculated parameter and stamped
 * sheet numbers.
 *
 * The house: a 9 x 12 m ground floor with an upper floor over its rear 7 m
 * under a 30 degree gable roof (ridge north-south), a rear terrace, a detached
 * open pavilion with a 5 degree skillion roof, one internal wall and eight
 * openings. Every coordinate, level, dimension, name, id and note below is made
 * up. The script reads each fixture only for the parts that carry no design
 * (resource libraries, the typed door's object space, the v81 session) and
 * rewrites the rest, so running it again writes the same bytes.
 *
 *   node scripts/examples/save-fixtures.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FIXTURES = path.join(ROOT, 'tests', 'fixtures');

// ---------- the invented site (same ground and lot as scripts/example-survey.mjs) ----------

const ground = (x, y) => 10000 + 0.06 * y - 0.015 * x + 220 * Math.sin(x / 6100) * Math.sin(y / 8300);
const LOT = [
  [0, 0],
  [18000, 0],
  [18000, 36000],
  [0, 36000],
];
const round10 = (v) => Math.round(v / 10) * 10;

// ---------- the invented house (mm) ----------

const P = 'exhs01'; // id stem of every house element
const L0 = 11000; // RL 11.00 ground floor
const L1 = 14000; // RL 14.00 upper floor
const GF_WALL = 2750;
const UF_WALL = 2600;
const PITCH = (30 * Math.PI) / 180;
const PAVILION_PITCH = (5 * Math.PI) / 180;
const PAVILION_BASE = 600; // pavilion slab above level 0, on the rising ground

const rect = (x0, y0, x1, y1) => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

/** Gable roof over the upper floor: 600 mm eaves, 300 mm verges, ridge along y at x = 8500. */
const G = { x0: 3400, x1: 13600, y0: 13700, y1: 21300, ridge: 8500 };

/** Closed-profile solids: [key, name, points, extrusion fields]. */
const SOLIDS = [
  ['gf', 'Ground floor slab', rect(4000, 9000, 13000, 21000), { height: 250 }],
  ['uf', 'Upper floor slab', rect(4000, 14000, 13000, 21000), { height: 250, levelId: 'level-1' }],
  ['terrace', 'Rear terrace', rect(5000, 21000, 12000, 24000), { height: 150, areaClass: 'outdoor' }],
  ['pavilion', 'Pavilion slab', rect(10000, 28000, 15000, 32000), { height: 150, baseOffset: PAVILION_BASE, areaClass: 'outdoor' }],
  [
    'roofw',
    'Roof west 30°',
    rect(G.x0, G.y0, G.ridge, G.y1),
    { roof: true, tilt: { pivot: [G.x0, G.y0], pivotZ: 0, axisDir: [0, G.y1 - G.y0], angle: -PITCH } },
  ],
  [
    'roofe',
    'Roof east 30°',
    rect(G.ridge, G.y0, G.x1, G.y1),
    { roof: true, tilt: { pivot: [G.x1, G.y0], pivotZ: 0, axisDir: [0, G.y1 - G.y0], angle: PITCH } },
  ],
  [
    'roofp',
    'Pavilion roof 5°',
    rect(9600, 27600, 15400, 32400),
    { pavilionRoof: true, tilt: { pivot: [9600, 27600], pivotZ: 0, axisDir: [1, 0], angle: PAVILION_PITCH } },
  ],
];

const buildGeometry = () => {
  const edges = {};
  const profiles = {};
  const extrusions = {};
  for (const [key, name, pts, extra] of SOLIDS) {
    const profileId = `profile_${P}_${key}`;
    const extrusionId = `extrusion_${P}_${key}`;
    const edgeIds = pts.map((_, i) => `edge_${P}_${key}${i + 1}`);
    edgeIds.forEach((id, i) => {
      edges[id] = { id, start: pts[i], end: pts[(i + 1) % pts.length], profileId };
    });
    profiles[profileId] = { id: profileId, name: `${name} outline`, type: 'closedProfile', edgeIds };
    const x = { id: extrusionId, name, type: 'extrudeRegion', outerProfileId: profileId, holeProfileIds: [] };
    if (extra.roof) {
      Object.assign(x, { height: 170, levelId: 'level-1', baseOffset: UF_WALL, areaClass: 'other', roofPlan: true, tilt: extra.tilt });
    } else if (extra.pavilionRoof) {
      Object.assign(x, { height: 120, baseOffset: PAVILION_BASE + 2600, areaClass: 'other', roofPlan: true, tilt: extra.tilt });
    } else {
      Object.assign(x, extra);
    }
    extrusions[extrusionId] = x;
  }
  return { edges, profiles, extrusions };
};

const loop = (pts) => [...pts, pts[0]];
/**
 * Wall chains. Ground floor: anticlockwise from the south-west corner (segments S, E, N, W).
 * Upper floor: clockwise from its south-west corner (W, N, E, S). The internal wall runs east, then north.
 */
const WALLS = [
  { id: `wall_${P}_gf`, name: 'Ground external', baseline: loop([[4000, 9000], [13000, 9000], [13000, 21000], [4000, 21000]]), height: GF_WALL, thickness: 270 },
  { id: `wall_${P}_uf`, name: 'Upper external', baseline: loop([[4000, 14000], [4000, 21000], [13000, 21000], [13000, 14000]]), height: UF_WALL, thickness: 270, levelId: 'level-1' },
  { id: `wall_${P}_int`, name: 'Hall wall', baseline: [[4000, 15500], [9000, 15500], [9000, 21000]], height: GF_WALL, thickness: 110 },
];

const wallRecord = (w, id, name, baseline) => ({
  id,
  name,
  baseline,
  justification: 'center',
  thickness: w.thickness,
  height: w.height,
  ...(w.levelId ? { levelId: w.levelId } : {}),
});

const wallsV70 = () => Object.fromEntries(WALLS.map((w) => [w.id, wallRecord(w, w.id, w.name, w.baseline)]));

/** v81 splits each chained wall into one wall per segment: `<id>`, `<id>.2`, ... */
const segWallId = (wallId, seg) => (seg === 0 ? wallId : `${wallId}.${seg + 1}`);
const wallsV81 = () => {
  const out = {};
  for (const w of WALLS) {
    for (let k = 0; k < w.baseline.length - 1; k++) {
      const id = segWallId(w.id, k);
      out[id] = { ...wallRecord(w, id, `${w.name}.${k + 1}`, [w.baseline[k], w.baseline[k + 1]]), chainId: w.id };
    }
  }
  return out;
};

/** Openings: [idSuffix, wall, segIndex, distance, width, kind, extra]. */
const OPENINGS = [
  ['d1', 'gf', 0, 2500, 920, 'door', {}],
  ['w1', 'gf', 0, 5000, 2100, 'window', { sillHeight: 700, headHeight: 2200 }],
  ['w2', 'gf', 1, 3000, 1500, 'window', { sillHeight: 1000, headHeight: 2200 }],
  ['d2', 'gf', 2, 2000, 3300, 'door', { headHeight: 2200, doorStyle: 'sliding' }],
  ['w3', 'gf', 3, 6500, 900, 'window', { sillHeight: 1200, headHeight: 2200 }],
  ['w4', 'uf', 1, 1500, 1500, 'window', { sillHeight: 800, headHeight: 2100 }],
  ['w5', 'uf', 3, 4000, 2700, 'window', { sillHeight: 800, headHeight: 2100 }],
  ['d3', 'int', 1, 1000, 820, 'door', {}],
];
export const TYPED_DOOR = `opening_${P}_d1`;

const openings = (v81) =>
  Object.fromEntries(
    OPENINGS.map(([s, wall, seg, distance, width, kind, extra]) => {
      const id = `opening_${P}_${s}`;
      const wallId = `wall_${P}_${wall}`;
      const o = { id, wallId: v81 ? segWallId(wallId, seg) : wallId, segIndex: v81 ? 0 : seg, distance, width, kind, ...extra };
      // v81: the front door is typed (the "Door - Typed" object space) with one value overridden.
      if (v81 && id === TYPED_DOOR) Object.assign(o, { typeId: 'space_mwpnp2jp_1', values: { var_mwpnp2ju_b: 30 } });
      return [id, o];
    }),
  );

const STAIR = { id: `stair_${P}_1`, name: 'Stair 1', position: [4500, 16000], rotation: Math.PI / 2 };
const STAIR_PARAMS = { width: 1000, going: 270, risers: 16 };
const stairs = (v81) => ({
  [STAIR.id]: v81
    ? { ...STAIR, builder: 'basic', params: STAIR_PARAMS, baseOffset: 50, topLinked: false, height: 2950 }
    : { ...STAIR, ...STAIR_PARAMS },
});

const levels = (v81) => ({
  'level-0': { id: 'level-0', name: 'Ground', elevation: L0, ...(v81 ? { cutHeight: 1500, viewDepth: 300, viewTop: 2700 } : {}) },
  'level-1': { id: 'level-1', name: 'Upper', elevation: L1 },
});

const V = (s) => `view_${P}_${s}`;
const VIEWS = {
  [V('gf')]: { id: V('gf'), name: 'Ground Plan', kind: 'plan', levelId: 'level-0', scale: 100 },
  [V('uf')]: { id: V('uf'), name: 'Upper Plan', kind: 'plan', levelId: 'level-1', scale: 100 },
  [V('south')]: { id: V('south'), name: 'South Elevation', kind: 'elevation', scale: 100, elevationAxis: 'x' },
  [V('east')]: { id: V('east'), name: 'East Elevation', kind: 'elevation', scale: 100, elevationAxis: 'y' },
  [V('sa')]: { id: V('sa'), name: 'Section A', kind: 'section', scale: 100, sectionLineId: `section_${P}_a` },
};
const SECTION = { id: `section_${P}_a`, name: 'A', a: [2000, 18000], b: [16000, 18000], side: 1, viewId: V('sa') };
const PLAN_CLIP = { outer: rect(1000, 6000, 17000, 34000), holes: [] };

export const SHEET_PLANS = `sheet_${P}_a101`;
export const SHEET_COVER = `sheet_${P}_a000`;
const sheets = (v81) => {
  const n = (i) => (v81 ? { number: String(i) } : {});
  const vp = (id, viewId, sheetRect, i, clip) => ({ id, viewId, sheetRect, ...(clip ? { clip } : {}), ...n(i) });
  return {
    [SHEET_PLANS]: {
      id: SHEET_PLANS,
      name: 'A101 Plans, Elevations + Section',
      size: 'A1',
      titleBlock: { project: 'Example House', address: '1 Example Street, Example Town', drawingNo: 'A101', revision: 'B' },
      viewports: {
        [`vp_${P}_1`]: vp(`vp_${P}_1`, V('gf'), { x: 20, y: 300, w: 300, h: 280 }, 1, PLAN_CLIP),
        [`vp_${P}_2`]: vp(`vp_${P}_2`, V('uf'), { x: 340, y: 300, w: 300, h: 280 }, 2, PLAN_CLIP),
        [`vp_${P}_3`]: vp(`vp_${P}_3`, V('south'), { x: 20, y: 40, w: 260, h: 220 }, 3),
        [`vp_${P}_4`]: vp(`vp_${P}_4`, V('east'), { x: 300, y: 40, w: 260, h: 220 }, 4),
        [`vp_${P}_5`]: vp(`vp_${P}_5`, V('sa'), { x: 580, y: 40, w: 220, h: 220 }, 5),
      },
      ...n(1),
    },
    [SHEET_COVER]: { id: SHEET_COVER, name: 'A000 Cover + Notes', size: 'A3', viewports: {}, masterId: 'space_master_notes', ...n(2) },
  };
};

const ANNOTATIONS = {
  [`sched_${P}_areas`]: { id: `sched_${P}_areas`, kind: 'schedule', position: [22000, 30000], title: 'Area schedule' },
  [`sched_${P}_openings`]: { id: `sched_${P}_openings`, kind: 'schedule', position: [22000, 20000], title: 'Door + window schedule', table: 'openings' },
};

const TERRAINS = {
  [`terrain_${P}_site`]: {
    id: `terrain_${P}_site`,
    name: 'Site',
    boundary: LOT.map(([x, y]) => [x, y, round10(ground(x, y))]),
    points: {},
    contours: {},
    regions: {},
  },
};

const PROJECT_INFO = {
  'pi-name': 'Example House',
  'pi-client': 'Example Client',
  'pi-address': '1 Example Street, Example Town',
  'pi-architect': 'Alex Example',
};
const projectInfo = (old) =>
  Object.fromEntries(Object.entries(old).map(([id, f]) => [id, { ...f, value: PROJECT_INFO[id] ?? f.value }]));

const NOTES = {
  anno_notes_0: { id: 'anno_notes_0', kind: 'text', position: [210, 270], text: 'EXAMPLE HOUSE\n1 Example Street, Example Town\nDesigner: Alex Example', height: 8 },
  anno_notes_1: {
    id: 'anno_notes_1',
    kind: 'text',
    position: [110, 200],
    text: 'GENERAL NOTES\n1. All dimensions in millimetres.\n2. Levels are to an assumed datum.\n3. Invented example project for testing only, not for construction.',
    height: 4.5,
  },
  anno_notes_2: {
    id: 'anno_notes_2',
    kind: 'text',
    position: [110, 120],
    text: 'MATERIALS + FINISHES\nRoof: concrete tile, 30 deg gable\nPavilion roof: polycarbonate, 5 deg skillion\nWalls: rendered masonry\nWindows: aluminium sliding, dark grey\nTerrace: spotted gum decking',
    height: 4.5,
  },
};

// ---------- write ----------

/** Ids an earlier version of these fixtures used for the house; renamed on read so a rerun starts clean. */
const OLD_STEMS = [/msjn30t[tu]/g];

const rewrite = (file, version, trailingNewline) => {
  const p = path.join(FIXTURES, file);
  let text = readFileSync(p, 'utf8');
  for (const re of OLD_STEMS) text = text.replace(re, P);
  const save = JSON.parse(text);
  if (save.version !== version) throw new Error(`${file}: expected version ${version}, found ${save.version}`);
  const v81 = version >= 81;
  const m = save.models.space_model;
  const { edges, profiles, extrusions } = buildGeometry();
  // Replace values in place so every collection keeps its key order in the file.
  Object.assign(m, {
    edges,
    profiles,
    extrusions,
    walls: v81 ? wallsV81() : wallsV70(),
    levels: levels(v81),
    views: VIEWS,
    sectionLines: { [SECTION.id]: SECTION },
    sheets: sheets(v81),
    annotations: ANNOTATIONS,
    terrains: TERRAINS,
    projectInfo: projectInfo(m.projectInfo),
    openings: openings(v81),
    stairs: stairs(v81),
  });
  if (v81) m.sheetOrder = [SHEET_PLANS, SHEET_COVER];
  const notes = save.models.space_master_notes;
  notes.annotations = NOTES;
  notes.projectInfo = projectInfo(notes.projectInfo);
  const out = JSON.stringify(save, null, 2) + (trailingNewline ? '\n' : '');
  if (/msjn30t|sheet_da00/.test(out)) throw new Error(`${file}: an old id survived`);
  writeFileSync(p, out);
  console.log(`wrote ${path.relative(ROOT, p)} (v${version})`);
};

rewrite('save-v70.json', 70, false);
rewrite('save-v81.json', 81, true);
