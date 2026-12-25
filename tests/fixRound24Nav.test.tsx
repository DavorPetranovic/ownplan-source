// @vitest-environment jsdom
/**
 * Browser-test round 24, group nav:
 * 1. A rename that ends because the user clicked another field (a Properties
 *    field) leaves focus in that field; only Enter / Escape refocus the list.
 * 2. The folder preset prompt counts every manual view in the folder, says how
 *    many change, and Apply makes all of them inherit.
 * 3. The Unused lens datum for a view shown in a tile reads as a state.
 * 4. The Selection section counts a drawing selected on a sheet.
 * 5. A sheet template takes no underlays (the References panel is retired:
 *    a 2D drawing row places them, Dev Note 29b1670f).
 * 6. With a sheet template assigned, sheet Properties shows the page size read-only.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { docOps, emptyModel, folderPresetPreview, type SceneModel, type View } from '@core/index';
import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { DocNavigator } from '@ui/navigator/DocNavigator';
import { RenameInput } from '@ui/navigator/NavRowDoc';
import { folderPendingText } from '@ui/navigator/ViewOptionsBlock';
import { unusedLensNodes } from '@ui/navigator/treeLenses';
import { SelectionPanel } from '@ui/panels/SelectionPanel';
import { menuFor, PLACE_FILE_LABEL, type NavNode } from '@ui/navigator/navModel';
import { DocRail } from '@ui/panels/DocRail';

const INITIAL_STATE = useStore.getState();
const INITIAL_PREFS = useDisplayPrefs.getState();
const s = () => useStore.getState();

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
  useDisplayPrefs.setState(INITIAL_PREFS, true);
});

describe('1. rename ended by a click elsewhere keeps focus where the user clicked', () => {
  it('RenameInput reports a key end for Enter and a blur end for focus moving away', () => {
    const got: [string | null, string][] = [];
    render(<RenameInput initial="Sheet group 1" onDone={(n, how) => got.push([n, how])} />);
    fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Enter' });
    cleanup();
    render(<RenameInput initial="Sheet group 1" onDone={(n, how) => got.push([n, how])} />);
    fireEvent.blur(screen.getByLabelText('Name'));
    expect(got).toEqual([
      ['Sheet group 1', 'key'],
      ['Sheet group 1', 'blur'],
    ]);
  });

  it('New > Sheet group, then a click in another field: that field keeps focus and takes the typing', async () => {
    useDisplayPrefs.setState({ navTab: 'sheets', navOpen: {} });
    render(
      <>
        <DocNavigator />
        <input aria-label="Prefix" />
      </>,
    );
    await userEvent.click(screen.getByRole('button', { name: /New/ }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Sheet group' }));
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Name' }));
    const prefix = screen.getByRole('textbox', { name: 'Prefix' });
    // jsdom lets the field keep focus either way; a browser hands it to the list
    // when the list calls focus() inside the blur. So: the list must not ask.
    const listFocus = vi.spyOn(screen.getByRole('tree'), 'focus');
    await userEvent.click(prefix);
    expect(listFocus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(prefix);
    await userEvent.type(prefix, 'DA');
    expect(prefix).toHaveValue('DA');
  });

  it('Enter still hands focus back to the list', async () => {
    useDisplayPrefs.setState({ navTab: 'sheets', navOpen: {} });
    render(<DocNavigator />);
    await userEvent.click(screen.getByRole('button', { name: /New/ }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Sheet group' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Name' }), '{Enter}');
    expect(document.activeElement).toBe(screen.getByRole('tree'));
  });
});

/** Folder 'plans' with two manual views: vg differs from the preset, v1 already matches it. */
const folderModel = (): SceneModel => {
  const m = emptyModel();
  for (const id of ['A', 'B']) m.layers[id] = { id, name: `Layer ${id}` };
  const plan = (id: string, extra: Partial<View> = {}): View => ({ id, name: id, kind: 'plan', levelId: 'level-0', scale: 100, ...extra });
  m.views.vg = plan('vg', { hiddenLayers: ['B'] });
  m.views.v1 = plan('v1', { hiddenLayers: ['A'], scale: 200 });
  m.viewPresets.p = { id: 'p', name: 'Plans 1:200', settings: { hiddenLayers: ['A'], scale: 200 } };
  m.viewFolders.plans = { id: 'plans', name: 'Plans', order: 0, items: ['vg', 'v1'] };
  return m;
};

describe('2. folder preset prompt and Apply cover every manual view', () => {
  it('lists both manual views, one of which changes', () => {
    const m = folderModel();
    expect(docOps.folderManualViews(m, 'plans', 'p').sort()).toEqual(['v1', 'vg']);
    expect(folderPresetPreview(m, 'plans', 'p')).toEqual(['vg']);
  });

  it('the prompt counts what the folder holds and says how many change', () => {
    expect(folderPendingText(2, 1, 'Plans 1:200')).toBe('Make 2 manual views inherit Plans 1:200? 1 would change, 1 already matches');
    expect(folderPendingText(2, 2, 'Plans 1:200')).toBe('Make 2 manual views inherit Plans 1:200?');
    expect(folderPendingText(1, 0, 'Plans 1:200')).toBe('Make 1 manual view inherit Plans 1:200? It already matches');
  });

  it('Apply switches the matching view to inherit too; Keep manual views switches none', () => {
    useStore.setState({ model: folderModel(), history: { past: [], future: [] } });
    s().setFolderPreset('plans', 'p', 'apply');
    expect(s().model.views.vg.settingsMode).toBe('inherit');
    expect(s().model.views.v1.settingsMode).toBe('inherit');
    act(() => s().undo());
    s().setFolderPreset('plans', 'p', 'keepManual');
    expect(s().model.views.vg.settingsMode ?? 'manual').toBe('manual');
    expect(s().model.views.v1.settingsMode ?? 'manual').toBe('manual');
  });
});

describe('3. Unused lens datum', () => {
  it('a view shown in a tile (no folder) reads "in a tile"', () => {
    const m = emptyModel();
    m.views.v1 = { id: 'v1', name: 'Ground', kind: 'plan', levelId: 'level-0', scale: 100 };
    const nodes = unusedLensNodes(m, new Set(['v1']));
    const flat = (ns: typeof nodes): typeof nodes => ns.flatMap((n) => [n, ...flat(n.children ?? [])]);
    const row = flat(nodes).find((n) => n.key === 'view:v1');
    expect(row?.datum).toBe('in a tile');
  });
});

describe('4. Selection counts a drawing selected on a sheet', () => {
  it('shows Drawings 1 instead of Nothing selected', () => {
    const m = emptyModel();
    m.views.v1 = { id: 'v1', name: 'Ground', kind: 'plan', levelId: 'level-0', scale: 100 };
    m.sheets.s1 = {
      id: 's1', name: 'Plans', number: '1', size: 'A1',
      viewports: { p1: { id: 'p1', viewId: 'v1', number: '1', sheetRect: { x: 20, y: 60, w: 100, h: 80 } } },
    };
    m.sheetOrder = ['s1'];
    useStore.setState({ model: m, activeSheetId: 's1' });
    act(() => s().selectDrawing({ sheetId: 's1', viewportId: 'p1' }));
    expect(s().selectedDrawing).toEqual({ sheetId: 's1', viewportId: 'p1' });
    const { container } = render(<SelectionPanel />);
    expect(container.textContent).not.toContain('Nothing selected.');
    expect(container.textContent).toContain('Drawings');
  });
});

describe('5. a sheet template takes no underlays', () => {
  it('its row offers no Place PDF, image or DXF; a 2D drawing row does', () => {
    const labels = (n: NavNode) => menuFor(n, { sheetOpen: false, host: s().model }).map((i) => i.label);
    const tpl: NavNode = { key: 'tpl:t', label: 'A1', icon: 'template', action: 'open', target: { t: 'template', id: 't' } };
    const drw: NavNode = { key: 'drawing:d', label: 'Site', icon: 'drafting', action: 'open', target: { t: 'drawing2d', id: 'd' } };
    expect(labels(tpl)).not.toContain(PLACE_FILE_LABEL);
    expect(labels(drw)).toContain(PLACE_FILE_LABEL);
  });
});

describe('6. sheet Properties keep the page size line when a template sets it', () => {
  it('shows "A1, from the template" read-only', () => {
    let tpl = '';
    act(() => {
      tpl = s().addMasterSpace('A1');
    });
    const host = s().spaces[s().spaceOrder.find((id) => !s().spaces[id].master)!];
    act(() => s().switchSpace(host.id));
    // Store models are frozen in tests (incremental scale stage 4): build a new one.
    const m = s().model;
    useStore.setState({
      model: { ...m, sheets: { ...m.sheets, s1: { id: 's1', name: 'Plans', number: '1', size: 'A3', masterId: tpl, viewports: {} } }, sheetOrder: ['s1'] },
    });
    const { container } = render(<DocRail item={{ kind: 'sheet', id: 's1' }} />);
    expect(container.textContent).toContain('Page size');
    expect(container.textContent).toContain('A1, from the template');
    expect(container.querySelector('select option[value="A3"]')).toBeNull();
  });
});
