// @vitest-environment jsdom
/**
 * Browser-test round 18, ui group:
 * 1. Tile and navigator popovers stack above the floating palettes, and a
 *    floating palette closes on Escape while the focus is inside it (the key
 *    then never reaches the app's global Escape).
 * 2. Escape from a section tile back to its plan unlinks the view settings
 *    when no tile shows the section any more.
 * 3. A hover pick belongs to the tile it was computed in: an empty click in
 *    another tile may not commit it.
 * 4. Focus leaving the sheet tile disarms Place view (and the drawing tools).
 * 5. The Place view picker marks the views already on the open sheet and
 *    disables them.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useStore, projectItems, type HoverState } from '@state/store';
import { hoverBelongsTo, markHoverTile } from '@state/slices/hover';
import { handleGlobalKey } from '@ui/globalKeys';
import { FloatingPalette } from '@ui/FloatingPalette';
import { ON_THIS_SHEET, placeMenuLines } from '@ui/navigator/placeMenu';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

describe('1. floating palettes: stacking and Escape', () => {
  const zOf = (css: string, selector: string): number => {
    const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = new RegExp(`(^|\\n)${esc}\\s*\\{([^}]*)\\}`).exec(css);
    expect(m, `rule ${selector}`).not.toBeNull();
    return Number(/z-index:\s*(-?\d+)/.exec(m![2])![1]);
  };
  const globalCss = readFileSync(join(ROOT, 'src', 'styles', 'global.css'), 'utf8');
  const navCss = readFileSync(join(ROOT, 'src', 'ui', 'navigator', 'navigator.css'), 'utf8');

  it('popovers and menus sit above the floating palettes, the menu bar dropdowns above both', () => {
    const palette = zOf(globalCss, '.float-palette');
    const pop = zOf(navCss, '.dn-pop');
    expect(pop).toBeGreaterThan(palette);
    expect(zOf(globalCss, '.menu-dropdown')).toBeGreaterThan(pop);
  });

  const renderPalette = () => {
    const onClose = vi.fn();
    const r = render(
      <FloatingPalette title="Sheets" storageKey="test.palette" defaultRect={{ x: 10, y: 10, w: 300, h: 300 }} onClose={onClose}>
        <button type="button">Row</button>
        <input aria-label="Name" />
      </FloatingPalette>,
    );
    return { onClose, root: r.container.querySelector('.float-palette') as HTMLElement };
  };

  it('takes the focus when it opens, and Escape closes it without reaching the global handler', () => {
    const global = vi.fn();
    window.addEventListener('keydown', global);
    try {
      const { onClose, root } = renderPalette();
      expect(document.activeElement).toBe(root);
      fireEvent.keyDown(root, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(global).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', global);
    }
  });

  it('Escape on a button inside closes it; in a text field it stays open', () => {
    const { onClose, root } = renderPalette();
    const input = root.querySelector('input')!;
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(root.querySelector('button[type="button"]:not(.float-palette-close)')!, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Escape with the focus outside the palette keeps it open (the canvas Escape works)', () => {
    const { onClose } = renderPalette();
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('the close button has an accessible name', () => {
    const { root } = renderPalette();
    expect(root.querySelector('.float-palette-close')).toHaveAttribute('aria-label', 'Close');
  });
});

describe('2. Escape from a section tile unlinks the view settings', () => {
  it('back on the plan, no tile shows the section, so settingsViewId is cleared', () => {
    loadDemo();
    s().startSectionLine();
    s().placeSectionPoint([0, 2000]);
    s().placeSectionPoint([8000, 2000]);
    s().cancelSectionLine();
    const viewId = Object.values(s().model.sectionLines).pop()!.viewId!;
    s().setViewportLayout('split-h');
    const plan = Object.values(s().tiles.tiles).find((t) => t.item.kind === 'plan')!.id;
    s().focusTile(plan);
    s().setActiveView(viewId);
    expect(s().tiles.tiles[plan].item).toMatchObject({ kind: 'cut', refId: viewId });
    expect(s().settingsViewId).toBe(viewId);

    const e = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    handleGlobalKey(s(), e);

    expect(e.defaultPrevented).toBe(true);
    expect(s().tiles.tiles[plan].item.kind).toBe('plan');
    expect(s().activeViewId).toBeNull();
    expect(s().settingsViewId).toBeNull();
  });

  it('a tile that still shows the view keeps the link', () => {
    loadDemo();
    const level = Object.keys(s().model.levels)[0];
    const viewId = s().addView('plan', 'Plan A', { levelId: level });
    s().setViewportLayout('2d');
    s().setActiveView(viewId);
    const a = s().tiles.focusedTileId;
    const b = s().splitTile(a, 'down')!;
    const other = Object.keys(s().model.levels).find((id) => id !== level)!;
    s().showInTile(b, { kind: 'plan', refId: null, levelId: other });
    expect(s().tiles.tiles[a].item.refId).toBe(viewId);
    expect(s().settingsViewId).toBe(viewId);
    // Moving tile a off the view as well unlinks it.
    s().showInTile(a, { kind: 'plan', refId: null, levelId: other });
    expect(s().settingsViewId).toBeNull();
  });
});

describe('3. a hover pick belongs to its tile', () => {
  const hover = (): HoverState => ({
    candidates: [{ kind: 'wall', id: 'w1' }] as HoverState['candidates'],
    index: 0,
    screen: [0, 0],
    listVisible: false,
  });

  it('only the tile the hover was computed in may commit it', () => {
    const h = hover();
    markHoverTile(h, 'tileA');
    expect(hoverBelongsTo(h, 'tileA')).toBe(true);
    expect(hoverBelongsTo(h, 'tileB')).toBe(false);
  });

  it('Tab cycling and Escape on the list keep the tile; a fresh hover elsewhere does not', () => {
    const h = hover();
    h.candidates.push({ kind: 'wall', id: 'w2' } as HoverState['candidates'][number]);
    markHoverTile(h, 'tileA');
    useStore.setState({ hover: h });
    s().cycleHover();
    s().cycleHover();
    const cycled = s().hover!;
    expect(cycled.index).toBe(1);
    expect(hoverBelongsTo(cycled, 'tileA')).toBe(true);
    expect(hoverBelongsTo({ ...cycled, listVisible: false }, 'tileB')).toBe(false);
  });

  it('a hover of unknown origin is never committed by a tile', () => {
    expect(hoverBelongsTo(hover(), 'tileA')).toBe(false);
    expect(hoverBelongsTo(hover(), null)).toBe(true);
    expect(hoverBelongsTo(null, 'tileA')).toBe(false);
  });
});

describe('4. focus leaving the sheet tile disarms the sheet gestures', () => {
  const setup = () => {
    loadDemo();
    s().setViewportLayout('split-h');
    const sh = s().addSheet('A3', 'Plans');
    s().openSheet(sh);
    const sheetTile = Object.values(s().tiles.tiles).find((t) => t.item.kind === 'sheet')!.id;
    const other = Object.values(s().tiles.tiles).find((t) => t.id !== sheetTile)!.id;
    expect(s().activeSheetId).toBe(sh);
    return { sh, sheetTile, other };
  };

  it('Place view armed on the sheet is cleared when another tile takes focus', () => {
    const { sheetTile, other } = setup();
    s().focusTile(sheetTile);
    s().armSheetPlace({ kind: 'item', id: 'space_reference' });
    expect(s().sheetPlaceArm).not.toBeNull();
    s().focusTile(other);
    expect(s().activeSheetId).toBeNull();
    expect(s().sheetPlaceArm).toBeNull();
    // Refocusing the sheet finds nothing armed: the focusing click places nothing.
    s().focusTile(sheetTile);
    expect(s().sheetPlaceArm).toBeNull();
  });

  it('the crop tool and a boundary command on the sheet are cleared too', () => {
    const { sh, sheetTile, other } = setup();
    s().focusTile(sheetTile);
    useStore.setState({
      sheetTool: { kind: 'crop', sheetId: sh, viewportId: 'vp' },
      sheetBoundaryOp: { kind: 'pushpull', sheetId: sh, viewportId: 'vp', index: 0, distance: 0, dx: 0, dy: 0, keyboard: false },
    });
    s().focusTile(other);
    expect(s().sheetTool).toBeNull();
    expect(s().sheetBoundaryOp).toBeNull();
  });

  it('with the sheet tile still focused the arm stays', () => {
    const { sheetTile } = setup();
    s().focusTile(sheetTile);
    s().armSheetPlace({ kind: 'item', id: 'space_reference' });
    s().setTileSizes([], [0.4, 0.6]);
    expect(s().sheetPlaceArm).not.toBeNull();
  });
});

describe('5. the Place view picker marks views already on the open sheet', () => {
  it('a placed view is listed as on this sheet and disabled; the others stay enabled', () => {
    loadDemo();
    const level = Object.keys(s().model.levels)[0];
    const a = s().addView('plan', 'Plan A', { levelId: level });
    const b = s().addView('plan', 'Plan B', { levelId: level });
    const sh = s().placeViewOnNewSheet(a, null)!;
    expect(sh).toBeTruthy();
    const lines = placeMenuLines(s().model, s().model.sheets[sh], projectItems(s()));
    const lineOf = (name: string) => lines.find((l) => 'label' in l && l.label === name) as
      | { label: string; disabled?: boolean; datum?: string; title?: string }
      | undefined;
    const placed = lineOf(s().model.views[a].name)!;
    expect(placed.disabled).toBe(true);
    expect(placed.datum).toBe(ON_THIS_SHEET);
    expect(placed.title).toMatch(/already placed on this sheet/i);
    const free = lineOf(s().model.views[b].name)!;
    expect(free.disabled).toBeFalsy();
    expect(free.datum).toMatch(/^1:/);
  });
});
