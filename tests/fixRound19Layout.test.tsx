// @vitest-environment jsdom
/**
 * Browser-test round 19, layout group:
 * 1. The sheet group's Numbering select stacks under its label (full width).
 * 2. The Sheets window gives the sheet name its room (and the full name as a
 *    tooltip); the exported SVG is named '<number> <name>.svg'.
 * 3. A disabled menu command says why (Split Tile Right / Down).
 * 4. The drawing title baseline sits a cap height plus a clear gap below the
 *    frame, on screen, SVG, PDF and in the placement room.
 * 5. A narrow tile's title drops its kind icon so the name gets the room.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useStore } from '@state/store';
import { MAX_TILES, type Tile } from '@state/tileLayout';
import { SheetGroupRail } from '@ui/panels/DocRail';
import { SheetsWindow, sheetSvgFileName, SHEET_NAME_STYLE } from '@ui/panels/SheetsWindow';
import { MenuBar } from '@ui/MenuBar';
import { TileChrome, showTitleIcon, TITLE_ICON_MIN_PX } from '@ui/tiles/TileChrome';
import {
  DRAWING_TITLE_CAP,
  DRAWING_TITLE_ROOM,
  DRAWING_TITLE_SIZE,
  TITLE_LINE_OFFSET,
  TITLE_LINE_STEP,
} from '@core/layout/drawings';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));
const planTileId = () => Object.values(s().tiles.tiles).find((t) => t.item.kind === 'plan')!.id;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.querySelectorAll('[data-test-tile]').forEach((el) => el.remove());
  useStore.setState(INITIAL_STATE, true);
});

describe('1. sheet group Numbering uses the stacked rail row', () => {
  it('the Numbering label is a rail-stack field', () => {
    loadDemo();
    const id = s().addSheetGroup('Plans')!;
    expect(id).toBeTruthy();
    render(<SheetGroupRail groupId={id} />);
    const label = screen.getByText('Numbering').closest('label')!;
    expect(label).toHaveClass('settings-field', 'rail-stack');
    expect(label.querySelector('select')).toHaveValue('book');
  });
});

describe('2. Sheets window: sheet names and the SVG file name', () => {
  it('the SVG file name leads with the sheet number', () => {
    expect(sheetSvgFileName('DA1', 'Ground floor plan')).toBe('DA1 Ground floor plan.svg');
    expect(sheetSvgFileName('', 'Site')).toBe('Site.svg');
  });

  it('the name field takes the spare width and carries the full name as a tooltip', () => {
    loadDemo();
    const id = s().addSheet('A1', 'Ground floor plan, north wing');
    useStore.setState({ activeSheetId: null });
    render(<SheetsWindow onClose={() => {}} />);
    const input = screen
      .getAllByLabelText('Sheet name')
      .find((el) => (el as HTMLInputElement).value === 'Ground floor plan, north wing')!;
    expect(input).toBeTruthy();
    expect(input).toHaveAttribute('title', s().model.sheets[id].name);
    expect(input.style.minWidth).toBe(`${SHEET_NAME_STYLE.minWidth}px`);
    expect(input.style.flex).toMatch(/^1 1/);
  });

  it('Export SVG downloads "<number> <name>.svg"', async () => {
    loadDemo();
    const id = s().addSheet('A1', 'Site')!;
    s().openSheet(id);
    useStore.setState({ activeSheetId: id });
    const names: string[] = [];
    const g = globalThis as unknown as { URL: { createObjectURL?: unknown; revokeObjectURL?: unknown } };
    g.URL.createObjectURL = () => 'blob:x';
    g.URL.revokeObjectURL = () => {};
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    render(<SheetsWindow onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /Export SVG/i }));
    await vi.waitFor(() => expect(names.length).toBe(1));
    const { sheetNumberOf } = await import('@core/index');
    const no = sheetNumberOf(s().model, s().model.sheets[id]);
    expect(no).toBeTruthy();
    expect(names[0]).toBe(`${no} Site.svg`);
  });
});

describe('3. a disabled menu command shows its reason', () => {
  const openWindowMenu = () => {
    render(<MenuBar />);
    const title = screen.getAllByRole('button').find((b) => b.classList.contains('menu-title') && b.textContent === 'Window')!;
    fireEvent.click(title);
  };
  const item = (label: string) =>
    screen.getAllByRole('button').find((b) => b.querySelector('.menu-item-label')?.textContent === label)!;

  it('a too-narrow focused tile: Split Tile Right says why, Split Tile Down is on', () => {
    loadDemo();
    const id = s().tiles.focusedTileId;
    const el = document.createElement('div');
    el.setAttribute('data-tile', id);
    el.setAttribute('data-test-tile', '');
    el.getBoundingClientRect = () => ({ width: 230, height: 800, x: 0, y: 0, top: 0, left: 0, right: 230, bottom: 800, toJSON: () => ({}) });
    document.body.appendChild(el);
    openWindowMenu();
    expect(item('Split Tile Right')).toBeDisabled();
    expect(item('Split Tile Right')).toHaveAttribute('title', 'Too narrow to split');
    expect(item('Split Tile Down')).toBeEnabled();
    expect(item('Split Tile Down').getAttribute('title')).not.toMatch(/split$/i);
  });

  it('a too-short focused tile: Split Tile Down says why', () => {
    loadDemo();
    const el = document.createElement('div');
    el.setAttribute('data-tile', s().tiles.focusedTileId);
    el.setAttribute('data-test-tile', '');
    el.getBoundingClientRect = () => ({ width: 900, height: 200, x: 0, y: 0, top: 0, left: 0, right: 900, bottom: 200, toJSON: () => ({}) });
    document.body.appendChild(el);
    openWindowMenu();
    expect(item('Split Tile Down')).toHaveAttribute('title', 'Too short to split');
  });

  it('at six tiles both split commands give the tile limit', () => {
    loadDemo();
    for (let i = 0; i < MAX_TILES; i++) s().splitTile(s().tiles.focusedTileId, i % 2 ? 'down' : 'right');
    expect(Object.keys(s().tiles.tiles).length).toBe(MAX_TILES);
    openWindowMenu();
    expect(item('Split Tile Right')).toBeDisabled();
    expect(item('Split Tile Right').getAttribute('title')).toMatch(/six tiles at most/);
    expect(item('Split Tile Down').getAttribute('title')).toMatch(/six tiles at most/);
  });
});

describe('4. the drawing title clears the frame', () => {
  it('baseline = cap height + clear gap (6.5 mm for a 5 mm title), placement room follows', () => {
    expect(DRAWING_TITLE_SIZE).toBe(5);
    expect(TITLE_LINE_OFFSET).toBe(6.5);
    expect(TITLE_LINE_OFFSET - DRAWING_TITLE_CAP).toBeGreaterThanOrEqual(2.5);
    expect(DRAWING_TITLE_ROOM).toBeGreaterThanOrEqual(TITLE_LINE_OFFSET + TITLE_LINE_STEP + DRAWING_TITLE_SIZE * 0.25);
  });

  it('screen, SVG and PDF all read the shared offset', () => {
    for (const f of ['src/ui/SheetView.tsx', 'src/core/export/svg.ts', 'src/core/export/pdf.ts']) {
      const src = readFileSync(join(ROOT, f), 'utf8');
      expect(src, f).toMatch(/TITLE_LINE_OFFSET/);
      expect(src, f).not.toMatch(/\b4\.2\s*\+|\+\s*4\.2\b|-\s*4\.2\b/);
    }
  });
});

describe('5. narrow tile titles drop the kind icon', () => {
  it('showTitleIcon keeps the icon only on a wide (or unmeasured) tile', () => {
    expect(showTitleIcon(0)).toBe(true);
    expect(showTitleIcon(TITLE_ICON_MIN_PX + 100)).toBe(true);
    expect(showTitleIcon(TITLE_ICON_MIN_PX - 1)).toBe(false);
    expect(showTitleIcon(800, true)).toBe(false);
  });

  const titleButton = (tile: Tile, narrowRight: boolean) => {
    render(
      <TileChrome
        tile={tile}
        full={false}
        last={false}
        menuOpen={false}
        onMenu={() => {}}
        narrow={{ right: narrowRight, down: false }}
      />,
    );
    return document.querySelector('.vt-vpsel') as HTMLButtonElement;
  };

  it('a narrow tile shows the name without the icon, the full name in the tooltip', () => {
    loadDemo();
    const tile = s().tiles.tiles[planTileId()];
    const btn = titleButton(tile, true);
    expect(btn.firstElementChild?.tagName).toBe('B');
    expect(btn.getAttribute('title')).toBe(btn.querySelector('b')!.textContent);
    expect(btn.getAttribute('title')).toBeTruthy();
  });

  it('a wide tile keeps the icon', () => {
    loadDemo();
    const tile = s().tiles.tiles[planTileId()];
    const btn = titleButton(tile, false);
    expect(btn.firstElementChild?.tagName.toLowerCase()).toBe('svg');
  });
});
