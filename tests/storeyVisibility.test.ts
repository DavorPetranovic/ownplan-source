/**
 * Storey visibility — the **relative** `levelSpan` (above/below) + `allLevels`
 * model that replaced the named `home`/`all`/`selective` scope (schema v25).
 *
 * Covers the single filter rule (`isShownOnLevel`, now storey-order aware), its
 * effect on the per-level plan filter (`edgeIdsOnLevel`), the `levelScopeOf` UI
 * bucket, the store actions that write the span / allLevels, the v24→v25 migration,
 * and the v25 persistence round-trip.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createPolygonProfile,
  createOpenPathProfile,
  createWall,
  makeId,
  isShownOnLevel,
  buildLevelIndex,
  levelScopeOf,
  edgeIdsOnLevel,
  resolvePlaceableRefs,
  placeableLevelEls,
  serializeModel,
  deserializeModel,
  SCHEMA_VERSION,
  LEVEL_0_ID,
  type SceneModel,
  type Id,
} from '../src/core/index';
import { createLevelsSlice } from '@state/slices/levels';
import { createRevolve } from '../src/core/index';

/** Add a square extrusion to `m` on `levelId`, returning its id + edge ids. */
const addSolid = (m: SceneModel, levelId: Id | undefined, ox = 0): { exId: Id; edges: Id[] } => {
  const pid = createPolygonProfile(m, [[ox, 0], [ox + 1000, 0], [ox + 1000, 1000], [ox, 1000]], 'P');
  const exId = makeId('extrusion');
  m.extrusions[exId] = {
    id: exId,
    name: 'S',
    type: 'extrudeRegion',
    outerProfileId: pid,
    holeProfileIds: [],
    height: 3000,
    levelId,
  };
  return { exId, edges: m.profiles[pid].edgeIds };
};

/** A three-storey model: level-0 @ 0, L1 @ 3000, L2 @ 6000 (ranks 0/1/2). */
const threeLevels = (): SceneModel => {
  const m = emptyModel();
  m.levels['L1'] = { id: 'L1', name: 'Level 1', elevation: 3000 };
  m.levels['L2'] = { id: 'L2', name: 'Level 2', elevation: 6000 };
  return m;
};

describe('isShownOnLevel (relative span rule)', () => {
  const m = threeLevels();
  const idx = buildLevelIndex(m);

  it('home only (no span): shown on its own level, nowhere else', () => {
    const el = { levelId: 'L1' as Id };
    expect(isShownOnLevel(el, 'L1', idx)).toBe(true);
    expect(isShownOnLevel(el, 'L2', idx)).toBe(false);
    expect(isShownOnLevel(el, LEVEL_0_ID, idx)).toBe(false);
    expect(isShownOnLevel({}, LEVEL_0_ID, idx)).toBe(true); // absent home = level-0
    expect(isShownOnLevel({}, 'L1', idx)).toBe(false);
  });

  it('allLevels: shown on every storey', () => {
    const el = { levelId: 'L1' as Id, allLevels: true };
    expect(isShownOnLevel(el, 'L1', idx)).toBe(true);
    expect(isShownOnLevel(el, 'L2', idx)).toBe(true);
    expect(isShownOnLevel(el, LEVEL_0_ID, idx)).toBe(true);
  });

  it('levelSpan: home plus N storeys up / M down, clamped by direction', () => {
    const up = { levelId: 'L1' as Id, levelSpan: { above: 1, below: 0 } };
    expect(isShownOnLevel(up, 'L1', idx)).toBe(true); // home
    expect(isShownOnLevel(up, 'L2', idx)).toBe(true); // 1 above
    expect(isShownOnLevel(up, LEVEL_0_ID, idx)).toBe(false); // below, but below = 0

    const down = { levelId: 'L1' as Id, levelSpan: { above: 0, below: 1 } };
    expect(isShownOnLevel(down, LEVEL_0_ID, idx)).toBe(true); // 1 below
    expect(isShownOnLevel(down, 'L2', idx)).toBe(false); // above, but above = 0
  });
});

describe('levelScopeOf (UI bucket)', () => {
  it('maps allLevels / a non-empty span / nothing to all / range / home', () => {
    expect(levelScopeOf({})).toBe('home');
    expect(levelScopeOf({ levelSpan: { above: 0, below: 0 } })).toBe('home');
    expect(levelScopeOf({ allLevels: true })).toBe('all');
    expect(levelScopeOf({ levelSpan: { above: 1, below: 0 } })).toBe('range');
  });
});

describe('edgeIdsOnLevel honours the span', () => {
  it('an `allLevels` solid surfaces its edges on every storey; a home one does not', () => {
    const m = threeLevels();
    const ground = addSolid(m, LEVEL_0_ID, 0);
    const everywhere = addSolid(m, LEVEL_0_ID, 5000);
    m.extrusions[everywhere.exId].allLevels = true;

    const onL2 = edgeIdsOnLevel(m, 'L2');
    expect(everywhere.edges.every((id) => onL2.has(id))).toBe(true);
    expect(ground.edges.some((id) => onL2.has(id))).toBe(false);
  });

  it('a spanning open path shows on its home plus the storeys within reach', () => {
    const m = threeLevels();
    const pid = createOpenPathProfile(m, [[0, 0], [1000, 0], [1000, 1000]], 'L1', 'L1');
    m.profiles[pid].levelSpan = { above: 1, below: 0 }; // L1 home, reaches L2
    const edges = m.profiles[pid].edgeIds;

    expect(edges.every((id) => edgeIdsOnLevel(m, 'L1').has(id))).toBe(true); // home
    expect(edges.every((id) => edgeIdsOnLevel(m, 'L2').has(id))).toBe(true); // 1 above
    expect(edges.some((id) => edgeIdsOnLevel(m, LEVEL_0_ID).has(id))).toBe(false); // below reach
  });
});

describe('selection placeable helpers', () => {
  it('resolvePlaceableRefs gathers every kind from a single pick + a marquee', () => {
    const m = threeLevels();
    const { exId } = addSolid(m, LEVEL_0_ID, 0);
    const wallId = createWall(m, [[0, 0], [2000, 0]], 'W');
    const pid = createOpenPathProfile(m, [[0, 0], [500, 500]], 'P');
    const edgeId = m.profiles[pid].edgeIds[0];

    const refs = resolvePlaceableRefs(m, {
      edgeIds: [edgeId],
      multi: [{ kind: 'extrusion', id: exId }, { kind: 'wall', id: wallId }],
    });
    expect(refs.extrusionIds).toContain(exId);
    expect(refs.wallIds).toContain(wallId);
    expect(refs.openPathIds).toContain(pid);
    expect(placeableLevelEls(m, refs)).toHaveLength(3);
  });
});

describe('store actions: span + allLevels', () => {
  // A minimal harness around the levels slice (mirrors tests/slices.test.ts).
  const harness = (model: SceneModel) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let state: any = {
      model,
      selectedEdgeIds: [],
      selectedExtrusionId: null,
      selectedRevolveId: null,
      selectedTerrainId: null,
      selectedWallId: null,
      selectedGroupId: null,
      multiSelection: [],
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const set = (patch: any) =>
      (state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) });
    const get = () => state;
    const commit = (fn: (m: SceneModel) => SceneModel) => {
      state.model = fn(structuredClone(state.model));
    };
    Object.assign(state, createLevelsSlice(set, get, commit));
    return { get, set, state: () => state };
  };

  it('setSelectionLevelSpan writes the span across the selection; 0/0 clears it', () => {
    const m = threeLevels();
    const { exId } = addSolid(m, LEVEL_0_ID, 0);
    const wallId = createWall(m, [[0, 0], [2000, 0]], 'W');
    const h = harness(m);
    h.set({ selectedExtrusionId: exId, multiSelection: [{ kind: 'wall', id: wallId }] });

    h.get().setSelectionLevelSpan(1, 2);
    expect(h.state().model.extrusions[exId].levelSpan).toEqual({ above: 1, below: 2 });
    expect(h.state().model.walls[wallId].levelSpan).toEqual({ above: 1, below: 2 });

    h.get().setSelectionLevelSpan(0, 0);
    expect(h.state().model.extrusions[exId].levelSpan).toBeUndefined();
    expect(h.state().model.walls[wallId].levelSpan).toBeUndefined();
  });

  it('a selected revolve takes the span / allLevels like other placeables (v42)', () => {
    const m = threeLevels();
    const pid = createPolygonProfile(m, [[100, 0], [300, 0], [300, 500], [100, 500]], 'sec');
    const rid = createRevolve(m, [{ profileId: pid }], { axisOrigin: [0, 0], axisDir: [0, 1], upright: true, levelId: 'L1' });
    const h = harness(m);
    h.set({ selectedRevolveId: rid });

    h.get().setSelectionLevelSpan(1, 0);
    expect(h.state().model.revolves[rid].levelSpan).toEqual({ above: 1, below: 0 });
    const idx = buildLevelIndex(h.state().model);
    expect(isShownOnLevel(h.state().model.revolves[rid], 'L2', idx)).toBe(true); // 1 above home L1
    expect(isShownOnLevel(h.state().model.revolves[rid], LEVEL_0_ID, idx)).toBe(false);

    h.get().setSelectionAllLevels(true);
    expect(h.state().model.revolves[rid].allLevels).toBe(true);
    expect(h.state().model.revolves[rid].levelSpan).toBeUndefined();
  });

  it('setSelectionAllLevels toggles allLevels and clears any span (and vice versa)', () => {
    const m = threeLevels();
    const { exId } = addSolid(m, LEVEL_0_ID, 0);
    const h = harness(m);
    h.set({ selectedExtrusionId: exId });

    h.get().setSelectionLevelSpan(1, 0);
    h.get().setSelectionAllLevels(true);
    expect(h.state().model.extrusions[exId].allLevels).toBe(true);
    expect(h.state().model.extrusions[exId].levelSpan).toBeUndefined();

    h.get().setSelectionAllLevels(false);
    expect(h.state().model.extrusions[exId].allLevels).toBeUndefined();
  });
});

describe('persistence (v25)', () => {
  it('round-trips a relative span + allLevels', () => {
    const m = threeLevels();
    const { exId } = addSolid(m, LEVEL_0_ID, 0);
    m.extrusions[exId].levelSpan = { above: 1, below: 2 };
    const pid = createOpenPathProfile(m, [[0, 0], [1000, 0]], 'Grid', 'L1');
    m.profiles[pid].allLevels = true;

    const round = deserializeModel(serializeModel(m));
    expect(round.version).toBe(SCHEMA_VERSION);
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(120);
    expect(round.extrusions[exId].levelSpan).toEqual({ above: 1, below: 2 });
    expect(round.profiles[pid].allLevels).toBe(true);
  });

  it('migrates a v24 file (named scope) to a relative span', () => {
    const m = threeLevels();
    const { exId } = addSolid(m, LEVEL_0_ID, 0); // home level-0
    const pid = createOpenPathProfile(m, [[0, 0], [1000, 0]], 'Grid', 'L1');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const raw = JSON.parse(serializeModel(m)) as any;
    raw.version = 24;
    // A selective solid: home level-0 + L1 + L2 (contiguous → exact span above:2).
    raw.extrusions[exId].levelScope = 'selective';
    raw.extrusions[exId].levelIds = ['L1', 'L2'];
    delete raw.extrusions[exId].levelSpan;
    // An `all` open path.
    raw.profiles[pid].levelScope = 'all';

    const back = deserializeModel(JSON.stringify(raw));
    expect(back.extrusions[exId].levelSpan).toEqual({ above: 2, below: 0 });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((back.extrusions[exId] as any).levelScope).toBeUndefined();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((back.extrusions[exId] as any).levelIds).toBeUndefined();
    expect(back.profiles[pid].allLevels).toBe(true);
  });
});
