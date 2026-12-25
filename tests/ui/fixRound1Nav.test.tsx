// @vitest-environment jsdom
/**
 * Fix round 1, Navigator group: a rename takes one undo step and a same-name
 * rename none; empty folders show in the Unused lens and Purge removes them in
 * one step; a click on a view on screen relinks the shared settings; a new
 * View preset keeps unsaved changes; Views + New offers View preset; the
 * works status wording; History rows name their issue set.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';

import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { DocNavigator } from '@ui/navigator/DocNavigator';
import { clickNode, enterNode, newViewPresetFromScreen, renameTarget } from '@ui/navigator/navActions';
import { purgePick, unusedLensNodes } from '@ui/navigator/treeLenses';
import { issueNavData } from '@ui/navigator/IssuesTab';
import { issuesNodes, type NavNode } from '@ui/navigator/navModel';
import { docOps, emptyModel, type Issue } from '@core/index';

const INITIAL_STATE = useStore.getState();
const INITIAL_PREFS = useDisplayPrefs.getState();
const s = () => useStore.getState();
const past = () => s().history.past.length;

beforeEach(() => {
  useDisplayPrefs.setState({ navTab: 'views', navOpen: {}, inheritanceMarks: 'both' });
});
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
  useDisplayPrefs.setState(INITIAL_PREFS, true);
});

const viewNode = (id: string, label: string): NavNode =>
  ({ key: `view:${id}`, label, icon: 'plan', action: 'open', target: { t: 'view', id } }) as NavNode;

describe('rename (2.3)', () => {
  it('Enter in the rename field commits once: one undo step, and one Ctrl+Z restores the old name', async () => {
    render(<DocNavigator />);
    const p0 = past();
    await userEvent.click(screen.getByRole('button', { name: /New/ }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Folder' }));
    expect(past()).toBe(p0 + 1);
    const input = screen.getByRole('textbox', { name: 'Name' });
    await userEvent.clear(input);
    await userEvent.type(input, 'Plans{Enter}');
    const names = () => Object.values(s().model.viewFolders).map((f) => f.name);
    expect(names()).toEqual(['Plans']);
    // The name typed right after New belongs to the create step (round 22): one undo takes both.
    expect(past()).toBe(p0 + 1);
    s().undo();
    expect(names()).toEqual([]);
  });

  it('a rename to the same name takes no undo step (folder, presets, sheet group, view, sheet)', () => {
    const folder = s().addViewFolder('Plans')!;
    const vp = s().addViewPreset('DA plan', {})!;
    const lp = s().addLayerPreset('Hide L1', [])!;
    const g = s().addSheetGroup('DA')!;
    const v = s().addView('plan', 'Plan A', { levelId: s().activeLevelId });
    const p0 = past();
    s().renameFolder(folder, 'Plans');
    s().updateViewPreset(vp, { name: 'DA plan' });
    s().renameLayerPreset(lp, ' Hide L1 ');
    s().updateSheetGroup(g, { name: 'DA' });
    renameTarget({ t: 'view', id: v }, 'Plan A');
    renameTarget({ t: 'folder', id: folder }, 'Plans ');
    expect(past()).toBe(p0);
    renameTarget({ t: 'folder', id: folder }, 'Floor plans');
    expect(past()).toBe(p0 + 1);
  });

  it('the ops refuse a same-name rename', () => {
    const m = emptyModel();
    m.viewFolders.f = { id: 'f', name: 'Plans', order: 0, items: [] };
    m.viewPresets.p = { id: 'p', name: 'DA', settings: {} };
    m.layerPresets.l = { id: 'l', name: 'L', states: {}, otherLayers: 'visible' };
    m.sheetGroups.g = { id: 'g', name: 'G', order: 0 } as never;
    expect(docOps.renameFolder(m, 'f', 'Plans')).toBe(false);
    expect(docOps.updateViewPreset(m, 'p', { name: 'DA' })).toBe(false);
    expect(docOps.renameLayerPreset(m, 'l', 'L')).toBe(false);
    expect(docOps.updateSheetGroup(m, 'g', { name: 'G' })).toBe(false);
    expect(docOps.updateViewPreset(m, 'p', { name: 'DA', settings: { scale: 100 } })).toBe(true);
  });
});

describe('Unused lens: folders with no views (2.4)', () => {
  const fixture = () => {
    const m = emptyModel();
    m.views.v1 = { id: 'v1', name: 'Plan', kind: 'plan', levelId: 'level-0', scale: 100 };
    m.viewFolders.full = { id: 'full', name: 'Plans', order: 0, items: ['v1'] };
    m.viewFolders.empty = { id: 'empty', name: 'Folder 1', order: 1, items: [] };
    m.viewFolders.sub = { id: 'sub', name: 'Sub', order: 0, items: [], parentId: 'empty' };
    m.viewFolders.holder = { id: 'holder', name: 'Holder', order: 2, items: ['gone'] };
    m.viewFolders.deep = { id: 'deep', name: 'Deep', order: 0, items: ['v1'], parentId: 'holder' };
    m.viewFolders.full.items = [];
    return m;
  };

  it('lists folders with no view in their subtree, ticked for Purge', () => {
    const m = fixture();
    expect(docOps.unusedOf(m).folderIds.sort()).toEqual(['empty', 'full', 'sub']);
    const nodes = unusedLensNodes(m);
    const box = nodes.find((n) => n.label === 'Empty folders')!;
    expect(box.children!.map((n) => n.label).sort()).toEqual(['Folder 1', 'Plans', 'Sub']);
    expect(purgePick(nodes, (n) => !!n.tick).folderIds.sort()).toEqual(['empty', 'full', 'sub']);
  });

  it('shows no folder box when every folder holds a view', () => {
    const m = emptyModel();
    m.views.v1 = { id: 'v1', name: 'Plan', kind: 'plan', levelId: 'level-0', scale: 100 };
    m.viewFolders.full = { id: 'full', name: 'Plans', order: 0, items: ['v1'] };
    expect(unusedLensNodes(m).map((n) => n.label)).toEqual(['Views on no sheet', 'Unused presets']);
  });

  it('Purge removes the empty folders in one undo step; an unticked subfolder stays', () => {
    useStore.setState({ model: fixture(), history: { past: [], future: [] } });
    expect(s().purgeUnused({ folderIds: ['empty', 'full'] })).toBe(true);
    expect(past()).toBe(1);
    const left = s().model.viewFolders;
    expect(left.empty).toBeUndefined();
    expect(left.full).toBeUndefined();
    expect(left.sub).toBeDefined();
    expect(left.sub.parentId).toBeUndefined();
    expect(left.holder).toBeDefined();
    s().undo();
    expect(Object.keys(s().model.viewFolders).sort()).toEqual(['deep', 'empty', 'full', 'holder', 'sub']);
  });
});

describe('Navigator click relinks the shared view settings', () => {
  it('a click (or Enter) on a view already on screen opens it again when the settings follow another view', () => {
    const level = s().activeLevelId;
    const a = s().addView('plan', 'Plan A', { levelId: level });
    const b = s().addView('plan', 'Plan B', { levelId: level });
    s().openView(a);
    expect(s().settingsViewId).toBe(a);
    useStore.setState({ settingsViewId: b });
    clickNode(viewNode(a, 'Plan A'), true);
    expect(s().settingsViewId).toBe(a);
    useStore.setState({ settingsViewId: b });
    enterNode(viewNode(a, 'Plan A'), true);
    expect(s().settingsViewId).toBe(a);
  });
});

describe('a new View preset follows what the canvas shows', () => {
  it('keeps a layer hidden after the view was opened (unsaved change)', () => {
    const layer = s().addLayer('Neighbour');
    const a = s().addView('plan', 'Plan A', { levelId: s().activeLevelId });
    s().openView(a);
    s().toggleLayerVisibility(layer);
    expect(s().model.views[a].hiddenLayers ?? []).toEqual([]);
    const id = newViewPresetFromScreen()!;
    expect(s().model.viewPresets[id].settings.hiddenLayers).toEqual([layer]);
  });

  it('keeps a layer toggled after a layer preset was applied (the preset no longer shows)', () => {
    const l1 = s().addLayer('L1');
    const l2 = s().addLayer('L2');
    const lp = s().addLayerPreset('Hide L1', [l1])!;
    const a = s().addView('plan', 'Plan A', { levelId: s().activeLevelId });
    s().setViewLayerPreset(a, lp);
    s().openView(a);
    s().toggleLayerVisibility(l2);
    const id = newViewPresetFromScreen()!;
    const settings = s().model.viewPresets[id].settings;
    expect(settings.layerPresetId).toBeUndefined();
    expect([...(settings.hiddenLayers ?? [])].sort()).toEqual([l1, l2].sort());
  });

  it('copies the open view (its layer preset link too) when nothing changed', () => {
    const layer = s().addLayer('L1');
    const lp = s().addLayerPreset('Hide L1', [layer])!;
    const a = s().addView('plan', 'Plan A', { levelId: s().activeLevelId });
    s().setViewLayerPreset(a, lp);
    s().openView(a);
    const id = newViewPresetFromScreen()!;
    expect(s().model.viewPresets[id].settings.layerPresetId).toBe(lp);
  });
});

describe('Views tab + New', () => {
  it('offers View preset; the new preset shows in the Views tab and its dialog opens (v72)', async () => {
    render(<DocNavigator />);
    await userEvent.click(screen.getByRole('button', { name: /New/ }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'View preset' }));
    const presets = Object.values(s().model.viewPresets);
    expect(presets.map((p) => p.name)).toEqual(['View preset 1']);
    expect(useDisplayPrefs.getState().navTab).toBe('views');
    expect(screen.getByRole('treeitem', { name: /View preset 1/ })).toBeInTheDocument();
    expect(s().presetEditorId).toBe(presets[0].id);
  });
});

describe('wording', () => {
  it('the view settings rows say Works status', async () => {
    s().addView('plan', 'Plan A', { levelId: s().activeLevelId });
    render(<DocNavigator />);
    await userEvent.click(screen.getByTitle('Expand the settings of every visible view'));
    expect(screen.getByTitle('Works status: Show all')).toBeInTheDocument();
    expect(screen.queryByText(/Renovation/)).toBeNull();
  });
});

describe('Issue History rows', () => {
  it('name the issue set with the purpose, so two sets with one purpose read apart', () => {
    const issues = [
      { id: 'i1', seq: 1, revision: 'A', purpose: 'DA lodgement', date: '2026-10-31', issueSet: { name: 'Issue set 1' }, sheets: [], files: [] },
      { id: 'i2', seq: 2, revision: 'A', purpose: 'DA lodgement', date: '2026-10-31', issueSet: { name: 'DA set' }, sheets: [], files: [] },
    ] as unknown as Issue[];
    const input = {
      host: emptyModel(),
      items: { drawings2d: [], sheetTemplates: [], definitions: [], otherModels: [] },
      itemModel: () => null,
      templateSizes: {},
      ...issueNavData(issues),
    };
    const [, history] = issuesNodes(input as never);
    expect(history.children!.map((n) => [n.label, n.datum])).toEqual([
      ['DA set: DA lodgement', '2026-10-31'],
      ['Issue set 1: DA lodgement', '2026-10-31'],
    ]);
  });
});
