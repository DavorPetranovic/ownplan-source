// @vitest-environment jsdom
/**
 * Session snapshot (schema v44): saving a file embeds the live workspace state
 * (cameras via the bridge, viewport layout + split, active level/views, shared
 * display context) and loading reapplies it — cameras parking in
 * `pendingCamera2d/3d` until the canvases mount. Old files (no session) load
 * with plain cleared-transient defaults; stale ids are dropped on apply.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { registerCameraGetter, registerCamera3dGetter } from '@render/cameraBridge';
import {
  emptyModel,
  serializeProject,
  deserializeProject,
  LEVEL_0_ID,
  type LoadedProject,
  type SessionSnapshot,
  type Space,
} from '@core/index';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
  registerCameraGetter(null);
  registerCamera3dGetter(null);
});

const s = () => useStore.getState();

const CAM2D = { x: 1234, y: -567, zoom: 0.42 };
const CAM3D = { position: [9000, -9000, 5000] as [number, number, number], target: [100, 200, 300] as [number, number, number] };

/** A one-space project file with the given model + session, as saved JSON. */
const projectJson = (model = emptyModel(), session?: SessionSnapshot): string => {
  const spaces: Record<string, Space> = { space_model: { id: 'space_model', name: 'Model', kind: '2d3d' } };
  const project: LoadedProject = {
    activeSpaceId: 'space_model',
    spaceOrder: ['space_model'],
    spaces,
    models: { space_model: model },
    ...(session ? { session } : {}),
  };
  return serializeProject(project);
};

describe('serialize level', () => {
  it('round-trips the session block and omits it when absent', () => {
    const session: SessionSnapshot = { camera: CAM2D, camera3d: CAM3D, layout: 'split-v', levelId: 'lv-1' };
    const out = deserializeProject(projectJson(emptyModel(), session));
    expect(out!.session).toEqual(session);
    const bare = deserializeProject(projectJson());
    expect(bare!.session).toBeUndefined();
  });
});

describe('exportJson session capture', () => {
  it('embeds cameras (from the bridge), layout, split, level and display state', () => {
    registerCameraGetter(() => CAM2D);
    registerCamera3dGetter(() => CAM3D);
    s().setViewportLayout('split-v');
    s().setSplitFraction('v', 0.3);
    useStore.setState({ hiddenLayerIds: { 'layer-a': true, 'layer-b': false } });

    const saved = JSON.parse(s().exportJson());
    expect(saved.session.camera).toEqual(CAM2D);
    expect(saved.session.camera3d).toEqual(CAM3D);
    expect(saved.session.layout).toBe('split-v');
    expect(saved.session.splitFraction.v).toBeCloseTo(0.3);
    expect(saved.session.levelId).toBe(s().activeLevelId);
    expect(saved.session.hiddenLayers).toEqual(['layer-a']); // only ids that are ON the hidden list
  });

  it('embeds the full viewspace: Properties panel + open Resources windows (v45)', () => {
    if (s().showSettingsPanel) s().toggleSettingsPanel(); // hide the panel
    s().toggleResourceWindow('layers');
    s().toggleResourceWindow('devNotes');

    const saved = JSON.parse(s().exportJson());
    expect(saved.session.showSettingsPanel).toBe(false);
    expect(saved.session.resourceWindows.layers).toBe(true);
    expect(saved.session.resourceWindows.devNotes).toBe(true);
    expect(saved.session.resourceWindows.pens).toBe(false);
  });

  it('omits cameras when no canvas is mounted (getters unregistered)', () => {
    const saved = JSON.parse(s().exportJson());
    expect(saved.session.camera).toBeUndefined();
    expect(saved.session.camera3d).toBeUndefined();
    expect(saved.session.layout).toBeDefined(); // the rest still saves
  });
});

describe('loadJson session apply', () => {
  it('restores layout, split, level, views and parks the cameras as pending', () => {
    const model = emptyModel();
    model.levels['lv-up'] = { id: 'lv-up', name: 'Upper', elevation: 3000 };
    model.layers['layer-a'] = { id: 'layer-a', name: 'A' };
    model.views['vp'] = { id: 'vp', name: 'Plan view', kind: 'plan', scale: 100, levelId: LEVEL_0_ID };
    model.views['v3'] = { id: 'v3', name: 'Iso', kind: '3d', scale: 100, hiddenLayers: ['layer-a'] };
    const session: SessionSnapshot = {
      camera: CAM2D,
      camera3d: CAM3D,
      layout: 'split-v',
      splitFraction: { h: 0.6, v: 0.25 },
      levelId: 'lv-up',
      viewId: 'vp',
      view3dId: 'v3',
      hiddenLayers: ['layer-a'],
    };

    s().loadJson(projectJson(model, session));

    expect(s().viewportLayout).toBe('split-v');
    expect(s().splitFraction.v).toBeCloseTo(0.25);
    // The live level wins over the plan view's levelId (LEVEL_0_ID).
    expect(s().activeLevelId).toBe('lv-up');
    expect(s().activeViewId).toBe('vp');
    expect(s().activeView3dId).toBe('v3');
    // A file without the S7 link: the last view opened (the 3D one) links the tiles.
    expect(s().settingsViewId).toBe('v3');
    expect(s().hiddenLayerIds).toEqual({ 'layer-a': true });
    expect(s().pendingCamera2d).toEqual(CAM2D);
    expect(s().pendingCamera3d).toEqual(CAM3D);
  });

  it('restores the viewspace: panel hidden + saved Resources windows reopened (v45)', () => {
    const session: SessionSnapshot = {
      showSettingsPanel: false,
      resourceWindows: { layers: true, devNotes: true, ghostWindow: true },
    };
    expect(s().showSettingsPanel).toBe(true); // default before load
    s().loadJson(projectJson(emptyModel(), session));
    expect(s().showSettingsPanel).toBe(false);
    expect(s().resourceWindows.layers).toBe(true);
    expect(s().resourceWindows.devNotes).toBe(true);
    expect(s().resourceWindows.pens).toBe(false);
    // A window id this build doesn't know is ignored, not injected.
    expect('ghostWindow' in s().resourceWindows).toBe(false);
  });

  it('drops stale ids instead of applying them', () => {
    const session: SessionSnapshot = {
      levelId: 'ghost-level',
      viewId: 'ghost-view',
      view3dId: 'ghost-3d',
      hiddenLayers: ['ghost-layer'],
      renovationFilterId: 'ghost-filter',
      style3dId: 'ghost-style',
    };
    s().loadJson(projectJson(emptyModel(), session));
    expect(s().activeLevelId).toBe(LEVEL_0_ID); // cleared-transient default stands
    expect(s().activeViewId).toBeNull();
    expect(s().activeView3dId).toBeNull();
    expect(s().hiddenLayerIds).toEqual({});
    expect(s().activeRenovationFilterId).toBeNull();
    expect(s().activeStyle3dId).toBeNull();
  });

  it('loads a pre-v44 file (no session) on the default single 2D plan pane', () => {
    s().setViewportLayout('split-v');
    const raw = JSON.parse(projectJson());
    raw.version = 43;
    s().loadJson(JSON.stringify(raw));
    // No session: the camera stays unset and the tiles open on the fixed
    // default (one 2D plan pane, no 3D tile), whatever layout the user had.
    expect(s().viewportLayout).toBe('2d');
    const tiles = Object.values(s().tiles.tiles);
    expect(tiles).toHaveLength(1);
    expect(tiles[0].item.kind).toBe('plan');
    expect(s().pendingCamera2d).toBeNull();
    expect(s().pendingCamera3d).toBeNull();
  });

  it('a full save → load round-trip reproduces the workspace', () => {
    registerCameraGetter(() => CAM2D);
    registerCamera3dGetter(() => CAM3D);
    s().setViewportLayout('3d');
    const saved = s().exportJson();

    s().setViewportLayout('2d'); // wander off…
    s().loadJson(saved); // …and come back

    expect(s().viewportLayout).toBe('3d');
    expect(s().pendingCamera2d).toEqual(CAM2D);
    expect(s().pendingCamera3d).toEqual(CAM3D);
  });
});
