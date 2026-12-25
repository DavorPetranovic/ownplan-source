import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createPolygonProfile,
  createOpenPathProfile,
  createFilledRegion,
  serializeModel,
  deserializeModel,
  renoContext,
  renoAction,
  renoStyle,
  isRenoHidden,
  edgeRenoStatus,
  withReno,
  resolveAppearance,
  resolveWallAppearance,
  entitiesInRect,
  sheetToSvg,
  LEVEL_0_ID,
  DEFAULT_RENO_FILTER_ID,
  RENO_FILTER_DEMOLITION_ID,
  RENO_FILTER_AFTER_DEMO_ID,
  RENO_FILTER_PROPOSED_ID,
  RENOVATION_STATUSES,
  type SceneModel,
  type View,
} from '@core/index';
import { createRenovationSlice } from '@state/slices/renovation';
import { createSheetsSlice } from '@state/slices/sheets';

/**
 * A model exercising the whole edge→owner status chain: a demolition solid, a
 * proposed open path, a demolition filled region, a demolition wall, and one
 * loose (profile-less) edge.
 */
const fixture = () => {
  const m = emptyModel();
  const solidProfileId = createPolygonProfile(m, [[0, 0], [1000, 0], [1000, 1000], [0, 1000]], 'Solid outline');
  m.extrusions.ex1 = {
    id: 'ex1',
    name: 'Solid',
    type: 'extrudeRegion',
    outerProfileId: solidProfileId,
    holeProfileIds: [],
    height: 3000,
    renovation: 'demolition',
  };
  const pathId = createOpenPathProfile(m, [[0, 2000], [1000, 2000]], 'Path');
  m.profiles[pathId].renovation = 'proposed';
  const frId = createFilledRegion(m, [[2000, 0], [3000, 0], [3000, 1000]], 'Region');
  m.filledRegions[frId].renovation = 'demolition';
  m.walls.w1 = {
    id: 'w1',
    name: 'Wall',
    baseline: [[0, 3000], [2000, 3000]],
    justification: 'center',
    thickness: 200,
    renovation: 'demolition',
  };
  m.edges.loose = { id: 'loose', start: [5000, 0], end: [6000, 0] };
  return {
    m,
    solidEdgeId: m.profiles[solidProfileId].edgeIds[0],
    pathEdgeId: m.profiles[pathId].edgeIds[0],
    regionEdgeId: m.profiles[m.filledRegions[frId].outerProfileId].edgeIds[0],
  };
};

describe('renovation seeds + persistence', () => {
  it('seeds the four standard filters and all three style keys', () => {
    const m = emptyModel();
    expect(Object.keys(m.renovationFilters)).toEqual([
      DEFAULT_RENO_FILTER_ID,
      RENO_FILTER_DEMOLITION_ID,
      RENO_FILTER_AFTER_DEMO_ID,
      RENO_FILTER_PROPOSED_ID,
    ]);
    expect(m.renovationFilters[RENO_FILTER_DEMOLITION_ID].perStatus.demolition).toBe('override');
    expect(m.renovationFilters[RENO_FILTER_AFTER_DEMO_ID].perStatus.demolition).toBe('hide');
    for (const s of RENOVATION_STATUSES) expect(m.renovationStyles[s]).toBeDefined();
  });

  it('loads a pre-v29 file with seeded filters/styles and an unchanged look', () => {
    const { m, solidEdgeId } = fixture();
    const raw = JSON.parse(serializeModel(m)) as Partial<SceneModel> & { version: number };
    delete raw.renovationFilters;
    delete raw.renovationStyles;
    raw.version = 28;
    const loaded = deserializeModel(JSON.stringify(raw));
    expect(Object.keys(loaded.renovationFilters)).toHaveLength(4);
    expect(loaded.renovationStyles.demolition.color).toBeDefined();
    // Element statuses pass through verbatim; with no active filter the look
    // is exactly the authored appearance.
    expect(loaded.extrusions.ex1.renovation).toBe('demolition');
    const a = resolveAppearance(loaded, solidEdgeId);
    expect(a.hidden).toBe(false);
    expect(a.color).toBe(resolveAppearance(m, solidEdgeId).color);
  });

  it('fills missing style keys from the seeds on a partial table', () => {
    const raw = JSON.parse(serializeModel(emptyModel()));
    raw.renovationStyles = { demolition: { color: '#123456' } };
    const loaded = deserializeModel(JSON.stringify(raw));
    expect(loaded.renovationStyles.demolition.color).toBe('#123456');
    expect(loaded.renovationStyles.existing).toBeDefined();
    expect(loaded.renovationStyles.proposed).toBeDefined();
  });
});

describe('status resolution (edge → owner chain)', () => {
  it('resolves an edge status through profile / extrusion / filled region owners', () => {
    const { m, solidEdgeId, pathEdgeId, regionEdgeId } = fixture();
    expect(edgeRenoStatus(m, solidEdgeId)).toBe('demolition');
    expect(edgeRenoStatus(m, pathEdgeId)).toBe('proposed');
    expect(edgeRenoStatus(m, regionEdgeId)).toBe('demolition');
    expect(edgeRenoStatus(m, 'loose')).toBe('existing');
  });

  it('renoContext is null for no id or a dangling id (= show everything)', () => {
    const { m } = fixture();
    expect(renoContext(m, null)).toBeNull();
    expect(renoContext(m, 'reno-deleted')).toBeNull();
    expect(renoAction('demolition', null)).toBe('show');
    expect(isRenoHidden(m.walls.w1, null)).toBe(false);
  });

  it('withReno spreads nothing for existing (absent = existing)', () => {
    expect(withReno('existing')).toEqual({});
    expect(withReno('proposed')).toEqual({ renovation: 'proposed' });
  });
});

describe('appearance folding', () => {
  it('overrides a demolition edge red under Demolition Plan, hides it after demolition', () => {
    const { m, solidEdgeId } = fixture();
    const demoCtx = renoContext(m, RENO_FILTER_DEMOLITION_ID);
    const overridden = resolveAppearance(m, solidEdgeId, null, demoCtx);
    expect(overridden.hidden).toBe(false);
    expect(overridden.color).toBe(m.renovationStyles.demolition.color);
    const afterCtx = renoContext(m, RENO_FILTER_AFTER_DEMO_ID);
    expect(resolveAppearance(m, solidEdgeId, null, afterCtx).hidden).toBe(true);
  });

  it('a view per-entity delta beats the renovation override; hide ORs with delta.hidden', () => {
    const { m, solidEdgeId } = fixture();
    const demoCtx = renoContext(m, RENO_FILTER_DEMOLITION_ID);
    const view: Pick<View, 'overrides'> = {
      overrides: { byEntity: { [solidEdgeId]: { color: '#0000ff' } } },
    };
    expect(resolveAppearance(m, solidEdgeId, view, demoCtx).color).toBe('#0000ff');
    // A per-view hidden delta still hides even when the filter shows the status.
    const hiddenView: Pick<View, 'overrides'> = {
      overrides: { byEntity: { [solidEdgeId]: { hidden: true } } },
    };
    expect(resolveAppearance(m, solidEdgeId, hiddenView, demoCtx).hidden).toBe(true);
  });

  it('renoStyle only applies on override, not on show/hide', () => {
    const { m } = fixture();
    const demoCtx = renoContext(m, RENO_FILTER_DEMOLITION_ID);
    expect(renoStyle('demolition', demoCtx)).toBe(m.renovationStyles.demolition);
    expect(renoStyle('existing', demoCtx)).toBeNull(); // shown as authored
    const afterCtx = renoContext(m, RENO_FILTER_AFTER_DEMO_ID);
    expect(renoStyle('demolition', afterCtx)).toBeNull(); // hidden, no look
  });

  it('walls resolve status + filter through resolveWallAppearance', () => {
    const { m } = fixture();
    const demoCtx = renoContext(m, RENO_FILTER_DEMOLITION_ID);
    const overridden = resolveWallAppearance(m, m.walls.w1, demoCtx);
    expect(overridden.hidden).toBe(false);
    expect(overridden.color).toBe(m.renovationStyles.demolition.color);
    const afterCtx = renoContext(m, RENO_FILTER_AFTER_DEMO_ID);
    expect(resolveWallAppearance(m, m.walls.w1, afterCtx).hidden).toBe(true);
    // No context: as authored, never hidden.
    expect(resolveWallAppearance(m, m.walls.w1).hidden).toBe(false);
  });

  it('hides proposed elements on the Existing Plan and overrides them on Proposed', () => {
    const { m, pathEdgeId } = fixture();
    const existingCtx = renoContext(m, DEFAULT_RENO_FILTER_ID);
    expect(resolveAppearance(m, pathEdgeId, null, existingCtx).hidden).toBe(true);
    const proposedCtx = renoContext(m, RENO_FILTER_PROPOSED_ID);
    const a = resolveAppearance(m, pathEdgeId, null, proposedCtx);
    expect(a.hidden).toBe(false);
    expect(a.color).toBe(m.renovationStyles.proposed.color);
  });
});

/**
 * Minimal store harness (the slices.test.ts pattern): mutable state, merging
 * `set`, live `get`, and a `commit` that clones + pushes history like the store.
 */
const harness = (model: SceneModel = emptyModel()) => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let state: any = {
    model,
    history: { past: [], future: [] },
    selectedEdgeIds: [],
    selectedExtrusionId: null,
    selectedTerrainId: null,
    selectedWallId: null,
    selectedGroupId: null,
    selectedAnnotationId: null,
    selectedFilledRegionId: null,
    multiSelection: [],
    hiddenLayerIds: {},
    activeLevelId: LEVEL_0_ID,
    activeSpaceId: 'space-1',
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const set = (patch: any) =>
    (state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) });
  const get = () => state;
  const commit = (fn: (m: SceneModel) => SceneModel) => {
    const prev = state.model;
    set({ model: fn(structuredClone(state.model)), history: { past: [...state.history.past, prev], future: [] } });
  };
  return { get, set, commit, use: (slice: object) => set(slice) };
};

describe('renovation slice', () => {
  const build = (model?: SceneModel) => {
    const h = harness(model);
    h.use(createRenovationSlice(h.set, h.get, h.commit));
    h.use(createSheetsSlice(h.set, h.get, h.commit));
    return h;
  };

  it('assigns a status across a mixed selection in ONE undo step; existing clears the field', () => {
    const { m } = fixture();
    m.annotations.t1 = { id: 't1', kind: 'text', position: [0, 0], text: 'note' };
    const h = build(m);
    h.set({
      selectedExtrusionId: 'ex1',
      selectedWallId: 'w1',
      multiSelection: [{ kind: 'annotation', id: 't1' }],
    });
    h.get().assignSelectionRenovation('proposed');
    expect(h.get().history.past).toHaveLength(1); // one undo step for the lot
    expect(h.get().model.extrusions.ex1.renovation).toBe('proposed');
    expect(h.get().model.walls.w1.renovation).toBe('proposed');
    expect(h.get().model.annotations.t1.renovation).toBe('proposed');
    h.get().assignSelectionRenovation('existing');
    expect(h.get().model.extrusions.ex1.renovation).toBeUndefined(); // absent = existing
    expect(h.get().model.walls.w1.renovation).toBeUndefined();
  });

  it('guards the default filter and unassigns a deleted filter from views + the transient id', () => {
    const m = emptyModel();
    m.views.v1 = { id: 'v1', name: 'V', kind: 'plan', scale: 100, renovationFilterId: RENO_FILTER_DEMOLITION_ID };
    const h = build(m);
    h.get().deleteRenovationFilter(DEFAULT_RENO_FILTER_ID);
    expect(h.get().model.renovationFilters[DEFAULT_RENO_FILTER_ID]).toBeDefined(); // undeletable
    h.get().setActiveRenovationFilter(RENO_FILTER_DEMOLITION_ID);
    h.get().deleteRenovationFilter(RENO_FILTER_DEMOLITION_ID);
    expect(h.get().model.renovationFilters[RENO_FILTER_DEMOLITION_ID]).toBeUndefined();
    expect(h.get().model.views.v1.renovationFilterId).toBeUndefined();
    expect(h.get().activeRenovationFilterId).toBeNull();
  });

  it('activating a view always applies its filter; saving a view captures the active one', () => {
    const m = emptyModel();
    m.views.filtered = { id: 'filtered', name: 'Demo', kind: 'plan', scale: 100, levelId: LEVEL_0_ID, renovationFilterId: RENO_FILTER_AFTER_DEMO_ID };
    m.views.plain = { id: 'plain', name: 'Plain', kind: 'plan', scale: 100, levelId: LEVEL_0_ID };
    const h = build(m);
    h.get().setActiveView('filtered');
    expect(h.get().activeRenovationFilterId).toBe(RENO_FILTER_AFTER_DEMO_ID);
    // A view without a captured filter means "none", not "inherit".
    h.get().setActiveView('plain');
    expect(h.get().activeRenovationFilterId).toBeNull();
    h.get().setActiveRenovationFilter(RENO_FILTER_DEMOLITION_ID);
    const id = h.get().saveCurrentView();
    expect(h.get().model.views[id].renovationFilterId).toBe(RENO_FILTER_DEMOLITION_ID);
    // setViewRenovationFilter live-applies on the active view.
    h.get().setViewRenovationFilter(id, null);
    expect(h.get().model.views[id].renovationFilterId).toBeUndefined();
    expect(h.get().activeRenovationFilterId).toBeNull();
  });
});

describe('marquee + export honour the filter', () => {
  it('entitiesInRect excludes renovation-hidden elements', () => {
    const { m } = fixture();
    const min: [number, number] = [-10000, -10000];
    const max: [number, number] = [10000, 10000];
    const all = entitiesInRect(m, min, max, 'crossing', null, null, {}, null);
    expect(all.wallIds).toContain('w1');
    expect(all.extrusionIds).toContain('ex1');
    const afterDemo = renoContext(m, RENO_FILTER_AFTER_DEMO_ID);
    const filtered = entitiesInRect(m, min, max, 'crossing', null, null, {}, afterDemo);
    expect(filtered.wallIds).not.toContain('w1'); // demolition wall gone
    expect(filtered.extrusionIds).not.toContain('ex1'); // demolition solid gone
    // Its edges are gone from the box too (owner hidden).
    expect(filtered.edgeIds.length).toBeLessThan(all.edgeIds.length);
  });

  it('SVG export applies the view filter: demolition red on the demo plan, omitted after demolition', () => {
    const { m } = fixture();
    m.walls.existing = { id: 'existing', name: 'Kept wall', baseline: [[0, 5000], [3000, 5000]], justification: 'center', thickness: 200 };
    const mkView = (id: string, filterId?: string): View => ({
      id, name: id, kind: 'plan', scale: 100, levelId: LEVEL_0_ID,
      ...(filterId ? { renovationFilterId: filterId } : {}),
    });
    m.views.vDemo = mkView('vDemo', RENO_FILTER_DEMOLITION_ID);
    m.views.vAfter = mkView('vAfter', RENO_FILTER_AFTER_DEMO_ID);
    m.sheets.s1 = {
      id: 's1', name: 'Sheet', size: 'A3',
      viewports: {
        vp1: { id: 'vp1', viewId: 'vDemo', sheetRect: { x: 10, y: 10, w: 180, h: 130 } },
      },
    };
    const demoSvg = sheetToSvg(m, 's1');
    expect(demoSvg).toContain(m.renovationStyles.demolition.color!); // override colour printed
    m.sheets.s1.viewports.vp1.viewId = 'vAfter';
    const afterSvg = sheetToSvg(m, 's1');
    expect(afterSvg).not.toContain(m.renovationStyles.demolition.color!); // demo dropped
  });
});
