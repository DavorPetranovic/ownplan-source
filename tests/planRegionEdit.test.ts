/**
 * Plan regions as selectable, editable plan elements (Dev Notes a56e7cd0):
 * picking (outline first, interior only as a last resort), selection through
 * the hover-pick commit, Properties-style value edits, outline vertex edits
 * (move / insert / delete, keeping a triangle) and Delete, each undoable.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { emptyModel, pickCandidatesAt, LEVEL_0_ID, PLAN_REGION_INTERIOR_RANK } from '../src/core/index';

const INITIAL_STATE = useStore.getState();
beforeEach(() => {
  // A clean model, so nothing of the demo sits under the cursor.
  useStore.setState({ model: emptyModel(), activeLevelId: LEVEL_0_ID });
});
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
  useDisplayPrefs.getState().setPlanCut(false);
});

/** Draw a 2000 mm square plan region on the active storey; returns its id. */
const drawRegion = (): string => {
  useStore.getState().startDrawPlanRegion('polygon');
  useStore.getState().closeDraw([[0, 0], [2000, 0], [2000, 2000], [0, 2000]]);
  return Object.keys(useStore.getState().model.planRegions!)[0];
};

/** Draw a solid (extrusion) square inside the region. */
const drawSolid = () => {
  useStore.getState().startDrawRegion('polygon');
  useStore.getState().closeDraw([[500, 500], [1500, 500], [1500, 1500], [500, 1500]]);
};

const pickAt = (p: [number, number], radius = 20) => {
  const s = useStore.getState();
  return pickCandidatesAt(s.model, p, radius, null, null, s.activeLevelId);
};

describe('plan region pick', () => {
  it('is a candidate near its outline, line-like', () => {
    const id = drawRegion();
    const ranked = pickAt([1000, 5]);
    const hit = ranked.find((r) => r.candidate.kind === 'planRegion');
    // On the outline it also names the edge under the cursor (for the palette's edge tools).
    expect(hit?.candidate).toEqual({ kind: 'planRegion', id, edge: 0 });
    expect(hit!.rank).toBeLessThan(PLAN_REGION_INTERIOR_RANK);
  });

  it('inside, it ranks last so a solid inside it keeps the click (Tab still reaches it)', () => {
    const id = drawRegion();
    drawSolid();
    const ranked = pickAt([1000, 1000]);
    expect(ranked[0].candidate.kind).toBe('face');
    const last = ranked[ranked.length - 1];
    expect(last.candidate).toEqual({ kind: 'planRegion', id });
    expect(last.rank).toBe(PLAN_REGION_INTERIOR_RANK);
  });

  it('inside with nothing else under the cursor, it is the pick', () => {
    const id = drawRegion();
    expect(pickAt([300, 1700]).map((r) => r.candidate)).toEqual([{ kind: 'planRegion', id }]);
  });

  it('is not pickable outside, on another storey, or inside a group', () => {
    drawRegion();
    expect(pickAt([5000, 5000])).toEqual([]);
    const s = useStore.getState();
    expect(pickCandidatesAt(s.model, [1000, 1000], 20, null, null, 'other-level')).toEqual([]);
    expect(pickCandidatesAt(s.model, [1000, 1000], 20, 'some-group', null, s.activeLevelId).some((r) => r.candidate.kind === 'planRegion')).toBe(false);
  });
});

describe('plan region select', () => {
  it('hover + click selects it and opens its palette; hover skips it with the plan cut off', () => {
    const id = drawRegion(); // drawing turns the plan cut on
    const s = useStore.getState();
    s.updateHoverAt([300, 1700], 20, [0, 0]);
    expect(useStore.getState().hover?.candidates[0]).toEqual({ kind: 'planRegion', id });
    useStore.getState().commitPick(false, 10, 10);
    const after = useStore.getState();
    expect(after.selectedPlanRegionId).toBe(id);
    expect(after.palette?.target).toEqual({ kind: 'planRegion', id });

    useStore.getState().clearSelection();
    expect(useStore.getState().selectedPlanRegionId).toBeNull();

    useDisplayPrefs.getState().setPlanCut(false);
    useStore.getState().updateHoverAt([300, 1700], 20, [0, 0]);
    expect(useStore.getState().hover).toBeNull();
  });

  it('selecting another element clears it', () => {
    const id = drawRegion();
    useStore.getState().selectPlanRegion(id);
    expect(useStore.getState().selectedPlanRegionId).toBe(id);
    useStore.getState().selectAnnotation(null);
    expect(useStore.getState().selectedPlanRegionId).toBeNull();
  });

  it('Properties-style edits write through updatePlanRegion and undo', () => {
    const id = drawRegion();
    useStore.getState().updatePlanRegion(id, { name: 'Mezzanine', cutHeight: 2600, viewTop: 3500 });
    expect(useStore.getState().model.planRegions![id]).toMatchObject({ name: 'Mezzanine', cutHeight: 2600, viewTop: 3500 });
    useStore.getState().undo();
    expect(useStore.getState().model.planRegions![id].name).not.toBe('Mezzanine');
  });
});

describe('plan region outline edit', () => {
  it('moves a vertex (one undo step)', () => {
    const id = drawRegion();
    const before = useStore.getState().model.planRegions![id].outline;
    useStore.getState().movePlanRegionVertex(id, 2, [2500, 2400]);
    expect(useStore.getState().model.planRegions![id].outline[2]).toEqual([2500, 2400]);
    useStore.getState().undo();
    expect(useStore.getState().model.planRegions![id].outline).toEqual(before);
  });

  it('inserts a vertex on an edge midpoint, or at a dragged point', () => {
    const id = drawRegion();
    expect(useStore.getState().insertPlanRegionVertex(id, 0)).toBe(1);
    let o = useStore.getState().model.planRegions![id].outline;
    expect(o).toHaveLength(5);
    expect(o[1]).toEqual([1000, 0]);
    expect(useStore.getState().insertPlanRegionVertex(id, 4, [-300, 1000])).toBe(5);
    o = useStore.getState().model.planRegions![id].outline;
    expect(o).toHaveLength(6);
    expect(o[5]).toEqual([-300, 1000]);
  });

  it('deletes a vertex but keeps at least 3', () => {
    const id = drawRegion();
    expect(useStore.getState().deletePlanRegionVertex(id, 0)).toBe(true);
    expect(useStore.getState().model.planRegions![id].outline).toHaveLength(3);
    expect(useStore.getState().deletePlanRegionVertex(id, 0)).toBe(false);
    expect(useStore.getState().model.planRegions![id].outline).toHaveLength(3);
    useStore.getState().undo();
    expect(useStore.getState().model.planRegions![id].outline).toHaveLength(4);
  });
});

describe('plan region delete', () => {
  it('Delete removes the selected region, clears the selection, and undo brings it back', () => {
    const id = drawRegion();
    useStore.getState().openPalette({ kind: 'planRegion', id }, 0, 0);
    useStore.getState().deleteSelection();
    const s = useStore.getState();
    expect(s.model.planRegions![id]).toBeUndefined();
    expect(s.selectedPlanRegionId).toBeNull();
    expect(s.palette).toBeNull();
    useStore.getState().undo();
    expect(useStore.getState().model.planRegions![id]).toBeDefined();
  });
});
