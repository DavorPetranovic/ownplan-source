// @vitest-environment jsdom
/**
 * Browser-test round 25, group ui:
 * 1. Esc in the Navigator tree with nothing to cancel there blurs the tree and
 *    is spent: a window-level handler (a sheet tile closing) never acts on it.
 * 2. A Window > Panes item is checked only when the tiles are exactly that
 *    one- or two-tile layout.
 * 3. A popover closes on pointerdown too (Chrome sends no mousedown for a press
 *    on a disabled button).
 * 4. The shared wording reads 'both tiles' or 'all N view tiles'.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { tileCount } from '@state/tileLayout';
import { getCommand } from '@ui/commands';
import { DocNavigator } from '@ui/navigator/DocNavigator';
import { Popover } from '@ui/navigator/Popover';
import { linkBadgeTitle, viewTilesPhrase } from '@ui/tiles/TileChrome';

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

describe('1. Esc in the Navigator tree never reaches the sheet tile', () => {
  it('blurs the tree and spends the keypress when there is nothing to cancel', () => {
    useDisplayPrefs.setState({ navTab: 'sheets', navOpen: {} });
    render(<DocNavigator />);
    // Stands in for SheetView's window handler: an unspent Esc closes the sheet.
    const closeSheet = vi.fn();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) closeSheet();
    };
    window.addEventListener('keydown', onKey);
    try {
      const tree = screen.getByRole('tree');
      tree.focus();
      expect(document.activeElement).toBe(tree);
      const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      tree.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(true);
      expect(closeSheet).not.toHaveBeenCalled();
      expect(document.activeElement).not.toBe(tree);
    } finally {
      window.removeEventListener('keydown', onKey);
    }
  });

  it('with a filter typed, Esc clears the filter and still does not reach the sheet', () => {
    useDisplayPrefs.setState({ navTab: 'sheets', navOpen: {} });
    render(<DocNavigator />);
    const closeSheet = vi.fn();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) closeSheet();
    };
    window.addEventListener('keydown', onKey);
    try {
      fireEvent.change(screen.getByLabelText('Filter'), { target: { value: 'zz' } });
      const tree = screen.getByRole('tree');
      tree.focus();
      fireEvent.keyDown(tree, { key: 'Escape' });
      expect(screen.getByLabelText('Filter')).toHaveValue('');
      expect(document.activeElement).toBe(tree);
      expect(closeSheet).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', onKey);
    }
  });
});

describe('2. Panes check marks follow the exact tile layout', () => {
  const panes = ['window.viewport2d', 'window.viewport3d', 'window.viewportSplitH', 'window.viewportSplitV'];
  const checked = () => panes.filter((id) => getCommand(id)!.active!(s()));

  it('checks Plan for the one-tile 2D default, Plan above 3D for two tiles and nothing for four tiles', () => {
    s().loadJson(demo);
    expect(tileCount(s().tiles)).toBe(1);
    expect(s().viewportLayout).toBe('2d');
    expect(checked()).toEqual(['window.viewport2d']);
    s().setViewportLayout('split-h');
    expect(tileCount(s().tiles)).toBe(2);
    expect(s().viewportLayout).toBe('split-h');
    expect(checked()).toEqual(['window.viewportSplitH']);
    expect(s().splitTile(s().tiles.focusedTileId, 'right')).not.toBeNull();
    expect(s().splitTile(s().tiles.focusedTileId, 'down')).not.toBeNull();
    expect(tileCount(s().tiles)).toBe(4);
    // The classic name still reads split-h (kept for F2/F3 and the session file) ...
    expect(s().viewportLayout).toBe('split-h');
    // ... but no Panes item claims the four tiles.
    expect(checked()).toEqual([]);
  });

  it('checks Plan only for one plan tile and not for two plan tiles', () => {
    s().loadJson(demo);
    s().setViewportLayout('2d');
    expect(checked()).toEqual(['window.viewport2d']);
    s().splitTile(s().tiles.focusedTileId, 'right');
    expect(tileCount(s().tiles)).toBe(2);
    expect(checked()).toEqual([]);
  });
});

describe('3. a popover closes on pointerdown', () => {
  it('a press on a disabled button outside closes it, though no mousedown follows', () => {
    const onClose = vi.fn();
    render(
      <>
        <button type="button" disabled>
          Split
        </button>
        <Popover anchor={{ x: 10, y: 10 }} onClose={onClose}>
          <span>menu</span>
        </Popover>
      </>,
    );
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Split' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes once when both pointerdown and mousedown arrive, and never for a press inside', () => {
    const onClose = vi.fn();
    render(
      <Popover anchor={{ x: 10, y: 10 }} onClose={onClose}>
        <span>inside</span>
      </Popover>,
    );
    fireEvent.pointerDown(screen.getByText('inside'));
    fireEvent.mouseDown(screen.getByText('inside'));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.pointerDown(document.body);
    fireEvent.mouseDown(document.body);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('4. shared wording names the view tiles', () => {
  it('reads both tiles for 2 and all N view tiles above', () => {
    expect(viewTilesPhrase(2)).toBe('both tiles');
    expect(viewTilesPhrase(3)).toBe('all 3 view tiles');
    expect(linkBadgeTitle('AHD', true, 3)).toBe('Drawn with the settings of AHD, shared by all 3 view tiles');
    expect(linkBadgeTitle('AHD', false, 3)).toBe('View settings (shared by all 3 view tiles): AHD');
    expect(linkBadgeTitle('AHD', false, 3)).not.toMatch(/plan and 3D/);
  });
});
