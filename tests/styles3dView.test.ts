/**
 * 3D style presets (schema v31): style resolution (preset overlay on global
 * prefs), the preset CRUD + activation slice actions, per-view assignment and
 * restore-on-activation, and save-file round-trip.
 */
import { describe, expect, it } from 'vitest';
import { emptyModel, type SceneModel, type View } from '../src/core/index';
import { serializeModel, deserializeModel } from '../src/core/persistence/serialize';
import { createSheetsSlice } from '../src/state/slices/sheets';
import { createStyles3dSlice } from '../src/state/slices/styles3d';
import { resolveStyle3d, type ResolvedStyle3D } from '../src/render/style3d';

const PREFS: ResolvedStyle3D = {
  faceStyle: 'by-material',
  edges: true,
  edgeWidth: 1.5,
  smoothAngle: 35,
  shadows: false,
};

// The 3D style belongs to 3D views only (K-24 / D5 A): the fixture is a 3D view.
const viewFixture = (): View => ({ id: 'v1', name: 'View 1', kind: '3d', scale: 100 });
const planFixture = (): View => ({ id: 'p1', name: 'Plan 1', kind: 'plan', scale: 100 });

/** Minimal store harness (mirrors tests/slices.test.ts): set/get/commit over a model. */
const harness = (model: SceneModel = emptyModel()) => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let state: any = {
    model,
    history: { past: [], future: [] },
    // Transient fields saveCurrentView captures from.
    activeLevelId: null,
    activeSpaceId: 'space-model',
    hiddenLayerIds: {},
    activeRenovationFilterId: null,
  };
  const set = (patch: object | ((s: unknown) => object)) =>
    (state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) });
  const get = () => state;
  const commit = (fn: (m: SceneModel) => SceneModel) =>
    set({ model: fn(structuredClone(state.model)) });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  state = { ...state, ...createSheetsSlice(set as any, get as any, commit as any) };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  state = { ...state, ...createStyles3dSlice(set as any, get as any, commit as any) };
  return { get };
};

describe('resolveStyle3d', () => {
  it('falls through to the global prefs without a preset', () => {
    expect(resolveStyle3d(undefined, PREFS)).toEqual(PREFS);
  });

  it('overlays preset fields over prefs, field by field', () => {
    const r = resolveStyle3d({ faceStyle: 'white', edgeWidth: 3 }, PREFS);
    expect(r.faceStyle).toBe('white');
    expect(r.edgeWidth).toBe(3);
    // Untouched fields keep the global values.
    expect(r.edges).toBe(true);
    expect(r.smoothAngle).toBe(35);
    expect(r.shadows).toBe(false);
  });
});

describe('style preset CRUD + activation', () => {
  it('adds a preset from a snapshot and activates it', () => {
    const { get } = harness();
    const id = get().addStyle3dPreset('White model', { faceStyle: 'white', edgeWidth: 2 });
    expect(get().model.styles3d[id]).toMatchObject({ name: 'White model', faceStyle: 'white', edgeWidth: 2 });

    get().setActiveStyle3d(id);
    expect(get().activeStyle3dId).toBe(id);
    // An unknown id is ignored; null clears.
    get().setActiveStyle3d('nope');
    expect(get().activeStyle3dId).toBe(id);
    get().setActiveStyle3d(null);
    expect(get().activeStyle3dId).toBeNull();
  });

  it('updates preset fields and name', () => {
    const { get } = harness();
    const id = get().addStyle3dPreset();
    get().updateStyle3dPreset(id, { name: 'X-ray', faceStyle: 'transparent' });
    expect(get().model.styles3d[id]).toMatchObject({ name: 'X-ray', faceStyle: 'transparent' });
  });

  it('deleting a preset unassigns it from views and deactivates it', () => {
    const model = emptyModel();
    model.views['v1'] = viewFixture();
    const { get } = harness(model);
    const id = get().addStyle3dPreset('Doomed');
    get().setViewStyle3d('v1', id);
    get().setActiveStyle3d(id);

    get().deleteStyle3dPreset(id);
    expect(get().model.styles3d[id]).toBeUndefined();
    expect(get().model.views['v1'].style3dId).toBeUndefined();
    expect(get().activeStyle3dId).toBeNull();
  });
});

describe('per-view style assignment', () => {
  it('assigns / clears a view preset and live-applies on the active view', () => {
    const model = emptyModel();
    model.views['v1'] = viewFixture();
    const { get } = harness(model);
    const id = get().addStyle3dPreset('White model');

    get().setActiveView3d('v1');
    get().setViewStyle3d('v1', id);
    expect(get().model.views['v1'].style3dId).toBe(id);
    expect(get().activeStyle3dId).toBe(id); // live-applied

    get().setViewStyle3d('v1', null);
    expect(get().model.views['v1'].style3dId).toBeUndefined();
    expect(get().activeStyle3dId).toBeNull();
  });

  it('rejects an unknown preset id', () => {
    const model = emptyModel();
    model.views['v1'] = viewFixture();
    const { get } = harness(model);
    get().setViewStyle3d('v1', 'nope');
    expect(get().model.views['v1'].style3dId).toBeUndefined();
  });

  it('activating a view restores its preset; absent means global', () => {
    const model = emptyModel();
    model.views['v1'] = viewFixture();
    model.views['v2'] = { ...viewFixture(), id: 'v2', name: 'View 2' };
    const { get } = harness(model);
    const id = get().addStyle3dPreset('White model');
    get().setViewStyle3d('v1', id);

    get().setActiveView3d('v1');
    expect(get().activeStyle3dId).toBe(id);
    // A view without a preset ALWAYS applies "global", not "inherit previous".
    get().setActiveView3d('v2');
    expect(get().activeStyle3dId).toBeNull();
  });

  it('opening a plan keeps the 3D style; a plan view never live-applies one (K-24)', () => {
    const model = emptyModel();
    model.views['v1'] = viewFixture();
    model.views['p1'] = { ...planFixture(), style3dId: 'stray' };
    const { get } = harness(model);
    const id = get().addStyle3dPreset('White model');
    get().setViewStyle3d('v1', id);
    get().setActiveView3d('v1');
    expect(get().activeStyle3dId).toBe(id);
    get().setActiveView('p1');
    expect(get().activeStyle3dId).toBe(id);
    const other = get().addStyle3dPreset('X-ray');
    get().setViewStyle3d('p1', other);
    expect(get().activeStyle3dId).toBe(id);
  });

  it('saveCurrentView (a plan) carries no 3D style; saveCurrentView3d captures the active preset', () => {
    const { get } = harness();
    const id = get().addStyle3dPreset('White model');
    get().setActiveStyle3d(id);
    const planId = get().saveCurrentView(null);
    expect(get().model.views[planId].style3dId).toBeUndefined();
    const viewId = get().saveCurrentView3d(null);
    expect(get().model.views[viewId].style3dId).toBe(id);
  });
});

describe('styles3d persistence', () => {
  it('round-trips presets and view references', () => {
    const model = emptyModel();
    model.styles3d['s1'] = { id: 's1', name: 'White model', faceStyle: 'white', smoothAngle: 20 };
    model.views['v1'] = { ...viewFixture(), style3dId: 's1' };
    const back = deserializeModel(serializeModel(model));
    expect(back.styles3d['s1']).toEqual({ id: 's1', name: 'White model', faceStyle: 'white', smoothAngle: 20 });
    expect(back.views['v1'].style3dId).toBe('s1');
  });

  it('loads pre-v31 files (no styles3d collection) with an empty table', () => {
    const model = emptyModel();
    model.views['v1'] = viewFixture();
    const raw = JSON.parse(serializeModel(model));
    raw.version = 30;
    delete raw.styles3d; // simulate a file saved before presets existed
    const back = deserializeModel(JSON.stringify(raw));
    expect(back.styles3d).toEqual({});
    expect(back.views['v1'].name).toBe('View 1');
  });
});
