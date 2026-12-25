/**
 * A box selection picks every element kind it can see (2026-11-21 and
 * 2026-11-28 reviews: 15 of 21 kinds could not be box-selected). Every kind of
 * the selection table is enumerated here: it is either picked by the marquee,
 * with the window (all inside) and crossing (touched) rules, or excused with
 * a reason. A new kind with neither fails the first test.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { describe, expect, it } from 'vitest';
import { hosted } from './helpers/hostedOpening';
import {
  createFilledRegion,
  createOpening,
  createPolygonProfile,
  createRailing,
  createRevolve,
  createRoof,
  createRoom,
  createStair,
  createStructuralMember,
  createWall,
  emptyModel,
  encodeMesh,
  entitiesInRect,
  importedContentRev,
  renoContext,
  withElementHides,
  LEVEL_0_ID,
  type Id,
  type ImportedModelDef,
  type RectSelection,
  type RenoContext,
  type SceneModel,
} from '@core/index';
import { SELECTION_TABLE, type UnitKind } from '@state/selectionTable';

type Vec2 = [number, number];
type Key = keyof RectSelection;
/** Builds one element straddling x = 0 near the origin on the ground storey; returns its id. */
type Build = (m: SceneModel) => Id;
type Case = { key: Key; build?: Build; covered?: string } | { excused: string };

const sq = (h: number): Vec2[] => [[-h, -h], [h, -h], [h, h], [-h, h]];

const CASES: Record<UnitKind, Case> = {
  // Picked before this change; their rules are pinned in tests/pick.test.ts and tests/hiddenPick.test.ts.
  group: { key: 'groupIds', covered: 'tests/pick.test.ts' },
  extrusion: { key: 'extrusionIds', covered: 'tests/pick.test.ts' },
  terrain: { key: 'terrainIds', covered: 'tests/pick.test.ts' },
  wall: { key: 'wallIds', covered: 'tests/pick.test.ts' },
  annotation: { key: 'annotationIds', covered: 'tests/hiddenPick.test.ts' },
  revolve: {
    key: 'revolveIds',
    build: (m) => {
      const pid = createPolygonProfile(m, [[100, -200], [400, -200], [400, 200], [100, 200]], 'section');
      return createRevolve(m, [{ profileId: pid }], { axisOrigin: [0, 0], axisDir: [0, 1], levelId: LEVEL_0_ID });
    },
  },
  importedModel: {
    key: 'importedModelIds',
    build: (m) => {
      const positions = new Float32Array([-500, -500, 0, 500, -500, 0, 500, 500, 0, -500, 500, 0]);
      const parts = [{ mesh: encodeMesh({ positions, indices: new Uint32Array([0, 1, 2, 0, 2, 3]) }) }];
      const def: ImportedModelDef = { id: 'def', fileName: 'box.glb', format: 'glb', parts, textures: [], rev: importedContentRev(parts, []) };
      m.importedModelDefs[def.id] = def;
      m.importedModels.im = { id: 'im', name: 'Box', defId: def.id, position: [0, 0], rotation: 0, levelId: LEVEL_0_ID };
      return 'im';
    },
  },
  filledRegion: { key: 'filledRegionIds', build: (m) => createFilledRegion(m, sq(500), 'Fill', { levelId: LEVEL_0_ID }) },
  opening: {
    key: 'openingIds',
    build: (m) => {
      const w = createWall(m, [[-3000, 2000], [3000, 2000]], 'Host', { levelId: LEVEL_0_ID });
      return createOpening(m, { wallId: w, segIndex: 0, distance: 2500, width: 1000, kind: 'door' })!;
    },
  },
  stair: { key: 'stairIds', build: (m) => createStair(m, { position: [0, -1000], rotation: Math.PI / 2, levelId: LEVEL_0_ID }) },
  structural: {
    key: 'structuralIds',
    build: (m) => createStructuralMember(m, { kind: 'column', position: [0, 0], levelId: LEVEL_0_ID }),
  },
  room: { key: 'roomIds', build: (m) => createRoom(m, { boundary: sq(1000), levelId: LEVEL_0_ID }) },
  roof: { key: 'roofIds', build: (m) => createRoof(m, { footprint: sq(3000), levelId: LEVEL_0_ID }) },
  railing: { key: 'railingIds', build: (m) => createRailing(m, { path: [[-1000, 0], [1000, 0]], levelId: LEVEL_0_ID }) },
  freeform: {
    key: 'freeformIds',
    build: (m) => {
      // One flat face, 1 m square, on the ground.
      (m.freeforms ??= {}).ff = { id: 'ff', levelId: LEVEL_0_ID, vertices: [[-500, -500, 0], [500, -500, 0], [500, 500, 0], [-500, 500, 0]], faces: [{ loop: [0, 1, 2, 3] }] };
      return 'ff';
    },
  },
  plant: {
    key: 'plantIds',
    build: (m) => {
      (m.plants ??= {}).pl = { id: 'pl', speciesId: 'generic-tree', form: 'tree', position: [0, 0], height: 6000, spread: 4000, seed: 1, levelId: LEVEL_0_ID };
      return 'pl';
    },
  },
  plantingArea: {
    key: 'plantingAreaIds',
    build: (m) => {
      (m.plantingAreas ??= {}).pa = { id: 'pa', name: 'Lawn 1', kind: 'lawn', boundary: [[0, 0], [2000, 0], [2000, 1000]], seed: 1, levelId: LEVEL_0_ID };
      return 'pa';
    },
  },
  lamp: {
    key: 'lampIds',
    build: (m) => {
      (m.lamps ??= {}).la = { id: 'la', kind: 'point', position: [0, 0], height: 2100, output: 800, temperature: 2700, levelId: LEVEL_0_ID };
      return 'la';
    },
  },
  link: { excused: 'a constraint between two edges: it goes with the edges it ties (copy takes it when both are copied)' },
  solidOp: { excused: 'a boolean record: its target and tool solids are what the box picks' },
  plane: { excused: 'an object editor datum, drawn only in elevation tiles, where the box does not run' },
  sectionLine: { excused: 'a view marker: deleting or moving it with a boxed house would change or delete its view' },
  planRegion: { excused: 'a view range setting, drawn only with the plan cut display on: view setup, not model content' },
  sweep: { excused: 'made from its rail and section outlines, which the box picks as lines and solids; moving those moves it' },
  loft: { excused: 'made from its section outlines, which the box picks as solids; moving those moves it' },
  reference: { excused: 'an underlay to trace over: a box drawn over it picks the drawing, never the picture under it' },
};

const FAR: [Vec2, Vec2] = [[50_000, 50_000], [60_000, 60_000]];
const ALL: [Vec2, Vec2] = [[-20_000, -20_000], [20_000, 20_000]];
const STRIP: [Vec2, Vec2] = [[-10, -20_000], [10, 20_000]];

const boxed = (
  m: SceneModel,
  key: Key,
  [min, max]: [Vec2, Vec2],
  mode: 'window' | 'crossing',
  opts: { level?: Id; hidden?: Record<Id, boolean>; reno?: RenoContext | null } = {},
): Id[] => (entitiesInRect(m, min, max, mode, null, opts.level ?? LEVEL_0_ID, opts.hidden ?? {}, opts.reno ?? null)[key] ?? []) as Id[];

describe('every selection kind has a marquee rule or a reason', () => {
  for (const e of SELECTION_TABLE) {
    it(e.kind, () => {
      const c = CASES[e.kind];
      expect(c, `no marquee case for selection kind "${e.kind}"`).toBeDefined();
      if ('excused' in c) {
        expect(c.excused.length).toBeGreaterThan(10);
        return;
      }
      // A kind the box picks must fold into the multi-selection.
      expect(e.multiKind, `${e.kind} is box-selected but has no multiKind`).not.toBeNull();
      expect(c.build ?? c.covered).toBeTruthy();
    });
  }
});

describe('the box rules for the kinds added to the marquee', () => {
  for (const [kind, c] of Object.entries(CASES) as [UnitKind, Case][]) {
    if ('excused' in c || !c.build) continue;
    const { key, build } = c;
    it(`${kind}: window takes it when inside, crossing when touched`, () => {
      const m = emptyModel();
      const id = build(m);
      expect(boxed(m, key, ALL, 'window')).toEqual([id]);
      expect(boxed(m, key, ALL, 'crossing')).toEqual([id]);
      expect(boxed(m, key, STRIP, 'crossing')).toEqual([id]);
      expect(boxed(m, key, STRIP, 'window')).toEqual([]);
      expect(boxed(m, key, FAR, 'crossing')).toEqual([]);
    });

    it(`${kind}: not when another storey, a hidden layer, the renovation filter or the eye hides it`, () => {
      const m = emptyModel();
      m.levels.up = { id: 'up', name: 'Upper', elevation: 30_000 };
      m.layers.L = { ...Object.values(m.layers)[0], id: 'L', name: 'Off' };
      m.renovationFilters.f = { id: 'f', name: 'f', perStatus: { existing: 'show', demolition: 'hide', proposed: 'show' } };
      const id = build(m);
      // A door or window shows, hides and filters with its wall.
      const host = kind === 'opening' ? m.walls[hosted(m.openings![id]).wallId] : null;
      const rec = (host ?? Object.values(m).find((t) => t && typeof t === 'object' && (t as Record<Id, unknown>)[id])?.[id]) as Record<string, unknown>;
      expect(rec).toBeTruthy();
      expect(boxed(m, key, ALL, 'crossing', { level: 'up' })).toEqual([]);
      expect(boxed(m, key, ALL, 'crossing', { hidden: { L: true } })).toEqual([id]);
      rec.layerId = 'L';
      expect(boxed(m, key, ALL, 'crossing', { hidden: { L: true } })).toEqual([]);
      delete rec.layerId;
      const filter = renoContext(m, 'f');
      expect(boxed(m, key, ALL, 'crossing', { reno: filter })).toEqual([id]);
      rec.renovation = 'demolition';
      expect(boxed(m, key, ALL, 'crossing', { reno: filter })).toEqual([]);
      delete rec.renovation;
      expect(boxed(m, key, ALL, 'crossing', { reno: withElementHides(null, m.renovationStyles, { [id]: true }) })).toEqual([]);
    });
  }
});
