// @vitest-environment jsdom
/**
 * Browser-test round 24, group tiles:
 * 1. A file without saved tiles opens on the fixed default (one plan tile),
 *    whatever layout the previous file or an editor left behind.
 * 2. The viewpoint menu a split opens is open in the same synchronous commit,
 *    so an Escape right after the split closes it.
 * 3. The link badge's accessible name follows the tooltip's rule (own view, or
 *    'shared, <view>').
 * 4. The shared wording names the tiles: 'both tiles', or 'all N view tiles'.
 * 5. The Window menu's classic layouts read as layout presets.
 * 6. In a narrow tile the draw HUD is one compact row.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { flushSync } from 'react-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

vi.mock('@render/Viewport2D', () => ({ Viewport2D: () => null }));
vi.mock('@render/Viewport3D', () => ({ Viewport3D: () => null }));

import { FILE_DEFAULT_LAYOUT, useStore } from '@state/store';
import { canvasOf, classifyLayout } from '@state/tileLayout';
import { getCommand } from '@ui/commands';
import { linkBadgeLabel, linkBadgeTitle, viewTilesPhrase } from '@ui/tiles/TileChrome';
import { ViewTiles } from '@ui/tiles/ViewTiles';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const demo = readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8');
const loadDemo = () => s().loadJson(demo);

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const kinds = () => Object.values(s().tiles.tiles).map((t) => canvasOf(t.item.kind)).sort();

describe('1. a file without saved tiles opens on the fixed default', () => {
  it('opens on one plan tile after a plan-above-3D layout', () => {
    loadDemo();
    s().setViewportLayout('split-h');
    expect(kinds()).toEqual(['2d', '3d']);
    loadDemo();
    expect(FILE_DEFAULT_LAYOUT).toBe('2d');
    expect(kinds()).toEqual(['2d']);
    expect(classifyLayout(s().tiles)).toBe('2d');
  });

  it('opens the same way after a 3D-only or side-by-side layout', () => {
    loadDemo();
    s().setViewportLayout('3d');
    loadDemo();
    expect(classifyLayout(s().tiles)).toBe('2d');
    s().setViewportLayout('split-v');
    loadDemo();
    expect(classifyLayout(s().tiles)).toBe('2d');
  });
});

describe('2. the split menu is open in the split commit', () => {
  const menu = () => document.querySelector('[role="menu"]');

  it('a split opens the new tile menu synchronously, and Escape right after closes it', () => {
    loadDemo();
    render(<ViewTiles />);
    const focused = s().tiles.focusedTileId;
    expect(menu()).toBeNull();
    // One synchronous flush, as a click handler gets: no later passive pass.
    const prev = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
    let id: string | null = null;
    try {
      flushSync(() => {
        id = s().splitTile(focused, 'right');
      });
      expect(id).toBeTruthy();
      expect(menu()).not.toBeNull();
      fireEvent.keyDown(window, { key: 'Escape' });
      flushSync(() => {});
      expect(menu()).toBeNull();
    } finally {
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = prev;
    }
  });

  it('a restored layout opens no menu', () => {
    loadDemo();
    render(<ViewTiles />);
    act(() => {
      s().setViewportLayout('split-v');
    });
    expect(menu()).toBeNull();
  });
});

describe('3. the badge accessible name follows the tooltip rule', () => {
  it('own view names it; another tile says shared', () => {
    expect(linkBadgeLabel('AHD', true)).toBe('View settings: AHD');
    expect(linkBadgeLabel('AHD', false)).toBe('View settings: shared, AHD');
    expect(linkBadgeLabel('AHD', false, null, true)).toBe('View settings: shared, AHD, changed');
    expect(linkBadgeLabel(null, false, 'Plan A')).toBe('View settings: Plan A, not linked');
    expect(linkBadgeLabel(null, false)).toBe('View settings: no view open');
  });

  it('the 3D tile badge says shared in the demo', () => {
    loadDemo();
    s().setViewportLayout('split-h'); // the demo opens on one plan tile: add the 3D tile
    const level = Object.keys(s().model.levels)[0];
    const viewId = s().addView('plan', 'Plan A', { levelId: level });
    s().setActiveView(viewId);
    const v = s().model.views[viewId];
    const plan = Object.values(s().tiles.tiles).find((t) => t.item.kind === 'plan')!;
    expect(plan.item.refId).toBe(viewId);
    render(<ViewTiles />);
    const t3 = Object.values(s().tiles.tiles).find((t) => t.item.kind === '3d')!;
    const badge3 = document.querySelector(`[data-tile="${t3.id}"] .vt-lnk`)!;
    const badge2 = document.querySelector(`[data-tile="${plan.id}"] .vt-lnk`)!;
    expect(badge3.getAttribute('aria-label')).toBe(`View settings: shared, ${v.name}`);
    expect(badge2.getAttribute('aria-label')).toBe(`View settings: ${v.name}`);
  });
});

describe('4. shared wording', () => {
  it('names both tiles, or all the view tiles', () => {
    expect(viewTilesPhrase(2)).toBe('both tiles');
    expect(viewTilesPhrase(4)).toBe('all 4 view tiles');
    expect(linkBadgeTitle('A', false, 2)).toBe('View settings (shared by both tiles): A');
    expect(linkBadgeTitle('A', true, 4)).toBe('Drawn with the settings of A, shared by all 4 view tiles');
    expect(linkBadgeTitle('A', false, 3)).toBe('View settings (shared by all 3 view tiles): A');
  });
});

describe('5. Window menu layout presets', () => {
  it('relabels the classic layouts', () => {
    const ids = ['window.viewport2d', 'window.viewport3d', 'window.viewportSplitH', 'window.viewportSplitV'];
    expect(ids.map((id) => getCommand(id)!.label)).toEqual(['Plan only', '3D only', 'Plan above 3D', 'Plan beside 3D']);
    for (const id of ids) expect(getCommand(id)!.group).toBe('Panes');
  });
});

describe('6. narrow tile draw HUD', () => {
  it('is one row once drawing, with the method switch folded away', () => {
    const css = readFileSync(join(ROOT, 'src', 'ui', 'tiles', 'tiles.css'), 'utf8');
    const i = css.indexOf('@container vt (max-width: 360px)');
    expect(i).toBeGreaterThan(-1);
    const block = css.slice(i, css.indexOf('\n}\n', i));
    expect(block).toMatch(/\.vt-tile \.draw-hud \{[^}]*flex-direction: row;/);
    expect(block).toMatch(/\.draw-hud-actions button \{[^}]*padding: 2px 5px;/);
    // Folded while the X/Y fields show (after the first point), never by hover:
    // a hover-opened switch rewraps the strip out from under the pointer (flicker).
    expect(block).toMatch(/\.draw-hud:has\(> \.move-fields\) > \.draw-hud-methods \{ display: none; \}/);
    expect(css).not.toMatch(/draw-hud-methods:not\(:hover\)/);
    // The row readout folds only in HUDs with a method switch or fields: the
    // rotate HUD keeps its live angle.
    expect(block).toMatch(/\.draw-hud:has\(> \.draw-hud-methods, > \.move-fields\) \.draw-hud-row > \.muted\.small/);
    expect(css).not.toMatch(/\n\s*\.vt-tile \.draw-hud-row > \.muted\.small/);
  });
});
