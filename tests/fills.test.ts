/**
 * Plan fills (schema v22): a named 2D poché (`Fill`) assigned by `fillId` to a
 * closed polyline, a wall, a terrain (or its regions), or an extrusion face.
 * Covers closed-polyline creation, the seeded fill table, store assignment +
 * cleanup, and the persistence round-trip.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createOpenPathProfile,
  createPolygonProfile,
  makeId,
  serializeModel,
  deserializeModel,
  SCHEMA_VERSION,
  type SceneModel,
} from '../src/core/index';
import { createAppearanceSlice } from '../src/state/slices/appearance';

/** A minimal store harness (mirrors tests/snapping.test.ts). */
const harness = (model: SceneModel = emptyModel()) => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let state: any = {
    model,
    activeGroupId: null,
    history: { past: [], future: [] },
    selectedEdgeIds: [],
    selectedExtrusionId: null,
    selectedWallId: null,
    selectedTerrainId: null,
    multiSelection: [],
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const set = (patch: any) =>
    (state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) });
  const get = () => state;
  const commit = (fn: (m: SceneModel) => SceneModel) => {
    state.model = fn(structuredClone(state.model));
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const install = (...slices: any[]) => {
    for (const slice of slices) Object.assign(state, slice(set, get, commit));
  };
  return { get, set, install, state: () => state };
};

describe('closed polylines', () => {
  it('a closed openPath wraps the last edge back to the first + is flagged closed', () => {
    const m = emptyModel();
    const pid = createOpenPathProfile(m, [[0, 0], [1000, 0], [1000, 1000]], 'PL', undefined, undefined, true);
    const prof = m.profiles[pid];
    expect(prof.closed).toBe(true);
    expect(prof.edgeIds).toHaveLength(3); // 3 points → 3 edges (open would be 2)
    const last = m.edges[prof.edgeIds[2]];
    expect(last.end).toEqual([0, 0]); // wraps back to the start
  });

  it('an open polyline is unchanged (no wrap, no closed flag)', () => {
    const m = emptyModel();
    const pid = createOpenPathProfile(m, [[0, 0], [1000, 0], [1000, 1000]], 'PL');
    expect(m.profiles[pid].closed).toBeUndefined();
    expect(m.profiles[pid].edgeIds).toHaveLength(2);
  });
});

describe('fill resource table', () => {
  it('every model seeds a starter fill set', () => {
    const m = emptyModel();
    expect(Object.keys(m.fills).length).toBeGreaterThan(0);
    expect(m.fills['fill-solid'].pattern).toBe('solid');
  });

  it('addFill / updateFill / deleteFill (delete clears every assignment)', () => {
    const h = harness();
    h.install(createAppearanceSlice);
    const id = h.get().addFill('Brickwork');
    expect(h.state().model.fills[id].name).toBe('Brickwork');

    h.get().updateFill(id, { pattern: 'brick', color: '#aa3322' });
    expect(h.state().model.fills[id].pattern).toBe('brick');

    // Assign it to a solid, then delete the fill → the assignment is dropped.
    const m = h.state().model;
    const exId = makeId('extrusion');
    m.extrusions[exId] = {
      id: exId,
      name: 'S',
      type: 'extrudeRegion',
      outerProfileId: createPolygonProfile(m, [[0, 0], [1, 0], [1, 1]], 'P'),
      holeProfileIds: [],
      height: 3000,
      fillId: id,
    };
    h.get().deleteFill(id);
    expect(h.state().model.fills[id]).toBeUndefined();
    expect(h.state().model.extrusions[exId].fillId).toBeUndefined();
  });
});

describe('assignFillToSelection', () => {
  it('assigns to a selected solid, wall, terrain, and a closed polyline (by its edges)', () => {
    const m = emptyModel();
    // A closed polyline.
    const pid = createOpenPathProfile(m, [[0, 0], [100, 0], [100, 100]], 'PL', undefined, undefined, true);
    const edge = m.profiles[pid].edgeIds[0];
    // A solid.
    const exId = makeId('extrusion');
    m.extrusions[exId] = {
      id: exId, name: 'S', type: 'extrudeRegion',
      outerProfileId: createPolygonProfile(m, [[0, 0], [1, 0], [1, 1]], 'P'),
      holeProfileIds: [], height: 3000,
    };
    // A wall + a terrain.
    m.walls['w1'] = { id: 'w1', name: 'W', baseline: [[0, 0], [2000, 0]], justification: 'center' };
    m.terrains['t1'] = { id: 't1', name: 'T', boundary: [[0, 0, 0], [10, 0, 0], [10, 10, 0]], points: {}, contours: {}, regions: {} };

    const h = harness(m);
    h.install(createAppearanceSlice);
    h.set({
      selectedEdgeIds: [edge],
      selectedExtrusionId: exId,
      selectedWallId: 'w1',
      selectedTerrainId: 't1',
    });
    h.get().assignFillToSelection('fill-hatch');

    const mm = h.state().model;
    expect(mm.profiles[pid].fillId).toBe('fill-hatch'); // the closed polyline
    expect(mm.extrusions[exId].fillId).toBe('fill-hatch');
    expect(mm.walls['w1'].fillId).toBe('fill-hatch');
    expect(mm.terrains['t1'].fillId).toBe('fill-hatch');

    // Clearing (null) removes them all.
    h.get().assignFillToSelection(null);
    const cleared = h.state().model;
    expect(cleared.profiles[pid].fillId).toBeUndefined();
    expect(cleared.extrusions[exId].fillId).toBeUndefined();
    expect(cleared.walls['w1'].fillId).toBeUndefined();
    expect(cleared.terrains['t1'].fillId).toBeUndefined();
  });

  it('does NOT fill an open polyline (no enclosed area)', () => {
    const m = emptyModel();
    const pid = createOpenPathProfile(m, [[0, 0], [100, 0], [100, 100]], 'PL'); // open
    const edge = m.profiles[pid].edgeIds[0];
    const h = harness(m);
    h.install(createAppearanceSlice);
    h.set({ selectedEdgeIds: [edge] });
    h.get().assignFillToSelection('fill-hatch');
    expect(h.state().model.profiles[pid].fillId).toBeUndefined();
  });
});

describe('persistence (v22)', () => {
  it('fills + fillId + closed survive a serialize round-trip', () => {
    const m = emptyModel();
    const pid = createOpenPathProfile(m, [[0, 0], [100, 0], [100, 100]], 'PL', undefined, undefined, true);
    m.profiles[pid].fillId = 'fill-concrete';
    const back = deserializeModel(serializeModel(m));
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(120);
    expect(back.fills['fill-concrete'].pattern).toBe('concrete');
    expect(back.profiles[pid].closed).toBe(true);
    expect(back.profiles[pid].fillId).toBe('fill-concrete');
  });

  it('a pre-v22 file (no fills) loads with the seeded fill table', () => {
    const m = emptyModel();
    const raw = JSON.parse(serializeModel(m)) as Record<string, unknown>;
    delete raw.fills; // simulate an older file
    const back = deserializeModel(JSON.stringify(raw));
    expect(Object.keys(back.fills).length).toBeGreaterThan(0);
  });
});
