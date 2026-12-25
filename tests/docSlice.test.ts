// @vitest-environment jsdom
/**
 * Documentation slice + document.* commands (doc workspace S2; DM-47, INV-04,
 * INV-05, UI-5 A, UI-100..106). Every documentation operation is exactly one
 * undo step (undo restores the model, redo re-applies it, a new commit clears
 * redo); a view delete takes its drawings in the same step, and so does a
 * source delete (storey, section line; A11 / D3); switching settings modes
 * keeps what is on screen; a folder preset previews the manual views it
 * would change and applies or keeps them; edits re-apply the active view's
 * resolved settings; the dev handle runs any command by id.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import {
  emptyModel,
  resolveViewSettings,
  folderPresetPreview,
  docOps,
  type SceneModel,
  type View,
} from '../src/core/index';
import { useStore, type AppState } from '@state/store';
import { allCommands, getCommand, needsArgs } from '@ui/commands';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

/** Two storeys, layers A..C, two plan views on a sheet, a filter-bearing preset, a folder. */
const fixture = (): SceneModel => {
  const m = emptyModel();
  m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 3000 };
  for (const id of ['A', 'B', 'C']) m.layers[id] = { id, name: `Layer ${id}` };
  const plan = (id: string, levelId: string, extra: Partial<View> = {}): View => ({
    id, name: id, kind: 'plan', levelId, scale: 100, ...extra,
  });
  m.views.vg = plan('vg', 'level-0', { hiddenLayers: ['C'] });
  m.views.v1 = plan('v1', 'level-1', { hiddenLayers: ['B'], scale: 50 });
  m.views.vx = plan('vx', 'level-1');
  m.viewPresets.pDA = { id: 'pDA', name: 'DA plan', settings: { hiddenLayers: ['A'], renovationFilterId: 'reno-proposed' } };
  m.viewPresets.pBig = { id: 'pBig', name: 'Site', settings: { hiddenLayers: ['C'], scale: 500 } };
  m.viewFolders.plans = { id: 'plans', name: 'Plans', order: 0, items: ['vg', 'v1'] };
  m.sheets.sa = {
    id: 'sa', name: 'Plans', number: '1', size: 'A3',
    viewports: {
      p1: { id: 'p1', viewId: 'vg', number: '1', sheetRect: { x: 10, y: 10, w: 80, h: 60 } },
      p2: { id: 'p2', viewId: 'v1', number: '2', sheetRect: { x: 120, y: 10, w: 80, h: 60 } },
    },
  };
  m.sheets.sb = { id: 'sb', name: 'More', number: '2', size: 'A3', viewports: {} };
  m.sheetOrder = ['sa', 'sb'];
  return m;
};

const load = (m: SceneModel = fixture()) => useStore.setState({ model: m, history: { past: [], future: [] } });

/**
 * One op = one undo step: history grows by exactly one, undo restores the
 * model as it was (deep-equal), redo re-applies it, and a fresh commit after
 * an undo clears redo.
 */
const expectOneUndoStep = (run: (st: AppState) => unknown) => {
  const before = structuredClone(s().model);
  const past = s().history.past.length;
  run(s());
  expect(s().history.past.length).toBe(past + 1);
  const after = structuredClone(s().model);
  expect(after).not.toEqual(before);
  s().undo();
  expect(s().model).toEqual(before);
  s().redo();
  expect(s().model).toEqual(after);
  s().undo();
  expect(s().history.future.length).toBe(1);
  s().addViewFolder('Clears redo');
  expect(s().history.future.length).toBe(0);
};

describe('every documentation operation is one undo step', () => {
  const ops: [string, (st: AppState) => unknown][] = [
    ['addViewFolder', (st) => st.addViewFolder('Sections')],
    ['addViewFolder (nested)', (st) => st.addViewFolder('Ground', 'plans')],
    ['renameFolder', (st) => st.renameFolder('plans', 'Floor plans')],
    ['moveFolder', (st) => {
      const sub = 'sub';
      useStore.setState({ model: { ...st.model, viewFolders: { ...st.model.viewFolders, sub: { id: sub, name: 'Sub', order: 1, items: [] } } } });
      s().moveFolder(sub, 'plans');
    }],
    ['deleteFolder', (st) => st.deleteFolder('plans')],
    ['deleteFolder with its views', (st) => st.deleteFolder('plans', 'deleteViews')],
    ['moveViewToFolder', (st) => st.moveViewToFolder('vx', 'plans', 0)],
    ['setFolderPreset', (st) => st.setFolderPreset('plans', 'pDA')],
    ['addViewPreset', (st) => st.addViewPreset('From ground', undefined, 'vg')],
    ['updateViewPreset', (st) => st.updateViewPreset('pDA', { name: 'DA', settings: { renovationFilterId: null } })],
    ['deleteViewPreset', (st) => st.deleteViewPreset('pDA')],
    ['setViewSettingsMode', (st) => st.setViewSettingsMode('vg', 'inherit')],
    ['setViewPreset', (st) => st.setViewPreset('vg', 'pDA')],
    ['detachFromFolder', (st) => {
      st.setViewPreset('v1', 'pBig');
      s().detachFromFolder('v1');
    }],
    ['addLayerPreset', (st) => st.addLayerPreset('Only A', ['B', 'C'])],
    ['setLayerPresetState', (st) => {
      const id = st.addLayerPreset('P')!;
      s().setLayerPresetState(id, 'A', 'grey');
    }],
    ['addSheetGroup', (st) => st.addSheetGroup('DA', { numberPrefix: 'DA-' })],
    ['setSheetGroup', (st) => {
      const g = st.addSheetGroup('DA')!;
      s().setSheetGroup('sa', g);
    }],
    ['setSheetNumber', (st) => st.setSheetNumber('sa', 'DA-100')],
    ['reorderSheets', (st) => st.reorderSheets(['sb', 'sa'])],
    ['duplicateView', (st) => st.duplicateView('vg')],
    ['duplicateSheet', (st) => st.duplicateSheet('sa')],
    ['deleteViewCascade (views)', (st) => st.deleteViewCascade({ kind: 'views', viewIds: ['v1'] })],
    ['deleteViewCascade (storey)', (st) => st.deleteViewCascade({ kind: 'storey', levelId: 'level-1' })],
    ['addSheet', (st) => st.addSheet('A3', 'Site')],
    ['addDrawing', (st) => st.addDrawing('sb', 'vx')],
  ];
  // Ops that themselves need a setup commit are checked from the last step.
  for (const [name, run] of ops) {
    it(name, () => {
      load();
      if (['moveFolder', 'detachFromFolder', 'setLayerPresetState', 'setSheetGroup'].includes(name)) {
        run(s());
        const pastAfter = s().history.past.length;
        const before = s().history.past[pastAfter - 1];
        expect(before).toBeDefined();
        s().undo();
        expect(s().model).toEqual(before);
        return;
      }
      expectOneUndoStep(run);
    });
  }

  it('a refused operation adds no undo step', () => {
    load();
    s().renameFolder('plans', '   ');
    s().renameFolder('nope', 'X');
    expect(s().moveFolder('plans', 'plans')).toBe(false);
    expect(s().setViewPreset('vg', 'gone')).toBe(false);
    expect(s().addViewFolder('')).toBeNull();
    expect(s().history.past.length).toBe(0);
  });
});

describe('deleting a view takes its drawings in the same step (D3, A11)', () => {
  it('views: drawings on every sheet and folder entries, one undo', () => {
    load();
    s().setActiveView('v1');
    const preview = s().viewDeletePreview({ kind: 'views', viewIds: ['v1'] });
    expect(preview.drawings).toEqual([{ sheetId: 'sa', viewportId: 'p2' }]);
    const res = s().deleteViewCascade({ kind: 'views', viewIds: ['v1'] });
    expect(res).toEqual(preview);
    expect(s().model.views.v1).toBeUndefined();
    expect(Object.keys(s().model.sheets.sa.viewports)).toEqual(['p1']);
    expect(s().model.viewFolders.plans.items).toEqual(['vg']);
    expect(s().activeViewId).toBeNull();
    expect(s().history.past.length).toBe(1);
    s().undo();
    expect(s().model.views.v1).toBeDefined();
    expect(s().model.sheets.sa.viewports.p2.number).toBe('2');
  });

  it('storey source: its views and their drawings, one undo', () => {
    load();
    const res = s().deleteViewCascade({ kind: 'storey', levelId: 'level-1' });
    expect(res.viewIds.sort()).toEqual(['v1', 'vx']);
    expect(s().model.levels['level-1']).toBeUndefined();
    expect(s().model.views.v1).toBeUndefined();
    expect(s().model.views.vx).toBeUndefined();
    expect(s().model.sheets.sa.viewports.p2).toBeUndefined();
    expect(s().history.past.length).toBe(1);
    s().undo();
    expect(s().model.levels['level-1']).toBeDefined();
    expect(s().model.sheets.sa.viewports.p2).toBeDefined();
  });

  it('section line source: the line, its views and their drawings, one undo', () => {
    load(emptyModel());
    s().startSectionLine();
    s().placeSectionPoint([0, 0]);
    s().placeSectionPoint([4000, 0]);
    const line = Object.values(s().model.sectionLines)[0];
    const sheet = s().addSheet('A1');
    s().addDrawing(sheet, line.viewId);
    s().duplicateView(line.viewId);
    const past = s().history.past.length;
    const res = s().deleteViewCascade({ kind: 'section', sectionLineId: line.id });
    expect(res.viewIds).toHaveLength(2);
    expect(res.drawings).toHaveLength(1);
    expect(s().model.sectionLines[line.id]).toBeUndefined();
    expect(Object.keys(s().model.views)).toHaveLength(0);
    expect(s().model.sheets[sheet].viewports).toEqual({});
    expect(s().history.past.length).toBe(past + 1);
    s().undo();
    expect(s().model.sectionLines[line.id]).toBeDefined();
    expect(Object.keys(s().model.views)).toHaveLength(2);
  });

  it("views: a section line's driving view takes the line and its other views, one undo", () => {
    load(emptyModel());
    s().startSectionLine();
    s().placeSectionPoint([0, 0]);
    s().placeSectionPoint([4000, 0]);
    const line = Object.values(s().model.sectionLines)[0];
    const copy = s().duplicateView(line.viewId)!;
    const past = s().history.past.length;
    const preview = s().viewDeletePreview({ kind: 'views', viewIds: [line.viewId] });
    expect(preview.viewIds.sort()).toEqual([line.viewId, copy].sort());
    const res = s().deleteViewCascade({ kind: 'views', viewIds: [line.viewId] });
    expect(res).toEqual(preview);
    expect(s().model.sectionLines[line.id]).toBeUndefined();
    expect(Object.keys(s().model.views)).toHaveLength(0);
    expect(s().history.past.length).toBe(past + 1);
    s().undo();
    expect(s().model.sectionLines[line.id]).toBeDefined();
    expect(s().model.views[line.viewId]).toBeDefined();
  });

  it('the last storey is kept, and the result says nothing went', () => {
    load(emptyModel());
    expect(s().deleteViewCascade({ kind: 'storey', levelId: 'level-0' }).viewIds).toEqual([]);
    expect(s().model.levels['level-0']).toBeDefined();
  });
});

describe('settings modes keep what is on screen', () => {
  it('manual -> preset / inherit keeps the view\'s own scale', () => {
    load();
    s().setViewPreset('v1', 'pDA');
    expect(s().model.views.v1.scale).toBe(50);
    expect(resolveViewSettings(s().model.views.v1, s().model).scale).toBe(50);
    s().setViewSettingsMode('v1', 'inherit');
    expect(s().model.views.v1.scale).toBe(50);
  });

  it('-> manual copies the values in effect: resolver output is unchanged', () => {
    load();
    s().setFolderPreset('plans', 'pBig');
    s().setViewSettingsMode('vg', 'inherit');
    const before = resolveViewSettings(s().model.views.vg, s().model);
    expect(before.scale).toBe(500);
    s().setViewSettingsMode('vg', 'manual');
    const after = resolveViewSettings(s().model.views.vg, s().model);
    expect({ ...after, mode: 'x', viewPresetId: null, folderId: null }).toEqual({
      ...before, mode: 'x', viewPresetId: null, folderId: null,
    });
    expect(s().model.views.vg.settingsMode).toBe('manual');
  });

  it('deleting a preset leaves its views showing the same thing', () => {
    load();
    s().setViewPreset('vg', 'pDA');
    const before = resolveViewSettings(s().model.views.vg, s().model);
    s().deleteViewPreset('pDA');
    const after = resolveViewSettings(s().model.views.vg, s().model);
    expect(after.hiddenLayers).toEqual(before.hiddenLayers);
    expect(after.renovationFilterId).toBe(before.renovationFilterId);
    expect(s().model.views.vg.settingsMode).toBe('manual');
  });

  it('deleting a layer preset writes its hidden set inline', () => {
    load();
    const lp = s().addLayerPreset('Only A', ['B', 'C'])!;
    s().updateViewPreset('pDA', { settings: { layerPresetId: lp } });
    s().setViewPreset('vg', 'pDA');
    expect(resolveViewSettings(s().model.views.vg, s().model).hiddenLayers).toEqual(['B', 'C']);
    s().deleteLayerPreset(lp);
    expect(resolveViewSettings(s().model.views.vg, s().model).hiddenLayers).toEqual(['B', 'C']);
  });

  it('deleting a layer preset drops its locks (views have no inline lock set)', () => {
    load();
    const lp = s().addLayerPreset('Lock A', ['C'])!;
    s().setLayerPresetState(lp, 'A', 'locked');
    s().updateViewPreset('pDA', { settings: { layerPresetId: lp } });
    s().setViewPreset('vg', 'pDA');
    expect(resolveViewSettings(s().model.views.vg, s().model).lockedLayers).toEqual(['A']);
    s().deleteLayerPreset(lp);
    const after = resolveViewSettings(s().model.views.vg, s().model);
    expect(after.hiddenLayers).toEqual(['C']);
    expect(after.lockedLayers).toEqual([]);
  });

  it('a detached view on a folder layer preset: toggling a layer changes what it hides', () => {
    load();
    const lp = s().addLayerPreset('Hide C', ['C'])!;
    s().updateViewPreset('pDA', { settings: { layerPresetId: lp } });
    s().setFolderPreset('plans', 'pDA', 'apply');
    s().detachFromFolder('vg');
    expect(resolveViewSettings(s().model.views.vg, s().model).layerPresetId).toBe(lp);
    s().setActiveView('vg');
    s().toggleViewLayer('vg', 'A');
    const after = resolveViewSettings(s().model.views.vg, s().model);
    expect(after.layerPresetId).toBeNull();
    expect([...after.hiddenLayers].sort()).toEqual(['A', 'C']);
    expect(s().hiddenLayerIds).toEqual({ A: true, C: true });
  });
});

describe('folder preset: preview, keep manual or apply (UI-5 A)', () => {
  it('lists the manual views that would change; keepManual leaves them, apply makes them inherit', () => {
    load();
    expect(folderPresetPreview(s().model, 'plans', 'pDA').sort()).toEqual(['v1', 'vg']);
    const kept = s().setFolderPreset('plans', 'pDA', 'keepManual');
    expect(kept?.sort()).toEqual(['v1', 'vg']);
    expect(s().model.views.vg.settingsMode).toBeUndefined();
    expect(resolveViewSettings(s().model.views.vg, s().model).hiddenLayers).toEqual(['C']);
    s().undo();
    s().setFolderPreset('plans', 'pDA', 'apply');
    expect(s().model.views.vg.settingsMode).toBe('inherit');
    expect(resolveViewSettings(s().model.views.vg, s().model)).toMatchObject({ viewPresetId: 'pDA', folderId: 'plans', hiddenLayers: ['A'] });
  });

  it('a manual view that already matches is not listed; a subfolder with its own preset is its own branch', () => {
    load();
    // New tables: the published model is frozen and never written.
    const base = s().model;
    const m = {
      ...base,
      views: { ...base.views, vg: { ...base.views.vg, hiddenLayers: ['A'], renovationFilterId: 'reno-proposed' } },
      viewFolders: { ...base.viewFolders, sub: { id: 'sub', name: 'Sub', parentId: 'plans', order: 0, items: ['vx'], viewPresetId: 'pBig' } },
    };
    expect(folderPresetPreview(m, 'plans', 'pDA')).toEqual(['v1']);
  });

  it('moveFolder refuses a cycle', () => {
    load();
    const sub = s().addViewFolder('Sub', 'plans')!;
    expect(s().moveFolder('plans', sub)).toBe(false);
    expect(s().model.viewFolders.plans.parentId).toBeUndefined();
  });

  it('deleteFolder keeps its views by default and hands subfolders to the parent', () => {
    load();
    const sub = s().addViewFolder('Sub', 'plans')!;
    s().moveViewToFolder('vx', sub);
    s().deleteFolder(sub);
    expect(s().model.viewFolders.plans.items).toEqual(['vg', 'v1', 'vx']);
    expect(s().model.views.vx).toBeDefined();
  });
});

describe('live sync: the active view re-applies its resolved settings', () => {
  it('setActiveView on a preset view hides that preset\'s layers; a preset edit applies at once', () => {
    load();
    s().setViewPreset('vg', 'pDA');
    s().setActiveView('vg');
    expect(s().hiddenLayerIds).toEqual({ A: true });
    expect(s().activeRenovationFilterId).toBe('reno-proposed');
    s().updateViewPreset('pDA', { settings: { hiddenLayers: ['B'], renovationFilterId: null } });
    expect(s().hiddenLayerIds).toEqual({ B: true });
    expect(s().activeRenovationFilterId).toBeNull();
  });

  it('a folder preset applied to the linked 3D-opened view updates every tile (S7)', () => {
    load();
    s().setActiveView3d('vg');
    s().setFolderPreset('plans', 'pDA', 'apply');
    expect(s().settingsViewId).toBe('vg');
    expect(s().hiddenLayerIds).toEqual({ A: true });
  });

  it('undo and redo of a preset edit re-apply the active view', () => {
    load();
    s().setViewPreset('vg', 'pDA');
    s().setActiveView('vg');
    s().setActiveView3d('vg');
    s().updateViewPreset('pDA', { settings: { hiddenLayers: ['B'] } });
    expect(s().hiddenLayerIds).toEqual({ B: true });
    s().undo();
    expect(s().hiddenLayerIds).toEqual({ A: true });
    s().redo();
    expect(s().hiddenLayerIds).toEqual({ B: true });
  });

  it('an edit that does not touch the active view keeps live tweaks', () => {
    load();
    s().setActiveView('vx');
    useStore.setState({ hiddenLayerIds: { C: true } });
    s().updateViewPreset('pDA', { name: 'Renamed' });
    expect(s().hiddenLayerIds).toEqual({ C: true });
  });
});

describe('sheets: groups, numbers, order', () => {
  it('addSheet stamps the group and the next number in it', () => {
    load();
    const g = s().addSheetGroup('DA', { numberPrefix: 'DA-', numbering: { mode: 'own', start: 100, step: 10 } })!;
    const a = s().addSheet('A3', 'Site', { groupId: g });
    const b = s().addSheet('A3', 'Plans', { groupId: g });
    expect(s().model.sheets[a]).toMatchObject({ groupId: g, number: 'DA-100' });
    expect(s().model.sheets[b].number).toBe('DA-110');
    expect(s().addSheet('A3', 'X', { number: '1' }) && s().model.sheets[s().model.sheetOrder.at(-1)!].number).toBe('3');
  });

  it('setSheetNumber refuses a number in use, with a notice', () => {
    load();
    expect(s().setSheetNumber('sa', '2')).toBe(false);
    expect(s().notice).toMatch(/already in use/);
    expect(s().model.sheets.sa.number).toBe('1');
  });

  it('deleting a group ungroups its sheets and keeps their numbers', () => {
    load();
    const g = s().addSheetGroup('DA')!;
    s().setSheetGroup('sa', g);
    s().deleteSheetGroup(g);
    expect(s().model.sheets.sa.groupId).toBeUndefined();
    expect(s().model.sheets.sa.number).toBe('1');
  });

  it('reorderSheets puts the listed sheets first, the rest after', () => {
    load();
    s().reorderSheets(['sb', 'ghost']);
    expect(s().model.sheetOrder).toEqual(['sb', 'sa']);
  });

  it('addDrawing stores the next number; addViewport stays an alias', () => {
    load();
    const d = s().addDrawing('sa', 'vx')!;
    expect(s().model.sheets.sa.viewports[d].number).toBe('3');
    const e = s().addViewport('sb', 'vx')!;
    expect(s().model.sheets.sb.viewports[e].number).toBe('1');
  });

  it('duplicateView sits right after the original, with a new name', () => {
    load();
    const id = s().duplicateView('vg')!;
    expect(s().model.viewFolders.plans.items).toEqual(['vg', id, 'v1']);
    expect(s().model.views[id]).toMatchObject({ name: 'vg 2', kind: 'plan', levelId: 'level-0', hiddenLayers: ['C'] });
  });

  it('duplicateSheet copies the drawings under new ids, next number, right after the original', () => {
    load();
    const id = s().duplicateSheet('sa')!;
    const m = s().model;
    expect(m.sheetOrder).toEqual(['sa', id, 'sb']);
    expect(m.sheets[id]).toMatchObject({ name: 'Plans 2', number: '3', size: 'A3' });
    const copies = Object.values(m.sheets[id].viewports);
    expect(copies.map((vp) => [vp.viewId, vp.number])).toEqual([['vg', '1'], ['v1', '2']]);
    for (const vp of copies) expect(Object.keys(m.sheets.sa.viewports)).not.toContain(vp.id);
    // The original keeps its drawings.
    expect(Object.keys(m.sheets.sa.viewports)).toEqual(['p1', 'p2']);
    expect(s().duplicateSheet('nope')).toBeNull();
  });
});

describe('layer presets', () => {
  it('captures the hidden set; states and locks per layer and for later layers', () => {
    load();
    const id = s().addLayerPreset('Only A', ['B', 'C'])!;
    expect(s().model.layerPresets[id].states).toMatchObject({ A: 'visible', B: 'hidden', C: 'hidden' });
    s().setLayerPresetState(id, null, 'hidden');
    s().setLayerPresetState(id, 'A', 'locked');
    s().setLayerPresetState(id, null, 'locked');
    const p = s().model.layerPresets[id];
    expect(p).toMatchObject({ otherLayers: 'hidden', locked: ['A'], otherLayersLocked: true });
    expect(p.states.A).toBe('visible');
    s().setLayerPresetState(id, 'A', 'unlocked');
    expect(s().model.layerPresets[id].locked).toBeUndefined();
  });
});

describe('document.* commands (UI-100..106)', () => {
  /** The S2 actions, each with its `document.<action>` command. */
  const S2_ACTIONS = [
    'addViewFolder', 'renameFolder', 'moveFolder', 'deleteFolder', 'moveViewToFolder', 'setFolderPreset',
    'addViewPreset', 'updateViewPreset', 'deleteViewPreset', 'setViewSettingsMode', 'setViewPreset',
    'detachFromFolder', 'addLayerPreset', 'setLayerPresetState', 'renameLayerPreset', 'deleteLayerPreset',
    'addSheet', 'addSheetGroup', 'updateSheetGroup', 'deleteSheetGroup', 'setSheetGroup', 'setSheetNumber',
    'reorderSheets', 'addDrawing', 'duplicateView', 'viewDeletePreview', 'deleteViewCascade',
  ];
  const s2Commands = () => S2_ACTIONS.map((a) => getCommand(`document.${a}`));

  it('every slice action has a command with params, kept out of the palette', () => {
    for (const [i, c] of s2Commands().entries()) {
      expect(c, S2_ACTIONS[i]).toBeDefined();
      expect(typeof (s() as unknown as Record<string, unknown>)[S2_ACTIONS[i]], S2_ACTIONS[i]).toBe('function');
      expect(c!.params, c!.id).toBeDefined();
      // document.addSheet is also the Document menu's New Sheet (all its arguments optional).
      const bare = c!.id === 'document.addSheet';
      if (!bare) expect(c!.menu, c!.id).toBeUndefined();
      expect(needsArgs(c!), c!.id).toBe(!bare);
    }
    // Commands with no required argument stay listable (the palette filter only drops the others).
    expect(allCommands().some((c) => !needsArgs(c))).toBe(true);
  });

  it('labels use the neutral vocabulary', () => {
    for (const c of s2Commands().map((x) => x!)) {
      expect(`${c.label} ${c.description}`, c.id).not.toMatch(/\bSpaces?\b|clone|—/i);
    }
  });

  it('the dev handle runs a command by id with arguments', () => {
    load();
    const run = (window as unknown as { __caddRun: (id: string, a?: object) => unknown }).__caddRun;
    expect(typeof run).toBe('function');
    const id = run('document.addViewFolder', { name: 'Sections' }) as string;
    expect(s().model.viewFolders[id]).toMatchObject({ name: 'Sections' });
    run('document.moveViewToFolder', { viewId: 'vx', folderId: id });
    expect(s().model.viewFolders[id].items).toEqual(['vx']);
    expect(() => run('document.nope')).toThrow(/Unknown command/);
  });

  it('pure ops run headless on a plain model', () => {
    const m = fixture();
    expect(docOps.addViewFolder(m, 'f2', 'Elevations')).toBe(true);
    expect(docOps.moveViewToFolder(m, 'vx', 'f2')).toBe(true);
    expect(m.viewFolders.f2.items).toEqual(['vx']);
  });
});
