/**
 * Dev-note feature: per-view element hiding. Hidden state is a P4a per-entity
 * override (`hidden: true`) on the ACTIVE view: hideSelectionInView writes it
 * for the selection's edges, unhideEntityInView/unhideAllInView strip it (and
 * keep unrelated override attributes), and resolveAppearance reports it so the
 * renderers/pick skip the element. Uses the shared slice harness pattern.
 */

import { describe, it, expect } from 'vitest';
import { emptyModel, resolveAppearance, type SceneModel, type AttrDelta } from '../src/core/index';
import { createSheetsSlice } from '@state/slices/sheets';

const modelWithView = (): SceneModel => {
  const m = emptyModel();
  m.edges['e1'] = { id: 'e1', start: [0, 0], end: [1000, 0] };
  m.edges['e2'] = { id: 'e2', start: [1000, 0], end: [1000, 1000] };
  m.views['v1'] = { id: 'v1', name: 'V1', kind: 'plan', scale: 100 };
  return m;
};

const harness = (model: SceneModel) => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let state: any = { model, history: { past: [], future: [] } };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const set = (patch: any) =>
    (state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) });
  const get = () => state;
  const commit = (fn: (m: SceneModel) => SceneModel) => {
    const prev = state.model;
    set({ model: fn(structuredClone(state.model)), history: { past: [...state.history.past, prev], future: [] } });
  };
  // Cross-slice calls the sheets slice makes.
  state.currentSelectionRefs = () => ({
    edgeIds: state.selectedEdgeIds ?? [],
    extrusionIds: [], wallIds: [], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [],
  });
  state.clearSelection = () => set({ selectedEdgeIds: [] });
  Object.assign(state, createSheetsSlice(set, get, commit));
  return { get, set };
};

describe('per-view element hiding', () => {
  it('hideSelectionInView writes hidden overrides on the active view only', () => {
    const { get, set } = harness(modelWithView());
    set({ activeViewId: 'v1', selectedEdgeIds: ['e1', 'e2'] });
    get().hideSelectionInView();
    const view = get().model.views['v1'];
    expect(view.overrides?.byEntity?.['e1']?.hidden).toBe(true);
    expect(view.overrides?.byEntity?.['e2']?.hidden).toBe(true);
    // resolveAppearance reports it with the view, and not without.
    expect(resolveAppearance(get().model, 'e1', view).hidden).toBe(true);
    expect(resolveAppearance(get().model, 'e1', null).hidden).toBe(false);
    // The now-hidden selection was cleared.
    expect(get().selectedEdgeIds).toEqual([]);
  });

  it('does nothing without an active view', () => {
    const { get, set } = harness(modelWithView());
    set({ activeViewId: null, selectedEdgeIds: ['e1'] });
    get().hideSelectionInView();
    expect(get().model.views['v1'].overrides).toBeUndefined();
  });

  it('unhideEntityInView strips the flag but keeps other override attrs', () => {
    const { get, set } = harness(modelWithView());
    set({ activeViewId: 'v1', selectedEdgeIds: ['e1'] });
    get().setViewOverride('v1', 'e1', { color: '#ff0000' });
    get().hideSelectionInView();
    get().unhideEntityInView('e1');
    const delta = get().model.views['v1'].overrides?.byEntity?.['e1'];
    expect(delta?.hidden).toBeUndefined();
    expect(delta?.color).toBe('#ff0000'); // unrelated override survives
  });

  it('unhideAllInView clears every hidden flag in the view', () => {
    const { get, set } = harness(modelWithView());
    set({ activeViewId: 'v1', selectedEdgeIds: ['e1', 'e2'] });
    get().hideSelectionInView();
    get().unhideAllInView();
    const view = get().model.views['v1'];
    const byEntity = view.overrides?.byEntity ?? {};
    expect(Object.values(byEntity as Record<string, AttrDelta>).some((d) => d.hidden)).toBe(false);
  });

  it('toggleRevealHidden flips the transient reveal mode', () => {
    const { get } = harness(modelWithView());
    expect(get().revealHiddenInView).toBe(false);
    get().toggleRevealHidden();
    expect(get().revealHiddenInView).toBe(true);
  });
});
