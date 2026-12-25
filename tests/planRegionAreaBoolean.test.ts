/**
 * Add area / Subtract area on a plan region (v73 cut-height zone): the shared
 * region boolean draw flow on a `planRegion` RegionTarget reshapes the one-ring
 * outline in place; a result that splits the region or holds a hole is refused
 * with a notice and the model is left untouched (as for a text box).
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { emptyModel, LEVEL_0_ID, polygonArea, type SceneModel } from '../src/core/index';
import { applyRegionBoolean } from '../src/core/region/dispatch';

const INITIAL_STATE = useStore.getState();
beforeEach(() => {
  useStore.setState({ model: emptyModel(), activeLevelId: LEVEL_0_ID });
});
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
  useDisplayPrefs.getState().setPlanCut(false);
});
const s = () => useStore.getState();

/** Draw a 2000 mm square plan region on the active storey; returns its id. */
const drawRegion = (): string => {
  s().startDrawPlanRegion('polygon');
  s().closeDraw([[0, 0], [2000, 0], [2000, 2000], [0, 2000]]);
  return Object.keys(s().model.planRegions!)[0];
};

const SPLIT_OR_HOLE = 'That would split the outline into pieces, or cut a hole it cannot keep.';

describe('plan region Add area / Subtract area (store flow)', () => {
  it('Add area merges an overlapping shape into the outline, keeping the region values', () => {
    const id = drawRegion();
    s().updatePlanRegion(id, { cutHeight: 2400, name: 'Mezzanine' });
    s().startRegionAdd({ kind: 'planRegion', id });
    expect(s().draw?.mode).toBe('regionAdd');
    s().closeDraw([[1500, 500], [3000, 500], [3000, 1500], [1500, 1500]]);
    const r = s().model.planRegions![id];
    expect(Math.abs(polygonArea(r.outline))).toBeCloseTo(2000 * 2000 + 1000 * 1000, 0);
    expect(r.cutHeight).toBe(2400);
    expect(r.name).toBe('Mezzanine');
    expect(r.levelId).toBe(LEVEL_0_ID);
    expect(s().draw).toBeNull();
  });

  it('Subtract area notches the outline, one undo step', () => {
    const id = drawRegion();
    const before = s().model;
    s().startRegionSubtract({ kind: 'planRegion', id });
    s().closeDraw([[1500, -100], [2500, -100], [2500, 500], [1500, 500]]);
    const r = s().model.planRegions![id];
    expect(Math.abs(polygonArea(r.outline))).toBeCloseTo(2000 * 2000 - 500 * 500, 0);
    s().undo();
    expect(s().model.planRegions![id].outline).toEqual(before.planRegions![id].outline);
  });

  it('a cut through that would split the region is refused with a notice', () => {
    const id = drawRegion();
    const m0 = s().model;
    s().startRegionSubtract({ kind: 'planRegion', id });
    s().closeDraw([[900, -100], [1100, -100], [1100, 2100], [900, 2100]]);
    expect(s().notice).toBe(SPLIT_OR_HOLE);
    expect(s().model).toBe(m0);
  });

  it('a cut fully inside (a hole) is refused with a notice', () => {
    const id = drawRegion();
    const m0 = s().model;
    s().startRegionSubtract({ kind: 'planRegion', id });
    s().closeDraw([[500, 500], [1500, 500], [1500, 1500], [500, 1500]]);
    expect(s().notice).toBe(SPLIT_OR_HOLE);
    expect(s().model).toBe(m0);
  });

  it('an add that does not touch the region is refused and changes nothing', () => {
    const id = drawRegion();
    const m0 = s().model;
    s().startRegionAdd({ kind: 'planRegion', id });
    s().closeDraw([[5000, 5000], [6000, 5000], [6000, 6000], [5000, 6000]]);
    expect(s().notice).toBeTruthy();
    expect(s().model).toBe(m0);
  });
});

describe('applyRegionBoolean on a planRegion target', () => {
  const model = (): SceneModel => {
    const m = emptyModel();
    m.planRegions = { pr: { id: 'pr', levelId: LEVEL_0_ID, outline: [[0, 0], [1000, 0], [1000, 1000], [0, 1000]], cutHeight: 1200 } };
    return m;
  };

  it('an add wrapping round to enclose a hole is refused (oneRing), model untouched', () => {
    const m = model();
    const before = JSON.stringify(m);
    // A U that closes over the top: the union is a ring around an empty middle.
    const u = applyRegionBoolean(m, { kind: 'planRegion', id: 'pr' }, 'add', [
      [900, 0], [2000, 0], [2000, 2000], [-1000, 2000], [-1000, 0], [100, 0],
      [100, 1500], [1900, 1500], [1900, 100], [900, 100],
    ]);
    expect(u).toEqual({ ok: false, reason: 'oneRing', createdIds: [] });
    expect(JSON.stringify(m)).toBe(before);
  });

  it('a missing region is degenerate', () => {
    expect(applyRegionBoolean(model(), { kind: 'planRegion', id: 'nope' }, 'add', [[0, 0], [1, 0], [1, 1]]).ok).toBe(false);
  });
});
