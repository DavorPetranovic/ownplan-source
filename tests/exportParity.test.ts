/**
 * Print parity of the three drawing exports: whatever a view prints in the SVG
 * and the PDF, the DXF writes too. Three guards, so a new print feature cannot
 * reach one export and be forgotten in the others:
 *
 * 1. The feature list below: each drawn feature is added to a model alone, and
 *    the SVG, the PDF and the DXF must all gain geometry from it.
 * 2. Coverage by type: every annotation kind, every model collection and every
 *    view field names its features here (or says why it draws nothing). A new
 *    one fails the typecheck until it is listed.
 * 3. Coverage by import: every drawing helper svg.ts or pdf.ts imports from
 *    core must be imported by the DXF writer too (or be excused below by
 *    name). A new print layer wired into the SVG and the PDF alone fails here.
 */
import { catalogOpeningModel } from './helpers/catalogFlex'; // first: loads the indexedDB stub
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  emptyModel,
  createWall,
  createPolygonProfile,
  createFilledRegion,
  createOpenPathProfile,
  createGroup,
  createOpening,
  createStair,
  createRoof,
  createRoom,
  createRailing,
  createStructuralMember,
  createCeiling,
  createRamp,
  syncFootings,
  sheetToSvg,
  sheetsToPdf,
  sheetToDxf,
  LEVEL_0_ID,
  type Annotation,
  type SceneModel,
  type SectionLine,
  type SheetRenderOptions,
  type View,
  type Id,
  type Terrain,
} from '../src/core/index';
import { viewDrawingPrims } from '../src/core/export/dxfPrims';
import type { Vec2 } from '../src/core/geometry/vec2';
import sixPanel from '../src/state/slices/openingCatalog/types/door-six-panel';

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

const SHEET = 'sheet-p';
const VIEW = 'view-p';

const solid = (m: SceneModel, id: Id, ring: Vec2[], height = 1000): Id => {
  m.extrusions[id] = { id, name: id, type: 'extrudeRegion', outerProfileId: createPolygonProfile(m, ring, id), holeProfileIds: [], height, levelId: LEVEL_0_ID };
  return id;
};

const site = (m: SceneModel, extra: Partial<Terrain> = {}): void => {
  m.terrains.site = {
    id: 'site',
    name: 'Site',
    boundary: rect(500, 500, 19500, 19500).map(([x, y]): [number, number, number] => [x, y, 0]),
    points: {},
    contours: {},
    regions: {},
    ...extra,
  };
};

const brick = (m: SceneModel, hatchId?: Id): void => {
  m.materials['mat-p'] = { id: 'mat-p', name: 'Brick', color: '#aa5533', roughness: 1, metalness: 0, ...(hatchId ? { hatchId } : {}) } as SceneModel['materials'][string];
};

const wallType = (m: SceneModel): void => {
  brick(m);
  m.wallTypes = {
    wt: {
      id: 'wt',
      name: 'Veneer',
      mark: 'WT1',
      core: [0, 0],
      skins: [
        { name: 'Brick', thickness: 110, function: 'structure', materialId: 'mat-p' },
        { name: 'Stud', thickness: 90, function: 'insulation' },
      ],
    },
  };
};

const plant = (m: SceneModel, position: Vec2): void => {
  m.plants = { pl: { id: 'pl', speciesId: 'generic-tree', form: 'tree', position, height: 6000, spread: 4000, seed: 1, levelId: LEVEL_0_ID } };
};

const lamp = (m: SceneModel, position: Vec2): void => {
  m.lamps = { la: { id: 'la', kind: 'spot', position, height: 2400, output: 900, temperature: 2700, tilt: 0.6, rotation: 0.4, levelId: LEVEL_0_ID } };
};

/** The plain 200 mm wall most features sit on. */
const wall = (m: SceneModel): Id => {
  const id = createWall(m, [[3000, 3000], [9000, 3000]], 'W', { thickness: 200, levelId: LEVEL_0_ID });
  return id;
};

interface Extra {
  opts?: SheetRenderOptions;
  beyond?: Record<Id, Float32Array>;
}

interface Feature {
  /** The view both runs print: a plan unless it says otherwise. */
  view?: Partial<View>;
  /** The section line of a section view. */
  line?: Partial<SectionLine>;
  /** Print options of both runs. */
  both?: SheetRenderOptions;
  /** What both runs hold. */
  setup?: (m: SceneModel) => void;
  /** The feature itself: changes the model, or the print options. */
  add: (m: SceneModel) => Extra | void;
}

const section = (f: Omit<Feature, 'view'> & { view?: Partial<View> }): Feature => ({ ...f, view: { kind: 'section', sectionLineId: 'line-p', ...f.view } });
const anno = (a: Record<string, unknown>): ((m: SceneModel) => void) => (m) => {
  m.annotations.a = { id: 'a', ...a } as unknown as Annotation;
};
const SEG = Float32Array.from([1000, 1000, 2000, 1500]);

const FEATURES = {
  // ── Plans ──
  'open path': { add: (m) => void createOpenPathProfile(m, [[2000, 2000], [4000, 4000]], 'P') },
  'arc edge': {
    setup: (m) => void createOpenPathProfile(m, [[2000, 2000], [4000, 4000]], 'P'),
    add: (m) => void (Object.values(m.edges).at(-1)!.sweep = 0.5),
  },
  'solid outline': { add: (m) => void solid(m, 'ex', rect(2000, 2000, 4000, 4000)) },
  'filled region': { add: (m) => void createFilledRegion(m, rect(2000, 2000, 4000, 4000), 'F', { fillId: 'fill-solid' }) },
  'material hatch': {
    setup: (m) => {
      brick(m);
      solid(m, 'ex', rect(2000, 2000, 4000, 4000));
      m.extrusions.ex.materialId = 'mat-p';
    },
    add: (m) => brick(m, 'hatch45'),
  },
  'plan cut': {
    setup: (m) => void solid(m, 'ex', rect(2000, 2000, 4000, 4000), 3000),
    add: () => ({ opts: { planCut: true } }),
  },
  'plan region': {
    both: { planCut: true },
    setup: (m) => void solid(m, 'ex', rect(2000, 2000, 4000, 4000), 1000),
    add: (m) => {
      // The storey cuts above the solid's top, the region through it.
      m.planRegions = { pr: { id: 'pr', levelId: LEVEL_0_ID, outline: rect(1500, 1500, 4500, 4500), cutHeight: 500 } };
    },
  },
  'hidden-line projection': {
    setup: (m) => {
      const ex = solid(m, 'ex', rect(2000, 2000, 4000, 4000));
      m.extrusions[ex].tilt = { pivot: [2000, 2000], pivotZ: 0, axisDir: [1, 0], angle: 0.2 };
    },
    add: () => ({ opts: { planProjections: { ex: SEG } } }),
  },
  'storey below': {
    setup: (m) => {
      m.levels.up = { id: 'up', name: 'First', elevation: 3000 };
      wall(m);
      solid(m, 'frame-up', rect(0, 0, 20000, 20000), 100);
      m.extrusions['frame-up'].levelId = 'up';
      m.views[VIEW].levelId = 'up';
    },
    add: (m) => void (m.views[VIEW].showBelow = true),
  },
  wall: { add: (m) => void wall(m) },
  'wall skins': {
    setup: (m) => {
      wallType(m);
      wall(m);
    },
    add: (m) => void (Object.values(m.walls)[0].wallTypeId = 'wt'),
  },
  door: {
    setup: (m) => void wall(m),
    add: (m) => void createOpening(m, { wallId: Object.keys(m.walls)[0], segIndex: 0, distance: 500, width: 900, kind: 'door', headHeight: 2100 }),
  },
  window: {
    setup: (m) => void wall(m),
    add: (m) => void createOpening(m, { wallId: Object.keys(m.walls)[0], segIndex: 0, distance: 500, width: 900, kind: 'window', sillHeight: 900, headHeight: 2100 }),
  },
  stair: { add: (m) => void createStair(m, { position: [4000, 4000], rotation: 0, width: 1000, going: 250, risers: 15, levelId: LEVEL_0_ID }) },
  column: { add: (m) => void createStructuralMember(m, { kind: 'column', position: [4000, 4000], levelId: LEVEL_0_ID }) },
  beam: { add: (m) => void createStructuralMember(m, { kind: 'beam', start: [3000, 3000], end: [8000, 3000], startZ: 2700, endZ: 2700, levelId: LEVEL_0_ID }) },
  railing: { add: (m) => void createRailing(m, { path: [[3000, 3000], [8000, 3000]], levelId: LEVEL_0_ID }) },
  plant: { add: (m) => plant(m, [8000, 8000]) },
  lamp: { add: (m) => lamp(m, [6000, 6000]) },
  'planting area': {
    add: (m) =>
      void (m.plantingAreas = {
        pa: { id: 'pa', name: 'Meadow 1', kind: 'meadow', boundary: rect(3000, 3000, 12_000, 10_000), holes: [rect(5000, 5000, 6000, 6000).reverse()], seed: 1, cover: 1, levelId: LEVEL_0_ID },
      }),
  },
  'roof overhead': { add: (m) => void createRoof(m, { footprint: rect(3000, 3000, 9000, 9000), levelId: LEVEL_0_ID, baseOffset: 2700 }) },
  'roof plan': {
    view: { roofPlan: true },
    add: (m) => void createRoof(m, { footprint: rect(3000, 3000, 9000, 9000), levelId: LEVEL_0_ID, baseOffset: 2700 }),
  },
  'ramp arrow': {
    // The solid itself draws its outline either way; only the ramp draws the arrow.
    setup: (m) => {
      const id = createRamp(m, { outline: rect(3000, 3000, 4200, 9000), dir: [0, 1], from: -400, to: 0 })!;
      delete m.extrusions[id].part;
    },
    add: (m) => {
      for (const ex of Object.values(m.extrusions)) if (ex.ramp) ex.part = 'ramp';
    },
  },
  'ceiling on a reflected ceiling plan': {
    view: { partsPlan: 'ceiling' },
    add: (m) => void createCeiling(m, { outline: rect(3000, 3000, 8000, 8000) }),
  },
  'footing on a footing plan': {
    view: { partsPlan: 'footing' },
    setup: (m) => void wall(m),
    add: (m) => void syncFootings(m, LEVEL_0_ID),
  },
  terrain: { add: (m) => site(m) },
  'setback line': {
    setup: (m) => site(m),
    add: (m) => void (m.terrains.site.envelope = { edges: [{ role: 'front', distance: 3000 }] }),
  },
  'site levels': {
    setup: (m) => site(m, { points: { p: { id: 'p', position: [5000, 5000, 1200] } as unknown as Terrain['points'][string] } }),
    add: (m) => void (m.views[VIEW].siteLevels = true),
  },
  'shadow study': {
    setup: (m) => {
      site(m);
      solid(m, 'ex', rect(8000, 8000, 10000, 10000), 3000);
    },
    add: (m) => void (m.views[VIEW].shadowStudy = { date: { year: 2026, month: 6, day: 21 }, hour: 12 }),
  },
  'group instance': {
    add: (m) => {
      solid(m, 'ex', rect(2000, 2000, 4000, 4000));
      createGroup(m, ['ex'], 'G');
    },
  },
  'object plan symbol': {
    setup: (m) => {
      solid(m, 'ex', rect(2000, 2000, 4000, 4000));
      createGroup(m, ['ex'], 'G');
    },
    add: (m) => {
      const g = Object.values(m.groups)[0];
      m.groups[g.id] = { ...g, planSymbol: { items: [{ kind: 'line', points: rect(2000, 2000, 4000, 3500), closed: true, fill: '#d0e4f0' }] } };
    },
  },
  'section marker': {
    add: (m) => void (m.sectionLines.mk = { id: 'mk', name: 'S-01', a: [2000, 5000], b: [9000, 5000], side: 1, viewId: 'none' }),
  },
  'elevation marker': {
    add: (m) => void (m.sectionLines.mk = { id: 'mk', name: 'E-01', a: [2000, 5000], b: [9000, 5000], side: 1, viewId: 'none', marker: 'elevation' }),
  },
  'room tag': { add: (m) => void createRoom(m, { boundary: rect(3000, 3000, 8000, 8000), name: 'Living', number: 'G.01', levelId: LEVEL_0_ID }) },
  'site wall label': { setup: (m) => void wall(m), add: (m) => void (Object.values(m.walls)[0].siteKind = 'retaining') },
  // ── Plan annotations ──
  dimension: { add: anno({ kind: 'dimension', dimType: 'aligned', a: { point: [3000, 3000] }, b: { point: [6000, 3000] }, offset: 500 }) },
  text: { add: anno({ kind: 'text', position: [4000, 4000], text: 'Note', levelId: LEVEL_0_ID }) },
  area: { setup: (m) => void solid(m, 'ex', rect(2000, 2000, 4000, 4000)), add: anno({ kind: 'area', extrusionId: 'ex', name: 'Room' }) },
  tag: { setup: (m) => void solid(m, 'ex', rect(2000, 2000, 4000, 4000)), add: anno({ kind: 'tag', extrusionId: 'ex', position: [3000, 3000], field: 'area' }) },
  schedule: { add: anno({ kind: 'schedule', position: [10000, 10000], table: 'openings' }) },
  keynote: {
    setup: (m) => void (m.keynotes = { k: { id: 'k', code: 'BR1', text: 'Face brick' } }),
    add: anno({ kind: 'keynote', position: [5000, 5000], keynoteId: 'k' }),
  },
  legend: { add: anno({ kind: 'legend', position: [5000, 9000], entries: [{ kind: 'fill', ref: 'fill-solid' }] }) },
  revisionCloud: { add: anno({ kind: 'revisionCloud', position: [4000, 4000], points: rect(4000, 4000, 7000, 6000), revision: 'A' }) },
  elementTag: { setup: (m) => void wall(m), add: (m) => anno({ kind: 'elementTag', position: [5000, 5000], target: { kind: 'wall', id: Object.keys(m.walls)[0] } })(m) },
  siteMark: { add: anno({ kind: 'siteMark', mark: 'pit', points: [[5000, 5000]], label: 'SWP 1' }) },
  spotLevel: {
    setup: (m) => void solid(m, 'ex', rect(2000, 2000, 4000, 4000), 300),
    add: anno({ kind: 'spotLevel', position: [3000, 3000] }),
  },
  // ── Sections and elevations ──
  'section cut': section({ add: (m) => void solid(m, 'ex', rect(22000, 4000, 24000, 6000), 4000), setup: (m) => void solid(m, 'ex2', rect(26000, 4000, 28000, 6000), 4000) }),
  'section cut skins': section({
    setup: (m) => {
      wallType(m);
      createWall(m, [[22000, 3000], [22000, 9000]], 'W', { thickness: 200, levelId: LEVEL_0_ID });
    },
    add: (m) => void (Object.values(m.walls)[0].wallTypeId = 'wt'),
  }),
  'section hatch': section({
    setup: (m) => {
      brick(m);
      m.extrusions.tower.materialId = 'mat-p';
    },
    add: (m) => brick(m, 'hatch45'),
  }),
  // The site runs past the building's end: the ground is carved away under what stands on it, so only open ground shows its fill.
  'section ground': section({ add: (m) => site(m, { boundary: rect(500, 500, 25000, 19500).map(([x, y]): [number, number, number] => [x, y, 0]) }) }),
  'section beyond lines': section({ add: () => ({ beyond: { [VIEW]: Float32Array.from([1000, 1000, 2000, 1500]) } }) }),
  // A pane 4 m ahead of the line with a box behind it: the tint, and the caller's lines behind the glass.
  'see-through glass': section({
    setup: (m) => {
      m.materials.clear = { id: 'clear', name: 'Glass', color: '#a9cfe0', roughness: 0.05, metalness: 0, opacity: 0.2 };
      solid(m, 'pane', rect(21500, 9000, 28500, 9020), 3000);
      m.extrusions.pane.materialId = 'clear';
      solid(m, 'ex', rect(23000, 12000, 25000, 14000), 2000);
    },
    add: (m) => {
      m.views[VIEW].seeThroughGlass = true;
      return { beyond: { [`${VIEW}~glass`]: Float32Array.from([25000, 1000, 27000, 1000]) } };
    },
  }),
  'section envelope': section({
    setup: (m) => site(m),
    add: (m) => void (m.terrains.site.envelope = { maxHeight: 5000 }),
  }),
  'elevation ground line': section({
    line: { marker: 'elevation', a: [-500, -2000], b: [20500, -2000], groundAt: 2600 },
    setup: (m) => void solid(m, 'ex', rect(1000, 1000, 3000, 3000), 100),
    // The terrain spans the whole elevation (the towers plus the 1 m an exterior
    // elevation runs past them), so the natural ground line replaces the flat
    // one end to end: a terrain narrower than the crop ends the line short and
    // the drawing's extent, and with it the origin, follows what is drawn.
    add: (m) => site(m, { boundary: rect(-3000, -3000, 33000, 19500).map(([x, y]): [number, number, number] => [x, y, 0]) }),
  }),
  'section opening lines': section({
    view: { openingLines: 'off' },
    setup: (m) => {
      const { m: types, type } = catalogOpeningModel(sixPanel, {}, {});
      m.openingTypes = types.openingTypes;
      const w = createWall(m, [[22000, 8000], [28000, 8000]], 'W', { thickness: 200, levelId: LEVEL_0_ID });
      const o = createOpening(m, { wallId: w, segIndex: 0, distance: 500, width: 900, kind: 'door', headHeight: 2100 })!;
      m.openings![o].typeId = type.id;
    },
    add: (m) => void (m.views[VIEW].openingLines = 'converge'),
  }),
  'plant in a section': section({ add: (m) => plant(m, [25000, 5000]) }),
  'planting area in a section': section({
    add: (m) => void (m.plantingAreas = { pa: { id: 'pa', name: 'Meadow 1', kind: 'meadow', boundary: rect(22000, 2000, 27000, 8000), height: [600, 900], seed: 1, levelId: LEVEL_0_ID } }),
  }),
  'storey datum': section({ add: (m) => void (m.levels.up = { id: 'up', name: 'First', elevation: 3000 }) }),
  'datum offset': section({ add: (m) => void (m.docSettings = { ...m.docSettings, datumOffset: 12500 }) }),
  'hosted text': section({ add: anno({ kind: 'text', position: [5000, 5000], text: 'Note', hostViewId: VIEW }) }),
  levelMarker: section({ add: anno({ kind: 'levelMarker', position: [5000, 3000], hostViewId: VIEW }) }),
  levelDim: section({ add: anno({ kind: 'levelDim', h: 5000, points: [{ v: 1000 }, { v: 3000 }], hostViewId: VIEW }) }),
  angleDim: section({ add: anno({ kind: 'angleDim', vertex: [5000, 3000], a: [7000, 3000], b: [7000, 4000], hostViewId: VIEW }) }),
  'flat elevation': { view: { kind: 'elevation', elevationAxis: 'x' }, add: (m) => void solid(m, 'ex', rect(2000, 2000, 4000, 4000), 2000) },
  'flat elevation datum': {
    view: { kind: 'elevation', elevationAxis: 'x' },
    setup: (m) => void solid(m, 'ex', rect(2000, 2000, 4000, 4000), 2000),
    add: (m) => void (m.docSettings = { ...m.docSettings, datumOffset: 12500 }),
  },
  // ── 3D views ──
  '3D view edges': { view: { kind: '3d' }, add: () => ({ opts: { view3d: { [VIEW]: SEG } } }) },
  // ── Sheets ──
  'scale bar': { view: { kind: 'elevation', elevationAxis: 'x' }, add: (m) => void (m.sheets[SHEET].viewports.vp = { ...m.sheets[SHEET].viewports.vp, scaleBar: true }) },
  'drawing index revision': {
    setup: (m) => {
      m.sheets.other = { id: 'other', name: 'Other', size: 'A1', viewports: {} };
      m.annotations.a = { id: 'a', kind: 'schedule', position: [10000, 10000], table: 'drawings' };
    },
    add: () => ({ opts: { issueBySheet: { other: { revision: 'Q7' } } } }),
  },
} satisfies Record<string, Feature>;

type FeatureName = keyof typeof FEATURES;

// ── Building the two models and exporting them ──

const model = (f: Feature): SceneModel => {
  const m = emptyModel();
  // Fixed extents: a frame in plan, tall blocks in section, so a feature never moves the drawing.
  solid(m, 'frame', rect(0, 0, 20000, 20000), 50);
  m.extrusions.frame.baseOffset = -50; // casts no shadow
  if (f.view?.kind && f.view.kind !== 'plan') {
    solid(m, 'tower', rect(-1000, 4500, 20500, 5500), 12000);
    solid(m, 'tower2', rect(29000, 4500, 30000, 5500), 12000);
    m.sectionLines['line-p'] = { id: 'line-p', name: 'S', a: [-2000, 5000], b: [31000, 5000], side: 1, viewId: VIEW, ...f.line };
  }
  m.views[VIEW] = { id: VIEW, name: 'V', kind: 'plan', levelId: LEVEL_0_ID, scale: 50, ...f.view };
  m.sheets[SHEET] = { id: SHEET, name: 'Sheet', size: 'A0', viewports: { vp: { id: 'vp', viewId: VIEW, sheetRect: { x: 20, y: 60, w: 1100, h: 700 } } } };
  f.setup?.(m);
  return m;
};

const entitiesOf = (dxf: string): string[] => {
  const lines = dxf.split('\n');
  const out: string[] = [];
  let on = false;
  let cur: string[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i]);
    const value = lines[i + 1];
    if (code === 2 && value === 'ENTITIES') on = true;
    if (!on) continue;
    if (code === 0) {
      if (cur.length) out.push(cur.join(' '));
      cur = [];
      if (value === 'ENDSEC') break;
    }
    if (code !== 5 && code !== 330) cur.push(`${code}:${value}`); // handles renumber
  }
  return out;
};

type Parts = { svg: string[]; pdf: string[]; dxf: string[] };
const exportsOf = (m: SceneModel, x: Extra): Parts => ({
  svg: sheetToSvg(m, SHEET, undefined, x.beyond, x.opts).split('<'),
  pdf: new TextDecoder('latin1').decode(sheetsToPdf(m, [SHEET], undefined, x.beyond, x.opts)).split('stream')[1].split('\n'),
  dxf: entitiesOf(sheetToDxf(m, SHEET, { ...x.opts, sectionBeyond: x.beyond })),
});

/** What `b` holds that `a` does not. */
const gained = (a: string[], b: string[]): string[] => {
  const left = new Map<string, number>();
  for (const s of a) left.set(s, (left.get(s) ?? 0) + 1);
  return b.filter((s) => {
    const n = left.get(s) ?? 0;
    if (n) left.set(s, n - 1);
    return n === 0;
  });
};

type Kinds = Record<'lines' | 'fills' | 'texts', (token: string) => boolean>;
/** What each format writes a line, a filled area and a text as. */
const SVG_KINDS: Kinds = {
  lines: (t) => t.startsWith('path') && !t.includes('fill="#'),
  fills: (t) => t.startsWith('path') && t.includes('fill="#'),
  texts: (t) => t.startsWith('text'),
};
const PDF_KINDS: Kinds = { lines: (t) => t.endsWith('S') || t.endsWith(' l'), fills: (t) => t === 'f*' || t === 'f' || t.endsWith(' f'), texts: (t) => t.includes('Tj') };
const DXF_KINDS: Kinds = { lines: (t) => t.startsWith('0:LWPOLYLINE'), fills: (t) => t.startsWith('0:HATCH'), texts: (t) => t.startsWith('0:TEXT') };
const kinds = (tokens: string[], of: Kinds): string[] =>
  Object.entries(of)
    .filter(([, is]) => tokens.some(is))
    .map(([k]) => k);

describe('every drawn feature reaches the SVG, the PDF and the DXF', () => {
  for (const [name, f] of Object.entries(FEATURES) as [FeatureName, Feature][]) {
    it(name, () => {
      const without = model(f);
      const m = structuredClone(without);
      const extra = f.add(m) ?? {};
      // A moved drawing would pass every check below.
      expect(viewDrawingPrims(m, m.views[VIEW])?.origin).toEqual(viewDrawingPrims(without, without.views[VIEW])?.origin);
      const a = exportsOf(without, { opts: f.both });
      const b = exportsOf(m, { ...extra, opts: { ...f.both, ...extra.opts } });
      const svg = kinds(gained(a.svg, b.svg), SVG_KINDS);
      expect(svg.length).toBeGreaterThan(0);
      expect(kinds(gained(a.pdf, b.pdf), PDF_KINDS), 'PDF').toEqual(svg);
      expect(kinds(gained(a.dxf, b.dxf), DXF_KINDS), 'DXF').toEqual(svg);
    });
  }
});

// ── Coverage by type ──

/** A feature list, or why the kind draws nothing of its own. */
type Cover = FeatureName[] | { draws: string };

/** Every annotation kind: a new kind fails the typecheck here. */
const ANNOTATIONS: Record<Annotation['kind'], FeatureName[]> = {
  dimension: ['dimension'],
  text: ['text', 'hosted text'],
  area: ['area'],
  tag: ['tag'],
  schedule: ['schedule', 'drawing index revision'],
  levelMarker: ['levelMarker'],
  spotLevel: ['spotLevel'],
  angleDim: ['angleDim'],
  levelDim: ['levelDim'],
  keynote: ['keynote'],
  legend: ['legend'],
  revisionCloud: ['revisionCloud'],
  elementTag: ['elementTag'],
  siteMark: ['siteMark'],
};

const data = { draws: 'nothing itself: data other elements read' };
const book = { draws: 'nothing itself: the project book' };

/** Every model collection: a new one fails the typecheck here. */
const COLLECTIONS: Record<keyof SceneModel, Cover> = {
  version: data,
  edges: ['open path', 'arc edge'],
  profiles: ['open path', 'solid outline'],
  parameters: data,
  variables: data,
  memberPlacements: data,
  referencePlanes: { draws: 'object editor guides, never printed' },
  memberArrays: data,
  links: data,
  glues: data,
  filletLinks: data,
  extrusions: ['solid outline', 'section cut', 'ramp arrow', 'ceiling on a reflected ceiling plan', 'footing on a footing plan', 'shadow study'],
  revolves: ['hidden-line projection', 'section cut'],
  sweeps: ['hidden-line projection', 'section cut'],
  lofts: ['hidden-line projection', 'section cut'],
  walls: ['wall', 'wall skins', 'site wall label'],
  solidOps: ['section cut'],
  componentDefs: ['group instance'],
  groups: ['group instance', 'object plan symbol'],
  layers: data,
  levels: ['storey datum', 'storey below'],
  pens: data,
  lineTypes: data,
  materials: ['material hatch', 'section hatch'],
  fills: ['filled region'],
  hatchPatterns: ['material hatch', 'section hatch'],
  views: book,
  sectionLines: ['section marker', 'elevation marker'],
  sheets: ['scale bar'],
  annotations: ['text'],
  references: { draws: 'a 2D drawing underlays: tests/dxfExport.test.ts (DXF lines and texts), images are not written to a DXF' },
  terrains: ['terrain', 'setback line', 'site levels', 'section ground', 'section envelope', 'elevation ground line'],
  importedModels: ['hidden-line projection', 'section cut'],
  importedModelDefs: data,
  textures: data,
  pictures: { draws: 'a 3D view printed as a picture (tests/sheetPictures.test.ts)' },
  filledRegions: ['filled region'],
  projectInfo: data,
  textStyles: data,
  dimStyles: data,
  stairStyles: ['stair'],
  renovationFilters: data,
  renovationStyles: data,
  styles3d: { draws: 'the 3D pane only' },
  openings: ['door', 'window', 'section opening lines'],
  openingTypes: ['door', 'window'],
  stairs: ['stair'],
  roofs: ['roof overhead', 'roof plan'],
  rooms: ['room tag'],
  planRegions: ['plan region'],
  wallTypes: ['wall skins', 'section cut skins'],
  sectionProfiles: ['beam', 'column'],
  structuralMembers: ['beam', 'column'],
  railings: ['railing'],
  freeforms: ['section cut'],
  plants: ['plant', 'plant in a section'],
  lamps: ['lamp'],
  plantingAreas: ['planting area', 'planting area in a section'],
  slabTypes: ['section cut'],
  keynotes: ['keynote'],
  tagTemplates: ['elementTag'],
  viewFolders: book,
  viewPresets: book,
  layerPresets: book,
  sheetGroups: book,
  sheetOrder: book,
  issueSets: book,
  schedules: book,
  docSettings: ['datum offset'],
};

const frame = { draws: 'nothing itself: how the view is framed, filtered or filed' };

/** Every view field: a new one fails the typecheck here. */
const VIEW_FIELDS: Record<keyof View, Cover> = {
  id: frame,
  name: frame,
  kind: ['section cut', 'flat elevation', '3D view edges'],
  levelId: frame,
  scale: frame,
  cutHeight: ['plan cut'],
  cut: frame,
  showBelow: ['storey below'],
  elevationAxis: ['flat elevation'],
  groundAt: frame,
  sectionLineId: ['section cut'],
  overrides: frame,
  spaceId: frame,
  itemId: { draws: "which content the view shows: its 2D drawing's (resolveDrawing)" },
  camera: frame,
  camera3d: ['3D view edges'],
  projection3d: ['3D view edges'],
  hiddenLayers: frame,
  hiddenDxfLayers: frame,
  renovationFilterId: frame,
  style3dId: frame,
  settingsMode: frame,
  viewPresetId: frame,
  layerPresetId: frame,
  trace: { draws: 'the canvas only' },
  openingLines: ['section opening lines'],
  roofPlan: ['roof plan'],
  roofPlanRl: ['roof plan'],
  siteLevels: ['site levels'],
  shadowStudy: ['shadow study'],
  partsPlan: ['ceiling on a reflected ceiling plan', 'footing on a footing plan'],
  heightPlane: ['section envelope'],
  seeThroughGlass: ['see-through glass'],
};

describe('every annotation kind, collection and view field is covered', () => {
  it('names features of the list above', () => {
    for (const cover of [...Object.values(ANNOTATIONS), ...Object.values(COLLECTIONS), ...Object.values(VIEW_FIELDS)])
      if (Array.isArray(cover)) {
        expect(cover.length).toBeGreaterThan(0);
        for (const n of cover) expect(Object.keys(FEATURES)).toContain(n);
      }
  });
});

// ── Coverage by import ──

const src = (f: string): string => readFileSync(join(__dirname, '..', 'src', 'core', 'export', f), 'utf8');

/** The value names a file imports from its drawing sources (everything but types). */
const importsOf = (text: string): Set<string> => {
  const out = new Set<string>();
  for (const [, names] of text.matchAll(/^import \{([\s\S]*?)\} from '\.[^']*';/gm))
    for (const n of names.split(',').map((s) => s.trim()))
      if (n && !n.startsWith('type ')) out.add(n.replace(/ as .*/, ''));
  return out;
};

/** SVG and PDF imports the DXF writer does without, and why. */
const NOT_NEEDED: Record<string, string> = {
  // The same step done with DXF entities.
  arcFromChord: 'arcs are bulges',
  distance: 'arcs are bulges',
  lineCap: 'DXF strokes carry no cap',
  GROUND_CAPTION_WIDTH: 'a DXF text ends at its point by itself',
  // Read through the svg.ts helpers the DXF writer imports (stairsOnPlan, stairPrint, structuralOnPlan, structuralPrint, freeOpeningsOnPlan).
  resolveStairStroke: 'stairPrint',
  resolveStair: 'stairPrint',
  resolveStairStyle: 'stairsOnPlan',
  stairStoreyRole: 'stairsOnPlan',
  stairPlanSymbol: 'stairPrint',
  stairBreakCutZ: 'stairPrint',
  structuralMembersOf: 'structuralOnPlan',
  structuralOnStorey: 'structuralOnPlan',
  beamUnderStairs: 'structuralPrint',
  isBooleanTarget: 'structuralOnPlan',
  isOperator: 'structuralOnPlan',
  isFreeOpening: 'freeOpeningsOnPlan',
  structuralPlan: 'structuralPrint',
  isLayerHidden: 'stairsOnPlan',
  isRenoHidden: 'stairsOnPlan',
  renoStyle: 'structuralPrint',
  statusOf: 'stairPrint',
  // A 3D view printed as a picture leaves its frame and title in a DXF, which holds no image.
  pictureViewOf: 'no image in a DXF',
  pictureSvg: 'no image in a DXF',
  picturePdf: 'no image in a DXF',
  // Datum labels: the DXF always has the model.
  rlText: 'formatRL',
  // The PDF tessellates arcs; the DXF writes them as bulges.
  printArcTolerance: 'arcs are written as bulges',
  // Sheet furniture the DXF leaves out: a template's own content and images.
  emitMasterSvg: 'templates are not written',
  emitMasterPdf: 'templates are not written',
  layoutResolver: 'templates are not written',
  imagePaperFrame: 'images are not written',
  imageVisibleRings: 'images are not written',
  planImagePrints: 'images are not written',
  pdfImageDataSync: 'images are not written',
  // SVG font attributes; the DXF names a STYLE per face (dxfStyleName).
  svgFaceAttrs: 'the DXF writes a STYLE per face',
  // PDF text encoding and document information.
  pdfWinAnsi: 'PDF text encoding',
  pdfPageText: 'PDF text encoding',
  pdfTextString: 'PDF text encoding',
  escapePdfText: 'PDF text encoding',
  // PDF font resources and text placement; the DXF names a STYLE per face and its text aligns itself.
  PDF_TEXT_FACES: 'PDF font resources',
  pdfFontName: 'PDF font resources',
  textLineWidth: 'the DXF aligns text by its own anchor',
  cssFontFamily: 'SVG font-family; the DXF names its font in the STYLE table',
  drawingTitle: 'PDF document information',
  drawingNumber: 'PDF document information',
  sheetNumberOf: 'template texts and PDF document information',
};

describe('every drawing helper of the SVG and the PDF is used by the DXF', () => {
  const dxf = new Set([...importsOf(src('dxfPrims.ts')), ...importsOf(src('dxf.ts'))]);
  for (const f of ['svg.ts', 'pdf.ts'])
    it(f, () => {
      const missing = [...importsOf(src(f))].filter((n) => !dxf.has(n) && !NOT_NEEDED[n]);
      expect(missing, `${f} draws with these and the DXF writer does not: add them to dxfPrims.ts, or excuse them in NOT_NEEDED`).toEqual([]);
    });
});

describe('the DXF layers of the parts, railings, setbacks and envelope', () => {
  const layersOf = (name: FeatureName, layer?: (m: SceneModel) => { layerId?: Id }): Set<string> => {
    const f: Feature = FEATURES[name];
    const m = model(f);
    f.add(m);
    m.layers.own = { id: 'own', name: 'A-Own' };
    if (layer) layer(m).layerId = 'own';
    return new Set(entitiesOf(sheetToDxf(m, SHEET, { ...f.both })).map((e) => / 8:(.*?) (?:6|62|100):/.exec(`${e} 100:`)?.[1] ?? ''));
  };
  it('falls back to a layer per kind', () => {
    expect(layersOf('railing')).toContain('Railings');
    expect(layersOf('ramp arrow')).toContain('Ramps');
    expect(layersOf('ceiling on a reflected ceiling plan')).toContain('Ceilings');
    expect(layersOf('footing on a footing plan')).toContain('Footings');
    expect(layersOf('setback line')).toContain('Setbacks');
    expect(layersOf('section envelope')).toContain('Envelope');
  });
  it('uses the element model layer when it has one', () => {
    const rail = layersOf('railing', (m) => Object.values(m.railings!)[0]);
    expect(rail).toContain('A-Own');
    expect(rail).not.toContain('Railings');
    const ceiling = layersOf('ceiling on a reflected ceiling plan', (m) => Object.values(m.extrusions).find((e) => e.part)!);
    expect(ceiling).toContain('A-Own');
    expect(ceiling).not.toContain('Ceilings');
    expect(layersOf('setback line', (m) => m.terrains.site)).not.toContain('Setbacks');
  });
  it('writes footings on their model layer', () => {
    const footings = (m: SceneModel) => Object.values(m.extrusions).filter((e) => e.part === 'footing');
    // All on one layer: the merged outline and the labels follow it.
    const all = layersOf('footing on a footing plan', (m) => {
      for (const f of footings(m)) f.layerId = 'own';
      return {};
    });
    expect(all).toContain('A-Own');
    expect(all).not.toContain('Footings');
    // A second footing on no layer: the first one's label keeps its layer, the shared outline goes on Footings.
    const one = layersOf('footing on a footing plan', (m) => {
      const [f] = footings(m);
      m.extrusions.f2 = { ...f, id: 'f2' };
      return f;
    });
    expect(one).toContain('A-Own');
    expect(one).toContain('Footings');
  });
});
