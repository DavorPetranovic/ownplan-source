/**
 * Plan cut (v73) store actions: drawing a plan region, editing the storey
 * view range, keeping it across a Levels-window apply, deleting a storey's
 * regions with it, and the save round-trip.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { serializeModel, deserializeModel, DEFAULT_PLAN_CUT_HEIGHT, LEVEL_0_ID, levelViewRange } from '../src/core/index';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
  useDisplayPrefs.getState().setPlanCut(false);
});

const drawSquare = () => {
  const s = useStore.getState();
  s.startDrawPlanRegion('polygon');
  useStore.getState().closeDraw([[0, 0], [2000, 0], [2000, 2000], [0, 2000]]);
};

describe('plan regions', () => {
  it('drawing one creates a region on the active storey at its cut height and turns the plan cut on', () => {
    drawSquare();
    const s = useStore.getState();
    const regions = Object.values(s.model.planRegions ?? {});
    expect(regions).toHaveLength(1);
    expect(regions[0].levelId).toBe(s.activeLevelId);
    expect(regions[0].outline).toHaveLength(4);
    expect(regions[0].cutHeight).toBe(DEFAULT_PLAN_CUT_HEIGHT);
    expect(s.draw).toMatchObject({ mode: 'planRegion', points: [] });
    expect(useDisplayPrefs.getState().planCut).toBe(true);
  });

  it('edits and deletes a region (each an undoable step)', () => {
    drawSquare();
    const id = Object.keys(useStore.getState().model.planRegions!)[0];
    useStore.getState().updatePlanRegion(id, { cutHeight: 2400, viewDepth: 300 });
    expect(useStore.getState().model.planRegions![id]).toMatchObject({ cutHeight: 2400, viewDepth: 300 });
    useStore.getState().updatePlanRegion(id, null);
    expect(useStore.getState().model.planRegions![id]).toBeUndefined();
  });

  it('survives a save round-trip', () => {
    drawSquare();
    const m = useStore.getState().model;
    const back = deserializeModel(serializeModel(m));
    expect(back.planRegions).toEqual(m.planRegions);
  });
});

describe('storey view range', () => {
  it('sets and clears the cut height and depth', () => {
    const { setLevelViewRange } = useStore.getState();
    const id = useStore.getState().activeLevelId;
    setLevelViewRange(id, { cutHeight: 900, viewDepth: 400 });
    const lv = useStore.getState().model.levels[id];
    expect(lv).toMatchObject({ cutHeight: 900, viewDepth: 400 });
    expect(levelViewRange(useStore.getState().model, id)).toMatchObject({ cutZ: lv.elevation + 900, bottomZ: lv.elevation - 400 });
    useStore.getState().setLevelViewRange(id, { cutHeight: undefined });
    expect(useStore.getState().model.levels[id].cutHeight).toBeUndefined();
  });

  it('a Levels-window apply with a stale draft keeps the live view range', () => {
    const id = useStore.getState().activeLevelId;
    const staleDraft = Object.values(useStore.getState().model.levels).map((l) => ({ ...l }));
    useStore.getState().setLevelViewRange(id, { cutHeight: 1500 });
    useStore.getState().applyLevels(staleDraft.map((l) => (l.id === id ? { ...l, name: 'Renamed' } : l)));
    const lv = useStore.getState().model.levels[id];
    expect(lv.name).toBe('Renamed');
    expect(lv.cutHeight).toBe(1500);
  });

  it("deleting a storey deletes its plan regions", () => {
    const upper = useStore.getState().addLevel('Upper', 3000);
    useStore.getState().setActiveLevel(upper);
    drawSquare();
    expect(Object.values(useStore.getState().model.planRegions!).some((r) => r.levelId === upper)).toBe(true);
    useStore.getState().deleteLevel(upper);
    expect(Object.values(useStore.getState().model.planRegions ?? {}).some((r) => r.levelId === upper)).toBe(false);
    expect(useStore.getState().model.levels[LEVEL_0_ID]).toBeDefined();
  });
});
