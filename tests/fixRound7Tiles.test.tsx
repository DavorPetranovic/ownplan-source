// @vitest-environment jsdom
/**
 * Browser-test round 7, tiles:
 * 1. opening a storey from the Navigator while a 3D tile has focus and the
 *    live 2D tile shows a section goes to a plan tile; the section tile keeps
 *    its section;
 * 2. Escape on a focused section tile returns it to the plan it showed before
 *    the section, else leaves the section; with no tile showing the section
 *    the old step back to the plan stays;
 * 3. a split whose halves would be under MIN_TILE_PX is off ('Too narrow to
 *    split'), and narrow tiles hide their split buttons without moving close;
 * 4. a 2D drawing tile showing a view stored in the drawing comes back on
 *    that view after save and reload.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useStore, type AppState } from '@state/store';
import { hostModelOf } from '@core/index';
import { MIN_TILE_PX, canSplitPx, cutBackItem, primaryTile, singleLayout, type Tile } from '@state/tileLayout';
import { handleGlobalKey } from '@ui/globalKeys';
import { openTarget } from '@ui/navigator/navActions';
import { TileChrome, splitTitle } from '@ui/tiles/TileChrome';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));
const esc = (state: AppState = s()) => {
  const e = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
  handleGlobalKey(state, e);
  return e;
};

/** The demo with a section line; returns its driving view id. */
const withSection = (): string => {
  loadDemo();
  s().startSectionLine();
  s().placeSectionPoint([0, 2000]);
  s().placeSectionPoint([8000, 2000]);
  // The tool stays armed; Escape would end that first.
  s().cancelSectionLine();
  return Object.values(s().model.sectionLines).pop()!.viewId!;
};

const planTileId = () => Object.values(s().tiles.tiles).find((t) => t.item.kind === 'plan')!.id;

describe('1. a storey opened from the Navigator never replaces a section tile', () => {
  it('goes to the plan tile while a 3D tile has focus and the live 2D tile shows a section', () => {
    const viewId = withSection();
    const levels = Object.keys(s().model.levels);
    expect(levels.length).toBeGreaterThan(1);
    const plan = planTileId();
    const cut = s().splitTile(plan, 'right')!;
    s().showInTile(cut, { kind: 'cut', refId: viewId });
    const t3 = s().splitTile(cut, 'down')!;
    s().showInTile(t3, { kind: '3d', refId: null });
    expect(s().tiles.focusedTileId).toBe(t3);
    expect(primaryTile(s().tiles, '2d')).toBe(cut);
    const target = levels.find((id) => id !== s().activeLevelId)!;

    openTarget({ t: 'storey', id: target } as Parameters<typeof openTarget>[0]);

    expect(s().tiles.tiles[cut].item).toEqual({ kind: 'cut', refId: viewId });
    expect(s().tiles.tiles[plan].item).toMatchObject({ kind: 'plan', refId: null, levelId: target });
    expect(s().tiles.focusedTileId).toBe(plan);
    expect(s().activeLevelId).toBe(target);
    expect(s().activeViewId).toBeNull();
  });
});

describe('2. Escape on a focused section tile', () => {
  it('returns the tile to the plan it showed before the section, not the shared storey', () => {
    const viewId = withSection();
    const [a, b] = Object.keys(s().model.levels);
    const p1 = planTileId();
    s().showInTile(p1, { kind: 'plan', refId: null, levelId: a });
    const p2 = s().splitTile(p1, 'right')!;
    s().showInTile(p2, { kind: 'plan', refId: null, levelId: b });
    s().showInTile(p2, { kind: 'cut', refId: viewId });
    expect(cutBackItem(s().tiles, p2)).toMatchObject({ kind: 'plan', refId: null, levelId: b });
    // Focus the storey A tile, then the cut again: the shared storey follows
    // the cut tile to the plan behind it (round 23), so it is B again.
    s().focusTile(p1);
    s().focusTile(p2);
    expect(s().activeViewId).toBe(viewId);
    expect(s().activeLevelId).toBe(b);
    const e = esc();
    expect(e.defaultPrevented).toBe(true);
    expect(s().tiles.tiles[p2].item).toMatchObject({ kind: 'plan', refId: null, levelId: b });
    expect(s().tiles.tiles[p1].item).toMatchObject({ kind: 'plan', refId: null, levelId: a });
    expect(s().activeViewId).toBeNull();
    expect(s().activeLevelId).toBe(b);
  });

  it('leaves the section as it is when the tile showed no plan before it', () => {
    const viewId = withSection();
    const plan = planTileId();
    const t3 = s().splitTile(plan, 'right')!;
    s().showInTile(t3, { kind: '3d', refId: null });
    // A 3D tile turned into a cut has no plan to go back to.
    s().showInTile(t3, { kind: 'cut', refId: viewId });
    expect(s().tiles.focusedTileId).toBe(t3);
    expect(s().activeViewId).toBe(viewId);
    esc();
    expect(s().tiles.tiles[t3].item).toEqual({ kind: 'cut', refId: viewId });
    expect(s().activeViewId).toBe(viewId);
  });

  it('without a tile showing the section keeps the old step back to the plan', () => {
    const viewId = withSection();
    let cleared: Array<string | null> = [];
    const state = {
      ...s(),
      activeViewId: viewId,
      tiles: singleLayout('only', { kind: 'plan', refId: null }),
      setActiveView: (id: string | null) => {
        cleared = [...cleared, id];
      },
    } as unknown as AppState;
    const e = esc(state);
    expect(e.defaultPrevented).toBe(true);
    expect(cleared).toEqual([null]);
  });
});

describe('3. no split below the tile minimum', () => {
  it('canSplitPx: halves must keep MIN_TILE_PX', () => {
    expect(canSplitPx(0)).toBe(true);
    expect(canSplitPx(MIN_TILE_PX * 2)).toBe(true);
    expect(canSplitPx(MIN_TILE_PX * 2 - 1)).toBe(false);
    expect(canSplitPx(114)).toBe(false);
    expect(splitTitle('right', false, true)).toBe('Too narrow to split');
    expect(splitTitle('right', true, true)).toBe('Split right (six tiles at most: close one first)');
  });

  it('TileChrome turns the too-narrow split off and keeps close on', () => {
    loadDemo();
    const tile: Tile = s().tiles.tiles[planTileId()];
    s().splitTile(tile.id, 'right');
    render(
      <TileChrome
        tile={tile}
        full={false}
        last={false}
        menuOpen={false}
        onMenu={() => {}}
        narrow={{ right: true, down: false }}
      />,
    );
    const right = screen.getByLabelText('Split right');
    expect(right).toBeDisabled();
    expect(right).toHaveAttribute('title', 'Too narrow to split');
    expect(screen.getByLabelText('Split down')).toBeEnabled();
    expect(screen.getByLabelText('Close tile')).toBeEnabled();
  });

  // Round 14: hidden with display: none (as hidden absolute boxes they stacked
  // on Close); the row is right-aligned, so Close still never moves.
  it('narrow tiles hide the split buttons, so close never moves', () => {
    const css = readFileSync(join(ROOT, 'src', 'ui', 'tiles', 'tiles.css'), 'utf8').replace(/\r\n/g, '\n');
    const rule = css.slice(css.indexOf('@container vt (max-width: 300px)'));
    const body = rule.slice(0, rule.indexOf('}\n}') + 3);
    expect(body).toMatch(/\.vt-split,[\s\S]*\.vt-sep \{ display: none; \}/);
    expect(body).not.toMatch(/visibility: hidden/);
    expect(css).toMatch(/\.vt-tov \{ justify-content: flex-end; \}/);
  });
});

describe('4. a 2D drawing view survives save and reload', () => {
  it('reopens the drawing on the view its tiles showed', () => {
    loadDemo();
    const ref = 'space_reference';
    expect(s().spaces[ref]).toBeTruthy();
    expect(s().openItem({ kind: 'drawing-2d', id: ref })).toBe(true);
    const view = Object.values(hostModelOf(s()).views).find((v) => v.itemId === ref);
    expect(view).toBeTruthy();
    s().setActiveView(view!.id);
    for (const t of Object.values(s().tiles.tiles))
      if (t.item.kind === 'drawing2d') expect(t.item.refId).toBe(view!.id);
    const json = s().exportJson();

    useStore.setState(INITIAL_STATE, true);
    s().loadJson(json);
    expect(s().activeSpaceId).toBe(ref);
    expect(s().activeViewId).toBe(view!.id);
    const flat = Object.values(s().tiles.tiles).filter((t) => t.item.kind === 'drawing2d');
    expect(flat.length).toBeGreaterThan(0);
    for (const t of flat) expect(t.item.refId).toBe(view!.id);
  });
});
