/**
 * Dev-notes round 10: Cut (copy + delete), paste lands inside the open group
 * (adopted into the def, coordinates re-framed between the copy's and the open
 * group's frames), dimension layer assignment (hidden layer → not drawn, not
 * box-selectable; cleanup on layer delete), and dim-style widths referencing
 * pens (cleanup on pen delete).
 */
import { describe, it, expect, vi } from 'vitest';
import {
  emptyModel,
  createOpenPathProfile,
  reframePasted,
  entitiesInRect,
  emptySelectionRefs,
  DEFAULT_DIM_STYLE_ID,
  LEVEL_0_ID,
  type SceneModel,
  type DimensionAnno,
  type PastedRefs,
  type Id,
} from '../src/core/index';
import { createClipboardSlice } from '@state/slices/clipboard';
import { createAppearanceSlice } from '@state/slices/appearance';
import { createAnnotationsSlice } from '@state/slices/annotations';
import { createLayersSlice } from '@state/slices/layers';

/** Minimal store harness (same shape as tests/slices.test.ts). */
const harness = (model: SceneModel = emptyModel()) => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let state: any = { model, history: { past: [], future: [] } };
  const set = (patch: any) =>
    (state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) });
  const get = () => state;
  const commit = (fn: (m: SceneModel) => SceneModel) => {
    const prev = state.model;
    set({ model: fn(structuredClone(state.model)), history: { past: [...state.history.past, prev], future: [] } });
  };
  const install = (...slices: any[]) => {
    for (const slice of slices) Object.assign(state, slice(set, get, commit));
  };
  return { get, install, state: () => state, patch: (p: Record<string, unknown>) => Object.assign(state, p) };
};

/** A model with one top-level polyline; returns its profile + edge ids. */
const withPolyline = (): { m: SceneModel; profileId: Id; edgeIds: Id[] } => {
  const m = emptyModel();
  const profileId = createOpenPathProfile(m, [[2000, 0], [3000, 0], [3000, 500]], 'PL');
  return { m, profileId, edgeIds: m.profiles[profileId].edgeIds };
};

/** An empty group instance at `position` (def with no members yet). */
const withGroup = (m: SceneModel, position: [number, number], rotation = 0): Id => {
  m.componentDefs['def_t'] = { id: 'def_t', name: 'Def', memberIds: [] };
  m.groups['g_t'] = { id: 'g_t', name: 'G', transform: { position, rotation }, defId: 'def_t' };
  return 'g_t';
};

describe('cut (copy + delete)', () => {
  it('snapshots the selection to the clipboard, then deletes the originals', () => {
    const { m, edgeIds } = withPolyline();
    const h = harness(m);
    h.install(createClipboardSlice);
    const deleteSelection = vi.fn();
    h.patch({
      activeLevelId: LEVEL_0_ID,
      activeGroupId: null,
      currentSelectionRefs: () => ({ ...emptySelectionRefs(), edgeIds }),
      deleteSelection,
    });
    h.get().cutSelection();
    expect(h.state().clipboard).not.toBeNull();
    expect(Object.keys(h.state().clipboard.edges)).toHaveLength(edgeIds.length);
    expect(deleteSelection).toHaveBeenCalledTimes(1);
  });

  it('an empty selection cuts nothing', () => {
    const h = harness();
    h.install(createClipboardSlice);
    const deleteSelection = vi.fn();
    h.patch({
      activeLevelId: LEVEL_0_ID,
      activeGroupId: null,
      currentSelectionRefs: () => emptySelectionRefs(),
      deleteSelection,
    });
    h.get().cutSelection();
    expect(h.state().clipboard).toBeNull();
    expect(deleteSelection).not.toHaveBeenCalled();
  });
});

describe('paste with a group open', () => {
  it('adopts the paste into the open group def, re-framed into local coords', () => {
    const { m, edgeIds } = withPolyline();
    const groupId = withGroup(m, [1000, 0]); // local frame shifted +1000 in world x
    const h = harness(m);
    h.install(createClipboardSlice);
    h.patch({
      activeLevelId: LEVEL_0_ID,
      activeGroupId: null,
      currentSelectionRefs: () => ({ ...emptySelectionRefs(), edgeIds }),
    });
    // Copy at top level (world coords), then paste with the group open.
    h.get().copySelection();
    expect(h.state().clipboard.sourceGroupId).toBeNull();
    h.patch({ activeGroupId: groupId });
    h.get().pasteClipboard();

    const model: SceneModel = h.state().model;
    // The paste became a def member (one new openPath profile).
    const members = model.componentDefs['def_t'].memberIds;
    expect(members).toHaveLength(1);
    const newProfile = model.profiles[members[0]];
    expect(newProfile?.type).toBe('openPath');
    // World [2000,0] → group-local [1000,0]: the paste reads where the copy was.
    const first = model.edges[newProfile.edgeIds[0]];
    expect(first.start[0]).toBeCloseTo(1000);
    expect(first.start[1]).toBeCloseTo(0);
    // Originals untouched.
    expect(model.edges[edgeIds[0]].start[0]).toBeCloseTo(2000);
  });

  it('paste at top level stays top level, in place (no group, no re-frame)', () => {
    const { m, edgeIds } = withPolyline();
    withGroup(m, [1000, 0]);
    const h = harness(m);
    h.install(createClipboardSlice);
    h.patch({
      activeLevelId: LEVEL_0_ID,
      activeGroupId: null,
      currentSelectionRefs: () => ({ ...emptySelectionRefs(), edgeIds }),
    });
    h.get().copySelection();
    h.get().pasteClipboard();
    const model: SceneModel = h.state().model;
    expect(model.componentDefs['def_t'].memberIds).toHaveLength(0);
    // Two polylines now, both starting at x=2000 (paste in place).
    const starts = Object.values(model.profiles)
      .filter((p) => p.type === 'openPath')
      .map((p) => model.edges[p.edgeIds[0]].start[0]);
    expect(starts).toEqual([2000, 2000]);
  });

  it('reframePasted converts a rotated source frame into world', () => {
    const m = emptyModel();
    const pid = createOpenPathProfile(m, [[1, 0], [2, 0]], 'P');
    const edgeId = m.profiles[pid].edgeIds[0];
    const pasted: PastedRefs = {
      edgeIds: [edgeId],
      extrusionIds: [],
      revolveIds: [],
      wallIds: [],
      terrainIds: [],
      groupIds: [],
      annotationIds: [],
      filledRegionIds: [],
      importedModelIds: [],
    };
    // Source frame rotated +90°: local (1,0) sits at world (0,1).
    reframePasted(m, pasted, { position: [0, 0], rotation: Math.PI / 2 }, undefined);
    expect(m.edges[edgeId].start[0]).toBeCloseTo(0);
    expect(m.edges[edgeId].start[1]).toBeCloseTo(1);
    expect(m.edges[edgeId].end[1]).toBeCloseTo(2);
  });
});

describe('dimension layer assignment', () => {
  const withDim = (): { m: SceneModel; dimId: Id } => {
    const m = emptyModel();
    m.layers['lay_t'] = { id: 'lay_t', name: 'Annotations' };
    const dimId = 'dim_t';
    m.annotations[dimId] = {
      id: dimId,
      kind: 'dimension',
      dimType: 'aligned',
      a: { point: [0, 0] },
      b: { point: [1000, 0] },
    };
    return { m, dimId };
  };

  it('setDimensionLayer sets and clears (null → no layer)', () => {
    const { m, dimId } = withDim();
    const h = harness(m);
    h.install(createAnnotationsSlice);
    h.get().setDimensionLayer(dimId, 'lay_t');
    expect((h.state().model.annotations[dimId] as DimensionAnno).layerId).toBe('lay_t');
    h.get().setDimensionLayer(dimId, null);
    expect((h.state().model.annotations[dimId] as DimensionAnno).layerId).toBeUndefined();
  });

  it('a dimension on a hidden layer is not box-selectable', () => {
    const { m, dimId } = withDim();
    const box: [[number, number], [number, number]] = [[-100, -600], [1500, 600]];
    expect(entitiesInRect(m, box[0], box[1], 'crossing', null).annotationIds).toContain(dimId);
    (m.annotations[dimId] as DimensionAnno).layerId = 'lay_t';
    expect(
      entitiesInRect(m, box[0], box[1], 'crossing', null, null, { lay_t: true }).annotationIds,
    ).not.toContain(dimId);
    // Layer visible again → selectable again.
    expect(
      entitiesInRect(m, box[0], box[1], 'crossing', null, null, {}).annotationIds,
    ).toContain(dimId);
  });

  it('deleting the layer unassigns dimensions on it', () => {
    const { m, dimId } = withDim();
    (m.annotations[dimId] as DimensionAnno).layerId = 'lay_t';
    const h = harness(m);
    h.install(createLayersSlice);
    h.get().deleteLayer('lay_t');
    expect(h.state().model.layers['lay_t']).toBeUndefined();
    expect((h.state().model.annotations[dimId] as DimensionAnno).layerId).toBeUndefined();
  });
});

describe('dim-style widths referencing pens', () => {
  it('deletePen clears line / leader / tick pen references (fixed px fallback)', () => {
    const m = emptyModel();
    const st = m.dimStyles[DEFAULT_DIM_STYLE_ID];
    st.linePenId = 'pen-heavy';
    st.witnessPenId = 'pen-heavy';
    st.tickPenId = 'pen-heavy';
    const h = harness(m);
    h.install(createAppearanceSlice);
    h.get().deletePen('pen-heavy');
    const after = h.state().model.dimStyles[DEFAULT_DIM_STYLE_ID];
    expect(after.linePenId).toBeUndefined();
    expect(after.witnessPenId).toBeUndefined();
    expect(after.tickPenId).toBeUndefined();
    // The fixed px widths are still there to fall back on.
    expect(after.lineWidth).toBeCloseTo(1.2);
  });
});
