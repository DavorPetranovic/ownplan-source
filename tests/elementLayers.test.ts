/**
 * Per-element layers (dev notes: "fill region has no layer property" + "elements
 * inside groups should have layer assignment"). Solids, polylines, and filled
 * regions gain an optional `layerId`; hiding that layer must drop them from the
 * plan + picking (top-level or as a group member).
 *
 * Covers the core helpers that the render/pick passes consult
 * (`hiddenLayerEdgeIds` / `edgeLayerId`), the unified `assignLayerToSelection`
 * store action, the per-kind bulk `assignSelectionLayer`, and `deleteLayer`
 * unassigning every element kind.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createPolygonProfile,
  createOpenPathProfile,
  createFilledRegion,
  hiddenLayerEdgeIds,
  edgeLayerId,
  makeId,
  type SceneModel,
  type Id,
} from '../src/core/index';
import { createLayersSlice } from '@state/slices/layers';
import { createSelectionBulkSlice } from '@state/slices/selectionBulk';

const SQUARE: [number, number][] = [[0, 0], [1000, 0], [1000, 1000], [0, 1000]];

/** Add a square solid, returning its id + its outline edge ids. */
const addSolid = (m: SceneModel, ox = 0): { exId: Id; edges: Id[] } => {
  const pid = createPolygonProfile(m, [[ox, 0], [ox + 1000, 0], [ox + 1000, 1000], [ox, 1000]], 'P');
  const exId = makeId('extrusion');
  m.extrusions[exId] = { id: exId, name: 'S', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 3000 };
  return { exId, edges: m.profiles[pid].edgeIds };
};

/** A model with a layer 'L' and one solid, one polyline, one filled region on it. */
const seed = () => {
  const m = emptyModel();
  m.layers['L'] = { id: 'L', name: 'Layer L' };
  const { exId, edges: exEdges } = addSolid(m, 0);
  m.extrusions[exId].layerId = 'L';
  const pid = createOpenPathProfile(m, [[0, 0], [500, 500], [900, 100]], 'poly');
  m.profiles[pid].layerId = 'L';
  const frId = createFilledRegion(m, SQUARE, 'FR', {});
  m.filledRegions[frId].layerId = 'L';
  const frEdges = m.profiles[m.filledRegions[frId].outerProfileId].edgeIds;
  return { m, exId, exEdges, pid, polyEdges: m.profiles[pid].edgeIds, frId, frEdges };
};

describe('hiddenLayerEdgeIds', () => {
  it('is empty when no layer is toggled off, even if elements carry the layer', () => {
    const { m } = seed();
    expect(hiddenLayerEdgeIds(m, {}).size).toBe(0);
    expect(hiddenLayerEdgeIds(m, { L: false }).size).toBe(0);
  });

  it('collects the edges of every element on a hidden layer (solid, polyline, filled region)', () => {
    const { m, exEdges, polyEdges, frEdges } = seed();
    const hidden = hiddenLayerEdgeIds(m, { L: true });
    for (const id of [...exEdges, ...polyEdges, ...frEdges]) expect(hidden.has(id)).toBe(true);
  });

  it('leaves an element on another (visible) layer alone', () => {
    const { m } = seed();
    const other = addSolid(m, 5000); // no layer
    const hidden = hiddenLayerEdgeIds(m, { L: true });
    expect(other.edges.some((id) => hidden.has(id))).toBe(false);
  });
});

describe('edgeLayerId', () => {
  it('reports the owning element layer for a solid / polyline / filled-region edge', () => {
    const { m, exEdges, polyEdges, frEdges } = seed();
    expect(edgeLayerId(m, exEdges[0])).toBe('L');
    expect(edgeLayerId(m, polyEdges[0])).toBe('L');
    expect(edgeLayerId(m, frEdges[0])).toBe('L');
  });

  it('is undefined for an edge whose element carries no layer', () => {
    const m = emptyModel();
    const { edges } = addSolid(m, 0);
    expect(edgeLayerId(m, edges[0])).toBeUndefined();
  });
});

/** Minimal harness around the layers slice (mirrors storeyVisibility.test.ts). */
const layersHarness = (model: SceneModel) => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let state: any = {
    model,
    hiddenLayerIds: {},
    selectedEdgeIds: [],
    selectedExtrusionId: null,
    selectedTerrainId: null,
    selectedWallId: null,
    selectedGroupId: null,
    selectedFilledRegionId: null,
    multiSelection: [],
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const set = (patch: any) => (state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) });
  const get = () => state;
  const commit = (fn: (m: SceneModel) => SceneModel) => {
    state.model = fn(structuredClone(state.model));
  };
  Object.assign(state, createLayersSlice(set, get, commit));
  return { get, set, state: () => state };
};

describe('assignLayerToSelection', () => {
  it('assigns and clears the layer on a single selected filled region', () => {
    const { m, frId } = seed();
    delete m.filledRegions[frId].layerId; // start unassigned
    const h = layersHarness(m);
    h.set({ selectedFilledRegionId: frId });

    h.get().assignLayerToSelection('L');
    expect(h.state().model.filledRegions[frId].layerId).toBe('L');
    h.get().assignLayerToSelection(null);
    expect(h.state().model.filledRegions[frId].layerId).toBeUndefined();
  });

  it('assigns the layer to a selected solid (a group member re-homes the same way)', () => {
    const { m, exId } = seed();
    delete m.extrusions[exId].layerId;
    const h = layersHarness(m);
    h.set({ selectedExtrusionId: exId });
    h.get().assignLayerToSelection('L');
    expect(h.state().model.extrusions[exId].layerId).toBe('L');
  });

  it('ignores an unknown layer id', () => {
    const { m, exId } = seed();
    const h = layersHarness(m);
    h.set({ selectedExtrusionId: exId });
    h.get().assignLayerToSelection('nope');
    expect(h.state().model.extrusions[exId].layerId).toBe('L'); // unchanged
  });
});

describe('deleteLayer unassigns every element kind', () => {
  it('drops the layer from solids, polylines, filled regions (and the layer itself)', () => {
    const { m, exId, pid, frId } = seed();
    const h = layersHarness(m);
    h.get().deleteLayer('L');
    const back = h.state().model;
    expect(back.layers['L']).toBeUndefined();
    expect(back.extrusions[exId].layerId).toBeUndefined();
    expect(back.profiles[pid].layerId).toBeUndefined();
    expect(back.filledRegions[frId].layerId).toBeUndefined();
  });
});

describe('assignSelectionLayer (bulk, per kind)', () => {
  it('assigns the layer to marquee-selected solids', () => {
    const m = emptyModel();
    m.layers['L'] = { id: 'L', name: 'L' };
    const a = addSolid(m, 0);
    const b = addSolid(m, 3000);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let state: any = { model: m, multiSelection: [{ kind: 'extrusion', id: a.exId }, { kind: 'extrusion', id: b.exId }], selectedEdgeIds: [] };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const set = (patch: any) => (state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) });
    const get = () => state;
    const commit = (fn: (mm: SceneModel) => SceneModel) => { state.model = fn(structuredClone(state.model)); };
    Object.assign(state, createSelectionBulkSlice(set, get, commit));

    state.assignSelectionLayer('L', 'extrusion');
    expect(state.model.extrusions[a.exId].layerId).toBe('L');
    expect(state.model.extrusions[b.exId].layerId).toBe('L');
  });
});
