// @vitest-environment jsdom
/**
 * Browser-test round 32, group nav:
 * 1. After a Navigator row opens an item into a tile, the next Esc reaches the
 *    tile (a section steps back to its plan); while the user only moves
 *    through the list, Esc still only blurs it (round 25).
 * 2. With a plan tile focused, opening a section, plan view or storey that
 *    another tile shows routes to that tile; any 2D tile no longer counts as
 *    showing it.
 * 3. A right-click on a row moves Properties to that row, as a click does.
 * 4. The Unused lens boxes read 'Views on no sheet', 'Unused presets', 'Empty folders'.
 * 5. A tab holding the open item carries a tooltip on the tab itself.
 * 6. A right-click in the inline rename field opens no row menu.
 * 7. Issues History rows show the day only; the time sits in the tooltip.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { planFitBounds, type Id } from '@core/index';
import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { handleGlobalKey } from '@ui/globalKeys';
import { DocNavigator } from '@ui/navigator/DocNavigator';
import { clickNode, enterNode } from '@ui/navigator/navActions';
import { issuesNodes, type NavInput, type NavNode } from '@ui/navigator/navModel';
import { unusedLensNodes } from '@ui/navigator/treeLenses';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
const INITIAL_PREFS = useDisplayPrefs.getState();
const s = () => useStore.getState();
const demo = readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8');

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
  useDisplayPrefs.setState(INITIAL_PREFS, true);
});

/** The demo with one section line across the plan, the plan tile focused and nothing selected. */
const demoWithSection = () => {
  s().loadJson(demo);
  const plan = planFitBounds(s().model)!;
  const y = (plan.minY + plan.maxY) / 2;
  act(() => {
    s().startSectionLine();
    s().placeSectionPoint([plan.minX, y]);
    s().placeSectionPoint([plan.maxX, y]);
    s().cancelSectionLine();
  });
  const line = Object.values(s().model.sectionLines)[0];
  act(() => s().clearSelection());
  const planTile = Object.keys(s().tiles.tiles).find((id) => s().tiles.tiles[id].item.kind === 'plan')!;
  act(() => s().focusTile(planTile));
  return { line, planTile };
};

const row = (key: string) => document.querySelector(`[data-key="${CSS.escape(key)}"]`) as HTMLElement;
const sectionNode = (id: Id): NavNode => ({ key: `section:${id}`, label: 'S', action: 'open', target: { t: 'section', id } });

describe('1. Esc after a Navigator open reaches the tile', () => {
  const withAppKeys = (fn: () => void) => {
    const onKey = (e: KeyboardEvent) => handleGlobalKey(s(), e);
    window.addEventListener('keydown', onKey);
    try {
      fn();
    } finally {
      window.removeEventListener('keydown', onKey);
    }
  };

  it('a click opens a section into the plan tile and one Esc takes the tile back to its plan', () => {
    const { line, planTile } = demoWithSection();
    useDisplayPrefs.setState({ navStyle: 'tabs', navTab: 'project', navOpen: {} });
    render(<DocNavigator />);
    withAppKeys(() => {
      fireEvent.click(row(`section:${line.id}`));
      const cutTile = s().tiles.focusedTileId;
      expect(s().tiles.tiles[cutTile].item).toMatchObject({ kind: 'cut', refId: line.viewId });
      const tree = screen.getByRole('tree');
      tree.focus();
      fireEvent.keyDown(tree, { key: 'Escape' });
      expect(document.activeElement).not.toBe(tree);
      expect(s().tiles.tiles[cutTile].item.kind).toBe('plan');
      expect(s().tiles.tiles[planTile]).toBeDefined();
    });
  });

  it('Enter opens the section; after an arrow move Esc only blurs the list again', () => {
    const { line } = demoWithSection();
    useDisplayPrefs.setState({ navStyle: 'tabs', navTab: 'project', navOpen: {} });
    render(<DocNavigator />);
    withAppKeys(() => {
      const tree = screen.getByRole('tree');
      // Select the row without opening it: the context menu selects only.
      fireEvent.contextMenu(row(`section:${line.id}`));
      fireEvent.keyDown(document, { key: 'Escape' });
      tree.focus();
      fireEvent.keyDown(tree, { key: 'Enter' });
      const cutTile = s().tiles.focusedTileId;
      expect(s().tiles.tiles[cutTile].item.kind).toBe('cut');
      // Walking the list makes Esc the list's again: it blurs and is spent.
      fireEvent.keyDown(tree, { key: 'ArrowUp' });
      fireEvent.keyDown(tree, { key: 'ArrowDown' });
      const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      tree.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(true);
      expect(document.activeElement).not.toBe(tree);
      expect(s().tiles.tiles[cutTile].item.kind).toBe('cut');
    });
  });

  it('with no open since focus entered the list, Esc stays spent (round 25)', () => {
    const { line } = demoWithSection();
    useDisplayPrefs.setState({ navStyle: 'tabs', navTab: 'project', navOpen: {} });
    render(<DocNavigator />);
    fireEvent.click(row(`section:${line.id}`));
    const cutTile = s().tiles.focusedTileId;
    const tree = screen.getByRole('tree');
    // Focus leaves and comes back: a fresh walk through the list.
    tree.blur();
    tree.focus();
    withAppKeys(() => {
      fireEvent.keyDown(tree, { key: 'Escape' });
      expect(document.activeElement).not.toBe(tree);
      expect(s().tiles.tiles[cutTile].item.kind).toBe('cut');
    });
  });
});

describe('2. Opening an item another tile shows, from a plan tile', () => {
  it('a section shown in another tile takes focus to that tile (click and Enter)', () => {
    const { line, planTile } = demoWithSection();
    const cutTile = s().splitTile(planTile, 'right')!;
    act(() => s().showInTile(cutTile, { kind: 'cut', refId: line.viewId }));
    act(() => s().focusTile(planTile));
    expect(s().tiles.tiles[planTile].item.kind).toBe('plan');
    clickNode(sectionNode(line.id), true);
    expect(s().tiles.focusedTileId).toBe(cutTile);
    act(() => s().focusTile(planTile));
    enterNode(sectionNode(line.id), true);
    expect(s().tiles.focusedTileId).toBe(cutTile);
    // Opening it again from the tile that shows it changes nothing (UI-18).
    const before = s().tiles;
    clickNode(sectionNode(line.id), true);
    expect(s().tiles).toBe(before);
  });

  it('a storey another plan tile shows takes focus to that tile', () => {
    s().loadJson(demo);
    const levels = Object.values(s().model.levels).sort((a, b) => a.elevation - b.elevation);
    const [l1, l2] = [levels[0].id, levels[1].id];
    const a = Object.keys(s().tiles.tiles).find((id) => s().tiles.tiles[id].item.kind === 'plan')!;
    act(() => s().focusTile(a));
    act(() => s().setActiveLevel(l1));
    const b = s().splitTile(a, 'right')!;
    act(() => s().showInTile(b, { kind: 'plan', refId: null, levelId: l2 }));
    act(() => s().focusTile(a));
    const node: NavNode = { key: `storey:${l2}`, label: 'L2', action: 'open', target: { t: 'storey', id: l2 } };
    clickNode(node, true);
    expect(s().tiles.focusedTileId).toBe(b);
  });
});

describe('3. A right-click moves Properties to the row', () => {
  it('right-clicking a folder after a view selects the folder in Properties', () => {
    s().loadJson(demo);
    const folderId = s().addViewFolder('Working plans');
    const viewId = s().addView('plan', 'Plan A');
    useDisplayPrefs.setState({ navStyle: 'tabs', navTab: 'views', navOpen: {} });
    render(<DocNavigator />);
    fireEvent.click(row(`view:${viewId}`));
    expect(s().railItem).toMatchObject({ kind: 'view', id: viewId });
    fireEvent.contextMenu(row(`folder:${folderId}`));
    expect(row(`folder:${folderId}`)).toHaveAttribute('aria-selected', 'true');
    expect(s().railItem).not.toMatchObject({ kind: 'view', id: viewId });
  });
});

describe('4. Unused lens labels', () => {
  it('reads Views on no sheet, Unused presets, Empty folders', () => {
    s().loadJson(demo);
    s().addViewFolder('Nothing here');
    expect(unusedLensNodes(s().model).map((n) => n.label)).toEqual(['Views on no sheet', 'Unused presets', 'Empty folders']);
  });
});

describe('5. The tab dot has a tooltip on the tab', () => {
  it('titles the tab that holds the open item, and only that one', () => {
    s().loadJson(demo);
    const viewId = s().addView('plan', 'Plan A');
    s().openView(viewId);
    useDisplayPrefs.setState({ navStyle: 'tabs', navTab: 'issues', navOpen: {} });
    render(<DocNavigator />);
    const holding = screen.getAllByRole('tab').filter((t) => t.querySelector('.dn-dot'));
    expect(holding.length).toBeGreaterThan(0);
    for (const t of screen.getAllByRole('tab')) {
      if (t.querySelector('.dn-dot')) expect(t).toHaveAttribute('title', 'Holds the open item');
      else expect(t).not.toHaveAttribute('title');
    }
  });
});

describe('6. Right-click in the rename field', () => {
  it('opens no row menu over the open rename', () => {
    s().loadJson(demo);
    const viewId = s().addView('plan', 'Plan A');
    useDisplayPrefs.setState({ navStyle: 'tabs', navTab: 'views', navOpen: {} });
    render(<DocNavigator />);
    fireEvent.click(row(`view:${viewId}`));
    fireEvent.keyDown(screen.getByRole('tree'), { key: 'F2' });
    const input = screen.getByLabelText('Name');
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    input.dispatchEvent(ev);
    // The browser's own text menu is left alone, and no row menu opens.
    expect(ev.defaultPrevented).toBe(false);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByLabelText('Name')).toBeInTheDocument();
  });
});

describe('7. Issues History datum', () => {
  it('shows the day only and keeps the time in the tooltip', () => {
    s().loadJson(demo);
    const publishedAt = new Date(2026, 9, 31, 23, 33).toISOString();
    const input = {
      host: s().model,
      issues: [{ id: 'i1', setName: 'DA lodgement', purpose: 'For approval', seq: 3, rev: 'A', date: '2026-10-31', publishedAt }],
    } as unknown as NavInput;
    const history = issuesNodes(input).find((n) => n.key === 'i:history')!;
    const r = history.children![0];
    expect(r.datum).toBe('2026-10-31');
    expect(r.title).toContain('23:33');
    expect(r.title).toContain('DA lodgement');
    // No issue date: the local day it was published.
    const noDate = { ...input, issues: [{ id: 'i2', setName: 'X', purpose: 'For approval', seq: 1, rev: 'B', publishedAt }] } as unknown as NavInput;
    expect(issuesNodes(noDate).find((n) => n.key === 'i:history')!.children![0].datum).toBe('2026-10-31');
  });
});
