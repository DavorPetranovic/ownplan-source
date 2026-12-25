// @vitest-environment jsdom
/**
 * What marks a picture of a 3D view as changed (v129), held against what the
 * 3D view draws: opening lines of the view and of the project, the parameters
 * walls, solids, roofs and opening types are sized by, and no parameter that
 * nothing in 3D reads. The tables left out of the stamp are looked up in the
 * source of the 3D view.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  buildExtrusionMesh,
  buildWallMesh,
  createOpening,
  createPolygonProfile,
  createRoof,
  createWall,
  emptyModel,
  pictureStamp,
  pictureState,
  resolveViewSettings,
  type Id,
  type OpeningObjectType,
  type SceneModel,
  type View,
} from '@core/index';
import { NOT_IN_3D } from '../src/core/doc/pictures';
import { openingItem3d } from '../src/render/scene3d/openingParts3d';
import { roofParts3d } from '../src/render/scene3d/roofParts3d';
import { buildOpeningTypeFixture, type OpeningTypeFixture } from './helpers/openingTypeFixture';

let fx: OpeningTypeFixture;
beforeAll(() => {
  fx = buildOpeningTypeFixture();
});

const FRAME = { x: 20, y: 60, w: 150, h: 100 };
const SIZES = { p_inset: 50, p_wall: 2700, p_thick: 110, p_solid: 900, p_pitch: 25, p_unread: 1000 };

/** A wall with a door whose leaf inset is a parameter's, a solid and a roof sized by parameters too, and a picture of them. */
const house = (): SceneModel => {
  const m = emptyModel();
  for (const [id, value] of Object.entries(SIZES)) m.parameters[id] = { id, name: id, value, unit: 'mm' };
  const wallId = createWall(m, [[0, 0], [6000, 0]], 'W', { thickness: 110 });
  Object.assign(m.walls[wallId], { height: undefined, heightParameterId: 'p_wall', thicknessParameterId: 'p_thick' });
  const type: OpeningObjectType = structuredClone(fx.type);
  Object.values(type.def.groups)[0].variables![fx.vars.leafInset].expr = '@p_inset';
  // The type was saved in a project that had them all: that says nothing about which it reads.
  type.def.parameters = structuredClone(m.parameters);
  m.openingTypes = { [type.id]: type };
  const door = createOpening(m, { wallId, segIndex: 0, distance: 1000, width: 820, kind: 'door', headHeight: 2040 })!;
  m.openings![door].typeId = type.id;
  const outerProfileId = createPolygonProfile(m, [[0, 2000], [1000, 2000], [1000, 3000], [0, 3000]], 'Plinth');
  m.extrusions.box = { id: 'box', name: 'Plinth', type: 'extrudeRegion', outerProfileId, holeProfileIds: [], height: 900, heightParameterId: 'p_solid' };
  const roof = createRoof(m, { footprint: [[0, 0], [6000, 0], [6000, 4000], [0, 4000]] });
  m.roofs![roof].pitchParameterId = 'p_pitch';
  m.views.v3 = { id: 'v3', name: 'Garden side', kind: '3d', scale: 100, camera3d: { position: [-9000, -12_000, 5000], target: [0, 0, 1500] } };
  m.sheets.s1 = { id: 's1', name: 'Views', size: 'A3', viewports: { a: { id: 'a', viewId: 'v3', sheetRect: FRAME, number: '1', picture: { id: 'p1' } } } };
  m.sheetOrder = ['s1'];
  m.pictures = { p1: { id: 'p1', image: { mime: 'image/jpeg', data: 'AAAA', width: 1181, height: 787 }, of: pictureStamp(m, m.views.v3, FRAME) } };
  return m;
};

const state = (m: SceneModel) => pictureState(m, m.sheets.s1.viewports.a);
const withSize = (m: SceneModel, id: Id, value: number): SceneModel => ({ ...m, parameters: { ...m.parameters, [id]: { ...m.parameters[id], value } } });
const numbers = (mesh: { positions: Float32Array | number[] } | null | undefined) => (mesh ? Array.from(mesh.positions) : null);
/** The bodies and the opening lines the 3D view draws. */
const drawn = (m: SceneModel): string => {
  const door = openingItem3d(m, Object.values(m.openings!)[0], resolveViewSettings(m.views.v3, m).openingLines)!;
  return JSON.stringify([
    door.parts.map((p) => numbers(p.mesh)),
    Array.from(door.lines),
    Object.keys(m.walls).map((id) => numbers(buildWallMesh(m, id))),
    Object.values(m.extrusions).map((e) => numbers(buildExtrusionMesh(m, e))),
    Object.values(m.roofs!).map((r) => roofParts3d(m, r).map((p) => numbers(p.mesh))),
  ]);
};

describe('opening lines', () => {
  it('mark the picture as changed, set on the view or for the project', () => {
    const m = house();
    expect(state(m)).toBe('current');
    const view = (patch: Partial<View>) => ({ ...m, views: { ...m.views, v3: { ...m.views.v3, ...patch } } });
    const project = { ...m, docSettings: { ...m.docSettings, openingLines: 'diverge' as const } };
    for (const next of [view({ openingLines: 'off' }), view({ openingLines: 'diverge' }), project]) {
      expect(drawn(next)).not.toBe(drawn(m));
      expect(state(next)).toBe('changed');
    }
  });
  it('do not when what applies stays the same', () => {
    const m = house();
    expect(state({ ...m, views: { ...m.views, v3: { ...m.views.v3, openingLines: 'converge' } } })).toBe('current');
  });
});

describe('a project parameter', () => {
  it.each([
    ['p_inset', 120],
    ['p_wall', 3000],
    ['p_thick', 230],
    ['p_solid', 1200],
    ['p_pitch', 35],
  ])('marks the picture as changed when something in 3D is sized by it: %s', (id, value) => {
    const m = house();
    const next = withSize(m, id, value);
    expect(drawn(next)).not.toBe(drawn(m));
    expect(state(next)).toBe('changed');
    expect(state(withSize(next, id, SIZES[id as keyof typeof SIZES]))).toBe('current');
  });
  it('does not when nothing in 3D reads it', () => {
    const m = house();
    const next = withSize(m, 'p_unread', 5);
    expect(drawn(next)).toBe(drawn(m));
    expect(state(next)).toBe('current');
    expect(state({ ...m, parameters: { ...m.parameters, p_inset: { ...m.parameters.p_inset, name: 'Inset' } } })).toBe('current');
  });
});

describe('the materials of an opening type', () => {
  it('mark the picture as changed when the type draws with other ones', () => {
    const m = house();
    const type = Object.values(m.openingTypes!)[0];
    const [inType] = Object.keys(type.def.materials);
    const paint = (to: Id) => ({ ...m, openingTypes: { [type.id]: { ...type, materials: { [inType]: to } } } });
    expect(inType).toBeTruthy();
    expect(pictureStamp(paint('oak'), m.views.v3, FRAME)).not.toBe(pictureStamp(paint('steel'), m.views.v3, FRAME));
  });
});

describe('the tables left out', () => {
  /** Where the 3D view reads one, and why that is no gap. */
  const KNOWN: Record<string, string[]> = {
    // The camera and the opening lines of the view: in the stamp. The other is which view a tile of the app shows.
    views: ['usePane3dView.ts', 'scene3d/CameraSync3D.tsx', 'scene3d/OpeningObjects3D.tsx'],
    // True north and the site: in the stamp, below.
    docSettings: ['scene3d/RealLight3D.tsx'],
    // The resolved filter and style: in the stamp.
    renovationFilters: ['usePane3dView.ts'],
    styles3d: ['useStyle3d.ts'],
    // By the elements that name them.
    parameters: ['scene3d/Roofs3D.tsx', 'scene3d/openingParts3d.ts', 'scene3d/roofParts3d.ts'],
    // What a click may select. The others are the layers of a three.js mesh.
    layers: ['scene3d/usePick3d.ts', 'scene3d/skyOpen.ts', 'scene3d/casterDepth.ts'],
    layerPresets: ['scene3d/usePick3d.ts'],
  };
  const RENDER = resolve(__dirname, '../src/render');
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(f) ? [p] : [];
    });

  it('are read by the 3D view only where that reaches the stamp or shows nothing', () => {
    const files = [...walk(join(RENDER, 'scene3d')), ...['Viewport3D.tsx', 'usePane3dView.ts', 'useStyle3d.ts'].map((f) => join(RENDER, f))];
    expect(files.length).toBeGreaterThan(50);
    const tables = [...NOT_IN_3D].join('|');
    const read = new RegExp(`\\b(?:model|m)\\??\\.(${tables})\\b(?!\\()`, 'g');
    const found: Record<string, Set<string>> = {};
    for (const p of files) {
      const code = readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
      for (const [, table] of code.matchAll(read)) (found[table] ??= new Set()).add(relative(RENDER, p).replace(/\\/g, '/'));
    }
    const open = Object.entries(found).flatMap(([table, at]) => [...at].filter((f) => !KNOWN[table]?.includes(f)).map((f) => `${table}: ${f}`));
    expect(open).toEqual([]);
    expect(Object.keys(found).sort()).toEqual(Object.keys(KNOWN).sort());
  });

  it('leave true north and the site, which the sun stands by, in the stamp', () => {
    const m = house();
    expect(state({ ...m, docSettings: { ...m.docSettings, trueNorth: 30 } })).toBe('changed');
    expect(state({ ...m, docSettings: { ...m.docSettings, site: { lat: 51, lon: 0, tzOffset: 0 } } })).toBe('changed');
    // Labels, levels above the sea and revisions are drawn on sheets only.
    expect(state({ ...m, docSettings: { ...m.docSettings, datumOffset: 10_000, datumLabel: 'rl-name', revisionScheme: 'number' } })).toBe('current');
  });
});
