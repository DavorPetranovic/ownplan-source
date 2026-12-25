/**
 * 3D saved views (schema v43): `saveCurrentView3d` capture, `setActiveView3d`
 * showing a view in the 3D tiles with its settings as the shared working copy
 * every tile draws through (S7, M9 B: there is no separate 3D bundle any
 * more), live reflection while editing the linked view, and `camera3d`
 * save-file round-trip.
 */
import { describe, expect, it } from 'vitest';
import { emptyModel, type SceneModel, type View } from '../src/core/index';
import { serializeModel, deserializeModel } from '../src/core/persistence/serialize';
import { createSheetsSlice } from '../src/state/slices/sheets';
import { createStyles3dSlice } from '../src/state/slices/styles3d';

const CAM = { position: [12000, -12000, 9000] as [number, number, number], target: [4000, 3000, 1500] as [number, number, number] };

const viewFixture = (): View => ({ id: 'v1', name: 'View 1', kind: 'plan', scale: 100 });

/** Minimal store harness (mirrors tests/styles3dView.test.ts). */
const harness = (model: SceneModel = emptyModel()) => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let state: any = {
    model,
    history: { past: [], future: [] },
    // Transient fields saveCurrentView / saveCurrentView3d capture from.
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

describe('saveCurrentView3d', () => {
  it('captures a 3d-kind view with camera3d and applies it to the 3D pane', () => {
    const { get } = harness();
    const id = get().saveCurrentView3d(CAM);
    const v = get().model.views[id];
    expect(v.kind).toBe('3d');
    expect(v.camera3d).toEqual(CAM);
    expect(get().activeView3dId).toBe(id);
    // The new view holds the working copy as it is, and the tiles link to it.
    expect(get().settingsViewId).toBe(id);
    expect(get().hiddenLayerIds).toEqual({});
    // The plan's active view is untouched.
    expect(get().activeViewId).toBeNull();
  });

  it('captures the shared layer / reno / style state when no 3D view is applied', () => {
    const model = emptyModel();
    model.renovationFilters['rf1'] = {
      id: 'rf1',
      name: 'New only',
      perStatus: { existing: 'hide', demolition: 'hide', proposed: 'show' },
    };
    const { get } = harness(model);
    const styleId = get().addStyle3dPreset('White model');
    // Simulate shared state: one layer off, a reno filter + style active.
    get().hiddenLayerIds['layer-a'] = true;
    get().activeRenovationFilterId = 'rf1';
    get().setActiveStyle3d(styleId);

    const id = get().saveCurrentView3d(null);
    const v = get().model.views[id];
    expect(v.hiddenLayers).toEqual(['layer-a']);
    expect(v.renovationFilterId).toBe('rf1');
    expect(v.style3dId).toBe(styleId);
    expect(v.camera3d).toBeUndefined(); // null camera = none captured
    // Nothing changes on screen: the working copy is what the view stored.
    expect(get().hiddenLayerIds).toEqual({ 'layer-a': true });
    expect(get().activeRenovationFilterId).toBe('rf1');
    expect(get().activeStyle3dId).toBe(styleId);
  });
});

describe('setActiveView3d', () => {
  it('puts the view settings in the working copy and links the tiles; null keeps them; unknown is ignored', () => {
    const model = emptyModel();
    model.views['v3'] = { id: 'v3', name: '3D View 1', kind: '3d', scale: 100, hiddenLayers: ['layer-x'] };
    const { get } = harness(model);

    get().setActiveView3d('v3');
    expect(get().activeView3dId).toBe('v3');
    expect(get().settingsViewId).toBe('v3');
    expect(get().hiddenLayerIds).toEqual({ 'layer-x': true });

    get().setActiveView3d('nope');
    expect(get().activeView3dId).toBe('v3'); // unknown id ignored

    // The plain model in the 3D tiles keeps the settings and the link.
    get().setActiveView3d(null);
    expect(get().activeView3dId).toBeNull();
    expect(get().settingsViewId).toBe('v3');
    expect(get().hiddenLayerIds).toEqual({ 'layer-x': true });
  });

  it('every tile draws through the last view opened (M9 B), a 3D view leaving the scale alone', () => {
    const model = emptyModel();
    model.views['plan'] = { ...viewFixture(), id: 'plan', scale: 50, hiddenLayers: ['layer-a'] };
    model.views['iso'] = { id: 'iso', name: 'Iso', kind: '3d', scale: 100, hiddenLayers: ['layer-b'] };
    const { get } = harness(model);

    get().setActiveView('plan');
    expect(get().hiddenLayerIds).toEqual({ 'layer-a': true });
    expect(get().workingScale).toBe(50);

    // Opening the 3D view puts its settings on every tile, the plan's too.
    get().setActiveView3d('iso');
    expect(get().settingsViewId).toBe('iso');
    expect(get().hiddenLayerIds).toEqual({ 'layer-b': true });
    expect(get().workingScale).toBe(50);
    expect(get().activeViewId).toBe('plan'); // the plan's viewpoint stays

    // A plain storey keeps the link and takes the browser's default scale (D9 A).
    get().setActiveView(null);
    expect(get().settingsViewId).toBe('iso');
    expect(get().hiddenLayerIds).toEqual({ 'layer-b': true });
    expect(get().workingScale).toBeNull();
  });

  it('a tile viewpoint menu moves the viewpoint only (keepSettings, K-20)', () => {
    const model = emptyModel();
    model.views['plan'] = { ...viewFixture(), id: 'plan', hiddenLayers: ['layer-a'] };
    model.views['iso'] = { id: 'iso', name: 'Iso', kind: '3d', scale: 100, hiddenLayers: ['layer-b'] };
    const { get } = harness(model);
    get().setActiveView('plan');
    get().setActiveView3d('iso', { keepSettings: true });
    expect(get().activeView3dId).toBe('iso');
    expect(get().settingsViewId).toBe('plan');
    expect(get().hiddenLayerIds).toEqual({ 'layer-a': true });
  });
});

describe('editing the linked view reflects into the working copy', () => {
  it('toggleViewLayer / setViewStyle3d update the tiles at once', () => {
    const model = emptyModel();
    model.views['iso'] = { id: 'iso', name: 'Iso', kind: '3d', scale: 100 };
    const { get } = harness(model);
    const styleId = get().addStyle3dPreset('White model');
    get().setActiveView3d('iso');

    get().toggleViewLayer('iso', 'layer-z');
    expect(get().model.views['iso'].hiddenLayers).toEqual(['layer-z']);
    expect(get().hiddenLayerIds).toEqual({ 'layer-z': true });

    get().setViewStyle3d('iso', styleId);
    expect(get().activeStyle3dId).toBe(styleId);
  });

  it('editing a view the tiles are not linked to leaves the working copy alone', () => {
    const model = emptyModel();
    model.views['iso'] = { id: 'iso', name: 'Iso', kind: '3d', scale: 100 };
    model.views['other'] = { id: 'other', name: 'Other', kind: '3d', scale: 100 };
    const { get } = harness(model);
    get().setActiveView3d('iso');
    get().toggleViewLayer('other', 'layer-z');
    expect(get().hiddenLayerIds).toEqual({});
  });

  it('updateView camera recapture patches only the camera (the Navigator ⟳)', () => {
    const model = emptyModel();
    model.views['plan'] = { ...viewFixture(), id: 'plan', camera: { x: 0, y: 0, zoom: 1 }, hiddenLayers: ['layer-a'] };
    model.views['iso'] = { id: 'iso', name: 'Iso', kind: '3d', scale: 100, camera3d: CAM, renovationFilterId: undefined };
    const { get } = harness(model);

    get().updateView('plan', { camera: { x: 500, y: -200, zoom: 2.5 } });
    expect(get().model.views['plan'].camera).toEqual({ x: 500, y: -200, zoom: 2.5 });
    expect(get().model.views['plan'].hiddenLayers).toEqual(['layer-a']); // rest untouched

    const cam2 = { position: [1, 2, 3] as [number, number, number], target: [4, 5, 6] as [number, number, number] };
    get().updateView('iso', { camera3d: cam2 });
    expect(get().model.views['iso'].camera3d).toEqual(cam2);
    expect(get().model.views['iso'].kind).toBe('3d');
  });

  it('deleteView clears the 3D tiles\' view when it is deleted', () => {
    const model = emptyModel();
    model.views['iso'] = { id: 'iso', name: 'Iso', kind: '3d', scale: 100 };
    const { get } = harness(model);
    get().setActiveView3d('iso');
    get().deleteView('iso');
    expect(get().activeView3dId).toBeNull();
  });
});

describe('camera3d persistence', () => {
  it('round-trips camera3d through the save file', () => {
    const model = emptyModel();
    model.views['iso'] = { id: 'iso', name: 'Iso', kind: '3d', scale: 100, camera3d: CAM };
    const back = deserializeModel(serializeModel(model));
    expect(back.views['iso'].camera3d).toEqual(CAM);
  });

  it('loads pre-v43 files (views without camera3d) unchanged', () => {
    const model = emptyModel();
    model.views['v1'] = viewFixture();
    const raw = JSON.parse(serializeModel(model));
    raw.version = 42;
    const back = deserializeModel(JSON.stringify(raw));
    expect(back.views['v1'].camera3d).toBeUndefined();
    expect(back.views['v1'].name).toBe('View 1');
  });
});
