import './ui/indexedDBStub'; // must load before @state/store
import { describe, expect, it } from 'vitest';
import { DEFAULT_PLAN_CUT_HEIGHT, LEVEL_0_ID, docOps, levelViewRange, planCutHeight, planRangeAreas } from '@core/index';
import { useStore } from '@state/store';

const s = () => useStore.getState();

const addPlanView = (): string => {
  const m = structuredClone(s().model);
  const id = 'view-cut-test';
  m.views[id] = { id, name: 'Cut test', kind: 'plan', levelId: LEVEL_0_ID, scale: 100 };
  useStore.setState({ model: m });
  return id;
};

describe('a plan view carries its own cut height', () => {
  it('falls back to the storey cut, then to the default', () => {
    const m = structuredClone(s().model);
    expect(planCutHeight(m, LEVEL_0_ID)).toBe(DEFAULT_PLAN_CUT_HEIGHT);
    m.levels[LEVEL_0_ID].cutHeight = 900;
    expect(planCutHeight(m, LEVEL_0_ID)).toBe(900);
    expect(planCutHeight(m, LEVEL_0_ID, 1800)).toBe(1800);
  });

  it('moves the storey area of the view range and leaves plan regions alone', () => {
    const m = structuredClone(s().model);
    const base = m.levels[LEVEL_0_ID].elevation;
    m.planRegions = {
      r1: { id: 'r1', levelId: LEVEL_0_ID, outline: [[0, 0], [1000, 0], [1000, 1000]], cutHeight: 2100 },
    };
    expect(levelViewRange(m, LEVEL_0_ID, 1800).cutZ).toBe(base + 1800);
    const areas = planRangeAreas(m, LEVEL_0_ID, 1800);
    expect(areas[0].range.cutZ).toBe(base + 1800);
    expect(areas[1].range.cutZ).toBe(base + 2100);
  });

  it('sets and clears through the store, one undo step each, on plan views only', () => {
    const id = addPlanView();
    s().setViewCutHeight(id, 1500);
    expect(s().model.views[id].cutHeight).toBe(1500);
    s().setViewCutHeight(id, null);
    expect(s().model.views[id].cutHeight).toBeUndefined();
    s().undo();
    expect(s().model.views[id].cutHeight).toBe(1500);

    const m = structuredClone(s().model);
    m.views.v3 = { id: 'v3', name: '3D', kind: '3d', scale: 100 };
    expect(docOps.setViewCutHeight(m, 'v3', 1500)).toBe(false);
    expect(docOps.setViewCutHeight(m, id, Number.NaN)).toBe(false);
  });
});
