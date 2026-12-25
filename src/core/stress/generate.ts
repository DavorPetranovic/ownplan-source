/**
 * Stress test projects (PLAT-STRESS): one seeded, size-parametric generator that builds a
 * whole project through the headless creators, so each run builds the same
 * model and a new element kind joins here, not in a hand-made file.
 *
 * Sizes are parameter sets ({@link STRESS_SIZES}): 'medium' is a two-storey
 * house on a sloping site, 'large' a six-storey apartment block. Both share
 * one plan scheme: a rectangle of external walls, a spine wall (medium) or a
 * corridor (large) along it, cross partitions cutting each side into cells,
 * a room per cell, windows on the facades and doors into every cell.
 *
 * Door and window types and catalog objects live in src/state (the catalog
 * kits and registries), which core must not import. They come in through the
 * optional {@link StressCatalog}: src/state/stress/catalog.ts implements it.
 * Without one, openings are plain (untyped) holes and no objects are placed.
 *
 * Ids are seeded: the whole build runs under {@link withIdSource}, so the
 * same size and seed serialise to the same bytes on every run.
 */
import {
  LEVEL_0_ID,
  PAPER_SIZES_MM,
  type Annotation,
  type Id,
  type RoomFinishes,
  type SceneModel,
  type ScheduleTable,
  type TerrainContour,
  type TerrainRegion,
  type SurfaceClass,
  type SiteWallKind,
} from '../types';
import type { Vec2 } from '../geometry/vec2';
import { freeDrawingRect, rectOffPaper } from '../layout/drawings';
import { planPlacementOrigin } from '../layout/contentBounds';
import { drawingCenter } from '../layout/drawingPlacement';
import { buildSectionDrawingContent } from '../view/sectionScene';
import { createPolygonProfile, createWall, emptyModel, ensureTerrainRegionProfile, makeId, withIdSource } from '../model';
import { createOpening } from '../wall/openings';
import { createStair } from '../stair';
import { createRoom } from '../rooms';
import { enclosedRegionAt } from '../wall/enclosure';
import { createRoof } from '../roofs/element';
import { createRailing, railingOnSlabSpec, railingOnStairSpec } from '../railings';
import { createStructuralMember } from '../structural';
import { syncSlabHeights } from '../slabs';
import { addFourElevations } from '../view/elevations';
import { recomputeCalculatedParameters } from '../parameters';
import { fitStairsToSites } from '../stairs/edit';
import { pruneOrphanElementTags } from '../annotation/annoKit';
import { propagateMemberVariables, repositionMembers } from '../objectMembers';
import { resolveModel } from '../solver/resolve';
import { settleWallHosts } from '../objectTypes/wallHost';
import { addLinkCoverage, FITOUT_EXTRUSION_NAMES } from './linkCoverage';

export type StressSize = 'medium' | 'large';

/** What a door or window is for; the catalog picks a type per role. */
export type StressOpeningRole = 'entry' | 'interior' | 'patio' | 'window';

/** What a catalog object is for; the catalog picks a type per role. */
export type StressObjectRole =
  | 'sofa'
  | 'dining'
  | 'bed'
  | 'kitchen-sink'
  | 'cooktop'
  | 'fridge'
  | 'basin'
  | 'wc'
  | 'shower'
  | 'bath'
  | 'tree'
  | 'shrub';

/** The door, window and object types a generator run can use (implemented in src/state/stress/catalog.ts). */
export interface StressCatalog {
  /**
   * The size an opening of `role` is made at, fitted into its type's range
   * (`variant` picks among the types of that role). Null = no type for it:
   * the generator then makes a plain opening at the size it asked for.
   */
  fitOpening(role: StressOpeningRole, variant: number, want: { width: number; height: number }): { width: number; height: number; sill: number } | null;
  /** Give opening `openingId` of `m` the type of `role` / `variant` (writes the type snapshot into `m`). */
  stampOpening(m: SceneModel, openingId: Id, role: StressOpeningRole, variant: number): void;
  /** Plan size (mm) of the object type of `role` / `variant`, or null when the catalog has none. */
  objectSize(role: StressObjectRole, variant: number): { width: number; depth: number } | null;
  /**
   * Place one object of `role` / `variant` into `m` (a placed object group;
   * `at` is its origin, `rotation` radians). Returns the group id or null.
   */
  placeObject(m: SceneModel, role: StressObjectRole, variant: number, at: Vec2, rotation: number, levelId: Id): Id | null;
  /**
   * Stage 17 (scale-out): an imported model (a heavy asset from a large imported model library) to place
   * instead of the catalog object of `role` / `variant`; returns the imported
   * model's id, or null to place the catalog object. Absent = never. `place`
   * says what `at` is: the middle of the model's back edge (it faces local +y
   * before `rotation`, as a catalog object does) or its plan centre, and the
   * height its base stands on (absent: the back edge, on the level).
   */
  placeImported?(m: SceneModel, role: StressImportRole, variant: number, at: Vec2, rotation: number, levelId: Id, place?: StressImportPlace): Id | null;
  /**
   * Plan size (mm, width along local x, depth along local y) of the imported
   * model {@link placeImported} would place for `role` / `variant`, or null
   * when it has none. Present only with imported models.
   */
  importedSize?(role: StressImportRole, variant: number): { width: number; depth: number } | null;
}

/** Where an imported model's anchor is and the height its base stands on. */
export interface StressImportPlace {
  anchor: 'back' | 'centre';
  z: number;
}

/** Car park dimensions (mm): bay width and length, and the aisle between the two rows. */
export const CAR_BAY: { width: number; length: number; aisle: number } = { width: 2500, length: 5400, aisle: 6200 };
/** Bays per row of the stress car park; every fourth bay stays empty. */
const CAR_BAYS_PER_ROW = 8;

/** What an imported stress model stands for: a catalog object role, or a car parked in front of the building. */
export type StressImportRole = StressObjectRole | 'car';

/** The knobs of one size. Every length in mm. */
export interface StressParams {
  storeys: number;
  storeyHeight: number;
  /** Building plate line: width (x) and depth (y). */
  footprint: [number, number];
  /** Cells per side of the spine (front and back), drawn per side from this range. */
  bays: [number, number];
  /** Corridor width; 0 = a single spine wall (a house). */
  corridor: number;
  /** Where the spine sits, as a fraction of the depth (a house; ignored with a corridor). */
  spine: [number, number];
  /** Split each cell with a bathroom (two walls and a door). */
  bathrooms: boolean;
  /** Windows per cell on its facade. */
  windowsPerCell: number;
  extThickness: number;
  partThickness: number;
  /** Fraction of the cell's furniture set placed (1 = all of it). */
  furniture: number;
  /** Trees and shrubs on the site. */
  landscape: number;
  /** A deck at the back (house) or a balcony per upper cell (apartments). */
  outdoor: 'deck' | 'balconies';
  /** Sheets in the set: one plan per storey, two elevation sheets, then enlarged cell plans. */
  sheets: number;
  paper: 'A3' | 'A1';
  /** Ground fall across the site, rise over run along +y. */
  slope: number;
}

export const STRESS_SIZES: Record<StressSize, StressParams> = {
  medium: {
    storeys: 2,
    storeyHeight: 3000,
    footprint: [20000, 12000],
    bays: [4, 4],
    corridor: 0,
    spine: [0.45, 0.55],
    bathrooms: false,
    windowsPerCell: 1,
    extThickness: 300,
    partThickness: 100,
    furniture: 1,
    landscape: 30,
    outdoor: 'deck',
    sheets: 4,
    paper: 'A3',
    slope: 1 / 15,
  },
  large: {
    storeys: 6,
    storeyHeight: 3100,
    footprint: [60000, 18000],
    bays: [7, 8],
    corridor: 1800,
    spine: [0.5, 0.5],
    bathrooms: true,
    windowsPerCell: 1,
    extThickness: 300,
    partThickness: 110,
    furniture: 1,
    landscape: 60,
    outdoor: 'balconies',
    sheets: 40,
    paper: 'A1',
    slope: 1 / 25,
  },
};

/** mulberry32: a small seeded PRNG, uniform in [0, 1). */
const seededRandom = (seed: number): (() => number) => {
  let a = seed >>> 0 || 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/** Seeded ids: `<prefix>_s<n>` in creation order, so a run is byte-identical to the last. */
export const seededIdSource = (): ((prefix: string) => Id) => {
  let n = 0;
  return (prefix) => `${prefix}_s${(n++).toString(36)}`;
};

/**
 * The store's commit pipeline, minus the parts that need a store (history,
 * glue, the refused-edit notice): calculated parameters, stair fitting, tag
 * pruning, member variables and placements, the link solver and wall hosting
 * (every wall-mount object counts as new, so each hosts on its nearest face).
 */
export const settleStressModel = (m: SceneModel): SceneModel => {
  m.parameters = recomputeCalculatedParameters(m.parameters);
  fitStairsToSites(m);
  const tagged = pruneOrphanElementTags(m);
  const edited = propagateMemberVariables(tagged);
  const next = repositionMembers(resolveModel(edited));
  return settleWallHosts({ ...next, groups: {} }, next);
};

/** One room-sized piece of a storey plan. */
interface Cell {
  side: 'front' | 'back';
  index: number;
  x0: number;
  x1: number;
  /** y of the facade wall line and of the spine or corridor wall line. */
  yFacade: number;
  ySpine: number;
}

/** Room uses, in the order a storey hands them out. */
type CellUse = 'living' | 'kitchen' | 'dining' | 'study' | 'laundry' | 'bedroom' | 'bathroom' | 'unit';

const USE_NAMES: Record<CellUse, string> = {
  living: 'Living',
  kitchen: 'Kitchen',
  dining: 'Dining',
  study: 'Study',
  laundry: 'Laundry',
  bedroom: 'Bedroom',
  bathroom: 'Bathroom',
  unit: 'Living and kitchen',
};

/** The objects a use gets: wall-mount ones along its walls, free ones in the middle. */
const USE_OBJECTS: Record<CellUse, { role: StressObjectRole; wall: boolean }[]> = {
  living: [
    { role: 'sofa', wall: true },
    { role: 'sofa', wall: true },
  ],
  kitchen: [
    { role: 'kitchen-sink', wall: true },
    { role: 'cooktop', wall: true },
    { role: 'fridge', wall: true },
  ],
  dining: [{ role: 'dining', wall: false }],
  study: [{ role: 'sofa', wall: true }],
  laundry: [{ role: 'kitchen-sink', wall: true }],
  bedroom: [
    { role: 'bed', wall: true },
    { role: 'sofa', wall: true },
  ],
  bathroom: [
    { role: 'basin', wall: true },
    { role: 'wc', wall: true },
    { role: 'shower', wall: true },
    { role: 'bath', wall: true },
  ],
  unit: [
    { role: 'sofa', wall: true },
    { role: 'kitchen-sink', wall: true },
    { role: 'cooktop', wall: true },
    { role: 'fridge', wall: true },
    { role: 'dining', wall: false },
  ],
};

/** Plan sizes used when there is no catalog (and to space objects along a wall). */
const FALLBACK_SIZE: Record<StressObjectRole, { width: number; depth: number }> = {
  sofa: { width: 2100, depth: 900 },
  dining: { width: 1800, depth: 1850 },
  bed: { width: 1630, depth: 2130 },
  'kitchen-sink': { width: 900, depth: 600 },
  cooktop: { width: 600, depth: 600 },
  fridge: { width: 900, depth: 700 },
  basin: { width: 500, depth: 420 },
  wc: { width: 400, depth: 700 },
  shower: { width: 900, depth: 900 },
  bath: { width: 1675, depth: 760 },
  tree: { width: 3000, depth: 3000 },
  shrub: { width: 1000, depth: 1000 },
};

/** Objects tall enough to reach a window sill: they keep clear of windows as well as doors. */
const TALL_OBJECTS: ReadonlySet<StressObjectRole> = new Set<StressObjectRole>(['fridge']);
/** Room (mm) kept between an object along a wall and the side of an opening in that wall. */
const OPENING_CLEAR = 300;

const FINISHES: Record<CellUse, RoomFinishes> = {
  living: { floor: 'Timber', walls: 'Paint', ceiling: 'Plasterboard' },
  kitchen: { floor: 'Tiles', walls: 'Paint', ceiling: 'Plasterboard' },
  dining: { floor: 'Timber', walls: 'Paint', ceiling: 'Plasterboard' },
  study: { floor: 'Carpet', walls: 'Paint', ceiling: 'Plasterboard' },
  laundry: { floor: 'Tiles', walls: 'Tiles', ceiling: 'Plasterboard' },
  bedroom: { floor: 'Carpet', walls: 'Paint', ceiling: 'Plasterboard' },
  bathroom: { floor: 'Tiles', walls: 'Tiles', ceiling: 'Moisture resistant board' },
  unit: { floor: 'Timber', walls: 'Paint', ceiling: 'Plasterboard' },
};

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

/** Every schedule table, in the order they stand beside the plan. */
const SCHEDULE_TABLES: ScheduleTable[] = [
  'openings',
  'rooms',
  'finishes',
  'area',
  'roofCatchment',
  'cutFill',
  'wallTypes',
  'keynotes',
  'drawings',
  'planting',
  'materials',
];

/**
 * Build the stress project of `size` from `seed` (same inputs, same bytes).
 * `catalog` supplies door and window types and catalog objects; without it
 * openings are plain and no objects are placed.
 */
export const generateStressModel = (size: StressSize, seed = 1, catalog?: StressCatalog, onProgress?: StressProgress): SceneModel =>
  withIdSource(seededIdSource(), () => build(STRESS_SIZES[size], seed, catalog, onProgress));

/** Progress of a run: `step` is 'storeys', 'rooms', 'objects' or 'settle'; reported per storey and about every 10 % of the rest. */
export type StressProgress = (step: string, done: number, total: number) => void;

const build = (p: StressParams, seed: number, catalog: StressCatalog | undefined, onProgress?: StressProgress): SceneModel => {
  /** Report `done` of `total` when it crosses a tenth (and at the end). */
  const tick = (step: string, done: number, total: number): void => {
    if (!onProgress || total === 0) return;
    const tenth = Math.max(1, Math.floor(total / 10));
    if (done === total || done % tenth === 0) onProgress(step, done, total);
  };
  const rnd = seededRandom(seed);
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];
  const between = (a: number, b: number): number => a + (b - a) * rnd();
  const round = (v: number, step = 50): number => Math.round(v / step) * step;

  const m = emptyModel();
  const [W, D] = p.footprint;
  const H = p.storeyHeight;
  const T = p.extThickness;
  const t = p.partThickness;

  // --- Storeys. ---
  const levelIds: Id[] = [LEVEL_0_ID];
  m.levels[LEVEL_0_ID] = { ...m.levels[LEVEL_0_ID], name: 'Ground floor' };
  for (let i = 1; i < p.storeys; i++) {
    const id = makeId('level');
    m.levels[id] = { id, name: i === 1 ? 'First floor' : `Level ${i}`, elevation: i * H };
    levelIds.push(id);
  }

  // --- Materials and slab types. ---
  const mat = (name: string, color: string): Id => {
    const id = makeId('mat');
    m.materials[id] = { id, name, color, roughness: 0.8, metalness: 0 };
    return id;
  };
  const render = mat('Render', '#e9e4da');
  const roofTiles = mat('Roof tiles', '#7d4a36');
  const tiles = mat('Tiles', '#c9b79c');
  const screed = mat('Screed', '#bdbdbd');
  const concrete = mat('Concrete', '#8a8f98');
  const timber = mat('Timber', '#b07a45');
  const plaster = mat('Plaster', '#e8e2d6');
  const lawn = mat('Lawn', '#7fa45a');
  const paving = mat('Paving', '#b8b2a7');
  const bed = mat('Garden bed', '#5e7d3a');
  m.slabTypes = m.slabTypes ?? {};
  const groundType = makeId('slabtype');
  m.slabTypes[groundType] = {
    id: groundType,
    name: 'Ground slab 300',
    layers: [
      { name: 'Tiles', materialId: tiles, thickness: 20 },
      { name: 'Screed', materialId: screed, thickness: 50 },
      { name: 'Concrete', materialId: concrete, thickness: 230 },
    ],
  };
  const floorType = makeId('slabtype');
  m.slabTypes[floorType] = {
    id: floorType,
    name: 'Suspended floor 250',
    layers: [
      { name: 'Timber', materialId: timber, thickness: 20 },
      { name: 'Concrete', materialId: concrete, thickness: 200 },
      { name: 'Plaster', materialId: plaster, thickness: 30 },
    ],
  };

  // --- A plain parameter every building wall takes its height from, so the
  // measuring driver's "change a variable" edit has something to drive. ---
  const wallHeightParam = makeId('param');
  m.parameters[wallHeightParam] = { id: wallHeightParam, name: 'Storey wall height', value: H, unit: 'mm' };

  // The deck behind the house (ground floor only), also cut out of the terrain.
  const deckX0 = round(W * 0.3);
  const deckX1 = round(W * 0.7);
  const DECK_DEPTH = 3000;

  // --- The plan scheme, shared by every storey (stacked walls). ---
  const spineY = p.corridor > 0 ? D / 2 : round(D * between(p.spine[0], p.spine[1]));
  const yA = p.corridor > 0 ? D / 2 - p.corridor / 2 : spineY; // front side's inner wall line
  const yB = p.corridor > 0 ? D / 2 + p.corridor / 2 : spineY; // back side's inner wall line
  const cutsOf = (): number[] => {
    const n = Math.round(between(p.bays[0], p.bays[1] + 0.999) - 0.5);
    const bays = Math.max(1, Math.min(p.bays[1], Math.max(p.bays[0], n)));
    const pitch = W / bays;
    const cuts: number[] = [];
    for (let i = 1; i < bays; i++) cuts.push(round(i * pitch + between(-0.15, 0.15) * pitch));
    return cuts;
  };
  const frontCuts = cutsOf();
  const backCuts = cutsOf();
  const cellsOf = (side: 'front' | 'back', cuts: number[]): Cell[] => {
    const xs = [0, ...cuts, W];
    return xs.slice(0, -1).map((x0, i) => ({
      side,
      index: i,
      x0,
      x1: xs[i + 1],
      yFacade: side === 'front' ? 0 : D,
      ySpine: side === 'front' ? yA : yB,
    }));
  };
  const cells = [...cellsOf('front', frontCuts), ...cellsOf('back', backCuts)];

  // Uses per storey: the house hands out a ground floor and bedrooms upstairs;
  // the apartments make every cell a unit (with its bathroom split off).
  const housePlan = (storey: number): CellUse[] => {
    const ground: CellUse[] = ['living', 'kitchen', 'dining', 'study', 'laundry', 'bathroom', 'living', 'bedroom'];
    const upper: CellUse[] = ['bedroom', 'bedroom', 'bathroom', 'bedroom', 'study', 'bedroom', 'bathroom', 'bedroom'];
    const pool = [...(storey === 0 ? ground : upper)];
    // A seeded shuffle, so a different seed moves the rooms around.
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    return cells.map((_, i) => pool[i % pool.length]);
  };

  // The stair: in the corridor (apartments, one flight per storey) or in the
  // widest front cell of the house.
  const widest = cells.filter((c) => c.side === 'front').reduce((a, c) => (c.x1 - c.x0 > a.x1 - a.x0 ? c : a));
  // House: 1.3 m off the spine, leaving a landing strip for the cell door; apartments: up the corridor from its west end.
  const stairAt: Vec2 = p.corridor > 0 ? [600, D / 2] : [widest.x0 + t / 2 + 400, yA - t / 2 - 1500];
  const STAIR_RISERS = Math.round(H / 175);
  const STAIR_GOING = 250;
  const stairRun = (STAIR_RISERS - 1) * STAIR_GOING;

  const wallTag = (wallId: Id, at: Vec2, levelId: Id): void => tag({ kind: 'wall', id: wallId }, at, levelId);
  const tag = (target: { kind: 'wall' | 'opening' | 'room' | 'roof' | 'stair'; id: Id }, at: Vec2, levelId: Id): void => {
    const id = makeId('etag');
    m.annotations[id] = { id, kind: 'elementTag', target, position: [at[0], at[1]], levelId } as Annotation;
  };

  /** Openings already on a wall (local spans), so a new one finds a free slot. */
  const spans = new Map<Id, [number, number][]>();
  /**
   * Openings on the horizontal walls in world x, per storey and wall line
   * (`<levelId>|<y>`), so furniture along a wall keeps clear of them.
   */
  const lineOpenings = new Map<string, { x0: number; x1: number; kind: 'door' | 'window' }[]>();
  const lineKey = (levelId: Id, y: number): string => `${levelId}|${y}`;
  let openingCount = 0;
  const addOpening = (
    wallId: Id,
    len: number,
    centre: number,
    role: StressOpeningRole,
    want: { width: number; height: number; sill: number },
    tagAt: (d: number) => Vec2,
    levelId: Id,
  ): Id | null => {
    const variant = openingCount++;
    const fit = catalog?.fitOpening(role, variant, want) ?? null;
    const size = fit ?? want;
    const width = size.width;
    const taken = spans.get(wallId) ?? [];
    // Try the asked-for centre, then slide either way in 300 mm steps.
    for (const shift of [0, 300, -300, 600, -600, 900, -900, 1200, -1200, 1500, -1500]) {
      const d = Math.round(Math.min(Math.max(centre + shift - width / 2, 200), len - width - 200));
      if (d < 0 || d + width > len) continue;
      if (taken.some(([a, b]) => d < b + 150 && d + width > a - 150)) continue;
      const kind = role === 'window' ? 'window' : 'door';
      const id = createOpening(m, {
        wallId,
        segIndex: 0,
        distance: d,
        width,
        kind,
        sillHeight: kind === 'window' ? size.sill : 0,
        headHeight: size.sill + size.height,
      });
      if (!id) continue;
      if (fit) catalog!.stampOpening(m, id, role, variant);
      taken.push([d, d + width]);
      spans.set(wallId, taken);
      const [a, b] = [m.walls[wallId].baseline[0], m.walls[wallId].baseline[m.walls[wallId].baseline.length - 1]];
      if (a[1] === b[1]) {
        const dir = Math.sign(b[0] - a[0]);
        const xa = a[0] + dir * d;
        const xb = a[0] + dir * (d + width);
        const key = lineKey(levelId, a[1]);
        lineOpenings.set(key, [...(lineOpenings.get(key) ?? []), { x0: Math.min(xa, xb), x1: Math.max(xa, xb), kind }]);
      }
      tag({ kind: 'opening', id }, tagAt(d + width / 2), levelId);
      return id;
    }
    return null;
  };

  const planViewIds: Id[] = [];
  /** `spineFrom`: where furniture along the spine face may start (past an apartment's bathroom). */
  const roomCells: { cell: Cell; levelId: Id; use: CellUse; seed: Vec2; spineFrom?: number }[] = [];

  for (let s = 0; s < p.storeys; s++) {
    const levelId = levelIds[s];
    const wall = (a: Vec2, b: Vec2, name: string, thickness: number): Id => {
      const id = createWall(m, [a, b], name, { levelId, thickness });
      m.walls[id].height = H;
      m.walls[id].heightParameterId = wallHeightParam;
      if (thickness === T) m.walls[id].materialId = render;
      // A wall tag beside every wall's middle, on its right (outside for the external walls).
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      wallTag(id, [(a[0] + b[0]) / 2 + ((b[1] - a[1]) / len) * 500, (a[1] + b[1]) / 2 - ((b[0] - a[0]) / len) * 500], levelId);
      return id;
    };
    // External walls, counter-clockwise: every left face is inside.
    const south = wall([0, 0], [W, 0], 'External wall S', T);
    const east = wall([W, 0], [W, D], 'External wall E', T);
    const north = wall([W, D], [0, D], 'External wall N', T);
    const west = wall([0, D], [0, 0], 'External wall W', T);
    // Spine or corridor walls.
    const spineFront = wall([0, yA], [W, yA], p.corridor > 0 ? 'Corridor wall S' : 'Spine wall', t);
    const spineBack = p.corridor > 0 ? wall([0, yB], [W, yB], 'Corridor wall N', t) : spineFront;
    // Cross partitions.
    for (const x of frontCuts) wall([x, 0], [x, yA], 'Partition', t);
    for (const x of backCuts) wall([x, yB], [x, D], 'Partition', t);
    const uses = p.bathrooms ? cells.map(() => 'unit' as CellUse) : housePlan(s);
    cells.forEach((c, ci) => {
      const use = uses[ci];
      const front = c.side === 'front';
      const facade = front ? south : north;
      const facadeD = (x: number): number => (front ? x : W - x); // distance along the facade wall
      const inner = front ? spineFront : spineBack;
      const toward = front ? -1 : 1; // the facade's outward y
      const cx = (c.x0 + c.x1) / 2;
      const isStairCell = p.corridor === 0 && c === widest;
      // Windows (the house's ground floor puts an entry door in the first
      // front cell and a patio door in the widest back cell).
      const patio = p.corridor === 0 && s === 0 && !front && c.x1 - c.x0 === Math.max(...cells.filter((k) => k.side === 'back').map((k) => k.x1 - k.x0));
      const entry = s === 0 && front && c.index === 0;
      for (let k = 0; k < p.windowsPerCell; k++) {
        const x = c.x0 + ((k + 1) * (c.x1 - c.x0)) / (p.windowsPerCell + 1);
        const role: StressOpeningRole = entry && k === 0 ? 'entry' : patio && k === 0 ? 'patio' : 'window';
        const want =
          role === 'window'
            ? { width: pick([1200, 1500, 1800]), height: 1200, sill: 900 }
            : role === 'patio'
              ? { width: 2400, height: 2100, sill: 0 }
              : { width: 920, height: 2100, sill: 0 };
        addOpening(facade, W, facadeD(x), role, want, () => [x, c.yFacade + toward * 600], levelId);
      }
      // End cells get a window in the end wall.
      if (c.index === 0 || c.x1 === W) {
        const endWall = c.index === 0 ? west : east;
        const y = (c.yFacade + c.ySpine) / 2;
        const d = c.index === 0 ? D - y : y;
        addOpening(endWall, D, d, 'window', { width: 1200, height: 1200, sill: 900 }, () => [c.index === 0 ? -600 : W + 600, y], levelId);
      }
      // A door from the spine or corridor into the cell.
      // Apartments: past the bathroom, except the west cells (door at their east end, clear of the stair). House stair cell: by the landing.
      const doorX = p.bathrooms ? (c.index === 0 ? c.x1 - 900 : c.x0 + 3200) : isStairCell ? c.x1 - 900 : cx;
      addOpening(inner, W, doorX, 'interior', { width: 870, height: 2100, sill: 0 }, (dd) => [dd, c.ySpine], levelId);

      // Apartments: a bathroom in the cell's inner corner (two walls, one door).
      let seedPt: Vec2 = [cx, (c.yFacade + c.ySpine) / 2];
      let spineFrom: number | undefined;
      if (p.bathrooms) {
        const depth = 2400;
        const yIn = c.ySpine + toward * depth; // the bathroom's wall toward the facade
        const xR = c.x0 + 2400;
        const along = wall([c.x0, yIn], [xR, yIn], 'Bathroom wall', t);
        wall([xR, yIn], [xR, c.ySpine], 'Bathroom wall', t);
        addOpening(along, 2400, 1500, 'interior', { width: 770, height: 2100, sill: 0 }, (dd) => [c.x0 + dd, yIn], levelId);
        const bathSeed: Vec2 = [c.x0 + 1200, c.ySpine + (toward * depth) / 2];
        roomCells.push({ cell: { ...c, x1: xR, yFacade: yIn }, levelId, use: 'bathroom', seed: bathSeed });
        seedPt = [(xR + c.x1) / 2, (c.yFacade + yIn) / 2];
        spineFrom = xR;
      }
      roomCells.push({ cell: c, levelId, use, seed: isStairCell ? [c.x1 - 600, (c.yFacade + c.ySpine) / 2] : seedPt, ...(spineFrom === undefined ? {} : { spineFrom }) });
    });

    // Slab: the ground slab hangs below the ground floor, the others below their storey.
    const slabId = makeId('extrusion');
    m.extrusions[slabId] = {
      id: slabId,
      name: s === 0 ? 'Ground slab' : `${m.levels[levelId].name} slab`,
      type: 'extrudeRegion',
      outerProfileId: createPolygonProfile(m, rect(-T / 2, -T / 2, W + T / 2, D + T / 2), 'Slab outline'),
      holeProfileIds: [],
      height: 0,
      levelId,
      baseOffset: s === 0 ? -300 : -250,
      slabTypeId: s === 0 ? groundType : floorType,
      ...(s === 0 ? { surfaceClass: 'building' as SurfaceClass } : { stairwells: true }),
    };

    // Stairs: one flight up from every storey but the top.
    if (s < p.storeys - 1) {
      const stairId = createStair(m, { position: stairAt, rotation: 0, risers: STAIR_RISERS, width: 1000, going: STAIR_GOING, levelId });
      m.stairs![stairId].cutsSlabs = true;
      tag({ kind: 'stair', id: stairId }, [stairAt[0] + stairRun / 2, stairAt[1] + 900], levelId);
      for (const side of ['left', 'right'] as const) {
        const spec = railingOnStairSpec(m, stairId, side);
        if (spec) createRailing(m, { ...spec, name: `Stair railing ${side}` });
      }
    }

    // Outdoor: a deck behind the house, or a balcony per back cell upstairs.
    const deck = (x0: number, x1: number, depth: number, name: string, baseOffset: number): void => {
      const id = makeId('extrusion');
      m.extrusions[id] = {
        id,
        name,
        type: 'extrudeRegion',
        outerProfileId: createPolygonProfile(m, rect(x0, D + T / 2, x1, D + T / 2 + depth), `${name} outline`),
        holeProfileIds: [],
        height: 200,
        levelId,
        baseOffset,
      };
      const spec = railingOnSlabSpec(m, id);
      if (spec) createRailing(m, { ...spec, name: `${name} railing` });
    };
    if (p.outdoor === 'deck' && s === 0) {
      const x0 = deckX0;
      const x1 = deckX1;
      deck(x0, x1, DECK_DEPTH, 'Deck', -200);
      // A pergola over the deck: posts at the wall and on the outer edge, a beam across each pair.
      const yIn = D + T / 2 + 150;
      const yOut = D + T / 2 + 2850;
      const xs = [x0 + 150, (x0 + x1) / 2, x1 - 150];
      for (const x of xs)
        for (const y of [yIn, yOut]) createStructuralMember(m, { kind: 'column', position: [x, y], height: 2700, topLinked: false, levelId, name: 'Pergola post' });
      for (const x of xs) createStructuralMember(m, { kind: 'beam', start: [x, yIn], end: [x, yOut], startZ: 2700, levelId, name: 'Pergola beam' });
    }
    if (p.outdoor === 'balconies' && s > 0) for (const c of cells.filter((k) => k.side === 'back')) deck(c.x0 + 600, c.x1 - 600, 1500, 'Balcony', -200);

    // The storey's plan view and its dimensions (front chain, overall width and depth).
    const viewId = makeId('view');
    m.views[viewId] = { id: viewId, name: `${m.levels[levelId].name} plan`, kind: 'plan', levelId, scale: 100 };
    planViewIds.push(viewId);
    const dim = (a: Vec2, b: Vec2, offset: number): void => {
      const id = makeId('dim');
      m.annotations[id] = { id, kind: 'dimension', dimType: 'linear', a: { point: a }, b: { point: b }, offset, viewId } as Annotation;
    };
    // Chains along both facades (the cell walls) and the west end, then the overall sizes.
    const frontChain = [0, ...frontCuts, W];
    for (let i = 0; i < frontChain.length - 1; i++) dim([frontChain[i], 0], [frontChain[i + 1], 0], -1500);
    const backChain = [0, ...backCuts, W];
    for (let i = 0; i < backChain.length - 1; i++) dim([backChain[i], D], [backChain[i + 1], D], 1500);
    const endChain = [...new Set([0, yA, yB, D])];
    for (let i = 0; i < endChain.length - 1; i++) dim([0, endChain[i]], [0, endChain[i + 1]], 1500);
    dim([0, 0], [W, 0], -2500);
    dim([0, 0], [0, D], 2500);
    onProgress?.('storeys', s + 1, p.storeys);
  }
  syncSlabHeights(m);

  // --- Rooms (every storey's walls exist now). ---
  roomCells.forEach((rc, i) => {
    tick('rooms', i + 1, roomCells.length);
    const r = enclosedRegionAt(m, rc.levelId, rc.seed);
    if (!r.ok) return;
    const id = createRoom(m, { boundary: r.outer, holes: r.holes, seed: rc.seed, name: USE_NAMES[rc.use], levelId: rc.levelId, finishes: FINISHES[rc.use] });
    tag({ kind: 'room', id }, [rc.seed[0], rc.seed[1] - 400], rc.levelId);
  });
  if (p.corridor > 0)
    for (const levelId of levelIds) {
      const seed: Vec2 = [W / 2, D / 2];
      const r = enclosedRegionAt(m, levelId, seed);
      if (r.ok) createRoom(m, { boundary: r.outer, holes: r.holes, seed, name: 'Corridor', levelId, finishes: FINISHES.living });
    }

  // --- Hipped roof over the top storey. ---
  const roofLevel = levelIds[levelIds.length - 1];
  const roofId = createRoof(m, {
    name: 'Main roof',
    footprint: rect(-T / 2, -T / 2, W + T / 2, D + T / 2),
    levelId: roofLevel,
    baseOffset: H,
    pitch: (25 * Math.PI) / 180,
    overhang: 600,
    thickness: 250,
    materialId: roofTiles,
  });
  tag({ kind: 'roof', id: roofId }, [W / 2, D / 2], roofLevel);

  // --- Catalog objects in every room, then trees and shrubs on the site. ---
  let objectCount = 0;
  /** A catalog object, or the imported model the catalog puts in its place (stage 17). */
  const placeAny = (role: StressObjectRole, variant: number, at: Vec2, rotation: number, levelId: Id, place?: StressImportPlace): Id | null =>
    catalog?.placeImported?.(m, role, variant, at, rotation, levelId, place) ?? catalog?.placeObject(m, role, variant, at, rotation, levelId) ?? null;
  if (catalog) {
    // An imported model stands in for the catalog object when there is one: its own size spaces the run.
    const sizeOf = (role: StressObjectRole, v: number) => catalog.importedSize?.(role, v) ?? catalog.objectSize(role, v) ?? FALLBACK_SIZE[role];
    roomCells.forEach((rc, ri) => {
      tick('objects', ri + 1, roomCells.length);
      const c = rc.cell;
      const set = USE_OBJECTS[rc.use];
      const count = Math.round(set.length * p.furniture);
      const front = c.side === 'front';
      // Two wall runs: the facade face, then the spine face (x along the run;
      // `line` is the wall line the run stands against).
      const runs = [
        { line: c.yFacade, y: front ? Math.min(c.yFacade, c.ySpine) + (c.yFacade === 0 ? T / 2 : t / 2) + 10 : Math.max(c.yFacade, c.ySpine) - (c.yFacade === D ? T / 2 : t / 2) - 10, rot: front ? 0 : Math.PI, at: c.x0 + t / 2 + 300 },
        { line: c.ySpine, y: front ? Math.max(c.yFacade, c.ySpine) - t / 2 - 10 : Math.min(c.yFacade, c.ySpine) + t / 2 + 10, rot: front ? Math.PI : 0, at: (rc.spineFrom ?? c.x0) + t / 2 + 300 },
      ];
      // What a run keeps clear of: every door on its wall (with room beside the
      // frame) and, for a tall object, every window too.
      const blockedOn = (line: number, role: StressObjectRole): [number, number][] =>
        (lineOpenings.get(lineKey(rc.levelId, line)) ?? [])
          .filter((o) => o.kind === 'door' || TALL_OBJECTS.has(role))
          .map((o) => [o.x0 - OPENING_CLEAR, o.x1 + OPENING_CLEAR]);
      let run = 0;
      for (let i = 0; i < count; i++) {
        const { role, wall: onWall } = set[i % set.length];
        const variant = objectCount++;
        const sz = sizeOf(role, variant);
        if (onWall) {
          while (run < runs.length) {
            const r = runs[run];
            const hit = blockedOn(r.line, role).find(([a, b]) => r.at < b && r.at + sz.width > a);
            if (hit) r.at = hit[1];
            else if (r.at + sz.width > c.x1 - t / 2 - 300) run++;
            else break;
          }
          if (run >= runs.length) continue;
          const r = runs[run];
          const x = r.at + sz.width / 2;
          r.at += sz.width + 200;
          placeAny(role, variant, [x, r.y], r.rot, rc.levelId);
        } else {
          const cx = (c.x0 + c.x1) / 2;
          const cy = (c.yFacade + c.ySpine) / 2;
          placeAny(role, variant, [cx, cy - sz.depth / 2], 0, rc.levelId);
        }
      }
    });
  }

  // --- Views: elevations, a section through the stair, a 3D view. The
  // elevations come before the trees and site walls, so their markers frame
  // the building rather than the whole site. ---
  const elevationLines = addFourElevations(m, { makeId });
  const secLine = makeId('secline');
  const secView = makeId('view');
  const sx = stairAt[0] + stairRun / 2;
  m.views[secView] = { id: secView, name: 'Section A', kind: 'section', scale: 100, sectionLineId: secLine };
  m.sectionLines[secLine] = { id: secLine, name: 'A', a: [sx, -4000], b: [sx, D + 4000], side: 1, viewId: secView };
  const view3d = makeId('view');
  m.views[view3d] = { id: view3d, name: '3D', kind: '3d', scale: 100 };

  // --- The site: a sloping terrain with a level terrace cut into it. ---
  // The house stands on a terrace at the ground floor's level (z = 0) that runs
  // from `yS` in front of the house to the retaining wall at `yR` behind it. In
  // front of the terrace the ground falls toward the street; behind the wall it
  // starts `RETAINED` higher and keeps rising. The surface is held to exactly
  // that shape by boundary vertices and contours (break-lines) at each change
  // of grade, so `groundAt` below is the terrain's own height, and the house
  // and deck footprints are holes in it (the slab and deck are the ground there).
  // With imported cars (stage 17) the site grows east for a car park beside the
  // building: two rows of bays nose in across an aisle, on the terrace.
  const carPark = !!catalog?.importedSize?.('car', 0);
  const cpX0 = W + 3000;
  const cpX1 = cpX0 + 2 * CAR_BAY.length + CAR_BAY.aisle;
  const cpY0 = -7000;
  const cpY1 = cpY0 + CAR_BAYS_PER_ROW * CAR_BAY.width;
  const sx0 = -10000;
  const sy0 = -14000;
  const sx1 = carPark ? cpX1 + 3000 : W + 10000;
  const sy1 = D + 14000;
  const yS = -8000;
  const yR = D + 8000;
  const RETAINED = 600;
  const RETAIN_HALF = 100; // half the retaining wall's thickness
  const groundAt = (y: number): number => {
    if (y <= yS) return (y - yS) * p.slope;
    if (y <= yR - RETAIN_HALF) return 0;
    if (y < yR + RETAIN_HALF) return (RETAINED * (y - (yR - RETAIN_HALF))) / (2 * RETAIN_HALF);
    return RETAINED + (y - (yR + RETAIN_HALF)) * p.slope;
  };
  const grades = [yS, yR - RETAIN_HALF, yR + RETAIN_HALF];
  const regions: Record<Id, TerrainRegion> = {};
  const region = (name: string, outline: Vec2[], materialId: Id, surfaceClass: SurfaceClass | null, finishedLevel?: number): void => {
    const id = makeId('region');
    regions[id] = {
      id,
      name,
      outline,
      materialId,
      ...(surfaceClass ? { surfaceClass } : {}),
      ...(finishedLevel === undefined ? {} : { finishedLevel }),
    };
  };
  const pathX: [number, number] = [500, 2000];
  const driveX: [number, number] = [round(W * 0.75), round(W * 0.75) + 3500];
  region('Driveway', rect(driveX[0], sy0, driveX[1], -T), paving, 'driveway', 0);
  region('Path', rect(pathX[0], sy0, pathX[1], -T), paving, 'impervious');
  region('Lomandra longifolia', rect(sx0 + 1000, sy1 - 6000, sx0 + 9000, sy1 - 1000), bed, 'deepSoil');
  region('Westringia fruticosa', rect(sx1 - 9000, sy1 - 6000, sx1 - 1000, sy1 - 1000), bed, 'deepSoil');
  // The aisle's driveway in from the street, and the car park's paving (bays plus a 300 kerb strip).
  const aisleX: [number, number] = [cpX0 + CAR_BAY.length, cpX1 - CAR_BAY.length];
  if (carPark) {
    region('Car park entry', rect(aisleX[0], sy0, aisleX[1], cpY0), paving, 'driveway', 0);
    region('Car park', rect(cpX0 - 300, cpY0, cpX1 + 300, cpY1 + 300), paving, 'driveway', 0);
  }
  const terrainId = makeId('terrain');
  const at3 = (x: number, y: number): [number, number, number] => [x, y, groundAt(y)];
  const contours: Record<Id, TerrainContour> = {};
  for (const y of grades) {
    const id = makeId('contour');
    contours[id] = { id, points: [at3(sx0, y), at3(sx1, y)] };
  }
  // The building's footprint (slab edge), with the deck when there is one.
  const yBack = D + T / 2;
  const footprint: Vec2[] =
    p.outdoor === 'deck'
      ? [
          [-T / 2, -T / 2],
          [W + T / 2, -T / 2],
          [W + T / 2, yBack],
          [deckX1, yBack],
          [deckX1, yBack + DECK_DEPTH],
          [deckX0, yBack + DECK_DEPTH],
          [deckX0, yBack],
          [-T / 2, yBack],
        ]
      : rect(-T / 2, -T / 2, W + T / 2, yBack);
  m.terrains[terrainId] = {
    id: terrainId,
    name: 'Site',
    // Counter-clockwise, with a vertex wherever a contour meets the boundary.
    boundary: [
      at3(sx0, sy0),
      at3(sx1, sy0),
      ...grades.map((y) => at3(sx1, y)),
      at3(sx1, sy1),
      at3(sx0, sy1),
      ...[...grades].reverse().map((y) => at3(sx0, y)),
    ],
    points: {},
    contours,
    regions,
    holes: [footprint.map(([x, y]) => at3(x, y))],
    materialId: lawn,
  };
  for (const r of Object.values(regions)) ensureTerrainRegionProfile(m, r);
  if (catalog) {
    // Trees and shrubs on a seeded scatter over the terrace (they stand at
    // z = 0), clear of the house, the deck, the driveway, the path, the
    // retaining wall, the fences and each other.
    const placed: { at: Vec2; r: number }[] = [];
    const lastPlant = new Map<StressObjectRole, Id>();
    const clear = (x: number, y: number): boolean =>
      !(x > -4000 && x < W + 4000 && y > -4000 && y < D + 6000) &&
      !(y < 0 && x > driveX[0] - 2000 && x < driveX[1] + 2000) &&
      !(y < 0 && x > pathX[0] - 600 && x < pathX[1] + 600) &&
      placed.every((q) => Math.hypot(q.at[0] - x, q.at[1] - y) >= Math.max(2000, q.r));
    // Imported plants (stage 17) keep their whole canopy (radius `r`, the half
    // diagonal of the model's box) clear of the building and its balconies, the
    // paving, the fences and the retaining wall. r = 0 without imported plants,
    // so that scatter is unchanged.
    const keep = 300;
    const roomy = (x: number, y: number, r: number): boolean => {
      if (r === 0) return true;
      const off = (x0: number, y0: number, x1: number, y1: number): boolean => x + r < x0 || x - r > x1 || y + r < y0 || y - r > y1;
      return (
        x - r > sx0 + 200 + keep &&
        x + r < sx1 - 200 - keep &&
        y + r < yR - RETAIN_HALF - keep &&
        off(-T / 2 - 500, -T / 2 - 500, W + T / 2 + 500, D + T / 2 + 1500 + 500) &&
        off(driveX[0] - keep, sy0, driveX[1] + keep, -T + keep) &&
        off(pathX[0] - keep, sy0, pathX[1] + keep, -T + keep) &&
        (!carPark || off(cpX0 - 300 - keep, sy0, cpX1 + 300 + keep, cpY1 + 300 + keep))
      );
    };
    const radiusOf = (sz: { width: number; depth: number } | null | undefined): number => (sz ? Math.hypot(sz.width, sz.depth) / 2 : 0);
    /** Where each imported plant was asked to stand (and its radius), so its linked copy keeps the same offset from its anchor. */
    const plantAt = new Map<Id, { at: Vec2; r: number }>();
    // An imported plant without room at its spot keeps its role for the next
    // spots (up to STICKY tries), so a big canopy searches the site while it is
    // still open rather than losing its turn to the shrubs. Never set without
    // imported plants (r = 0 always has room), so that scatter is unchanged.
    const STICKY = 200;
    let sticky: StressObjectRole | null = null;
    let stickyTries = 0;
    // Imported canopies search longer (the sticky spots count as tries).
    const maxTries = p.landscape * (catalog.importedSize ? 160 : 40);
    for (let i = 0, tries = 0; i < p.landscape && tries < maxTries; tries++) {
      const x = round(between(sx0 + 1500, sx1 - 1500), 100);
      const y = round(between(yS + 1000, yR - 1000), 100);
      if (!clear(x, y)) continue;
      const role: StressObjectRole = sticky ?? (rnd() < 0.5 ? 'tree' : 'shrub');
      // Every third plant is a linked copy of the last one of its role (a shared
      // component def with identical values, as Duplicate as Instance makes).
      const prev = lastPlant.get(role);
      const copyOf = i % 3 === 2 && prev && m.importedModels[prev] ? prev : null;
      const r = copyOf ? (plantAt.get(copyOf)?.r ?? 0) : radiusOf(catalog.importedSize?.(role, objectCount));
      if (!roomy(x, y, r) || !placed.every((q) => Math.hypot(q.at[0] - x, q.at[1] - y) >= Math.max(2000, r + q.r))) {
        if (!copyOf && r > 0) [sticky, stickyTries] = ++stickyTries < STICKY ? [role, stickyTries] : [null, 0];
        continue;
      }
      sticky = null;
      stickyTries = 0;
      if (copyOf) {
        // An imported plant's linked copy is another placement of the same def, at the same offset from its anchor.
        objectCount++;
        const id = makeId('imodel');
        const src = m.importedModels[copyOf];
        const from = plantAt.get(copyOf)?.at ?? src.position;
        const dz = groundAt(y) - groundAt(from[1]);
        const baseOffset = (src.baseOffset ?? 0) + dz;
        const { baseOffset: _drop, ...rest } = structuredClone(src);
        void _drop;
        m.importedModels[id] = {
          ...rest,
          id,
          position: [x + src.position[0] - from[0], y + src.position[1] - from[1]],
          ...(Math.abs(baseOffset) > 1e-6 ? { baseOffset } : {}),
        };
        plantAt.set(id, { at: [x, y], r });
      } else if (i % 3 === 2 && prev) {
        objectCount++;
        const gid = makeId('group');
        m.groups[gid] = { ...structuredClone(m.groups[prev]), id: gid, transform: { position: [x, y], rotation: 0 } };
      } else {
        const gid = placeAny(role, objectCount++, [x, y], 0, LEVEL_0_ID, { anchor: 'centre', z: groundAt(y) });
        if (!gid) break;
        lastPlant.set(role, gid);
        if (m.importedModels[gid]) plantAt.set(gid, { at: [x, y], r });
      }
      placed.push({ at: [x, y], r });
      i++;
    }
    // Stage 17: with imported cars, the car park east of the building: two rows
    // of bays across the aisle, each car centred in its bay, nose in (away from
    // the aisle), every fourth bay left empty. Bay lines are 100 wide, 10 high.
    if (carPark && catalog.placeImported) {
      const white = mat('Line marking', '#f4f4f0');
      const line = (x0: number, y0: number, x1: number, y1: number): void => {
        const id = makeId('extrusion');
        m.extrusions[id] = {
          id,
          name: 'Bay marking',
          type: 'extrudeRegion',
          outerProfileId: createPolygonProfile(m, rect(x0, y0, x1, y1), 'Bay marking outline'),
          holeProfileIds: [],
          height: 10,
          levelId: LEVEL_0_ID,
          baseOffset: 0,
          materialId: white,
        };
      };
      const rows = [
        { x0: cpX0, x1: cpX0 + CAR_BAY.length, rot: Math.PI / 2 }, // west row: nose to -x
        { x0: cpX1 - CAR_BAY.length, x1: cpX1, rot: -Math.PI / 2 }, // east row: nose to +x
      ];
      let v = 0;
      for (const r of rows) {
        for (let k = 0; k <= CAR_BAYS_PER_ROW; k++) line(r.x0, cpY0 + k * CAR_BAY.width - 50, r.x1, cpY0 + k * CAR_BAY.width + 50);
        for (let k = 0; k < CAR_BAYS_PER_ROW; k++) {
          if (k % 4 === 3) continue;
          const at: Vec2 = [(r.x0 + r.x1) / 2, cpY0 + (k + 0.5) * CAR_BAY.width];
          catalog.placeImported(m, 'car', v++, at, r.rot, LEVEL_0_ID, { anchor: 'centre', z: groundAt(at[1]) });
        }
      }
    }
  }

  // --- Site walls (after the elevations, as the trees are): a
  // boundary fence on three sides and the retaining wall behind the terrace. ---
  const siteWall = (a: Vec2, b: Vec2, name: string, thickness: number, baseOffset: number, height: number, siteKind: SiteWallKind, tagged: boolean): void => {
    const id = createWall(m, [a, b], name, { levelId: LEVEL_0_ID, thickness });
    m.walls[id].height = height;
    m.walls[id].siteKind = siteKind;
    if (baseOffset !== 0) m.walls[id].baseOffset = baseOffset;
    if (tagged) tag({ kind: 'wall', id }, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + 600], LEVEL_0_ID);
  };
  const FENCE = 1800;
  /**
   * A fence up or down the slope as a stepped run of panels: each panel stands
   * on the ground at its lower end and is FENCE tall over its upper end, so
   * none floats and its foot is buried at most by its own rise. Panels break
   * at every change of grade and are at most 2400 long on the slopes.
   */
  const steppedFence = (x: number, ya: number, yb: number, name: string): void => {
    const lo = Math.min(ya, yb);
    const hi = Math.max(ya, yb);
    const breaks = [lo, ...[yS, yR - RETAIN_HALF, yR + RETAIN_HALF].filter((y) => y > lo && y < hi), hi];
    const cuts: number[] = [];
    for (let i = 0; i < breaks.length - 1; i++) {
      const [a, b] = [breaks[i], breaks[i + 1]];
      const flat = groundAt(a) === groundAt(b) && a >= yS && b <= yR - RETAIN_HALF;
      const n = flat ? 1 : Math.max(1, Math.ceil((b - a) / 2400));
      for (let k = 0; k < n; k++) cuts.push(a + ((b - a) * k) / n);
    }
    cuts.push(hi);
    const ordered = ya <= yb ? cuts : [...cuts].reverse();
    for (let i = 0; i < ordered.length - 1; i++) {
      const [a, b] = [ordered[i], ordered[i + 1]];
      const zLo = Math.min(groundAt(a), groundAt(b));
      const zHi = Math.max(groundAt(a), groundAt(b));
      siteWall([x, a], [x, b], name, 100, zLo, FENCE + (zHi - zLo), 'fence', i === Math.floor((ordered.length - 1) / 2));
    }
  };
  steppedFence(sx0 + 200, sy0 + 200, sy1 - 200, 'Boundary fence W');
  siteWall([sx0 + 200, sy1 - 200], [sx1 - 200, sy1 - 200], 'Boundary fence N', 100, groundAt(sy1 - 200), FENCE, 'fence', true);
  steppedFence(sx1 - 200, sy1 - 200, sy0 + 200, 'Boundary fence E');
  // From fence to fence, its footing 300 below the terrace, its top level with the ground it holds.
  siteWall([sx0 + 250, yR], [sx1 - 250, yR], 'Retaining wall', 2 * RETAIN_HALF, -300, RETAINED + 300, 'retaining', true);

  // --- Schedules beside the site. ---
  SCHEDULE_TABLES.forEach((table, i) => {
    const id = makeId('sched');
    // 'area' is the default table, stored as no table (as the surfaces demo does).
    m.annotations[id] = { id, kind: 'schedule', position: [sx1 + 4000, sy1 - i * 6000], ...(table === 'area' ? {} : { table }) };
  });

  // --- Link coverage (incremental scale, stage 3): every link kind the solver
  // knows, at a realistic rate, plus mirrored doors (core/stress/linkCoverage.ts). ---
  addLinkCoverage(m, {
    cells: roomCells.map((rc) => ({ levelId: rc.levelId, use: rc.use, x0: rc.cell.x0, x1: rc.cell.x1, yFacade: rc.cell.yFacade, ySpine: rc.cell.ySpine })),
    storeyHeight: H,
    facadeHalf: T / 2,
    spineHalf: t / 2,
  });

  onProgress?.('settle', 0, 1);
  const settled = settleStressModel(m);
  onProgress?.('settle', 1, 1);

  // --- Sheets, laid out on the settled model (a plan drawing's placement
  // origin is its storey's printed extent): a plan per storey, two elevation
  // sheets, then enlarged cell plans at 1:50. ---
  const elevViews = elevationLines.map((lid) => settled.sectionLines[lid].viewId).filter((v): v is Id => !!v);
  const sheets: { number: string; name: string; drawings: SheetDrawing[]; scales: number[] }[] = [];
  // Storey plans: the building with its dimensions, tags and the deck or balconies.
  const planCrop: [number, number, number, number] = [-3500, -3500, W + 3500, D + T / 2 + DECK_DEPTH + 500];
  levelIds.forEach((levelId, i) =>
    sheets.push({ number: `A-1${String(i + 1).padStart(2, '0')}`, name: `${settled.levels[levelId].name} plan`, drawings: [{ viewId: planViewIds[i], crop: planCrop }], scales: [100, 200] }),
  );
  sheets.push({ number: 'A-201', name: 'Elevations 1', drawings: elevViews.slice(0, 2).map((viewId) => ({ viewId })), scales: [100, 200, 500] });
  sheets.push({ number: 'A-202', name: 'Elevations 2 and section', drawings: [...elevViews.slice(2, 4), secView].map((viewId) => ({ viewId })), scales: [100, 200, 500] });
  const enlargeable = roomCells.filter((r) => r.use !== 'bathroom');
  const extra = Math.max(0, p.sheets - sheets.length);
  for (let i = 0; i < extra && enlargeable.length > 0; i++) {
    const rc = enlargeable[i % enlargeable.length];
    const c = rc.cell;
    const viewId = makeId('view');
    settled.views[viewId] = { id: viewId, name: `${settled.levels[rc.levelId].name} ${USE_NAMES[rc.use]} ${c.side} ${c.index + 1}`, kind: 'plan', levelId: rc.levelId, scale: 50 };
    const y0 = Math.min(c.yFacade, c.ySpine);
    const y1 = Math.max(c.yFacade, c.ySpine);
    sheets.push({ number: `A-3${String(i + 1).padStart(2, '0')}`, name: `Enlarged plan ${i + 1}`, drawings: [{ viewId, crop: [c.x0 - 500, y0 - 500, c.x1 + 500, y1 + 500] }], scales: [50, 100] });
  }
  for (const s of sheets) layoutSheet(settled, p.paper, s.number, s.name, s.drawings, s.scales);
  return settled;
};

/** One drawing on a stress sheet: a view, and for a plan its crop (model mm: x0, y0, x1, y1). */
interface SheetDrawing {
  viewId: Id;
  crop?: [number, number, number, number];
}

/** Paper room (mm) added around a section or elevation drawing's content. */
const SECTION_PAD = 4;

/**
 * Add a sheet to `m` with its drawings placed on the paper. Each drawing's
 * size on paper comes from what it prints: a plan's crop, a section's or
 * elevation's content bounds (the extent the exporter places, so frame and
 * content agree). Frames go in rows from the top left, clear of the title
 * strip, through the app's own placement rule ({@link freeDrawingRect}). The
 * first scale in `scales` at which every drawing fits wholly on the paper is
 * used; when none fits the build throws, so a set never prints off the page.
 *
 * A cropped plan prints its crop at the model offset from the plan's placement
 * origin, so its `sheetRect` is set to put the crop on the free spot (the
 * rect itself may then reach past the paper; the crop is the drawing's frame).
 */
const layoutSheet = (m: SceneModel, paper: StressParams['paper'], number: string, name: string, drawings: SheetDrawing[], scales: number[]): void => {
  const page = PAPER_SIZES_MM[paper];
  const modelSize = drawings.map((d): { w: number; h: number; pad: number } => {
    if (d.crop) return { w: d.crop[2] - d.crop[0], h: d.crop[3] - d.crop[1], pad: 0 };
    const view = m.views[d.viewId];
    const line = view?.sectionLineId ? m.sectionLines[view.sectionLineId] : undefined;
    const b = line ? buildSectionDrawingContent(m, line)?.bounds : undefined;
    if (!b || !Number.isFinite(b.hMin)) throw new Error(`stress sheet ${number}: view ${d.viewId} has no section content to size its frame`);
    return { w: b.hMax - b.hMin, h: b.vMax - b.vMin, pad: SECTION_PAD };
  });
  for (const scale of scales) {
    const taken: { x: number; y: number; w: number; h: number }[] = [];
    for (const s of modelSize) {
      const want = { w: s.w / scale + s.pad, h: s.h / scale + s.pad };
      const r = freeDrawingRect(taken, want, page);
      if (r.w < want.w - 1e-6 || r.h < want.h - 1e-6 || rectOffPaper(r, page)) break;
      taken.push(r);
    }
    if (taken.length < drawings.length) continue;
    const id = makeId('sheet');
    const viewports: SceneModel['sheets'][Id]['viewports'] = {};
    drawings.forEach((d, i) => {
      const spot = taken[i];
      const view = m.views[d.viewId];
      view.scale = scale;
      let sheetRect = spot;
      const origin = d.crop ? planPlacementOrigin(m, view) : null;
      if (d.crop && origin) {
        const [x0, y0, x1, y1] = d.crop;
        sheetRect = {
          x: spot.x - (x0 - origin[0]) / scale,
          y: spot.y - (y0 - origin[1]) / scale,
          w: (x1 - origin[0]) / scale,
          h: (y1 - origin[1]) / scale,
        };
      }
      const vp = makeId('vp');
      viewports[vp] = {
        id: vp,
        viewId: d.viewId,
        number: String(i + 1),
        sheetRect,
        ...(d.crop && origin ? { clip: { outer: rect(d.crop[0], d.crop[1], d.crop[2], d.crop[3]), holes: [] } } : {}),
      };
    });
    const settled = { ...m };
    for (const vp of Object.values(viewports)) vp.center = drawingCenter(settled, m.views[vp.viewId], vp) ?? undefined;
    m.sheets[id] = { id, name, size: paper, number, viewports, titleBlock: { revision: 'A', date: '2026-11-23' } };
    m.sheetOrder.push(id);
    return;
  }
  throw new Error(`stress sheet ${number}: its drawings do not fit on ${paper} at 1:${scales.join(', 1:')}`);
};

/** Element counts by kind (object members are counted apart from slabs and other solids). */
export const stressCensus = (m: SceneModel): Record<string, number> => {
  const members = new Set<Id>();
  for (const d of Object.values(m.componentDefs)) for (const id of d.memberIds) members.add(id);
  const n = (r: Record<string, unknown> | undefined): number => Object.keys(r ?? {}).length;
  const annos = Object.values(m.annotations);
  const extrusions = Object.keys(m.extrusions);
  const free = extrusions.filter((id) => !members.has(id));
  const fitout = free.filter((id) => FITOUT_EXTRUSION_NAMES.has(m.extrusions[id].name)).length;
  const slabs = free.length - fitout;
  const viewports = Object.values(m.sheets).reduce((a, s) => a + n(s.viewports), 0);
  const census: Record<string, number> = {
    levels: n(m.levels),
    parameters: n(m.parameters),
    walls: n(m.walls),
    openings: n(m.openings),
    doors: Object.values(m.openings ?? {}).filter((o) => o.kind === 'door').length,
    windows: Object.values(m.openings ?? {}).filter((o) => o.kind === 'window').length,
    openingTypes: n(m.openingTypes),
    slabs,
    roofs: n(m.roofs),
    structural: n(m.structuralMembers),
    stairs: n(m.stairs),
    railings: n(m.railings),
    rooms: n(m.rooms),
    objects: n(m.groups),
    objectMemberSolids: extrusions.length - free.length + Object.keys(m.revolves).filter((id) => members.has(id)).length + n(m.sweeps) + n(m.lofts),
    fitout: fitout + Object.keys(m.revolves).filter((id) => !members.has(id)).length,
    terrains: n(m.terrains),
    terrainRegions: Object.values(m.terrains).reduce((a, t) => a + n(t.regions), 0),
    views: n(m.views),
    sectionLines: n(m.sectionLines),
    sheets: n(m.sheets),
    viewports,
    schedules: annos.filter((a) => a.kind === 'schedule').length,
    tags: annos.filter((a) => a.kind === 'elementTag').length,
    dimensions: annos.filter((a) => a.kind === 'dimension').length,
  };
  // Elements: everything a user places or draws (object member solids, types and viewports are parts of other elements).
  census.elements =
    census.walls +
    census.openings +
    census.slabs +
    census.fitout +
    census.roofs +
    census.structural +
    census.stairs +
    census.railings +
    census.rooms +
    census.objects +
    census.terrains +
    census.views +
    census.sheets +
    census.schedules +
    census.tags +
    census.dimensions;
  // The same plus the solids inside placed objects (each one a body the renderer draws).
  census.elementsWithParts = census.elements + census.objectMemberSolids;
  return census;
};
