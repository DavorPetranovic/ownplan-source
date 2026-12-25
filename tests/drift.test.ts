// @vitest-environment jsdom
/**
 * The shared working copy of the view settings and its drift (doc workspace
 * S7; K-21 / K-23, M9 B, UI-53, OQ-22 A, D9 A, K-30a/b A, A10):
 *
 * - drift compares the working copy with the stored (resolved) view, field by
 *   field; the camera never counts, and a scale only while one applies;
 * - Update view writes the working copy into the view in ONE undo step,
 *   keeping its id and name; a view on a view preset asks for Update preset
 *   or Make manual; Restore reapplies the stored settings;
 * - opening another view drops temporary changes without a prompt, with a
 *   notice; opening a view sets the working scale, a plain storey keeps the
 *   browser default; the element eye's hides clear when another item opens;
 * - the session keeps the link, the layer preset and the scale;
 * - the View settings command opens the card, and the working-copy commands
 *   act on the working copy.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import {
  emptyModel,
  effectiveLayerPresetId,
  resolveViewSettings,
  serializeProject,
  viewDrift,
  workingFromView,
  writeWorkingToView,
  type SceneModel,
  type Space,
  type View,
  type WorkingSettings,
} from '../src/core/index';
import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { driftOf, hasDrift } from '@state/workingCopy';
import { getCommand } from '@ui/commands';

const INITIAL_STATE = useStore.getState();
const INITIAL_PREFS = useDisplayPrefs.getState();
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
  useDisplayPrefs.setState(INITIAL_PREFS, true);
});
const s = () => useStore.getState();

/** Layers A..C, a layer preset hiding B, plan views (manual, on a preset, in a folder), a 3D view. */
const fixture = (): SceneModel => {
  const m = emptyModel();
  for (const id of ['A', 'B', 'C']) m.layers[id] = { id, name: `Layer ${id}` };
  m.layerPresets.lpB = { id: 'lpB', name: 'No B', states: { B: 'hidden' }, otherLayers: 'visible' };
  const plan = (id: string, extra: Partial<View> = {}): View => ({
    id, name: id, kind: 'plan', levelId: 'level-0', scale: 100, ...extra,
  });
  m.views.vm = plan('vm', { hiddenLayers: ['C'], camera: { x: 0, y: 0, zoom: 1 } });
  m.views.vo = plan('vo', { scale: 50 });
  m.views.vp = plan('vp', { settingsMode: 'preset', viewPresetId: 'pDA' });
  m.views.vq = plan('vq', { settingsMode: 'preset', viewPresetId: 'pDA' });
  m.views.v3 = { id: 'v3', name: 'Iso', kind: '3d', scale: 100, hiddenLayers: ['A'] };
  m.viewPresets.pDA = { id: 'pDA', name: 'DA plan', settings: { hiddenLayers: ['A'], renovationFilterId: 'reno-proposed' } };
  return m;
};

const load = (m: SceneModel = fixture()) => useStore.setState({ model: m, history: { past: [], future: [] } });

const working = (m: SceneModel, id: string, patch: Partial<WorkingSettings> = {}): WorkingSettings => ({
  ...workingFromView(m.views[id], m),
  ...patch,
});

describe('drift (pure)', () => {
  it('a working copy fresh from the view has no drift; each field counts on its own', () => {
    const m = fixture();
    expect(viewDrift(working(m, 'vm'), m.views.vm, m)).toEqual([]);
    const d = viewDrift(working(m, 'vm', { hiddenLayerIds: {}, worksFilterId: 'reno-proposed', scale: 200 }), m.views.vm, m);
    expect(d.map((x) => x.field)).toEqual(['scale', 'layers', 'works']);
    expect(d[0]).toEqual({ field: 'scale', was: '1:100', now: '1:200' });
    expect(d[1].was).toBe('Own layers, 1 off');
    expect(d[1].now).toBe('Own layers');
  });

  it('pan and zoom never drift: the camera is not part of the working copy', () => {
    const m = fixture();
    const moved = structuredClone(m);
    moved.views.vm.camera = { x: 9000, y: -400, zoom: 3 };
    expect(viewDrift(working(m, 'vm'), moved.views.vm, moved)).toEqual([]);
  });

  it('the scale counts only while one applies, and never on a 3D view', () => {
    const m = fixture();
    expect(viewDrift(working(m, 'vm', { scale: null }), m.views.vm, m)).toEqual([]);
    expect(viewDrift(working(m, 'v3', { scale: 20 }), m.views.v3, m)).toEqual([]);
  });

  it('a layer preset counts as its own state: the same layers off by hand still differ', () => {
    const m = fixture();
    m.views.vm.layerPresetId = 'lpB';
    expect(resolveViewSettings(m.views.vm, m).layerPresetId).toBe('lpB');
    const byHand = working(m, 'vm', { layerPresetId: null });
    expect(viewDrift(byHand, m.views.vm, m).map((x) => x.field)).toEqual(['layers']);
    // A preset whose layers were toggled away from it no longer shows as that preset.
    const toggled = working(m, 'vm', { hiddenLayerIds: { B: true, A: true } });
    expect(effectiveLayerPresetId(m, toggled)).toBeNull();
    expect(effectiveLayerPresetId(m, working(m, 'vm'))).toBe('lpB');
  });

  it('Update view writes a manual view, keeping id, name and camera', () => {
    const m = fixture();
    const before = structuredClone(m.views.vm);
    const w = working(m, 'vm', { layerPresetId: 'lpB', hiddenLayerIds: { B: true }, worksFilterId: 'reno-proposed', scale: 50 });
    expect(writeWorkingToView(m, 'vm', w, 'view')).toBe(true);
    const r = resolveViewSettings(m.views.vm, m);
    expect(r.layerPresetId).toBe('lpB');
    expect(r.hiddenLayers).toEqual(['B']);
    expect(r.renovationFilterId).toBe('reno-proposed');
    expect(r.scale).toBe(50);
    expect(m.views.vm).toMatchObject({ id: before.id, name: before.name, camera: before.camera });
    expect(viewDrift(w, m.views.vm, m)).toEqual([]);
  });

  it('a view on a view preset needs a choice: Update preset moves every view on it, Make manual only this one', () => {
    const m = fixture();
    const w = working(m, 'vp', { hiddenLayerIds: { C: true } });
    expect(writeWorkingToView(m, 'vp', w, 'view')).toBe(false);

    const p = structuredClone(m);
    expect(writeWorkingToView(p, 'vp', w, 'preset')).toBe(true);
    expect(resolveViewSettings(p.views.vq, p).hiddenLayers).toEqual(['C']);
    expect(p.views.vp.settingsMode).toBe('preset');

    expect(writeWorkingToView(m, 'vp', w, 'manual')).toBe(true);
    expect(m.views.vp.settingsMode).toBe('manual');
    expect(resolveViewSettings(m.views.vp, m).hiddenLayers).toEqual(['C']);
    expect(resolveViewSettings(m.views.vq, m).hiddenLayers).toEqual(['A']);
  });
});

describe('3D style on 3D views only (K-24 / D5 A)', () => {
  const withStyles = (): SceneModel => {
    const m = fixture();
    m.styles3d.sW = { id: 'sW', name: 'White model' };
    m.styles3d.sX = { id: 'sX', name: 'X-ray' };
    m.views.v3.style3dId = 'sW';
    m.views.vm.style3dId = 'sX'; // a stray style left on a plan
    return m;
  };

  it('a plan carries no 3D style: no drift on a plan, Update view leaves its style alone', () => {
    const m = withStyles();
    expect(workingFromView(m.views.vm, m).styleId).toBeNull();
    expect(viewDrift(working(m, 'vm', { styleId: 'sW' }), m.views.vm, m)).toEqual([]);
    expect(writeWorkingToView(m, 'vm', working(m, 'vm', { styleId: 'sW' }), 'view')).toBe(true);
    expect(m.views.vm.style3dId).toBe('sX');
    // A 3D view still counts and writes its style.
    expect(viewDrift(working(m, 'v3', { styleId: 'sX' }), m.views.v3, m).map((d) => d.field)).toEqual(['style3d']);
    expect(writeWorkingToView(m, 'v3', working(m, 'v3', { styleId: 'sX' }), 'view')).toBe(true);
    expect(m.views.v3.style3dId).toBe('sX');
  });

  it('opening a plan after a 3D view keeps the 3D tiles style; a style change on a plan shows no drift', () => {
    load(withStyles());
    s().setActiveView3d('v3');
    expect(s().activeStyle3dId).toBe('sW');
    s().setActiveView('vm');
    expect(s().activeStyle3dId).toBe('sW');
    expect(hasDrift(s())).toBe(false);
    s().setActiveStyle3d('sX');
    expect(hasDrift(s())).toBe(false);
    s().restoreView();
    expect(s().activeStyle3dId).toBe('sX');
  });
});

describe('working copy in the store', () => {
  it('opening a view puts its settings and scale on every tile and links the badge (D9 A)', () => {
    load();
    s().setActiveView('vo');
    expect(s().settingsViewId).toBe('vo');
    expect(s().workingScale).toBe(50);
    expect(useDisplayPrefs.getState().planScale).toBe(50);
    // A plain storey keeps the browser's default scale.
    const def = useDisplayPrefs.getState().defaultPlanScale;
    s().setActiveView(null);
    expect(s().workingScale).toBeNull();
    expect(useDisplayPrefs.getState().planScale).toBe(def);
    // Back to the view: its scale applies again.
    s().setActiveView('vo');
    expect(useDisplayPrefs.getState().planScale).toBe(50);
  });

  it('a layer preset picked for the tiles shows drift; the camera does not', () => {
    load();
    s().setActiveView('vm');
    expect(hasDrift(s())).toBe(false);
    s().updateView('vm', { camera: { x: 5, y: 5, zoom: 2 } }); // a camera recapture is not a setting
    expect(hasDrift(s())).toBe(false);
    s().setWorkingLayerPreset('lpB');
    expect(s().hiddenLayerIds).toEqual({ B: true });
    expect(driftOf(s()).map((d) => d.field)).toEqual(['layers']);
  });

  it('Update view is one undo step and clears the dot; Restore reapplies the stored settings', () => {
    load();
    s().setActiveView('vm');
    s().setWorkingLayerPreset('lpB');
    const past = s().history.past.length;
    expect(s().updateViewFromWorking()).toBe(true);
    expect(s().history.past.length).toBe(past + 1);
    expect(resolveViewSettings(s().model.views.vm, s().model).layerPresetId).toBe('lpB');
    expect(s().model.views.vm.name).toBe('vm');
    expect(hasDrift(s())).toBe(false);
    // Undo puts the stored view back, and the tiles follow it.
    s().undo();
    expect(resolveViewSettings(s().model.views.vm, s().model).hiddenLayers).toEqual(['C']);
    expect(s().hiddenLayerIds).toEqual({ C: true });
    expect(hasDrift(s())).toBe(false);
    // Restore: a temporary change goes, nothing is committed.
    s().setActiveRenovationFilter('reno-proposed');
    expect(hasDrift(s())).toBe(true);
    const n = s().history.past.length;
    s().restoreView();
    expect(s().activeRenovationFilterId).toBeNull();
    expect(hasDrift(s())).toBe(false);
    expect(s().history.past.length).toBe(n);
  });

  it('Update view on a view preset view refuses without a choice, then updates the preset or makes it manual', () => {
    load();
    s().setActiveView('vp');
    s().setWorkingLayerPreset('lpB');
    expect(s().updateViewFromWorking()).toBe(false);
    expect(s().updateViewFromWorking('preset')).toBe(true);
    expect(resolveViewSettings(s().model.views.vq, s().model).layerPresetId).toBe('lpB');
    expect(hasDrift(s())).toBe(false);
    s().setActiveRenovationFilter(null);
    expect(s().updateViewFromWorking('manual')).toBe(true);
    expect(s().model.views.vp.settingsMode).toBe('manual');
    expect(resolveViewSettings(s().model.views.vq, s().model).renovationFilterId).toBe('reno-proposed');
  });

  it('opening another view drops temporary changes without a prompt, with a notice (OQ-22 A)', () => {
    load();
    s().setActiveView('vm');
    s().setWorkingLayerPreset('lpB');
    s().setActiveView('vo');
    expect(s().notice).toBe('Unsaved changes to vm dropped');
    expect(s().hiddenLayerIds).toEqual({});
    expect(hasDrift(s())).toBe(false);
    // Going back finds the stored settings, not the dropped ones.
    s().setActiveView('vm');
    expect(s().hiddenLayerIds).toEqual({ C: true });
  });

  it('opening a 3D view links every tile to it, the plan tiles included (M9 B)', () => {
    load();
    s().setActiveView('vm');
    s().setActiveView3d('v3');
    expect(s().settingsViewId).toBe('v3');
    expect(s().hiddenLayerIds).toEqual({ A: true });
    expect(s().activeViewId).toBe('vm');
  });

  it('the element eye hides on every tile and clears when another item opens (K-30a / K-30b A)', () => {
    load();
    s().setActiveView('vm');
    s().setElementsHidden(['w1'], true);
    expect(s().hiddenElementIds).toEqual({ w1: true }); // one shared map: every tile reads it
    s().setActiveView('vo');
    expect(s().hiddenElementIds).toEqual({});
  });

  it('a deleted linked view unlinks the tiles', () => {
    load();
    s().setActiveView('vm');
    s().deleteView('vm');
    expect(s().settingsViewId).toBeNull();
    expect(hasDrift(s())).toBe(false);
  });
});

describe('session and commands', () => {
  it('the session keeps the link, the layer preset and the working scale', () => {
    load();
    s().setActiveView('vm');
    s().setWorkingLayerPreset('lpB');
    s().setWorkingScale(200);
    const saved = JSON.parse(s().exportJson());
    expect(saved.session).toMatchObject({ settingsViewId: 'vm', layerPresetId: 'lpB', scale: 200 });

    useStore.setState(INITIAL_STATE, true);
    const spaces: Record<string, Space> = { space_model: { id: 'space_model', name: 'Model', kind: '2d3d' } };
    s().loadJson(
      serializeProject({
        activeSpaceId: 'space_model',
        spaceOrder: ['space_model'],
        spaces,
        models: { space_model: fixture() },
        session: saved.session,
      }),
    );
    expect(s().settingsViewId).toBe('vm');
    expect(s().workingLayerPresetId).toBe('lpB');
    expect(s().workingScale).toBe(200);
    expect(driftOf(s()).map((d) => d.field)).toEqual(['scale', 'layers']);
  });

  it('View settings opens the card at the focused tile; the working-copy commands act on the working copy (A10)', () => {
    load();
    s().setActiveView('vm');
    getCommand('document.viewSettings')!.run(s());
    expect(s().viewSettingsCardTileId).toBe(s().tiles.focusedTileId);
    getCommand('document.viewSettings')!.run(s());
    expect(s().viewSettingsCardTileId).toBeNull();

    getCommand('document.setWorkingLayerPreset')!.run(s(), { presetId: 'lpB' });
    expect(s().hiddenLayerIds).toEqual({ B: true });
    expect(s().model.views.vm.layerPresetId).toBeUndefined(); // stored view untouched
    getCommand('document.restoreView')!.run(s());
    expect(s().hiddenLayerIds).toEqual({ C: true });
    getCommand('document.setWorkingScale')!.run(s(), { scale: 20 });
    getCommand('document.updateView')!.run(s());
    expect(s().model.views.vm.scale).toBe(20);
  });
});
