// @vitest-environment jsdom
/**
 * Roof stage 4 (v87): the Roof Plan command and the plan type actions in the
 * store. The drawing itself is pinned in roofPlan.test.ts.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { beforeEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { docOps, emptyModel, serializeModel } from '@core/index';
import { getCommand } from '@ui/commands';

describe('Roof Plan command (store)', () => {
  beforeEach(() => {
    useStore.getState().loadJson(serializeModel(emptyModel()));
  });

  it('creates a roof plan of the top storey and opens it', () => {
    const top = docOps.topStoreyId(useStore.getState().model)!;
    const id = getCommand('document.addRoofPlanView')!.run(useStore.getState()) as string;
    const st = useStore.getState();
    expect(st.model.views[id]).toMatchObject({ kind: 'plan', levelId: top, roofPlan: true, name: 'Roof Plan' });
    expect(st.activeViewId).toBe(id);
    // A second one gets a fresh name.
    const id2 = useStore.getState().addRoofPlanView()!;
    expect(useStore.getState().model.views[id2].name).toBe('Roof Plan 2');
  });

  it('toggles the plan type and the RL option through the store', () => {
    const id = useStore.getState().addRoofPlanView()!;
    useStore.getState().setViewRoofPlanRl(id, true);
    expect(useStore.getState().model.views[id].roofPlanRl).toBe(true);
    useStore.getState().setViewRoofPlan(id, false);
    expect(useStore.getState().model.views[id].roofPlan).toBeUndefined();
    expect(useStore.getState().model.views[id].roofPlanRl).toBeUndefined();
  });

  it('sets the plan type in one undo step', () => {
    const id = useStore.getState().addView('plan');
    useStore.getState().setViewPlanType(id, 'roofRl');
    expect(useStore.getState().model.views[id]).toMatchObject({ roofPlan: true, roofPlanRl: true });
    useStore.getState().undo();
    expect(useStore.getState().model.views[id].roofPlan).toBeUndefined();
    expect(useStore.getState().model.views[id].roofPlanRl).toBeUndefined();
    useStore.getState().redo();
    useStore.getState().setViewPlanType(id, 'roof');
    expect(useStore.getState().model.views[id].roofPlanRl).toBeUndefined();
    useStore.getState().setViewPlanType(id, 'floor');
    expect(useStore.getState().model.views[id].roofPlan).toBeUndefined();
  });

  it('creates a roof plan with its RLs in one undo step', () => {
    const id = useStore.getState().addRoofPlanView({ rl: true })!;
    expect(useStore.getState().model.views[id]).toMatchObject({ roofPlan: true, roofPlanRl: true });
    useStore.getState().undo();
    expect(useStore.getState().model.views[id]).toBeUndefined();
  });
});
