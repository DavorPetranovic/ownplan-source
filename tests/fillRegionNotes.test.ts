/**
 * Dev-note round: filled regions join the storey-visibility machinery (so the
 * Properties panel can set "show on stories" on them), and terrain material
 * regions gain an independent renovation status.
 *
 * Covers the pure selection helpers (`resolvePlaceableRefs` / `placeableLevelEls`
 * now fold in filled regions), the levels-slice actions writing the span /
 * allLevels onto a selected filled region, and the terrain slice's
 * `setTerrainRegionRenovation` setter.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createFilledRegion,
  resolvePlaceableRefs,
  placeableLevelEls,
  DEFAULT_MATERIAL_ID,
  type SceneModel,
  type Id,
} from '../src/core/index';
import { createLevelsSlice } from '@state/slices/levels';
import { createTerrainSlice } from '@state/slices/terrain';

const SQUARE: [number, number][] = [[0, 0], [1000, 0], [1000, 1000], [0, 1000]];

describe('filled regions in the placeable machinery', () => {
  it('resolvePlaceableRefs + placeableLevelEls fold in a single pick and a marquee', () => {
    const m = emptyModel();
    const a = createFilledRegion(m, SQUARE, 'A', {});
    const b = createFilledRegion(m, SQUARE, 'B', {});

    const single = resolvePlaceableRefs(m, { edgeIds: [], filledRegionId: a });
    expect(single.filledRegionIds).toEqual([a]);
    expect(placeableLevelEls(m, single)).toHaveLength(1);

    const marquee = resolvePlaceableRefs(m, {
      edgeIds: [],
      multi: [{ kind: 'filledRegion', id: b }],
    });
    expect(marquee.filledRegionIds).toEqual([b]);
  });
});

describe('levels slice writes storey visibility onto a selected filled region', () => {
  const harness = (model: SceneModel) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let state: any = {
      model,
      selectedEdgeIds: [],
      selectedExtrusionId: null,
      selectedTerrainId: null,
      selectedWallId: null,
      selectedGroupId: null,
      selectedAnnotationId: null,
      selectedFilledRegionId: null,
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

  it('setSelectionAllLevels / setSelectionLevelSpan target the filled region', () => {
    const m = emptyModel();
    const frId = createFilledRegion(m, SQUARE, 'A', {});
    const h = harness(m);
    h.set({ selectedFilledRegionId: frId });

    h.get().setSelectionAllLevels(true);
    expect(h.state().model.filledRegions[frId].allLevels).toBe(true);

    h.get().setSelectionLevelSpan(1, 2);
    expect(h.state().model.filledRegions[frId].allLevels).toBeUndefined();
    expect(h.state().model.filledRegions[frId].levelSpan).toEqual({ above: 1, below: 2 });

    h.get().setSelectionLevelSpan(0, 0);
    expect(h.state().model.filledRegions[frId].levelSpan).toBeUndefined();
  });
});

describe('terrain material region renovation status', () => {
  const harness = (model: SceneModel) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let state: any = { model, history: { past: [], future: [] } };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const set = (patch: any) =>
      (state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) });
    const get = () => state;
    const commit = (fn: (m: SceneModel) => SceneModel) => {
      state.model = fn(structuredClone(state.model));
    };
    Object.assign(state, createTerrainSlice(set, get, commit));
    return { get, state: () => state };
  };

  it('setTerrainRegionRenovation stores explicit statuses (incl. existing) and clears on null', () => {
    const m = emptyModel();
    const tId: Id = 'terrain_test';
    const rId: Id = 'region_test';
    m.terrains[tId] = {
      id: tId,
      name: 'T',
      boundary: [],
      points: {},
      contours: {},
      regions: { [rId]: { id: rId, outline: SQUARE, materialId: DEFAULT_MATERIAL_ID } },
    };
    const h = harness(m);

    h.get().setTerrainRegionRenovation(tId, rId, 'demolition');
    expect(h.state().model.terrains[tId].regions[rId].renovation).toBe('demolition');

    // 'existing' is stored explicitly so a region can stay Existing under a
    // Proposed/Demolition parent (dev note: separate status to parent).
    h.get().setTerrainRegionRenovation(tId, rId, 'existing');
    expect(h.state().model.terrains[tId].regions[rId].renovation).toBe('existing');

    h.get().setTerrainRegionRenovation(tId, rId, 'proposed');
    expect(h.state().model.terrains[tId].regions[rId].renovation).toBe('proposed');

    h.get().setTerrainRegionRenovation(tId, rId, null);
    expect(h.state().model.terrains[tId].regions[rId].renovation).toBeUndefined();
  });
});
