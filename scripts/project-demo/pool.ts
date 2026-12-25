/**
 * Example project "Pool and deck, 8 Sample Street" (fictional): authored through
 * the real kernel with the headless kit, written as a normal project save to
 * public/project/pool/model.json. The project workspace page
 * (public/project/pool/index.html) links each sheet into this model.
 *
 *   npx vite-node scripts/project-demo/pool.ts
 *
 * Geometry (mm, ground at Z 0): a 15 x 36 m lot, an existing house as a slab
 * with perimeter walls, a deck behind it, an 8 x 4 m pool as a concrete shell
 * below ground with a coping ring, a 1.2 m pool fence with a gate, and a
 * filter enclosure. Every name, address and figure is made up.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createOpening, createPolygonProfile, makeId, type Id, type SceneModel } from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import {
  authorRegion,
  authorSiteTerrain,
  fitElevationViewport,
  fitPlanViewport,
  fitSectionViewport,
  multiSpaceProject,
  newModel,
  rect,
  DEMO_SPACE_ID,
  LEVEL_0_ID,
} from '../repro/kit';

const OUT = path.resolve('public', 'project', 'pool', 'model.json');
const PROJECT = 'Pool and deck (example project)';
const ADDRESS = '8 Sample Street, Exampleville';
const DATE = '20 Nov 2026';

const m = newModel();

// ── Site and existing house.
const SITE_W = 15_000;
const SITE_D = 36_000;
authorSiteTerrain(m, rect(0, 0, SITE_W, SITE_D), 'Lot 8 (example)');

const HOUSE = { x: 2_000, y: 5_000, w: 11_000, d: 12_000 };
authorRegion(m, rect(HOUSE.x, HOUSE.y, HOUSE.w, HOUSE.d), 'Existing house', { height: 200 });

const wall = (baseline: Vec2[], name: string, thickness: number, height: number, levelId?: Id): Id => {
  const id = makeId('wall');
  m.walls[id] = { id, name, baseline, justification: 'center', thickness, height, ...(levelId ? { levelId } : {}) };
  return id;
};
const loop = (x: number, y: number, w: number, d: number): Vec2[] => [
  [x, y],
  [x + w, y],
  [x + w, y + d],
  [x, y + d],
  [x, y],
];
const houseWall = wall(loop(HOUSE.x, HOUSE.y, HOUSE.w, HOUSE.d), 'Existing house walls', 240, 2_700);
createOpening(m, { wallId: houseWall, segIndex: 0, distance: 5_000, width: 1_000, kind: 'door' });
createOpening(m, { wallId: houseWall, segIndex: 2, distance: 3_000, width: 2_700, kind: 'door' }); // rear doors to the deck
createOpening(m, { wallId: houseWall, segIndex: 2, distance: 8_000, width: 1_800, kind: 'window', sillHeight: 900, headHeight: 2_100 });

// ── Deck between the house and the pool.
const DECK = { x: 2_000, y: 17_000, w: 11_000, d: 4_800 };
const deck = authorRegion(m, rect(DECK.x, DECK.y, DECK.w, DECK.d), 'Timber deck', { height: 150 });
m.extrusions[deck].areaClass = 'outdoor';

// ── Pool: a concrete shell below ground, on its own level.
const POOL = { x: 3_500, y: 24_000, w: 8_000, d: 4_000 };
const SHELL_T = 200;
const POOL_DEPTH = 1_500;
const LEVEL_POOL = 'level-pool' as Id;
m.levels[LEVEL_POOL] = { id: LEVEL_POOL, name: 'Pool floor', elevation: -(POOL_DEPTH + SHELL_T) };
authorRegion(
  m,
  rect(POOL.x - SHELL_T, POOL.y - SHELL_T, POOL.w + 2 * SHELL_T, POOL.d + 2 * SHELL_T),
  'Pool floor slab',
  { height: SHELL_T, levelId: LEVEL_POOL },
);
wall(
  loop(POOL.x - SHELL_T / 2, POOL.y - SHELL_T / 2, POOL.w + SHELL_T, POOL.d + SHELL_T),
  'Pool shell walls',
  SHELL_T,
  POOL_DEPTH + SHELL_T,
  LEVEL_POOL,
);

// Coping: a 500 mm ring at ground level around the water.
const COPING_W = 500;
const coping = authorRegion(
  m,
  rect(POOL.x - COPING_W, POOL.y - COPING_W, POOL.w + 2 * COPING_W, POOL.d + 2 * COPING_W),
  'Pool coping',
  { height: 40 },
);
m.extrusions[coping].holeProfileIds = [createPolygonProfile(m, rect(POOL.x, POOL.y, POOL.w, POOL.d), 'Pool water line')];
m.extrusions[coping].areaClass = 'outdoor';

// ── Pool fence (1.2 m) with a gate from the deck side, and the filter enclosure.
const FENCE = { x: 1_500, y: 22_300, w: 12_000, d: 7_700 };
const fence = wall(loop(FENCE.x, FENCE.y, FENCE.w, FENCE.d), 'Pool fence', 50, 1_200);
createOpening(m, { wallId: fence, segIndex: 0, distance: 6_000, width: 1_000, kind: 'door', headHeight: 1_200 });
const filter = authorRegion(m, rect(11_000, 31_000, 2_200, 1_500), 'Filter enclosure', { height: 1_200 });
m.extrusions[filter].areaClass = 'other';

// ── Labels, dimensions and the area schedule.
const addLabel = (position: Vec2, text: string): void => {
  const id = makeId('anno');
  m.annotations[id] = { id, kind: 'text', position, text, levelId: LEVEL_0_ID } as (typeof m.annotations)[string];
};
addLabel([HOUSE.x + HOUSE.w / 2, HOUSE.y + HOUSE.d / 2], 'EXISTING HOUSE');
addLabel([DECK.x + DECK.w / 2, DECK.y + DECK.d / 2], 'DECK');
addLabel([POOL.x + POOL.w / 2, POOL.y + POOL.d / 2], 'POOL 8.0 x 4.0');
addLabel([12_100, 31_750], 'FILTER');
const addDim = (a: Vec2, b: Vec2, offset: number): void => {
  const id = makeId('anno');
  m.annotations[id] = { id, kind: 'dimension', dimType: 'aligned', a: { point: a }, b: { point: b }, offset };
};
addDim([POOL.x, POOL.y + POOL.d], [POOL.x + POOL.w, POOL.y + POOL.d], 1_400);
addDim([POOL.x + POOL.w, POOL.y], [POOL.x + POOL.w, POOL.y + POOL.d], -1_400);
addDim([POOL.x + POOL.w, POOL.y + POOL.d], [SITE_W, POOL.y + POOL.d], 2_600); // pool to east boundary
const SCHED_AT: Vec2 = [20_000, 30_000];
const schedId = makeId('sched');
m.annotations[schedId] = { id: schedId, kind: 'schedule', position: SCHED_AT, title: 'Area schedule' };

// ── Views.
const addView = (view: Omit<SceneModel['views'][string], 'id'>): Id => {
  const id = makeId('view');
  m.views[id] = { id, ...view } as SceneModel['views'][string];
  return id;
};
const vSite = addView({ name: 'Site plan', kind: 'plan', levelId: LEVEL_0_ID, scale: 200 });
const vPool = addView({ name: 'Pool and deck plan', kind: 'plan', levelId: LEVEL_0_ID, scale: 100 });
const vSched = addView({ name: 'Schedules', kind: 'plan', levelId: LEVEL_0_ID, scale: 100 });
const vSection = addView({ name: 'Section A', kind: 'section', scale: 50 });
const sectionId = makeId('section');
m.sectionLines[sectionId] = {
  id: sectionId,
  name: 'A',
  a: [1_000, POOL.y + POOL.d / 2],
  b: [14_000, POOL.y + POOL.d / 2],
  side: 1,
  viewId: vSection,
};
m.views[vSection].sectionLineId = sectionId;
const vElev = addView({ name: 'Pool fence elevation', kind: 'elevation', scale: 100, elevationAxis: 'x', groundAt: FENCE.y });

// ── Sheets (A3, 420 x 297, paper origin bottom-left).
type Rect = { x: number; y: number; w: number; h: number };
type Clip = { outer: Vec2[]; holes: Vec2[][] };
const sheet = (drawingNo: string, title: string, revision: string, place: (add: (viewId: Id, r: Rect, clip?: Clip) => void) => void): void => {
  const id = makeId('sheet');
  const viewports: SceneModel['sheets'][string]['viewports'] = {};
  place((viewId, sheetRect, clip) => {
    const vpId = makeId('vp');
    viewports[vpId] = { id: vpId, viewId, sheetRect, ...(clip ? { clip } : {}) };
  });
  m.sheets[id] = {
    id,
    name: `${drawingNo} ${title}`,
    size: 'A3',
    titleBlock: { project: PROJECT, address: ADDRESS, drawingNo, revision, date: DATE },
    viewports,
  };
};
const must = <T>(v: T | null, what: string): T => {
  if (!v) throw new Error(`${what} has nothing to draw`);
  return v;
};

sheet('A-001', 'Site plan', 'B', (add) => {
  const f = must(fitPlanViewport(m, LEVEL_0_ID, 200, rect(-1_000, -1_000, SITE_W + 2_000, SITE_D + 2_000), [60, 60]), 'site plan');
  add(vSite, f.sheetRect, f.clip);
});
sheet('A-100', 'Pool and deck plan', 'B', (add) => {
  const f = must(fitPlanViewport(m, LEVEL_0_ID, 100, rect(-500, 16_000, SITE_W + 1_000, 17_500), [60, 70]), 'pool plan');
  add(vPool, f.sheetRect, f.clip);
});
sheet('A-200', 'Sections', 'A', (add) => {
  add(vSection, must(fitSectionViewport(m, sectionId, 50, [60, 120]), 'section A'));
});
sheet('A-300', 'Pool barrier details', 'A', (add) => {
  const e = fitElevationViewport(m, 'x', 100, [60, 120], 4, FENCE.y);
  if (e) add(vElev, e);
});
sheet('A-900', 'Schedule of areas', 'A', (add) => {
  const f = must(fitPlanViewport(m, LEVEL_0_ID, 100, rect(SCHED_AT[0] - 500, SCHED_AT[1] - 9_000, 9_000, 10_000), [60, 120]), 'schedule');
  add(vSched, f.sheetRect, f.clip);
});

const json = multiSpaceProject([{ space: { id: DEMO_SPACE_ID, name: 'Model', kind: '2d3d' }, model: m }], DEMO_SPACE_ID);
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, json, 'utf8');
console.log(
  `pool example -> ${OUT} (${json.length} bytes): ${Object.keys(m.walls).length} walls, ${Object.keys(m.extrusions).length} solids, ${Object.keys(m.views).length} views, ${Object.keys(m.sheets).length} sheets`,
);
