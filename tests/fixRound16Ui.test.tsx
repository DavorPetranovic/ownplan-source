// @vitest-environment jsdom
/**
 * Browser-test round 16, ui group:
 * 1. A right-click on a drawing on a sheet, right after a click on it, keeps
 *    it selected and opens its action palette (the same one a click opens).
 * 2. An empty Sheets tab says so ('No sheets yet'), as the Documentation lens does.
 * 3. Returning to the model from outside the Navigator moves the fill off the
 *    row that was left (the Reference row).
 * 4. Navigator treeitems carry aria-level from their depth.
 * 5. The inheriting view's 'from <folder>' label wraps instead of being cut.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { SheetView } from '@ui/SheetView';
import { DocNavigator, TAB_EMPTY } from '@ui/navigator/DocNavigator';
import { ariaLevelOf } from '@ui/navigator/NavRowDoc';
import { EMPTY_TEXT } from '@ui/navigator/treeLenses';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
const INITIAL_PREFS = useDisplayPrefs.getState();
const s = () => useStore.getState();

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
  useDisplayPrefs.setState(INITIAL_PREFS, true);
});

describe('1. right-click on a drawing on the sheet', () => {
  const setup = () => {
    // jsdom has no SVG geometry: an identity screen matrix maps client px to page mm.
    const proto = (window as unknown as { SVGSVGElement: { prototype: Record<string, unknown> } }).SVGSVGElement.prototype;
    const ident = { a: 1, d: 1, inverse: () => ident };
    proto.getScreenCTM = () => ident;
    proto.createSVGPoint = () => {
      const p = { x: 0, y: 0, matrixTransform: () => ({ x: p.x, y: p.y }) };
      return p;
    };
    const sh = s().addSheet('A3', 'Plans');
    const vpId = s().placeItemDrawing(sh, 'space_reference', { rect: { x: 50, y: 50, w: 100, h: 80 } })!;
    expect(vpId).toBeTruthy();
    s().openSheet(sh);
    useStore.setState({ hover: null, selectedDrawing: null, palette: null });
    const { container } = render(<SheetView sheetId={sh} />);
    const svg = container.querySelector('svg.sheet-svg')!;
    const page = svg.querySelector('rect')!;
    return { sh, vpId, svg, page };
  };

  it('right after a click, a right-click keeps the drawing selected and opens its palette', () => {
    const { sh, vpId, svg, page } = setup();
    // A3 landscape page is 297 mm high: paper y 90 (inside 50..130) is page y 207.
    fireEvent.pointerDown(page, { button: 0, clientX: 100, clientY: 207, pointerId: 1 });
    fireEvent.pointerUp(svg, { button: 0, clientX: 100, clientY: 207, pointerId: 1 });
    expect(s().selectedDrawing).toEqual({ sheetId: sh, viewportId: vpId });
    s().closePalette();
    expect(s().hover).toBeNull(); // the click committed the pick and cleared the hover
    fireEvent.pointerDown(page, { button: 2, clientX: 100, clientY: 207, pointerId: 2 });
    fireEvent.pointerUp(svg, { button: 2, clientX: 100, clientY: 207, pointerId: 2 });
    expect(s().selectedDrawing).toEqual({ sheetId: sh, viewportId: vpId });
    expect(s().palette?.target).toEqual({ kind: 'drawing', sheetId: sh, id: vpId });
  });

  it('a right-click with no click before it picks the drawing too, and the browser menu stays shut', () => {
    const { sh, vpId, svg, page } = setup();
    fireEvent.pointerDown(page, { button: 2, clientX: 100, clientY: 207, pointerId: 1 });
    expect(s().selectedDrawing).toEqual({ sheetId: sh, viewportId: vpId });
    expect(s().palette?.target).toEqual({ kind: 'drawing', sheetId: sh, id: vpId });
    // fireEvent returns false when the handler called preventDefault.
    expect(fireEvent.contextMenu(svg, { clientX: 100, clientY: 207 })).toBe(false);
  });

  it('a right-click on empty paper keeps the selection', () => {
    const { sh, vpId, svg, page } = setup();
    s().selectDrawing({ sheetId: sh, viewportId: vpId });
    fireEvent.pointerDown(page, { button: 2, clientX: 250, clientY: 20, pointerId: 1 });
    fireEvent.pointerUp(svg, { button: 2, clientX: 250, clientY: 20, pointerId: 1 });
    expect(s().selectedDrawing).toEqual({ sheetId: sh, viewportId: vpId });
    expect(s().palette).toBeNull();
  });
});

describe('2. an empty Sheets tab says so', () => {
  it("shows 'No sheets yet', the Documentation lens's words", () => {
    expect(Object.keys(s().model.sheets)).toHaveLength(0);
    useDisplayPrefs.setState({ navStyle: 'tabs', navTab: 'sheets', navOpen: {} });
    const { container } = render(<DocNavigator />);
    const tree = container.querySelector('[role="tree"]')!;
    expect(tree.querySelectorAll('[role="treeitem"]')).toHaveLength(0);
    expect(tree).toHaveTextContent('No sheets yet');
    expect(TAB_EMPTY.sheets).toBe(EMPTY_TEXT.sheets);
  });

  it('a Sheets tab with a sheet shows no empty line', () => {
    s().addSheet('A1', 'Plans');
    useDisplayPrefs.setState({ navStyle: 'tabs', navTab: 'sheets', navOpen: {} });
    const { container } = render(<DocNavigator />);
    expect(container.querySelector('[role="tree"]')).not.toHaveTextContent('No sheets yet');
  });
});

describe('3. returning to the model from outside the Navigator', () => {
  it('the Reference row gives the fill back once the model is open again', () => {
    useDisplayPrefs.setState({ navStyle: 'tabs', navTab: 'project', navOpen: {} });
    const { container } = render(<DocNavigator />);
    const refRow = () =>
      [...container.querySelectorAll<HTMLElement>('[role="treeitem"]')].find((el) => el.textContent?.trim().startsWith('Reference'))!;
    expect(refRow()).toBeTruthy();
    fireEvent.click(refRow());
    expect(s().activeSpaceId).toBe('space_reference');
    expect(refRow()).toHaveAttribute('aria-selected', 'true');
    // The back crumb (ContextBar) and Esc both call closeItem.
    act(() => s().closeItem());
    expect(s().activeSpaceId).not.toBe('space_reference');
    expect(refRow()).toHaveAttribute('aria-selected', 'false');
    expect(refRow().className).not.toMatch(/\bsel\b/);
    // The open row keeps its fill (no 'away' while nothing else is selected).
    const open = container.querySelector('[role="treeitem"][aria-current="true"]');
    expect(open).toBeTruthy();
    expect(open!.className).not.toMatch(/\baway\b/);
  });

  it('a selected row that never opened keeps its selection when the open item changes', () => {
    const f = s().addViewFolder('Folder 1')!;
    useDisplayPrefs.setState({ navStyle: 'tabs', navTab: 'views', navOpen: {} });
    const { container } = render(<DocNavigator />);
    const row = () => container.querySelector(`[data-key="folder:${f}"]`)!;
    fireEvent.click(row());
    expect(row()).toHaveAttribute('aria-selected', 'true');
    act(() => s().switchSpace('space_reference'));
    expect(row()).toHaveAttribute('aria-selected', 'true');
  });
});

describe('4. treeitems carry aria-level', () => {
  it('the level follows the depth, one more under a section heading', () => {
    expect(ariaLevelOf({ depth: 0, inset: 0 })).toBe(1);
    expect(ariaLevelOf({ depth: 0, inset: 14 })).toBe(2);
    expect(ariaLevelOf({ depth: 2, inset: 14 })).toBe(4);
  });

  it('every treeitem has one, and a view in a folder sits a level below the folder', () => {
    const f = s().addViewFolder('Working plans')!;
    const v = s().addView('plan', 'P-01', { levelId: s().activeLevelId });
    s().moveViewToFolder(v, f);
    useDisplayPrefs.setState({ navStyle: 'tabs', navTab: 'views', navOpen: { [`folder:${f}`]: true } });
    const { container } = render(<DocNavigator />);
    const items = [...container.querySelectorAll('[role="treeitem"]')];
    expect(items.length).toBeGreaterThan(1);
    for (const it of items) expect(Number(it.getAttribute('aria-level'))).toBeGreaterThanOrEqual(1);
    const lv = (key: string) => Number(container.querySelector(`[data-key="${key}"]`)!.getAttribute('aria-level'));
    expect(lv(`view:${v}`)).toBe(lv(`folder:${f}`) + 1);
  });

  it('in the Documentation lens a child row sits one level below its root', () => {
    s().addSheet('A1', 'Plans');
    useDisplayPrefs.setState({ navStyle: 'tree', navLens: 'doc', navOpen: {} });
    const { container } = render(<DocNavigator />);
    const root = container.querySelector('[data-key="R:sheets"]')!;
    const sheetRow = container.querySelector('[data-key^="sheet:"]')!;
    expect(Number(sheetRow.getAttribute('aria-level'))).toBe(Number(root.getAttribute('aria-level')) + 1);
  });
});

describe("5. the 'from <folder>' label wraps instead of being cut", () => {
  it('the preset cell wraps its folder label onto a second line', () => {
    const css = readFileSync(join(ROOT, 'src', 'ui', 'navigator', 'navigator.css'), 'utf8');
    const rule = (sel: string) => {
      const i = css.indexOf(`${sel} {`);
      expect(i).toBeGreaterThan(-1);
      return css.slice(i, css.indexOf('}', i));
    };
    expect(rule('.dn-vc:has(> .dn-vn)')).toMatch(/flex-wrap:\s*wrap/);
    expect(rule('.dn-vc:has(> .dn-vn)')).toMatch(/height:\s*auto/);
    expect(rule('.dn-srow:has(.dn-vc > .dn-vn)')).toMatch(/height:\s*auto/);
  });
});
