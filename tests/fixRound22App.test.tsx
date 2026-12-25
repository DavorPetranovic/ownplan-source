// @vitest-environment jsdom
/**
 * Browser-test round 22, group app:
 * 1. Place on open sheet is not offered, and is refused, for a view the open
 *    sheet already shows (one rule with the sheet's Place view picker).
 * 2. Esc that closes About / Shortcuts / What's New is used up there: it never
 *    also closes a focused sheet.
 * 3. A preset or folder row with action 'select' empties the Properties rail.
 * 4. Unlinked view settings (K-20) on a tile showing a saved view name that view.
 * 5. Creating a folder and typing its name is one undo step.
 * 6. Ctrl / Cmd / Alt + ArrowUp / ArrowDown pass through the Navigator list.
 * 7. The folder View preset tooltip counts the views that really inherit it.
 * 8. Inside a project item, the View settings card's trace picker lists the model as 'The model'.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { emptyModel, hostSpaceIdOf, type SceneModel } from '@core/index';
import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { ALREADY_ON_SHEET_NOTICE } from '@state/slices/sheets';
import { placeOnOpenSheet, railFollowsRow } from '@ui/navigator/navActions';
import { menuFor, type NavNode } from '@ui/navigator/navModel';
import { DocNavigator } from '@ui/navigator/DocNavigator';
import { folderPresetTitle } from '@ui/navigator/ViewOptionsBlock';
import { ABOUT_EVENT, AboutSheet } from '@ui/AboutSheet';
import { SHORTCUTS_EVENT, ShortcutsSheet } from '@ui/ShortcutsSheet';
import { TileChrome, linkBadgeTitle } from '@ui/tiles/TileChrome';
import { ViewSettingsCard } from '@ui/tiles/ViewSettingsCard';
import { TRACE_MODEL_LABEL } from '@ui/traceTargets';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
const INITIAL_PREFS = useDisplayPrefs.getState();
const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
  useDisplayPrefs.setState(INITIAL_PREFS, true);
});

/** Plan views v1, v2 on level-0, a section view, sheet s1 showing v1. */
const host = (): SceneModel => {
  const m = emptyModel();
  m.views.v1 = { id: 'v1', name: 'Ground', kind: 'plan', levelId: 'level-0', scale: 100 };
  m.views.v2 = { id: 'v2', name: 'Upper', kind: 'plan', levelId: 'level-0', scale: 100 };
  m.sheets.s1 = {
    id: 's1', name: 'Plans', number: 'A1', size: 'A1',
    viewports: { p1: { id: 'p1', viewId: 'v1', number: '1', sheetRect: { x: 20, y: 60, w: 100, h: 80 } } },
  };
  m.sheetOrder = ['s1'];
  return m;
};
const load = (m: SceneModel = host()) => useStore.setState({ model: m, history: { past: [], future: [] } });
const viewRow = (id: string): NavNode => ({ key: `view:${id}`, label: id, action: 'open', target: { t: 'view', id } });

describe('1. Place on open sheet: never a second drawing of the same view', () => {
  it('the row menu disables it for a view the open sheet shows, keeps it for the others', () => {
    load();
    // Round 34: listed disabled with the reason, as the Place view picker shows it.
    const place = (id: string) =>
      menuFor(viewRow(id), { sheetOpen: true, host: s().model, openSheetId: 's1' }).find((i) => i.id === 'place');
    expect(place('v1')).toMatchObject({ disabled: true, reason: 'On this sheet' });
    expect(place('v2')).toBeDefined();
    expect(place('v2')?.disabled).toBeFalsy();
  });
  it('placeOnOpenSheet and addDrawing refuse the duplicate with a notice; nothing is added', () => {
    load();
    useStore.setState({ activeSheetId: 's1' });
    expect(placeOnOpenSheet({ t: 'view', id: 'v1' })).toBe(false);
    expect(s().notice).toBe(ALREADY_ON_SHEET_NOTICE);
    expect(s().addDrawing('s1', 'v1')).toBeNull();
    expect(Object.keys(s().model.sheets.s1.viewports)).toEqual(['p1']);
    // Another view still places.
    expect(placeOnOpenSheet({ t: 'view', id: 'v2' })).toBe(true);
    expect(Object.keys(s().model.sheets.s1.viewports)).toHaveLength(2);
  });
});

describe('2. Esc on a dialog is used up there', () => {
  it('links the licence, notices and matching source from the About dialog', () => {
    vi.stubEnv('VITE_OWNPLAN_SOURCE_URL', 'https://example.org/source.zip');
    try {
      const { container } = render(<AboutSheet />);
      act(() => { window.dispatchEvent(new Event(ABOUT_EVENT)); });
      const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
      expect(screen.getByText(pkg.version)).toBeInTheDocument();
      expect(Array.from(container.querySelectorAll('a'), (a) => a.getAttribute('href'))).toEqual([
        '/ownplan-licence.txt', '/third-party-notices.txt', 'https://example.org/source.zip',
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([
    ['About', () => render(<AboutSheet />), ABOUT_EVENT],
    ['Shortcuts', () => render(<ShortcutsSheet />), SHORTCUTS_EVENT],
  ])('%s: Esc closes the dialog and no later listener sees it', (_name, mount, event) => {
    const { container } = mount();
    act(() => {
      window.dispatchEvent(new Event(event));
    });
    expect(container.querySelector('.shortcuts-sheet')).not.toBeNull();
    // A bubble-phase window listener, like the sheet's Esc that closes it.
    let reached = 0;
    const later = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) reached++;
    };
    window.addEventListener('keydown', later);
    try {
      fireEvent.keyDown(document.body, { key: 'Escape' });
    } finally {
      window.removeEventListener('keydown', later);
    }
    expect(container.querySelector('.shortcuts-sheet')).toBeNull();
    expect(reached).toBe(0);
  });
});

describe('3. preset and folder rows with action select empty the rail', () => {
  it.each([
    ['view preset', { t: 'viewPreset' as const, id: 'p' }],
    ['layer preset', { t: 'layerPreset' as const, id: 'p' }],
  ])('%s', (_n, target) => {
    load();
    useStore.setState({ railItem: { kind: 'view', id: 'v1' } });
    railFollowsRow({ action: 'select', target });
    expect(s().railItem).toBeNull();
  });
  it('a folder (Unused lens) takes the rail with its own editor (round 28)', () => {
    load();
    useStore.setState({ railItem: { kind: 'view', id: 'v1' } });
    railFollowsRow({ action: 'select', target: { t: 'folder', id: 'f' } });
    expect(s().railItem).toEqual({ kind: 'folder', id: 'f' });
  });
  it('a model row still leaves the rail to its canvas selection', () => {
    load();
    useStore.setState({ railItem: { kind: 'view', id: 'v1' } });
    railFollowsRow({ action: 'select', target: { t: 'group', id: 'g' } });
    expect(s().railItem).toEqual({ kind: 'view', id: 'v1' });
  });
});

describe('4. unlinked settings on a tile showing a saved view name that view', () => {
  it('the badge and the card say which view the tile shows, not "no view open"', async () => {
    loadDemo();
    s().setViewportLayout('split-h');
    const tile3d = Object.values(s().tiles.tiles).find((t) => t.item.kind === '3d')!;
    const vid = s().addView('3d', 'View 3D');
    s().showInTile(tile3d.id, { kind: '3d', refId: vid });
    // Unlinked (K-20): the shared settings belong to no view.
    useStore.setState({ settingsViewId: null });
    expect(s().tiles.tiles[tile3d.id].item.refId).toBe(vid);
    render(
      <>
        <div data-tile={tile3d.id} data-testid="t3d">
          <TileChrome tile={s().tiles.tiles[tile3d.id]} full={false} last={false} menuOpen={false} onMenu={() => {}} />
        </div>
        <ViewSettingsCard />
      </>,
    );
    const badge = within(screen.getByTestId('t3d')).getByRole('button', { name: /^View settings/ });
    const text = 'View 3D: settings not linked, open it from the Navigator to link';
    expect(badge).toHaveAttribute('title', text);
    expect(badge.getAttribute('aria-label')).not.toMatch(/no view open/);
    await userEvent.click(badge);
    expect(screen.queryByText('No view open')).toBeNull();
    expect(screen.getAllByText(text).length).toBeGreaterThan(0);
  });
  it('a tile with no saved view keeps the shared wording', () => {
    expect(linkBadgeTitle(null, false, 2)).toBe('View settings (shared): no view open');
    expect(linkBadgeTitle(null, false, 2, 'Plan A')).toBe('Plan A: settings not linked, open it from the Navigator to link');
  });
});

describe('Navigator list', () => {
  beforeEach(() => {
    useDisplayPrefs.setState({ navTab: 'views', navOpen: {}, inheritanceMarks: 'both' });
  });

  it('5. New > Folder and its typed name are one undo step', async () => {
    render(<DocNavigator />);
    const before = s().history.past.length;
    await userEvent.click(screen.getByRole('button', { name: /New/ }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Folder' }));
    const input = screen.getByRole('textbox', { name: 'Name' });
    await userEvent.clear(input);
    await userEvent.type(input, 'Working plans{Enter}');
    const names = () => Object.values(s().model.viewFolders).map((f) => f.name);
    expect(names()).toEqual(['Working plans']);
    expect(s().history.past.length).toBe(before + 1);
    act(() => s().undo());
    expect(names()).toEqual([]);
    act(() => s().redo());
    expect(names()).toEqual(['Working plans']);
  });

  it('5b. a later rename of the same row stays its own step', async () => {
    const f = s().addViewFolder('Plans')!;
    render(<DocNavigator />);
    const before = s().history.past.length;
    act(() => s().renameFolder(f, 'Plans 2'));
    expect(s().history.past.length).toBe(before + 1);
  });

  it('6. modified arrows pass through to the app shortcuts; plain arrows move the selection', () => {
    s().addView('plan', 'Plan A', { levelId: s().activeLevelId });
    render(<DocNavigator />);
    const list = screen.getByRole('tree');
    let seen: string[] = [];
    const app = (e: KeyboardEvent) => {
      if (e.key.startsWith('Arrow')) seen.push(`${e.ctrlKey ? 'Ctrl+' : ''}${e.metaKey ? 'Meta+' : ''}${e.altKey ? 'Alt+' : ''}${e.key}`);
    };
    window.addEventListener('keydown', app);
    try {
      expect(fireEvent.keyDown(list, { key: 'ArrowUp', ctrlKey: true })).toBe(true);
      expect(fireEvent.keyDown(list, { key: 'ArrowDown', metaKey: true })).toBe(true);
      expect(seen).toEqual(['Ctrl+ArrowUp', 'Meta+ArrowDown']);
      seen = [];
      // Alt + an arrow is no app shortcut; passed on, Alt + Left is the browser's Back.
      expect(fireEvent.keyDown(list, { key: 'ArrowLeft', altKey: true })).toBe(false);
      expect(seen).toEqual([]);
      seen = [];
      expect(fireEvent.keyDown(list, { key: 'ArrowDown' })).toBe(false);
      expect(seen).toEqual([]);
    } finally {
      window.removeEventListener('keydown', app);
    }
  });
});

describe('7. the folder preset tooltip counts the inheriting views', () => {
  const withFolder = (modes: ('inherit' | 'manual')[]) => {
    const m = host();
    m.viewPresets.p = { id: 'p', name: 'Plans 1:100', settings: { scale: 100 } } as SceneModel['viewPresets'][string];
    const ids = modes.map((mode, i) => {
      const id = `w${i}`;
      m.views[id] = { id, name: id, kind: 'plan', levelId: 'level-0', scale: 100, settingsMode: mode };
      return id;
    });
    m.viewFolders.f = { id: 'f', name: 'Working plans', items: ids, viewPresetId: 'p' } as SceneModel['viewFolders'][string];
    return m;
  };
  it('every view Manual: no view inherits', () => {
    expect(folderPresetTitle(withFolder(['manual', 'manual']), 'f')).toBe('No view inherits Plans 1:100');
  });
  it('some inherit: k of n', () => {
    expect(folderPresetTitle(withFolder(['inherit', 'inherit', 'manual']), 'f')).toBe('2 of 3 views inherit Plans 1:100');
  });
  it('no preset: unchanged wording', () => {
    const m = withFolder(['inherit']);
    delete m.viewFolders.f.viewPresetId;
    expect(folderPresetTitle(m, 'f')).toBe('No view preset on this folder');
  });
});

describe('8. The trace picker inside an item lists the model as the model', () => {
  it('"The model" comes first after None, apart from the drawings', async () => {
    loadDemo();
    const hostId = hostSpaceIdOf(s());
    const item = s().addItem('drawing-2d');
    s().openItem({ kind: 'drawing-2d', id: item });
    expect(s().activeSpaceId).not.toBe(hostId);
    const tile = Object.values(s().tiles.tiles)[0]!;
    render(
      <>
        <div data-tile={tile.id}>
          <TileChrome tile={tile} full={false} last={false} menuOpen={false} onMenu={() => {}} />
        </div>
        <ViewSettingsCard />
      </>,
    );
    await userEvent.click(screen.getByRole('button', { name: /^View settings/ }));
    const card = screen.getByRole('dialog', { name: 'View settings' });
    await userEvent.click(within(card).getByRole('button', { name: /^Trace: / }));
    const labels = screen.getAllByRole('menuitem').map((b) => b.textContent ?? '');
    expect(labels[0]).toMatch(/^None/);
    expect(labels[1]).toContain(TRACE_MODEL_LABEL);
    // The model's own Space name is never shown as one more drawing.
    const modelName = s().spaces[hostId]!.name;
    expect(labels.some((t) => t.includes(modelName))).toBe(false);
    expect(labels.filter((t) => t.includes(TRACE_MODEL_LABEL))).toHaveLength(1);
    await userEvent.click(screen.getByRole('menuitem', { name: new RegExp(TRACE_MODEL_LABEL) }));
    expect(s().workingTrace?.spaceId).toBe(hostId);
  });
});
