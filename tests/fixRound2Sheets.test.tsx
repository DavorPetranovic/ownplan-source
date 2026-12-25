// @vitest-environment jsdom
/**
 * Browser-test round 2, sheets group: duplicate sheet remaps line-ups, the
 * rail's drawing links select, + New > Sheet picks the group of the selected
 * or open sheet, a group row click does not collapse it, no-op commits record
 * no undo step, the Text tool sizes on paper on a sheet template, the purge
 * command takes folders, and undoing
 * a purge shows the restored view in the tile again.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { emptyModel, docOps, type SceneModel, type View } from '../src/core/index';
import { useStore, sameModelData } from '@state/store';
import { getCommand } from '@ui/commands';
import { pickRailDrawing } from '@ui/panels/DocRail';
import { newSheetGroupFor } from '@ui/navigator/navActions';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

const fixture = (): SceneModel => {
  const m = emptyModel();
  const plan = (id: string): View => ({ id, name: id, kind: 'plan', levelId: 'level-0', scale: 100 });
  m.views.vg = plan('vg');
  m.views.vx = plan('vx');
  m.viewFolders.empty = { id: 'empty', name: 'Empty', order: 0, items: [] };
  m.sheetGroups.g1 = { id: 'g1', name: 'DA', order: 0 };
  m.sheets.sa = {
    id: 'sa', name: 'Plans', number: '1', size: 'A3', groupId: 'g1',
    viewports: {
      p1: { id: 'p1', viewId: 'vg', number: '1', sheetRect: { x: 10, y: 10, w: 80, h: 60 } },
      r1: { id: 'r1', viewId: '', itemId: 'item-1', number: '2', alignWith: 'p1', sheetRect: { x: 10, y: 10, w: 80, h: 60 } },
    },
  };
  m.sheets.sb = { id: 'sb', name: 'Loose', number: '2', size: 'A3', viewports: {} };
  m.sheetOrder = ['sa', 'sb'];
  return m;
};
const load = (m: SceneModel = fixture()) => useStore.setState({ model: m, history: { past: [], future: [] } });

describe('1. duplicate sheet remaps alignWith', () => {
  it('a lined-up drawing on the copy lines up with the copied plan drawing', () => {
    const m = fixture();
    expect(docOps.duplicateSheet(m, 'sa', 'sc', ['q1', 'q2'])).toBe(true);
    expect(m.sheets.sc.viewports.q2.alignWith).toBe('q1');
    expect(m.sheets.sa.viewports.r1.alignWith).toBe('p1');
  });
});

describe('2. rail drawing link selects the drawing', () => {
  it('on the open sheet it sets selectedDrawing (nudge and Delete act on it)', () => {
    load();
    useStore.setState({ activeSheetId: 'sa', railItem: { kind: 'sheet', id: 'sa' } });
    pickRailDrawing('sa', 'p1');
    expect(s().selectedDrawing).toEqual({ sheetId: 'sa', viewportId: 'p1' });
    expect(s().railItem).toBeNull();
    expect(s().nudgeDrawing('sa', s().selectedDrawing!.viewportId, 5, 0)).toBe(true);
  });
  it('on a sheet that is not open it only moves the rail', () => {
    load();
    useStore.setState({ activeSheetId: null });
    pickRailDrawing('sa', 'p1');
    expect(s().selectedDrawing).toBeNull();
    expect(s().railItem).toEqual({ kind: 'drawing', sheetId: 'sa', viewportId: 'p1' });
  });
});

describe('3. + New > Sheet group', () => {
  it('selected group, else the selected sheet group, else the open sheet group', () => {
    const m = fixture();
    expect(newSheetGroupFor(m, 'sgroup:g1', null)).toBe('g1');
    expect(newSheetGroupFor(m, 'sheet:sa', null)).toBe('g1');
    expect(newSheetGroupFor(m, 'dw:sa:p1', null)).toBe('g1');
    expect(newSheetGroupFor(m, 'sheet:sb', 'sa')).toBeUndefined();
    expect(newSheetGroupFor(m, null, 'sa')).toBe('g1');
    expect(newSheetGroupFor(m, 'view:vg', 'sa')).toBe('g1');
    expect(newSheetGroupFor(m, null, null)).toBeUndefined();
  });
});

// 4. (a click on a group row selects it and never folds it) is covered for every
// group row, sheet groups included, in fixRound6.test.tsx.

describe('6. no-op commits record no undo step', () => {
  it('an edit that changes nothing leaves history and the model reference alone', () => {
    load();
    const before = s().model;
    s().setViewportClip('sa', 'missing', null);
    expect(s().history.past.length).toBe(0);
    expect(s().model).toBe(before);
  });
  it('a real edit is still one undo step and undo restores it', () => {
    load();
    s().setViewportClip('sa', 'p1', { outer: [[0, 0], [100, 0], [100, 100]], holes: [] });
    expect(s().history.past.length).toBe(1);
    s().setViewportClip('sa', 'p1', { outer: [[0, 0], [100, 0], [100, 100]], holes: [] });
    expect(s().history.past.length).toBe(1);
    s().undo();
    expect(s().model.sheets.sa.viewports.p1.clip).toBeUndefined();
  });
  it('sameModelData compares structure', () => {
    expect(sameModelData({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true);
    expect(sameModelData({ a: [1, { b: 2 }] }, { a: [1, { b: 3 }] })).toBe(false);
    expect(sameModelData({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(sameModelData(new Float32Array([1, 2]), new Float32Array([1, 2]))).toBe(true);
    expect(sameModelData(new Float32Array([1, 2]), new Float32Array([1, 3]))).toBe(false);
  });
});

describe('7. Text tool size default', () => {
  it('model size in the model, paper size on a sheet template', () => {
    s().startTextTool();
    expect(s().textTool?.space).toBe('model');
    s().cancelTextTool();
    s().addMasterSpace();
    s().startTextTool();
    expect(s().textTool?.space).toBe('paper');
  });
});

describe('9. document.purgeUnused takes folderIds', () => {
  it('purges an empty folder through the command', () => {
    load();
    const cmd = getCommand('document.purgeUnused')!;
    expect(Object.keys(cmd.params ?? {})).toContain('folderIds?');
    expect(cmd.run(s(), { folderIds: ['empty'] })).toBe(true);
    expect(s().model.viewFolders.empty).toBeUndefined();
  });
});

describe('10. undoing a purge shows the restored view again', () => {
  it('the tile view and the settings view come back together', () => {
    load();
    s().setActiveView('vx');
    expect(s().activeViewId).toBe('vx');
    expect(s().settingsViewId).toBe('vx');
    expect(s().purgeUnused({ viewIds: ['vx'] })).toBe(true);
    expect(s().activeViewId).toBeNull();
    s().undo();
    expect(s().model.views.vx).toBeDefined();
    expect(s().activeViewId).toBe('vx');
    expect(s().settingsViewId).toBe('vx');
  });
  it('a view opened after the purge is not replaced by the undo', () => {
    load();
    s().setActiveView('vx');
    s().purgeUnused({ viewIds: ['vx'] });
    s().setActiveView('vg');
    s().undo();
    expect(s().activeViewId).toBe('vg');
  });
});
