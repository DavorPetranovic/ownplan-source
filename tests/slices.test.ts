/**
 * P0-T5 — slice smoke tests. Each extracted store slice (P0-T4) is a pure
 * creator `(set, get, commit) => sliceObject`, so we can exercise it in
 * isolation with a tiny harness (no store singleton, no IndexedDB seeding):
 * build a state from the slice's own defaults, dispatch one action, assert the
 * resulting state. `tests/core.test.ts` is untouched.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  emptyModel,
  createPolygonProfile,
  createOpenPathProfile,
  createGroup,
  defMemberIds,
  createWall,
  makeId,
  polygonArea,
  profileVertices,
  profileRing,
  createFilledRegion,
  filledRegionRings,
  byLevelOrder,
  levelHeightToNext,
  insertLevelAtSlot,
  LEVEL_0_ID,
  type SceneModel,
  type Id,
  type Level,
} from '@core/index';
import { createMeasureSlice } from '@state/slices/measure';
import { createMoveSlice } from '@state/slices/move';
import { createRotateSlice } from '@state/slices/rotate';
import { createCopyArraySlice } from '@state/slices/copyArray';
import { createSplitSlice } from '@state/slices/split';
import { createPushPullSlice } from '@state/slices/pushpull';
import { createMoveDimSlice } from '@state/slices/moveDim';
import { createJogSlice } from '@state/slices/jog';
import { createDrawSlice } from '@state/slices/draw';
import { applyRegionBoolean } from '../src/core/region/dispatch';
import { createToolDefaultsSlice } from '@state/slices/toolDefaults';
import { createWallsSlice } from '@state/slices/walls';
import { createTerrainSlice } from '@state/slices/terrain';
import { createCropSlice } from '@state/slices/crop';
import { createSetOriginSlice, createRotateRefSlice } from '@state/slices/refTransform';
import { createSpacesSlice } from '@state/slices/spaces';
import { createReferencesSlice } from '@state/slices/references';
import { createLayersSlice } from '@state/slices/layers';
import { createSheetsSlice } from '@state/slices/sheets';
import { createViewspacesSlice } from '@state/slices/viewspaces';
import { createLevelsSlice } from '@state/slices/levels';
import { createParametersSlice } from '@state/slices/parameters';
import { createUiTogglesSlice } from '@state/slices/uiToggles';
import { createGroupsSlice } from '@state/slices/groups';
import { createPaletteLinkSlice } from '@state/slices/paletteLink';
import { createSelectionSlice } from '@state/slices/selection';
import { createHoverSlice } from '@state/slices/hover';
import { createRevolvesSlice } from '@state/slices/revolves';
import { createRevolve } from '@core/index';
import { setHiddenDxfLayersImperative } from '@state/dxf/dxfDrawings';

/**
 * A minimal store harness: holds a mutable `state`, a `set` that merges patches
 * (object or updater), a `get` returning the live state, and a `commit` that
 * applies the transform to the model (mirroring the real `commit`, minus solve).
 * Each slice is spread into `state` so cross-slice `get().action()` calls resolve.
 */
const harness = (model: SceneModel = emptyModel()) => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let state: any = { model, history: { past: [], future: [] } };
  const set = (patch: any) =>
    (state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) });
  const get = () => state;
  // Mirror the store's commit (push the pre-edit model onto history) so slices that
  // rely on undo() — e.g. the copy-array replace flow — behave as in the real store.
  const commit = (fn: (m: SceneModel) => SceneModel) => {
    const prev = state.model;
    set({ model: fn(structuredClone(state.model)), history: { past: [...state.history.past, prev], future: [] } });
  };
  // Minimal undo mirroring the store, so `get().undo()` resolves in the harness.
  state.undo = () => {
    const h = state.history;
    if (h.past.length === 0) return;
    set({ model: h.past[h.past.length - 1], history: { past: h.past.slice(0, -1), future: [state.model, ...h.future] } });
  };
  const install = (...slices: any[]) => {
    for (const slice of slices) Object.assign(state, slice(set, get, commit));
  };
  return { set, get, commit, install, state: () => state };
};

/** A model with one edge, one link, one terrain, and one reference for setup. */
const seedModel = (): { model: SceneModel; edgeId: Id; linkId: Id; terrainId: Id; refId: Id } => {
  const model = emptyModel();
  const pid = createPolygonProfile(model, [[0, 0], [1000, 0], [1000, 1000]], 'P');
  const edgeId = model.profiles[pid].edgeIds[0];
  const secondEdge = model.profiles[pid].edgeIds[1];
  const linkId = 'link_test';
  model.links[linkId] = {
    id: linkId,
    type: 'parallelOffset',
    referenceEdgeId: edgeId,
    dependentEdgeId: secondEdge,
    distance: 300,
    side: 'left',
  };
  const terrainId = 'terrain_test';
  model.terrains[terrainId] = { id: terrainId, name: 'T', boundary: [], points: {}, contours: {}, regions: {} };
  const refId = 'ref_test';
  model.references[refId] = { id: refId, name: 'R', kind: 'dxf' };
  return { model, edgeId, linkId, terrainId, refId };
};

describe('slice smoke tests (P0-T5)', () => {
  it('measure: startMeasure arms the command, addMeasurePoint appends', () => {
    const h = harness();
    h.install(createMeasureSlice);
    h.get().startMeasure();
    expect(h.state().measure).toEqual({ points: [], cursor: null });
    h.get().addMeasurePoint([1, 2]);
    expect(h.state().measure.points).toEqual([[1, 2]]);
  });

  it('move: startMove targets an edge', () => {
    const h = harness();
    h.install(createMoveSlice);
    h.get().startMove('edge_1');
    expect(h.state().move.target).toEqual({ kind: 'edge', edgeId: 'edge_1' });
  });

  it('move: "+ Multi" drops each copy at the live delta from a FIXED base (not cumulative)', () => {
    const model = emptyModel();
    const wallId = makeId('wall');
    model.walls[wallId] = { id: wallId, name: 'W', baseline: [[0, 0], [1000, 0]], justification: 'center', levelId: LEVEL_0_ID };
    const h = harness(model);
    h.set({ activeLevelId: LEVEL_0_ID });
    h.install(createMoveSlice);

    const refs = { edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [wallId], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [] };
    h.get().startSelectionMove(refs, true, true); // copy + multi
    expect(h.state().move.multi).toBe(true);
    h.get().setMoveBase([0, 0]);
    h.get().setMoveDelta('x', 1000);
    h.get().commitMove(); // copy A at +1000
    h.get().commitMove(); // copy B ALSO at +1000 (fixed base — NOT +2000)
    h.get().setMoveDelta('x', 2500);
    h.get().commitMove(); // copy C at +2500 (the live delta, still from the base)

    // Original end at 1000; A + B both at 2000 (same delta), C at 3500.
    const endXs = Object.values(h.state().model.walls)
      .map((w: any) => w.baseline[1][0])
      .sort((a: number, b: number) => a - b);
    expect(endXs).toEqual([1000, 2000, 2000, 3500]);
    expect(h.state().move.multiCount).toBe(3);
    expect(h.state().move).not.toBeNull(); // stays armed for more

    h.get().cancelMove(); // Esc / Finish
    expect(h.state().move).toBeNull();
  });

  it('copyArray: a single Move "+ Copy" arms it, then "*n" builds an external array', () => {
    const model = emptyModel();
    const wallId = makeId('wall');
    model.walls[wallId] = { id: wallId, name: 'W', baseline: [[0, 0], [1000, 0]], justification: 'center', levelId: LEVEL_0_ID };
    const h = harness(model);
    h.set({ activeLevelId: LEVEL_0_ID });
    h.install(createMoveSlice, createCopyArraySlice);

    const refs = { edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [wallId], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [] };
    h.get().startSelectionMove(refs, true); // single "+ Copy"
    h.get().setMoveBase([0, 0]);
    h.get().setMoveDelta('x', 1000);
    h.get().commitMove(); // copy at +1000 — arms copyArray
    expect(h.state().copyArray).not.toBeNull();
    expect(h.state().copyArray.kind).toBe('move');

    h.get().beginCopyArray('*');
    h.get().setCopyArrayValue('4'); // 4 copies total
    h.get().applyCopyArray();

    expect(h.state().copyArray.committed).toBe(true); // stays armed/adjustable
    // original(end 1000) + copies at +1000/+2000/+3000/+4000 → ends 2000…5000.
    const endXs = Object.values(h.state().model.walls)
      .map((w: any) => w.baseline[1][0])
      .sort((a: number, b: number) => a - b);
    expect(endXs).toEqual([1000, 2000, 3000, 4000, 5000]);
  });

  it('copyArray: "/n" subdivides the copy offset (internal array)', () => {
    const model = emptyModel();
    const wallId = makeId('wall');
    model.walls[wallId] = { id: wallId, name: 'W', baseline: [[0, 0], [900, 0]], justification: 'center', levelId: LEVEL_0_ID };
    const h = harness(model);
    h.set({ activeLevelId: LEVEL_0_ID });
    h.install(createMoveSlice, createCopyArraySlice);

    const refs = { edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [wallId], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [] };
    h.get().startSelectionMove(refs, true);
    h.get().setMoveBase([0, 0]);
    h.get().setMoveDelta('x', 900);
    h.get().commitMove(); // copy at +900
    h.get().beginCopyArray('/');
    h.get().setCopyArrayValue('3'); // divide 900 → copies at +300, +600, (+900 already placed)
    h.get().applyCopyArray();

    const endXs = Object.values(h.state().model.walls)
      .map((w: any) => w.baseline[1][0])
      .sort((a: number, b: number) => a - b);
    expect(endXs).toEqual([900, 1200, 1500, 1800]); // original + copies at +300/+600/+900
  });

  it('copyArray: a follow-up count replaces the array (undo the old, apply the new)', () => {
    const model = emptyModel();
    const wallId = makeId('wall');
    model.walls[wallId] = { id: wallId, name: 'W', baseline: [[0, 0], [1000, 0]], justification: 'center', levelId: LEVEL_0_ID };
    const h = harness(model);
    h.set({ activeLevelId: LEVEL_0_ID });
    h.install(createMoveSlice, createCopyArraySlice);

    const refs = { edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [wallId], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [] };
    h.get().startSelectionMove(refs, true);
    h.get().setMoveBase([0, 0]);
    h.get().setMoveDelta('x', 1000);
    h.get().commitMove(); // single copy at +1000

    // First array: *5 → 5 copies total.
    h.get().beginCopyArray('*');
    h.get().setCopyArrayValue('5');
    h.get().applyCopyArray();
    expect(h.state().copyArray.committed).toBe(true);
    expect(Object.keys(h.state().model.walls)).toHaveLength(6); // original + 5 copies

    // Retype *3 → the 5-array is undone and a 3-array applied (replace, not stack).
    h.get().beginCopyArray('*'); // reverts the committed 5-array first
    expect(Object.keys(h.state().model.walls)).toHaveLength(2); // back to original + single copy
    h.get().setCopyArrayValue('3');
    h.get().applyCopyArray();

    expect(h.state().copyArray.committed).toBe(true);
    const endXs = Object.values(h.state().model.walls)
      .map((w: any) => w.baseline[1][0])
      .sort((a: number, b: number) => a - b);
    expect(endXs).toEqual([1000, 2000, 3000, 4000]); // original + 3 copies (+1000/+2000/+3000)
  });

  it('copyArray: cancel keeps the single copy and disarms', () => {
    const model = emptyModel();
    const wallId = makeId('wall');
    model.walls[wallId] = { id: wallId, name: 'W', baseline: [[0, 0], [1000, 0]], justification: 'center', levelId: LEVEL_0_ID };
    const h = harness(model);
    h.set({ activeLevelId: LEVEL_0_ID });
    h.install(createMoveSlice, createCopyArraySlice);

    const refs = { edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [wallId], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [] };
    h.get().startSelectionMove(refs, true);
    h.get().setMoveBase([0, 0]);
    h.get().setMoveDelta('x', 1000);
    h.get().commitMove();
    expect(Object.keys(h.state().model.walls)).toHaveLength(2); // original + the one copy
    h.get().cancelCopyArray();
    expect(h.state().copyArray).toBeNull();
    expect(Object.keys(h.state().model.walls)).toHaveLength(2); // unchanged — copy stays
  });

  it('rotate: "+ Multi" drops each copy at the live sweep from a FIXED reference (not cumulative)', () => {
    const model = emptyModel();
    const wallId = makeId('wall');
    model.walls[wallId] = { id: wallId, name: 'W', baseline: [[1000, 0], [2000, 0]], justification: 'center', levelId: LEVEL_0_ID };
    const h = harness(model);
    h.set({ activeLevelId: LEVEL_0_ID });
    h.install(createRotateSlice);

    const refs = { edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [wallId], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [] };
    h.get().startSelectionRotate(refs, true, true); // copy + multi
    h.get().addRotatePoint([0, 0]); // pivot
    h.get().addRotatePoint([1000, 0]); // start line (along +x)
    h.get().addRotatePoint([0, 1000]); // +90° sweep → copy 1
    h.get().addRotatePoint([0, 1000]); // same sweep → copy 2 (ALSO +90°, NOT +180°)

    expect(h.state().rotate.multiCount).toBe(2);
    expect(h.state().rotate).not.toBeNull(); // stays armed
    expect(Object.keys(h.state().model.walls)).toHaveLength(3); // original + 2 clones
    // Both clones are at +90° (points at x≈0); a cumulative +180° would put a point
    // at x≈−1000, so assert nothing landed there.
    const anyAt180 = Object.values(h.state().model.walls).some((w: any) =>
      w.baseline.some((p: number[]) => p[0] < -1),
    );
    expect(anyAt180).toBe(false);

    h.get().cancelRotate();
    expect(h.state().rotate).toBeNull();
  });

  it('split: startSplit arms on an edge', () => {
    const h = harness();
    h.install(createSplitSlice);
    h.get().startSplit('edge_1');
    expect(h.state().split.target).toEqual({ kind: 'edge', edgeId: 'edge_1' });
    h.get().cancelSplit();
    expect(h.state().split).toBeNull();
  });

  it('pushpull: startPushPull arms on an edge', () => {
    const h = harness();
    h.install(createPushPullSlice);
    h.get().startPushPull('edge_1');
    expect(h.state().pushpull).toEqual({
      target: { kind: 'edge', edgeId: 'edge_1' },
      distance: 0,
      keyboard: false,
      snap: null,
    });
  });

  it('pushpull: startPushPullWallSegment arms on a wall run', () => {
    const h = harness();
    h.install(createPushPullSlice);
    h.get().startPushPullWallSegment('wall_1', 2);
    expect(h.state().pushpull).toEqual({
      target: { kind: 'wallSegment', wallId: 'wall_1', segIndex: 2 },
      distance: 0,
      keyboard: false,
      snap: null,
    });
  });

  it('moveDim: startMoveDim reads the link dimOffset', () => {
    const { model, linkId } = seedModel();
    const h = harness(model);
    h.install(createMoveDimSlice);
    h.get().startMoveDim(linkId);
    expect(h.state().moveDim.linkId).toBe(linkId);
  });

  it('jog: cancelJog clears the queue', () => {
    const h = harness();
    h.install(createJogSlice);
    h.set({ jog: { items: [], index: 0 } });
    h.get().cancelJog();
    expect(h.state().jog).toBeNull();
  });

  it('draw: startDrawRegion arms a polygon region', () => {
    const h = harness();
    h.install(createDrawSlice);
    h.get().startDrawRegion();
    expect(h.state().draw.mode).toBe('region');
    expect(h.state().draw.shape).toBe('polygon');
  });

  it('draw: startDrawPolyline arms an open path; closeDraw commits it open', () => {
    const h = harness();
    h.install(createDrawSlice);
    h.get().startDrawPolyline();
    expect(h.state().draw.mode).toBe('polyline');
    h.get().addDrawPoint([0, 0]);
    h.get().addDrawPoint([1000, 0]);
    h.get().closeDraw();
    expect(h.state().draw).toMatchObject({ mode: 'polyline', points: [] });
    const open = Object.values(h.state().model.profiles).find((p: any) => p.type === 'openPath') as any;
    expect(open).toBeTruthy();
    expect(open.edgeIds).toHaveLength(1); // 2 points → 1 open segment
  });

  /** A model with one 1000×1000 solid at the origin; returns its ids. */
  const solidModel = (): { model: SceneModel; exId: Id; pid: Id } => {
    const model = emptyModel();
    const pid = createPolygonProfile(model, [[0, 0], [1000, 0], [1000, 1000], [0, 1000]], 'Solid');
    const exId = 'ex_bool';
    model.extrusions[exId] = {
      id: exId,
      name: 'Solid',
      type: 'extrudeRegion',
      outerProfileId: pid,
      holeProfileIds: [],
      height: 3000,
    };
    return { model, exId, pid };
  };

  it('draw: startRegionSubtract carves the target solid on finish', () => {
    const { model, exId, pid } = solidModel();
    const h = harness(model);
    h.install(createDrawSlice);
    h.get().startRegionSubtract({ kind: 'extrusion', id: exId });
    expect(h.state().draw.mode).toBe('regionSubtract');
    // A corner cut overlapping the top-right corner (200×200 inside).
    for (const p of [[800, 800], [1200, 800], [1200, 1200], [800, 1200]]) h.get().addDrawPoint(p);
    h.get().closeDraw();
    expect(h.state().draw).toBeNull();
    expect(polygonArea(profileVertices(h.state().model, pid))).toBeCloseTo(1000 * 1000 - 200 * 200, 6);
  });

  it('draw: startDrawFilledRegion creates a filled region on finish', () => {
    const h = harness();
    h.install(createDrawSlice);
    h.get().startDrawFilledRegion('polygon');
    expect(h.state().draw.mode).toBe('filledRegion');
    for (const p of [[0, 0], [1000, 0], [1000, 1000], [0, 1000]]) h.get().addDrawPoint(p);
    h.get().closeDraw();
    expect(h.state().draw).toMatchObject({ mode: 'filledRegion', points: [] });
    const ids = Object.keys(h.state().model.filledRegions);
    expect(ids).toHaveLength(1);
    expect(h.state().model.filledRegions[ids[0]].holeProfileIds).toHaveLength(0);
    expect(polygonArea(filledRegionRings(h.state().model, ids[0]).outer)).toBeCloseTo(1000 * 1000, 6);
  });

  it('draw: startRegionSubtract on a filled region carves it on finish', () => {
    const m = emptyModel();
    const id = createFilledRegion(m, [[0, 0], [1000, 0], [1000, 1000], [0, 1000]], 'Fill');
    const h = harness(m);
    h.install(createDrawSlice);
    h.get().startRegionSubtract({ kind: 'filledRegion', id });
    for (const p of [[800, 800], [1200, 800], [1200, 1200], [800, 1200]]) h.get().addDrawPoint(p);
    h.get().closeDraw();
    expect(h.state().draw).toBeNull();
    expect(polygonArea(filledRegionRings(h.state().model, id).outer)).toBeCloseTo(1000 * 1000 - 200 * 200, 6);
  });

  it('draw: a non-overlapping subtract is rejected, sets a notice, leaves the model', () => {
    vi.useFakeTimers();
    try {
      const { model, exId, pid } = solidModel();
      const h = harness(model);
      h.install(createDrawSlice);
      h.get().startRegionSubtract({ kind: 'extrusion', id: exId });
      for (const p of [[2000, 2000], [2200, 2000], [2200, 2200]]) h.get().addDrawPoint(p);
      h.get().closeDraw();
      expect(h.state().draw).toBeNull();
      expect(h.state().notice).toBeTruthy();
      expect(polygonArea(profileVertices(h.state().model, pid))).toBeCloseTo(1000 * 1000, 6);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  // Self-crossing outlines are refused at draw time (user decision Q7 = d): a notice, no commit.
  const withFakeTimers = (fn: () => void) => {
    vi.useFakeTimers();
    try {
      fn();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  };
  const bowTie = [[800, 200], [1400, 800], [1400, 200], [800, 800]];

  it('draw: a self-crossing Add area cutter is refused with "Shape crosses itself."', () =>
    withFakeTimers(() => {
      const { model, exId, pid } = solidModel();
      const h = harness(model);
      h.install(createDrawSlice);
      h.get().startRegionAdd({ kind: 'extrusion', id: exId });
      for (const p of bowTie) h.get().addDrawPoint(p);
      h.get().closeDraw();
      expect(h.state().draw).toBeNull();
      expect(h.state().notice).toBe('Shape crosses itself.');
      expect(h.state().history.past).toHaveLength(0);
      expect(polygonArea(profileVertices(h.state().model, pid))).toBeCloseTo(1000 * 1000, 6);
    }));

  it('draw: a self-crossing region, filled region or terrain is not created', () =>
    withFakeTimers(() => {
      const h = harness();
      h.install(createDrawSlice);
      for (const start of ['startDrawRegion', 'startDrawFilledRegion', 'startDrawTerrain'] as const) {
        h.get()[start]();
        for (const p of bowTie) h.get().addDrawPoint(p);
        h.get().closeDraw();
        expect(h.state().notice).toBe('Shape crosses itself.');
      }
      expect(Object.keys(h.state().model.extrusions)).toHaveLength(0);
      expect(Object.keys(h.state().model.filledRegions)).toHaveLength(0);
      expect(Object.keys(h.state().model.terrains)).toHaveLength(0);
      expect(h.state().history.past).toHaveLength(0);
    }));

  it('draw: a hole crossing the solid outline is refused; one inside is cut', () =>
    withFakeTimers(() => {
      const { model, exId } = solidModel();
      const h = harness(model);
      h.install(createDrawSlice);
      h.get().startDrawHole(exId);
      for (const p of [[800, 200], [1200, 200], [1200, 600], [800, 600]]) h.get().addDrawPoint(p);
      h.get().closeDraw();
      expect(h.state().notice).toBe('Hole crosses the solid’s outline or another hole.');
      expect(h.state().model.extrusions[exId].holeProfileIds).toHaveLength(0);
      h.get().startDrawHole(exId);
      for (const p of [[200, 200], [600, 200], [600, 600], [200, 600]]) h.get().addDrawPoint(p);
      h.get().closeDraw();
      expect(h.state().model.extrusions[exId].holeProfileIds).toHaveLength(1);
      // A second hole crossing the first is refused too.
      h.get().startDrawHole(exId);
      for (const p of [[400, 400], [800, 400], [800, 800], [400, 800]]) h.get().addDrawPoint(p);
      h.get().closeDraw();
      expect(h.state().model.extrusions[exId].holeProfileIds).toHaveLength(1);
    }));

  it('draw: a hole touching an arc outline is cut, and Subtract area still works on that solid', () =>
    withFakeTimers(() => {
      const model = emptyModel();
      // 4 x 3 m solid whose top edge bulges out as an arc (stored tessellated at ARC_TOL_MM).
      const pts: [number, number][] = [[0, 0], [4000, 0], [4000, 3000], [0, 3000]];
      let pid = createPolygonProfile(model, pts, 'Solid', undefined, [0, 0, 1, 0]);
      if (!profileRing(model, pid).some((p) => p[1] > 3000.5)) pid = createPolygonProfile(model, pts, 'Solid', pid, [0, 0, -1, 0]);
      const exId = 'ex_arc';
      model.extrusions[exId] = { id: exId, name: 'Solid', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 3000 };
      // The true circle through three stored vertices of the arc; the tip sits on it between two of them.
      const ring = profileRing(model, pid);
      const top = ring.filter((p) => p[1] > 3000 + 1e-6);
      const k = Math.floor(top.length / 2);
      const [a, b, c] = [top[k - 1], top[k], top[k + 1]];
      const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
      const sq = (p: readonly number[]): number => p[0] * p[0] + p[1] * p[1];
      const cx = (sq(a) * (b[1] - c[1]) + sq(b) * (c[1] - a[1]) + sq(c) * (a[1] - b[1])) / d;
      const cy = (sq(a) * (c[0] - b[0]) + sq(b) * (a[0] - c[0]) + sq(c) * (b[0] - a[0])) / d;
      const R = Math.hypot(b[0] - cx, b[1] - cy);
      const mx = (b[0] + c[0]) / 2 - cx;
      const my = (b[1] + c[1]) / 2 - cy;
      const ml = Math.hypot(mx, my);
      const tip: [number, number] = [cx + (mx * R) / ml, cy + (my * R) / ml];

      const h = harness(model);
      h.install(createDrawSlice);
      h.get().startDrawHole(exId);
      for (const p of [[tip[0] - 150, tip[1] - 300], [tip[0] + 150, tip[1] - 300], tip]) h.get().addDrawPoint(p);
      h.get().closeDraw();
      expect(h.state().notice).not.toBe('Hole crosses the solid’s outline or another hole.');
      expect(h.state().model.extrusions[exId].holeProfileIds).toHaveLength(1);

      const before = h.state().history.past.length;
      h.get().startRegionSubtract({ kind: 'extrusion', id: exId });
      for (const p of [[-500, -500], [500, -500], [500, 500], [-500, 500]]) h.get().addDrawPoint(p);
      h.get().closeDraw();
      expect(h.state().notice).not.toBe('Couldn’t apply that area.');
      expect(h.state().history.past.length).toBeGreaterThan(before);
    }));

  it('draw: setDrawShape switches the geometry method and resets placed points (keeps the tool)', () => {
    const h = harness();
    h.install(createDrawSlice);
    h.get().startDrawRegion('polygon');
    h.get().addDrawPoint([0, 0]);
    h.get().addDrawPoint([1000, 0]);
    expect(h.state().draw.points).toHaveLength(2);

    h.get().setDrawShape('rectangle');
    expect(h.state().draw.shape).toBe('rectangle');
    expect(h.state().draw.mode).toBe('region'); // same tool, new method
    expect(h.state().draw.points).toHaveLength(0); // points cleared for the new method
  });

  it('draw: the rectangle method on a wall draws four walls, one per side, in one chain', () => {
    const h = harness();
    h.install(createDrawSlice, createToolDefaultsSlice); // a new wall takes the Wall tool's values
    h.get().startDrawWall();
    h.get().setDrawShape('rectangle');
    h.get().addDrawPoint([0, 0]); // first corner
    h.get().setDrawDelta('x', 1000); // opposite corner via the live delta
    h.get().setDrawDelta('y', 500);
    h.get().commitDrawShape();

    expect(h.state().draw).toMatchObject({ mode: 'wall', shape: 'rectangle', points: [] });
    // v77: one wall per run, all in one commit, sharing a chain tag.
    const walls = Object.values(h.state().model.walls) as any[];
    expect(walls).toHaveLength(4);
    for (const w of walls) expect(w.baseline).toHaveLength(2);
    for (let i = 0; i < 4; i++) expect(walls[i].baseline[1]).toEqual(walls[(i + 1) % 4].baseline[0]); // closed
    expect(new Set(walls.map((w) => w.chainId)).size).toBe(1);
    expect(walls[0].chainId).toBe(walls[0].id);
    expect(h.state().history.past).toHaveLength(1); // one undo step
  });

  it('draw: the rectangle method on a polyline yields a closed 4-segment loop', () => {
    const h = harness();
    h.install(createDrawSlice);
    h.get().startDrawPolyline();
    h.get().setDrawShape('rectangle');
    h.get().addDrawPoint([0, 0]);
    h.get().setDrawDelta('x', 1000);
    h.get().setDrawDelta('y', 500);
    h.get().commitDrawShape();

    const open = Object.values(h.state().model.profiles).find((p: any) => p.type === 'openPath') as any;
    expect(open).toBeTruthy();
    expect(open.edgeIds).toHaveLength(4); // 5 points (closed) → 4 rectangle sides
  });

  it('draw: a polyline drawn inside an open group becomes a member of that group', () => {
    // A group to author into (seeded with one open-path member so it exists).
    const model = emptyModel();
    const seedPid = createOpenPathProfile(model, [[0, 0], [100, 0]], 'seed');
    const gid = createGroup(model, [seedPid], 'G');
    const h = harness(model);
    h.install(createDrawSlice);
    h.set({ activeGroupId: gid, activeLevelId: LEVEL_0_ID });

    h.get().startDrawPolyline();
    h.get().addDrawPoint([0, 0]);
    h.get().addDrawPoint([1000, 0]);
    h.get().closeDraw();

    const group = h.state().model.groups[gid];
    const members = defMemberIds(h.state().model, group);
    expect(members).toHaveLength(2); // seed + the new polyline
    const newMemberId = members.find((id: Id) => id !== seedPid)!;
    const newMember = h.state().model.profiles[newMemberId];
    expect(newMember.type).toBe('openPath'); // an open path, owned by the group
    // Group members are stored local, so the path is NOT pinned to a storey
    // (the group's level governs it) — unlike a top-level polyline.
    expect(newMember.levelId).toBeUndefined();
  });

  it('walls: select + retype, and baseline editing (insert / delete nodes)', () => {
    const model = emptyModel();
    const wallId = createWall(model, [[0, 0], [1000, 0]], 'W', { thickness: 200 });
    const h = harness(model);
    h.install(createWallsSlice);

    h.get().selectWall(wallId);
    expect(h.state().selectedWallId).toBe(wallId);

    h.get().setWallThickness(wallId, 300);
    expect(h.state().model.walls[wallId].thickness).toBe(300);
    h.get().setWallJustification(wallId, 'left');
    expect(h.state().model.walls[wallId].justification).toBe('left');

    // v77: inserting a node splits the wall in two at the run's midpoint, and
    // arms a move on the shared node (the end of the first half).
    h.get().insertWallVertex(wallId, 0);
    const walls = Object.values(h.state().model.walls) as any[];
    expect(walls).toHaveLength(2);
    expect(h.state().model.walls[wallId].baseline).toEqual([[0, 0], [500, 0]]);
    expect(walls[1].baseline).toEqual([[500, 0], [1000, 0]]);
    expect(walls[1].thickness).toBe(300);
    expect(walls[1].justification).toBe('left');
    expect(h.state().move.target).toMatchObject({ kind: 'wallVertex', wallId, index: 1 });

    // Deleting the shared node merges the two walls back into one.
    h.get().deleteWallVertex(wallId, 1);
    expect(Object.keys(h.state().model.walls)).toEqual([wallId]);
    expect(h.state().model.walls[wallId].baseline).toEqual([[0, 0], [1000, 0]]);
  });

  it('walls: thickness, justification and height edit a multi-selection in one step', () => {
    const model = emptyModel();
    const a = createWall(model, [[0, 0], [1000, 0]], 'A', { thickness: 200 });
    const b = createWall(model, [[1000, 0], [1000, 1000]], 'B', { thickness: 100 });
    const h = harness(model);
    h.install(createWallsSlice);
    h.get().setWallThickness([a, b], 250);
    h.get().setWallJustification([a, b], 'right');
    h.get().setWallHeight([a, b], 2400);
    for (const id of [a, b]) {
      expect(h.state().model.walls[id]).toMatchObject({ thickness: 250, justification: 'right', height: 2400 });
    }
    expect(h.state().history.past).toHaveLength(3);
  });

  it('walls: thickness links to a parameter, and detaching bakes the resolved value', () => {
    const model = emptyModel();
    model.parameters['pw'] = { id: 'pw', name: 'Ext Wall', value: 350, unit: 'mm' };
    const wallId = createWall(model, [[0, 0], [1000, 0]], 'W', { thickness: 200 });
    const h = harness(model);
    h.install(createWallsSlice);

    h.get().setWallThicknessParameter(wallId, 'pw');
    expect(h.state().model.walls[wallId].thicknessParameterId).toBe('pw');

    h.get().setWallThicknessParameter(wallId, null);
    expect(h.state().model.walls[wallId].thicknessParameterId).toBeUndefined();
    expect(h.state().model.walls[wallId].thickness).toBe(350); // baked, not reset to default
  });

  it('walls: deleting a node below two points removes the whole wall', () => {
    const model = emptyModel();
    const wallId = createWall(model, [[0, 0], [1000, 0]], 'W', {});
    const h = harness(model);
    h.install(createWallsSlice);
    h.get().deleteWallVertex(wallId, 0);
    expect(h.state().model.walls[wallId]).toBeUndefined();
  });

  it('terrain: enterTerrain opens the context', () => {
    const { model, terrainId } = seedModel();
    const h = harness(model);
    h.install(createTerrainSlice);
    h.get().enterTerrain(terrainId);
    expect(h.state().activeTerrainId).toBe(terrainId);
    h.get().exitTerrain();
    expect(h.state().activeTerrainId).toBeNull();
  });

  it('terrain: startRegion arms, commitRegion writes a material region & re-arms', () => {
    const { model, terrainId } = seedModel();
    const h = harness(model);
    h.install(createTerrainSlice);
    h.get().enterTerrain(terrainId);
    h.get().startRegion();
    expect(h.state().region?.terrainId).toBe(terrainId);
    expect(h.state().region?.materialId).toBeTruthy();

    h.get().addRegionPoint([0, 0]);
    h.get().addRegionPoint([1000, 0]);
    h.get().addRegionPoint([1000, 1000]);
    h.get().commitRegion();

    const regions = Object.values(h.state().model.terrains[terrainId].regions) as { outline: unknown[]; materialId: string }[];
    expect(regions).toHaveLength(1);
    expect(regions[0].outline).toHaveLength(3);
    expect(regions[0].materialId).toBe(h.state().region.materialId);
    // Re-armed with the same material, fresh points, for the next region.
    expect(h.state().region.points).toEqual([]);

    // Deleting it clears the palette and drops it from the terrain.
    const regionId = (Object.keys(h.state().model.terrains[terrainId].regions))[0];
    h.get().deleteTerrainRegion(terrainId, regionId);
    expect(h.state().model.terrains[terrainId].regions).toEqual({});
  });

  it('crop: startCrop arms the outer ring on a reference', () => {
    const { model, refId } = seedModel();
    const h = harness(model);
    h.install(createCropSlice);
    h.get().startCrop(refId);
    expect(h.state().crop).toMatchObject({ referenceId: refId, stage: 'outer' });
  });

  it('setOrigin / rotateRef: arm on a reference', () => {
    const { model, refId } = seedModel();
    const h = harness(model);
    h.install(createSetOriginSlice, createRotateRefSlice);
    h.get().startSetOrigin(refId);
    expect(h.state().setOrigin.referenceId).toBe(refId);
    h.get().startRotateRef(refId);
    expect(h.state().rotateRef.stage).toBe('base');
  });

  it('spaces: addSpace appends and switches', () => {
    const h = harness();
    h.install(createSpacesSlice);
    const before = h.state().spaceOrder.length;
    const id = h.get().addSpace('Test', '2d3d');
    expect(h.state().spaceOrder.length).toBe(before + 1);
    expect(h.state().activeSpaceId).toBe(id);
  });

  it('references: addReference commits the document into the model', () => {
    const h = harness();
    h.install(createReferencesSlice);
    const id = h.get().addReference({ name: 'Plan', kind: 'dxf' });
    expect(h.state().model.references[id]).toMatchObject({ name: 'Plan', kind: 'dxf' });
  });

  it('layers: addLayer commits a named layer; toggleLayerVisibility flips it', () => {
    const h = harness();
    h.install(createLayersSlice);
    const id = h.get().addLayer('Walls');
    expect(h.state().model.layers[id]).toMatchObject({ name: 'Walls' });
    h.get().toggleLayerVisibility(id);
    expect(h.state().hiddenLayerIds[id]).toBe(true);
  });

  it('parameters: addParameter creates a named value; setParameterValue/renameParameter edit it', () => {
    const h = harness();
    h.install(createParametersSlice);
    const id = h.get().addParameter('Wall Width', 250);
    expect(h.state().model.parameters[id]).toMatchObject({ name: 'Wall Width', value: 250, unit: 'mm' });
    h.get().setParameterValue(id, 300);
    expect(h.state().model.parameters[id].value).toBe(300);
    h.get().renameParameter(id, 'Ext Wall');
    expect(h.state().model.parameters[id].name).toBe('Ext Wall');
  });

  it('parameters: deleteParameter is a no-op while a link or extrusion still uses it', () => {
    const model = emptyModel();
    model.parameters['p1'] = { id: 'p1', name: 'P', value: 100, unit: 'mm' };
    const pid = createPolygonProfile(model, [[0, 0], [1000, 0], [1000, 1000]], 'P');
    const edgeId = model.profiles[pid].edgeIds[0];
    const secondEdge = model.profiles[pid].edgeIds[1];
    model.links['link1'] = {
      id: 'link1',
      type: 'parallelOffset',
      referenceEdgeId: edgeId,
      dependentEdgeId: secondEdge,
      distance: 300,
      side: 'left',
      distanceParameterId: 'p1',
    };
    const h = harness(model);
    h.install(createParametersSlice);
    h.get().deleteParameter('p1');
    expect(h.state().model.parameters['p1']).toBeTruthy(); // still referenced — kept
    delete h.state().model.links['link1'];
    h.get().deleteParameter('p1');
    expect(h.state().model.parameters['p1']).toBeUndefined();
  });

  it('parameters: moveEdge / setExtrusionHeight / setExtrusionBaseOffset edit their target', () => {
    const { model, exId } = (() => {
      const m = emptyModel();
      const pid = createPolygonProfile(m, [[0, 0], [1000, 0], [1000, 1000], [0, 1000]], 'Solid');
      const exId = 'ex1';
      m.extrusions[exId] = { id: exId, name: 'Solid', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 3000 };
      return { model: m, exId };
    })();
    const edgeId = model.profiles[Object.keys(model.profiles)[0]].edgeIds[0];
    const h = harness(model);
    h.install(createParametersSlice);
    h.get().setExtrusionHeight(exId, 4000);
    expect(h.state().model.extrusions[exId].height).toBe(4000);
    h.get().setExtrusionBaseOffset(exId, 500);
    expect(h.state().model.extrusions[exId].baseOffset).toBe(500);
    h.get().setExtrusionBaseOffset(exId, 0);
    expect(h.state().model.extrusions[exId].baseOffset).toBeUndefined();
    const before = model.edges[edgeId].start;
    h.get().moveEdge(edgeId, [10, 20]);
    const after = h.state().model.edges[edgeId].start;
    expect(after).toEqual([before[0] + 10, before[1] + 20]);
  });

  it('uiToggles: snap tolerance clamps at 0; link labels + settings panel/window toggle', () => {
    const h = harness();
    h.install(createUiTogglesSlice);
    expect(h.state().snapTolerance).toBeGreaterThan(0);
    h.get().setSnapTolerance(-5);
    expect(h.state().snapTolerance).toBe(0);
    const before = h.state().showLinkLabels;
    h.get().toggleLinkLabels();
    expect(h.state().showLinkLabels).toBe(!before);
    h.get().toggleSettingsWindow();
    expect(h.state().showSettingsWindow).toBe(true);
    h.get().toggleResourceWindow('pens');
    expect(h.state().resourceWindows.pens).toBe(true);
    h.get().closeResourceWindow('pens');
    expect(h.state().resourceWindows.pens).toBe(false);
    h.get().openStoreyVisibility();
    expect(h.state().storeyVisibilityOpen).toBe(true);
    h.get().closeStoreyVisibility();
    expect(h.state().storeyVisibilityOpen).toBe(false);
  });

  it('uiToggles: setSplitFraction clamps and persists per-orientation', () => {
    const h = harness();
    h.install(createUiTogglesSlice);
    h.get().setSplitFraction('h', 1.5); // out of range → clamped
    expect(h.state().splitFraction.h).toBeLessThanOrEqual(1);
    h.get().setSplitFraction('v', 0.3);
    expect(h.state().splitFraction.v).toBeCloseTo(0.3);
  });

  it('groups: createGroupFromSelection groups edges; enterGroup/exitGroup toggle the context', () => {
    const model = emptyModel();
    const pid = createOpenPathProfile(model, [[0, 0], [1000, 0]], 'seed');
    const edgeId = model.profiles[pid].edgeIds[0];
    const h = harness(model);
    h.set({ selectedEdgeIds: [edgeId], selectedExtrusionId: null, multiSelection: [] });
    h.install(createGroupsSlice);

    h.get().createGroupFromSelection();
    const gid = h.state().selectedGroupId;
    expect(gid).toBeTruthy();
    expect(h.state().model.groups[gid]).toBeTruthy();

    h.get().enterGroup(gid);
    expect(h.state().activeGroupId).toBe(gid);
    h.get().exitGroup();
    expect(h.state().activeGroupId).toBeNull();

    h.get().renameGroup(gid, 'Door');
    expect(h.state().model.groups[gid].name).toBe('Door');

    h.get().ungroupGroup(gid);
    expect(h.state().model.groups[gid]).toBeUndefined();
  });

  it('groups: worldToActive / activeToWorld are the identity at top level', () => {
    const h = harness();
    h.install(createGroupsSlice);
    expect(h.get().worldToActive([12, 34])).toEqual([12, 34]);
    expect(h.get().activeToWorld([12, 34])).toEqual([12, 34]);
  });

  it('paletteLink: beginLink/cancelLink and beginGlueEdge/cancelGlue arm + clear their gesture', () => {
    const h = harness();
    h.install(createPaletteLinkSlice);
    h.get().beginLink('edge_1', 'rigid');
    expect(h.state().linkSourceId).toBe('edge_1');
    expect(h.state().linkMode).toBe('rigid');
    h.get().cancelLink();
    expect(h.state().linkSourceId).toBeNull();
    expect(h.state().linkMode).toBe('parallel');

    h.get().beginGlueEdge('edge_2');
    expect(h.state().glueSource).toEqual({ kind: 'edge', edgeId: 'edge_2' });
    h.get().cancelGlue();
    expect(h.state().glueSource).toBeNull();
  });

  it('paletteLink: openPalette selects the target and opens; closePalette clears it', () => {
    const h = harness();
    h.install(createPaletteLinkSlice);
    h.get().openPalette({ kind: 'edge', id: 'edge_1' }, 10, 20);
    expect(h.state().selectedEdgeIds).toEqual(['edge_1']);
    expect(h.state().palette).toEqual({ target: { kind: 'edge', id: 'edge_1' }, x: 10, y: 20 });
    h.get().closePalette();
    expect(h.state().palette).toBeNull();
  });

  it('paletteLink: openSelectionPalette only opens when something is selected', () => {
    const h = harness();
    h.install(createPaletteLinkSlice);
    const empty = { edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [] };
    h.set({ currentSelectionRefs: () => empty });
    h.get().openSelectionPalette(5, 5);
    expect(h.state().palette).toBeNull(); // nothing selected — no-op

    h.set({ currentSelectionRefs: () => ({ ...empty, edgeIds: ['edge_1'] }) });
    h.get().openSelectionPalette(5, 5);
    expect(h.state().palette).toEqual({ target: { kind: 'selection' }, x: 5, y: 5 });
  });

  it('paletteLink: createParallelLink links two edges; flipLinkSide/breakLink edit/remove it', () => {
    const { model, edgeId } = seedModel();
    const secondEdge = model.profiles[Object.keys(model.profiles)[0]].edgeIds[2];
    const h = harness(model);
    h.install(createPaletteLinkSlice);
    h.get().createParallelLink(edgeId, secondEdge);
    const linkId = h.state().selectedLinkId;
    expect(linkId).toBeTruthy();
    expect(h.state().model.links[linkId]).toMatchObject({ type: 'parallelOffset', referenceEdgeId: edgeId, dependentEdgeId: secondEdge });

    h.get().flipLinkSide(linkId);
    expect(h.state().model.links[linkId].side).toBe('right');

    h.get().assignLinkParameter(linkId, 'p1');
    expect(h.state().model.links[linkId].distanceParameterId).toBe('p1');
    h.get().assignLinkParameter(linkId, null);
    expect(h.state().model.links[linkId].distanceParameterId).toBeUndefined();

    h.get().breakLink(linkId);
    expect(h.state().model.links[linkId]).toBeUndefined();
    expect(h.state().selectedLinkId).toBeNull();
  });

  it('selection: selectEdge (additive/replace) and selectEdges (marquee) manage selectedEdgeIds', () => {
    const h = harness();
    h.install(createSelectionSlice);
    h.get().selectEdge('e1', false);
    expect(h.state().selectedEdgeIds).toEqual(['e1']);
    h.get().selectEdge('e2', true); // additive: adds
    expect(h.state().selectedEdgeIds.sort()).toEqual(['e1', 'e2']);
    h.get().selectEdge('e1', true); // additive toggle: removes
    expect(h.state().selectedEdgeIds).toEqual(['e2']);

    h.get().selectEdges(['e3', 'e4'], false);
    expect(h.state().selectedEdgeIds).toEqual(['e3', 'e4']);
    h.get().selectEdges(['e5'], true);
    expect(h.state().selectedEdgeIds.sort()).toEqual(['e3', 'e4', 'e5']);
  });

  it('selection: toggleInSelection folds single-id slots then toggles a second kind in', () => {
    const h = harness();
    h.install(createSelectionSlice);
    h.set({ selectedExtrusionId: 'ex1' });
    h.get().toggleInSelection({ kind: 'wall', id: 'w1' });
    // The prior single-object slot is folded into multiSelection alongside the new one.
    const kinds = h.state().multiSelection.map((r: { kind: string; id: string }) => `${r.kind}:${r.id}`).sort();
    expect(kinds).toEqual(['extrusion:ex1', 'wall:w1']);

    h.get().clearSelection();
    expect(h.state().multiSelection).toEqual([]);
    expect(h.state().selectedExtrusionId).toBeNull();
  });

  it('selection: currentSelectionRefs folds multiSelection + single-id slots into one bundle', () => {
    const h = harness();
    h.install(createSelectionSlice);
    h.set({
      selectedEdgeIds: ['e1'],
      selectedWallId: 'w1',
      multiSelection: [{ kind: 'extrusion', id: 'ex1' }],
    });
    const refs = h.get().currentSelectionRefs();
    expect(refs).toEqual({
      edgeIds: ['e1'],
      extrusionIds: ['ex1'],
      revolveIds: [],
      wallIds: ['w1'],
      terrainIds: [],
      groupIds: [],
      annotationIds: [],
      filledRegionIds: [],
    });
  });

  it('selection: deleteEdge drops the edge + any link referencing it', () => {
    const { model, edgeId, linkId } = seedModel();
    const h = harness(model);
    h.install(createSelectionSlice);
    h.get().deleteEdge(edgeId);
    expect(h.state().model.edges[edgeId]).toBeUndefined();
    expect(h.state().model.links[linkId]).toBeUndefined(); // the link pointed at it
    expect(h.state().selectedEdgeIds).toEqual([]);
  });

  it('selection: deleteExtrusion removes the solid; deleteSelection sweeps a multi-kind selection', () => {
    const { model, exId } = solidModel();
    const h = harness(model);
    h.install(createSelectionSlice);
    h.get().deleteExtrusion(exId);
    expect(h.state().model.extrusions[exId]).toBeUndefined();

    const m2 = emptyModel();
    const wallId = createWall(m2, [[0, 0], [1000, 0]], 'W', {});
    const frId = createFilledRegion(m2, [[0, 0], [500, 0], [500, 500], [0, 500]], 'F');
    const h2 = harness(m2);
    h2.install(createSelectionSlice);
    h2.set({ selectedWallId: wallId, multiSelection: [{ kind: 'filledRegion', id: frId }] });
    h2.get().deleteSelection();
    expect(h2.state().model.walls[wallId]).toBeUndefined();
    expect(h2.state().model.filledRegions[frId]).toBeUndefined();
    expect(h2.state().selectedWallId).toBeNull();
  });

  it('selection: setFilledRegionFill/Level + renameFilledRegion edit the record; selectAnnotation selects as a unit', () => {
    const m = emptyModel();
    const frId = createFilledRegion(m, [[0, 0], [500, 0], [500, 500], [0, 500]], 'F');
    m.levels['L1'] = { id: 'L1', name: 'L1', elevation: 3000 };
    const h = harness(m);
    h.install(createSelectionSlice);
    h.get().setFilledRegionFill(frId, 'fill1');
    expect(h.state().model.filledRegions[frId].fillId).toBe('fill1');
    h.get().setFilledRegionLevel(frId, 'L1');
    expect(h.state().model.filledRegions[frId].levelId).toBe('L1');
    h.get().renameFilledRegion(frId, 'Renamed');
    expect(h.state().model.filledRegions[frId].name).toBe('Renamed');

    h.get().selectAnnotation('anno1');
    expect(h.state().selectedAnnotationId).toBe('anno1');
    h.get().selectAnnotation(null);
    expect(h.state().selectedAnnotationId).toBeNull();
  });

  it('hover: updateHoverAt finds a candidate under the cursor; cycleHover reveals then advances; clearHover clears', () => {
    const { model, edgeId } = seedModel();
    const h = harness(model);
    h.install(createHoverSlice, createGroupsSlice);
    h.set({
      activeTerrainId: null,
      activeLevelId: LEVEL_0_ID,
      hiddenLayerIds: {},
      activeViewId: null,
      revealHiddenInView: false,
      alignDim: null,
    });
    const edge = model.edges[edgeId];
    const mid: [number, number] = [(edge.start[0] + edge.end[0]) / 2, (edge.start[1] + edge.end[1]) / 2];
    h.get().updateHoverAt(mid, 50, [100, 100]);
    expect(h.state().hover?.candidates.length).toBeGreaterThan(0);
    expect(h.state().hover?.listVisible).toBe(false);
    h.get().cycleHover();
    expect(h.state().hover?.listVisible).toBe(true);
    h.get().clearHover();
    expect(h.state().hover).toBeNull();
  });

  it('hover: setHoveredViewport drops the live cursor readout when leaving the 2D plan', () => {
    const h = harness();
    h.install(createHoverSlice);
    h.set({ pointerWorld: [10, 20] });
    h.get().setHoveredViewport('3d');
    expect(h.state().hoveredViewport).toBe('3d');
    expect(h.state().pointerWorld).toBeNull();
  });

  it('hover: commitPick on a plain edge click selects it and opens the palette', () => {
    const { model, edgeId } = seedModel();
    const h = harness(model);
    h.install(createHoverSlice, createPaletteLinkSlice, createSelectionSlice);
    h.set({ hover: { candidates: [{ kind: 'edge', id: edgeId }], index: 0, screen: [0, 0], listVisible: false } });
    h.get().commitPick(false, 50, 60);
    expect(h.state().selectedEdgeIds).toEqual([edgeId]);
    expect(h.state().palette).toEqual({ target: { kind: 'edge', id: edgeId }, x: 50, y: 60 });
    expect(h.state().hover).toBeNull();
  });

  it('hover: commitPick with shiftKey toggles the candidate into the selection and shows the selection palette', () => {
    const { model, edgeId } = seedModel();
    const h = harness(model);
    h.install(createHoverSlice, createPaletteLinkSlice, createSelectionSlice);
    h.set({ hover: { candidates: [{ kind: 'edge', id: edgeId }], index: 0, screen: [0, 0], listVisible: false } });
    h.get().commitPick(true, 10, 10);
    expect(h.state().selectedEdgeIds).toEqual([edgeId]);
    // Shift-building a selection keeps the action palette alive (dev note: it
    // used to vanish on every shift-click), reopened as the generic selection
    // palette at the click.
    expect(h.state().palette).toEqual({ target: { kind: 'selection' }, x: 10, y: 10 });
    // Toggling the same edge back out empties the selection — palette closes.
    h.set({ hover: { candidates: [{ kind: 'edge', id: edgeId }], index: 0, screen: [0, 0], listVisible: false } });
    h.get().commitPick(true, 10, 10);
    expect(h.state().selectedEdgeIds).toEqual([]);
    expect(h.state().palette).toBeNull();
  });

  it('hover: commitPick on a revolve click selects whichever candidate hover.index points to, not just the first one (dev-note: stacked revolves)', () => {
    // Two STACKED revolves (same footprint, different ids) — the raycaster could
    // hit either mesh first, but the selection must follow Tab's highlighted
    // candidate (hover.index), never whichever mesh happens to fire the DOM click.
    const model = emptyModel();
    const revolveA = createRevolve(model, []);
    const revolveB = createRevolve(model, []);
    const h = harness(model);
    h.install(createHoverSlice, createPaletteLinkSlice, createSelectionSlice, createRevolvesSlice);
    // Tab has cycled to the SECOND candidate (index 1 = revolveB), even though
    // revolveA is first in the candidate list (e.g. render/insertion order).
    h.set({
      hover: {
        candidates: [{ kind: 'revolve', id: revolveA }, { kind: 'revolve', id: revolveB }],
        index: 1,
        screen: [0, 0],
        listVisible: true,
      },
    });
    h.get().commitPick(false, 0, 0);
    expect(h.state().selectedRevolveId).toBe(revolveB);
  });

  it('hover: commitPick with an armed linkSourceId completes a parallel link on the next edge pick', () => {
    const { model, edgeId } = seedModel();
    const secondEdge = model.profiles[Object.keys(model.profiles)[0]].edgeIds[2];
    const h = harness(model);
    h.install(createHoverSlice, createPaletteLinkSlice, createSelectionSlice);
    h.set({ linkSourceId: edgeId, linkMode: 'parallel' });
    h.set({ hover: { candidates: [{ kind: 'edge', id: secondEdge }], index: 0, screen: [0, 0], listVisible: false } });
    h.get().commitPick(false, 0, 0);
    expect(h.state().linkSourceId).toBeNull();
    const linkId = h.state().selectedLinkId;
    expect(h.state().model.links[linkId]).toMatchObject({
      type: 'parallelOffset',
      referenceEdgeId: edgeId,
      dependentEdgeId: secondEdge,
    });
  });

  it('sheets: a plan view + sheet + viewport compose, and activating a plan sets the level', () => {
    const h = harness();
    h.set({ activeLevelId: 'level-0' });
    h.install(createSheetsSlice);
    const viewId = h.get().addView('plan', 'Ground Plan', { levelId: 'level-0', scale: 100 });
    expect(h.state().model.views[viewId]).toMatchObject({ kind: 'plan', scale: 100, levelId: 'level-0' });
    const sheetId = h.get().addSheet('A1', 'A-101');
    const vpId = h.get().addViewport(sheetId, viewId);
    expect(h.state().model.sheets[sheetId].viewports[vpId].viewId).toBe(viewId);
    expect(h.state().activeSheetId).toBe(sheetId);
    // Activating a plan view scopes the canvas to its level (P4-T3) and, being
    // a navigation to model space, closes the open sheet.
    h.set({ activeLevelId: 'other' });
    h.get().setActiveView(viewId);
    expect(h.state().activeLevelId).toBe('level-0');
    expect(h.state().activeSheetId).toBeNull();
  });

  it('places a 3D view on a sheet (G22: it prints its hidden-line drawing)', () => {
    const h = harness();
    h.set({ activeLevelId: 'level-0' });
    h.install(createSheetsSlice);
    const viewId = h.get().addView('3d', '3D View 1');
    const sheetId = h.get().addSheet('A1');
    const vpId = h.get().addViewport(sheetId, viewId);
    expect(vpId).not.toBeNull();
    expect(h.state().model.sheets[sheetId].viewports[vpId!].viewId).toBe(viewId);
  });

  it('sheets: switching level closes the open sheet (the Navigator is the way back)', () => {
    const h = harness();
    h.install(createSheetsSlice, createLevelsSlice);
    const sheetId = h.get().addSheet('A1');
    expect(h.state().activeSheetId).toBe(sheetId);
    h.get().setActiveLevel(LEVEL_0_ID);
    expect(h.state().activeSheetId).toBeNull();
  });

  it('masters: addMasterSpace flags a 2d Space; new sheets adopt the first master', () => {
    const h = harness();
    h.install(createSpacesSlice, createSheetsSlice);
    const mid = h.get().addMasterSpace('A2');
    expect(h.state().spaces[mid]).toMatchObject({ kind: '2d', master: { size: 'A2' } });
    expect(h.state().activeSpaceId).toBe(mid); // creating opens the master for editing
    h.get().setMasterSize(mid, 'A3');
    expect(h.state().spaces[mid].master.size).toBe('A3');
    // A sheet created with a master present adopts it; setSheetMaster clears it.
    const sheetId = h.get().addSheet('A1');
    expect(h.state().model.sheets[sheetId].masterId).toBe(mid);
    h.get().setSheetMaster(sheetId, null);
    expect(h.state().model.sheets[sheetId].masterId).toBeUndefined();
    h.get().setSheetMaster(sheetId, 'space_model'); // not a master → rejected
    expect(h.state().model.sheets[sheetId].masterId).toBeUndefined();
    h.get().setSheetMaster(sheetId, mid);
    expect(h.state().model.sheets[sheetId].masterId).toBe(mid);
  });

  it('drawings: setViewportClip stores a model-space crop and clears it', () => {
    const h = harness();
    h.set({ activeLevelId: 'level-0' });
    h.install(createSheetsSlice);
    const viewId = h.get().addView('plan', 'Plan', { levelId: 'level-0', scale: 100 });
    const sheetId = h.get().addSheet('A1');
    const vpId = h.get().addViewport(sheetId, viewId);
    const clip = { outer: [[0, 0], [1000, 0], [1000, 800], [0, 800]] as [number, number][], holes: [] };
    h.get().setViewportClip(sheetId, vpId, clip);
    expect(h.state().model.sheets[sheetId].viewports[vpId].clip).toEqual(clip);
    // A degenerate ring clears rather than storing an invisible drawing.
    h.get().setViewportClip(sheetId, vpId, { outer: [[0, 0], [1, 1]], holes: [] });
    expect(h.state().model.sheets[sheetId].viewports[vpId].clip).toBeUndefined();
    h.get().setViewportClip(sheetId, vpId, clip);
    h.get().setViewportClip(sheetId, vpId, null);
    expect(h.state().model.sheets[sheetId].viewports[vpId].clip).toBeUndefined();
  });

  it('drawings: a drawingCrop region boolean carves/merges the boundary; splits are rejected', () => {
    const h = harness();
    h.set({ activeLevelId: 'level-0', setNotice: () => {} });
    h.install(createSheetsSlice);
    // Level content: one 5000×3000 box corner so the placement origin is (0,0).
    h.state().model.edges['e1'] = { id: 'e1', start: [0, 0], end: [5000, 0] };
    h.state().model.edges['e2'] = { id: 'e2', start: [0, 0], end: [0, 3000] };
    const viewId = h.get().addView('plan', 'Plan', { levelId: 'level-0', scale: 100 });
    const sheetId = h.get().addSheet('A1');
    const vpId = h.get().addViewport(sheetId, viewId, { x: 20, y: 60, w: 50, h: 30 });
    // Subtract a rect overlapping the frame's right side: materializes the
    // frame (50×30mm @1:100 = 5000×3000 model) into a clip and carves it.
    const target = { kind: 'drawingCrop' as const, sheetId, viewportId: vpId };
    expect(applyRegionBoolean(h.state().model, target, 'subtract', [[4000, -100], [6000, -100], [6000, 3100], [4000, 3100]]).ok).toBe(true);
    let clip = h.state().model.sheets[sheetId].viewports[vpId].clip;
    expect(clip).toBeTruthy();
    const xs = clip.outer.map((p: [number, number]) => p[0]);
    expect(Math.max(...xs)).toBeCloseTo(4000, 3);
    // Add it back: the boundary grows east again.
    expect(applyRegionBoolean(h.state().model, target, 'add', [[3500, 0], [5000, 0], [5000, 3000], [3500, 3000]]).ok).toBe(true);
    clip = h.state().model.sheets[sheetId].viewports[vpId].clip;
    expect(Math.max(...clip.outer.map((p: [number, number]) => p[0]))).toBeCloseTo(5000, 3);
    // A cut through the middle would split it into two pieces → rejected.
    const before = JSON.stringify(clip);
    expect(applyRegionBoolean(h.state().model, target, 'subtract', [[2000, -100], [2500, -100], [2500, 3100], [2000, 3100]]).reason).toBe('oneRing');
    expect(JSON.stringify(h.state().model.sheets[sheetId].viewports[vpId].clip)).toBe(before);
  });

  it('drawings: armed boundary ops (push/pull + vertex move) commit through the clip', () => {
    const h = harness();
    h.set({ activeLevelId: 'level-0', setNotice: () => {} });
    h.install(createSheetsSlice);
    h.state().model.edges['e1'] = { id: 'e1', start: [0, 0], end: [5000, 0] };
    h.state().model.edges['e2'] = { id: 'e2', start: [0, 0], end: [0, 3000] };
    const viewId = h.get().addView('plan', 'Plan', { levelId: 'level-0', scale: 100 });
    const sheetId = h.get().addSheet('A1');
    const vpId = h.get().addViewport(sheetId, viewId, { x: 20, y: 60, w: 50, h: 30 });
    // Push/pull edge 1 (the frame's right side) 500mm outward via the armed op.
    h.get().startSheetBoundaryOp('pushpull', sheetId, vpId, 1);
    h.get().setSheetBoundaryOpValue({ distance: 500 });
    h.get().commitSheetBoundaryOp();
    let clip = h.state().model.sheets[sheetId].viewports[vpId].clip;
    expect(Math.max(...clip.outer.map((p: [number, number]) => p[0]))).toBeCloseTo(5500, 3);
    expect(h.state().sheetBoundaryOp).toBeNull();
    // Typing wins over the cursor once keyboard mode starts.
    h.get().startSheetBoundaryOp('vertexMove', sheetId, vpId, 0);
    h.get().setSheetBoundaryOpValue({ dx: 100, dy: 50 }, true);
    h.get().setSheetBoundaryOpValue({ dx: 9999, dy: 9999 }); // cursor after typing → ignored
    h.get().commitSheetBoundaryOp();
    clip = h.state().model.sheets[sheetId].viewports[vpId].clip;
    expect(clip.outer[0][0]).toBeCloseTo(100, 3);
    expect(clip.outer[0][1]).toBeCloseTo(50, 3);
    // Cancel leaves the boundary untouched.
    const before = JSON.stringify(clip);
    h.get().startSheetBoundaryOp('pushpull', sheetId, vpId, 0);
    h.get().setSheetBoundaryOpValue({ distance: 800 });
    h.get().cancelSheetBoundaryOp();
    expect(JSON.stringify(h.state().model.sheets[sheetId].viewports[vpId].clip)).toBe(before);
  });

  it('views: saveCurrentView captures the live viewport; activate restores its layers', () => {
    const h = harness();
    h.set({ activeLevelId: 'level-0', activeSpaceId: 'space_model', hiddenLayerIds: { L1: true } });
    h.install(createSheetsSlice);
    const id = h.get().saveCurrentView({ x: 100, y: 200, zoom: 0.5 });
    const v = h.state().model.views[id];
    expect(v).toMatchObject({ kind: 'plan', levelId: 'level-0', spaceId: 'space_model' });
    expect(v.camera).toEqual({ x: 100, y: 200, zoom: 0.5 });
    expect(v.hiddenLayers).toEqual(['L1']);
    expect(h.state().activeViewId).toBe(id);
    // Opening the linked view again keeps a temporary change (opening is
    // idempotent, UI-18); opening it after another view restores its layers.
    h.set({ hiddenLayerIds: {} });
    h.get().setActiveView(id);
    expect(h.state().hiddenLayerIds).toEqual({});
    const other = h.get().saveCurrentView(null);
    expect(h.state().settingsViewId).toBe(other);
    h.get().setActiveView(id);
    expect(h.state().hiddenLayerIds).toEqual({ L1: true });
  });

  it('views: toggleViewLayer flips a per-view layer and syncs the active view live', () => {
    const h = harness();
    h.set({ activeLevelId: 'level-0', activeSpaceId: 'space_model', hiddenLayerIds: {} });
    h.install(createSheetsSlice);
    const id = h.get().saveCurrentView(null);
    h.get().toggleViewLayer(id, 'Lx');
    expect(h.state().model.views[id].hiddenLayers).toEqual(['Lx']);
    expect(h.state().hiddenLayerIds).toEqual({ Lx: true }); // active view → live
    h.get().toggleViewLayer(id, 'Lx');
    expect(h.state().model.views[id].hiddenLayers).toEqual([]);
    expect(h.state().hiddenLayerIds).toEqual({});
  });

  it('viewspaces: saveViewspace captures the arrangement; applyViewspace restores it', () => {
    const h = harness();
    // The arrangement state + the setters applyViewspace drives through.
    h.set({
      viewportLayout: 'split-v',
      splitFraction: { h: 0.5, v: 0.7 },
      showSettingsPanel: true,
      resourceWindows: { pens: true, lines: false, materials: false, parameters: false, links: false, layers: false },
      setViewportLayout: (layout: any) => h.set({ viewportLayout: layout }),
      setSplitFraction: (o: 'h' | 'v', f: number) =>
        h.set((s: any) => ({ splitFraction: { ...s.splitFraction, [o]: f } })),
      toggleSettingsPanel: () => h.set((s: any) => ({ showSettingsPanel: !s.showSettingsPanel })),
    });
    h.install(createViewspacesSlice);
    const id = h.get().saveViewspace('Drafting');
    const vs = h.state().viewspaces[id];
    expect(vs).toMatchObject({ name: 'Drafting', layout: 'split-v', showSettingsPanel: true });
    expect(vs.splitFraction).toEqual({ h: 0.5, v: 0.7 });
    expect(h.state().viewspaceOrder).toContain(id);

    // Mutate the live arrangement, then re-apply the saved viewspace.
    h.get().setViewportLayout('2d');
    h.get().toggleSettingsPanel();
    h.set({ resourceWindows: { pens: false, lines: false, materials: false, parameters: false, links: false, layers: false } });
    h.get().applyViewspace(id);
    expect(h.state().viewportLayout).toBe('split-v');
    expect(h.state().showSettingsPanel).toBe(true);
    expect(h.state().resourceWindows.pens).toBe(true);

    h.get().deleteViewspace(id);
    expect(h.state().viewspaceOrder).not.toContain(id);
  });

  it('views: DXF layer visibility saves with the view and toggles per-reference', () => {
    setHiddenDxfLayersImperative({ refA: ['Walls'] }); // live DXF underlay state
    const h = harness();
    h.set({ activeLevelId: 'level-0', activeSpaceId: 'space_model', hiddenLayerIds: {} });
    h.install(createSheetsSlice);
    const id = h.get().saveCurrentView(null);
    expect(h.state().model.views[id].hiddenDxfLayers).toEqual({ refA: ['Walls'] });
    // Toggling a DXF layer for the active view updates the view's saved map.
    h.get().toggleViewDxfLayer(id, 'refA', 'Doors');
    expect(h.state().model.views[id].hiddenDxfLayers).toEqual({ refA: ['Walls', 'Doors'] });
    h.get().toggleViewDxfLayer(id, 'refA', 'Walls');
    expect(h.state().model.views[id].hiddenDxfLayers).toEqual({ refA: ['Doors'] });
    setHiddenDxfLayersImperative({}); // reset the shared underlay store for other tests
  });
});

/** A model with three storeys: level-0 (0), L1 (3000), L2 (6000). */
const threeLevelModel = (): SceneModel => {
  const model = emptyModel();
  model.levels.L1 = { id: 'L1', name: 'Level 1', elevation: 3000 };
  model.levels.L2 = { id: 'L2', name: 'Level 2', elevation: 6000 };
  return model;
};

/** Add a unit-square extrusion assigned to `levelId`; returns its id. */
const addSolidOnLevel = (m: SceneModel, levelId: Id): Id => {
  const pid = createPolygonProfile(m, [[0, 0], [1000, 0], [1000, 1000], [0, 1000]], 'P');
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
  return exId;
};

/** Ground→up ids exactly as `orderedLevels` would yield them (stable, RL-only,
 *  same-RL ties resolved by the map's key order — the real placement pipeline). */
const orderIds = (lv: Record<string, Level>): string[] =>
  (Object.values(lv) as Level[]).sort(byLevelOrder).map((l) => l.id);

describe('levels: insertLevelAtSlot placement (pure)', () => {
  // asc = [L0(0), L1(3000), L2(6000)]
  const asc = (): Level[] => [
    { id: 'L0', name: 'L0', elevation: 0 },
    { id: 'L1', name: 'L1', elevation: 3000 },
    { id: 'L2', name: 'L2', elevation: 6000 },
  ];

  it('slot 0 inserts below the bottom at the bottom RL', () => {
    const out = insertLevelAtSlot(asc(), 0, 'X', 'X');
    expect(out.map((l) => l.id)).toEqual(['X', 'L0', 'L1', 'L2']);
    expect(out[0].elevation).toBe(0); // 0-offset from the level above (the old bottom)
  });

  it('slot 1 inserts between L0 and L1 at L0’s RL', () => {
    const out = insertLevelAtSlot(asc(), 1, 'X', 'X');
    expect(out.map((l) => l.id)).toEqual(['L0', 'X', 'L1', 'L2']);
    expect(out[1].elevation).toBe(0); // 0-offset from the level below (L0)
  });

  it('slot 2 inserts between L1 and L2 at L1’s RL', () => {
    const out = insertLevelAtSlot(asc(), 2, 'X', 'X');
    expect(out.map((l) => l.id)).toEqual(['L0', 'L1', 'X', 'L2']);
    expect(out[2].elevation).toBe(3000);
  });

  it('slot N (= length) inserts above the top at the top RL', () => {
    const out = insertLevelAtSlot(asc(), 3, 'X', 'X');
    expect(out.map((l) => l.id)).toEqual(['L0', 'L1', 'L2', 'X']);
    expect(out[3].elevation).toBe(6000);
  });
});

describe('levels: RL management (insert + height cascade)', () => {
  // Insert at slot `k` through the real pipeline (panel splice → applyLevels →
  // orderedLevels) and assert the new level lands — and stays — exactly there.
  const insertAtSlot = (h: ReturnType<typeof harness>, k: number, id: string) => {
    const asc = (Object.values(h.state().model.levels) as Level[]).sort(byLevelOrder);
    h.get().applyLevels(insertLevelAtSlot(asc, k, id, id));
  };

  it('every slot lands the new level at the matching ground→up index', () => {
    // Bottom slot 0 → below everything (the previously-broken basement case).
    let h = harness(threeLevelModel());
    h.install(createLevelsSlice);
    insertAtSlot(h, 0, 'B');
    expect(orderIds(h.state().model.levels)).toEqual(['B', LEVEL_0_ID, 'L1', 'L2']);
    expect(h.state().model.levels.B.elevation).toBe(0);

    // Middle slot 1 → between level-0 and L1, at level-0's RL.
    h = harness(threeLevelModel());
    h.install(createLevelsSlice);
    insertAtSlot(h, 1, 'M');
    expect(orderIds(h.state().model.levels)).toEqual([LEVEL_0_ID, 'M', 'L1', 'L2']);

    // Top slot 3 → above L2, at L2's RL.
    h = harness(threeLevelModel());
    h.install(createLevelsSlice);
    insertAtSlot(h, 3, 'T');
    expect(orderIds(h.state().model.levels)).toEqual([LEVEL_0_ID, 'L1', 'L2', 'T']);
    expect(h.state().model.levels.T.elevation).toBe(6000);
  });

  it('after a 0-offset insert, the level below reports height-to-next 0 (same-RL gap)', () => {
    const h = harness(threeLevelModel());
    h.install(createLevelsSlice);
    insertAtSlot(h, 2, 'X'); // between L1 and L2, shares L1's RL (3000)
    const asc = (Object.values(h.state().model.levels) as Level[]).sort(byLevelOrder);
    const iL1 = asc.findIndex((l) => l.id === 'L1');
    expect(levelHeightToNext(asc, iL1)).toBe(0); // gap up to the new same-RL level
  });

  it('setLevelHeight on an intermediate level cascades the levels above', () => {
    const h = harness(threeLevelModel());
    h.install(createLevelsSlice);
    h.get().setLevelHeight(LEVEL_0_ID, 4000); // gap level-0→L1 was 3000
    const lv = h.state().model.levels;
    expect(lv[LEVEL_0_ID].elevation).toBe(0); // edited level stays put
    expect(lv.L1.elevation).toBe(4000); // shifted +1000
    expect(lv.L2.elevation).toBe(7000); // shifted +1000 (relative spacing kept)
    expect(lv[LEVEL_0_ID].height).toBeUndefined(); // gap is the source of truth
  });

  it('setLevelHeight on the top level stores an explicit height; nothing moves', () => {
    const h = harness(threeLevelModel());
    h.install(createLevelsSlice);
    h.get().setLevelHeight('L2', 5000);
    const lv = h.state().model.levels;
    expect(lv.L2.height).toBe(5000);
    expect(lv.L2.elevation).toBe(6000);
    expect(lv.L1.elevation).toBe(3000);
    expect(lv[LEVEL_0_ID].elevation).toBe(0);
  });

  it('applyLevels batch-commits a draft: inserts, renames, and reassigns deletees', () => {
    const m = threeLevelModel();
    // Put a solid on L2 so we can prove its occupants get reassigned on delete.
    const ex = addSolidOnLevel(m, 'L2');
    const h = harness(m);
    h.install(createLevelsSlice);

    // Draft: drop L2, rename L1, add a new storey at 9000.
    const draft = [
      { id: LEVEL_0_ID, name: 'Ground', elevation: 0 },
      { id: 'L1', name: 'First', elevation: 3000 },
      { id: 'NEW', name: 'Roof', elevation: 9000 },
    ];
    h.get().applyLevels(draft);
    const lv = h.state().model.levels;

    expect(Object.keys(lv).sort()).toEqual(['L1', 'NEW', LEVEL_0_ID].sort());
    expect(lv.L1.name).toBe('First');
    expect(lv.NEW.elevation).toBe(9000);
    expect(lv.L2).toBeUndefined();
    // L2's solid reassigns to the nearest surviving level below 6000 → L1 (3000).
    expect(h.state().model.extrusions[ex].levelId).toBe('L1');
  });

  it('applyLevels repoints the active level when it was deleted', () => {
    const h = harness(threeLevelModel());
    h.install(createLevelsSlice);
    h.get().setActiveLevel('L2');
    h.get().applyLevels([
      { id: LEVEL_0_ID, name: 'Level 0', elevation: 0 },
      { id: 'L1', name: 'Level 1', elevation: 3000 },
    ]);
    expect(h.state().activeLevelId).toBe(LEVEL_0_ID); // fell back to the lowest survivor
  });
});
