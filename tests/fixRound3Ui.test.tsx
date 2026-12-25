// @vitest-environment jsdom
/**
 * Browser-test round 3, ui group: the Properties rail follows a new row and
 * the focused tile; the works status "no filter" value is "Show all"
 * everywhere; one click on a row's view settings button expands and selects;
 * sheet templates are listed in the Project tab too; creating a sheet
 * template is one undo step on the model; a clicked sheet group row reads as
 * the selected row; a press inside a drawing on a sheet selects it.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';

import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { DocNavigator } from '@ui/navigator/DocNavigator';
import { getCommand } from '@ui/commands';
import { railAfterFocus } from '@ui/panels/DocRail';
import { railItemOfKey } from '@ui/navigator/navActions';
import { projectNodes, type NavInput, type NavNode } from '@ui/navigator/navModel';
import { docLensNodes, holdsKey } from '@ui/navigator/treeLenses';
import { canUndoProject, hostSpaceId } from '@state/slices/spaces';
import { projectItemsOf } from '@core/index';
import { SheetView } from '@ui/SheetView';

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

const undoCmd = () => getCommand('edit.undo')!;
const redoCmd = () => getCommand('edit.redo')!;

describe('1. the Properties rail follows the new row and the focused tile', () => {
  it('a row key names its rail item', () => {
    expect(railItemOfKey('view:v1')).toEqual({ kind: 'view', id: 'v1' });
    expect(railItemOfKey('sgroup:g')).toEqual({ kind: 'sheetGroup', id: 'g' });
    expect(railItemOfKey('tpl:t')).toEqual({ kind: 'template', id: 't' });
    expect(railItemOfKey('dw:s:p')).toEqual({ kind: 'drawing', sheetId: 's', viewportId: 'p' });
    expect(railItemOfKey('folder:f')).toEqual({ kind: 'folder', id: 'f' });
  });

  it('a row made with + New takes the rail from the view it showed', async () => {
    const v = s().addView('plan', 'S-02', { levelId: s().activeLevelId });
    s().setRailItem({ kind: 'view', id: v });
    useDisplayPrefs.setState({ navTab: 'sheets' });
    render(<DocNavigator />);
    await userEvent.click(screen.getByRole('button', { name: /New/ }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Sheet group' }));
    const g = Object.keys(s().model.sheetGroups)[0];
    expect(s().railItem).toEqual({ kind: 'sheetGroup', id: g });
  });

  it('a view rail follows the focused tile; a drawing or group rail stays', () => {
    const a = s().addView('plan', 'S-02', { levelId: s().activeLevelId });
    const b = s().addView('3d', '3D View 1');
    const tiles = s().tiles;
    const f = tiles.focusedTileId;
    const show = (kind: 'plan' | '3d', refId: string | null) =>
      useStore.setState({
        tiles: { ...tiles, tiles: { ...tiles.tiles, [f]: { ...tiles.tiles[f], item: { kind, refId } } } },
      });
    s().setRailItem({ kind: 'view', id: a });
    show('3d', b);
    expect(railAfterFocus(s())).toEqual({ kind: 'view', id: b });
    show('3d', null);
    expect(railAfterFocus(s())).toBeNull();
    show('plan', a);
    expect(railAfterFocus(s())).toBeUndefined();
    s().setRailItem({ kind: 'sheetGroup', id: 'g' });
    show('3d', b);
    expect(railAfterFocus(s())).toBeUndefined();
  });
});

describe('2. works status "no filter" reads Show all', () => {
  it('the Navigator view settings name it Show all, in the cell and the picker', async () => {
    s().addView('plan', 'Plan A', { levelId: s().activeLevelId });
    render(<DocNavigator />);
    await userEvent.click(screen.getByTitle('Expand the settings of every visible view'));
    const cell = screen.getByTitle('Works status: Show all');
    await userEvent.click(cell);
    expect(screen.getByRole('menuitem', { name: /Show all/ })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /^None$/ })).toBeNull();
  });
});

describe('3. one click on the view settings button expands and selects', () => {
  it('expands the settings and selects the row', async () => {
    const v = s().addView('plan', 'Plan A', { levelId: s().activeLevelId });
    render(<DocNavigator />);
    const row = screen.getByTitle('Plan A');
    expect(row).toHaveAttribute('aria-selected', 'false');
    fireEvent.click(screen.getByRole('button', { name: 'view settings' }));
    expect(screen.getByRole('button', { name: 'view settings' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTitle('Plan A')).toHaveAttribute('aria-selected', 'true');
    expect(s().railItem).toEqual({ kind: 'view', id: v });
    // The view did not open: the button only expands.
    expect(s().activeViewId).not.toBe(v);
  });

  it('the hidden button still takes a click (opacity, never visibility)', () => {
    const css = readFileSync(resolve(__dirname, '../src/ui/navigator/navigator.css'), 'utf-8');
    const rule = css.slice(css.indexOf('.dn-optb {'), css.indexOf('}', css.indexOf('.dn-optb {')));
    expect(rule).toContain('opacity: 0');
    expect(rule).not.toContain('visibility');
  });
});

describe('4. sheet templates in the Project tab', () => {
  const inputOf = (): NavInput => {
    const st = s();
    return {
      host: st.model,
      items: projectItemsOf(st),
      itemModel: () => null,
      templateSizes: {},
      issuedSheetIds: new Set(),
      issues: [],
    };
  };
  const keys = (nodes: NavNode[]): string[] => nodes.flatMap((n) => [n.key, ...keys(n.children ?? [])]);

  it('the Project tab lists a new sheet template; the Documentation lens lists it once', () => {
    const tpl = s().addItem('sheet-template');
    s().closeItem();
    const project = keys(projectNodes(inputOf()));
    expect(project).toContain('pk:templates');
    expect(project).toContain(`tpl:${tpl}`);
    const doc = keys(docLensNodes(inputOf()));
    expect(doc.filter((k) => k === `tpl:${tpl}`)).toHaveLength(1);
    expect(holdsKey(docLensNodes(inputOf()), `tpl:${tpl}`)).toBe(true);
  });
});

describe('5. creating a sheet template is one undo step on the model', () => {
  it('Undo inside the new template leaves it and removes it; Redo brings it back', () => {
    const host = hostSpaceId(s());
    const p0 = past();
    const tpl = s().addItem('sheet-template');
    expect(s().activeSpaceId).toBe(tpl);
    // Inside the template: Undo is available and takes the creation back.
    expect(undoCmd().enabled!(s())).toBe(true);
    undoCmd().run(s());
    expect(s().activeSpaceId).toBe(host);
    expect(s().spaces[tpl]).toBeUndefined();
    expect(past()).toBe(p0);
    expect(redoCmd().enabled!(s())).toBe(true);
    redoCmd().run(s());
    expect(s().spaces[tpl]?.master).toBeTruthy();
    expect(past()).toBe(p0 + 1);
  });

  it('back on the model, the creation is the newest step: Undo removes the template', () => {
    const p0 = past();
    const tpl = s().addItem('sheet-template');
    s().closeItem();
    expect(past()).toBe(p0 + 1);
    expect(canUndoProject(s())).toBe(true);
    // A later model edit is undone first, then the creation.
    s().addSheetGroup('DA');
    undoCmd().run(s());
    expect(s().spaces[tpl]).toBeTruthy();
    undoCmd().run(s());
    expect(s().spaces[tpl]).toBeUndefined();
    expect(past()).toBe(p0);
  });

  it('an edit inside the template is undone first, inside it', () => {
    const tpl = s().addItem('sheet-template');
    s().addSheetGroup('inside');
    expect(s().history.past.length).toBe(1);
    undoCmd().run(s());
    expect(s().activeSpaceId).toBe(tpl);
    expect(s().spaces[tpl]).toBeTruthy();
    undoCmd().run(s());
    expect(s().spaces[tpl]).toBeUndefined();
  });

  it('+ New > Sheet template adds one step', async () => {
    useDisplayPrefs.setState({ navTab: 'sheets' });
    render(<DocNavigator />);
    const p0 = past();
    await userEvent.click(screen.getByRole('button', { name: /New/ }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Sheet template' }));
    const tpl = s().activeSpaceId;
    expect(s().spaces[tpl]?.master).toBeTruthy();
    expect(canUndoProject(s())).toBe(true);
    undoCmd().run(s());
    expect(s().spaces[tpl]).toBeUndefined();
    expect(past()).toBe(p0);
  });
});

describe('6. a clicked sheet group row reads as selected', () => {
  it('the group row takes the fill; the open sheet keeps its bar only', async () => {
    const g = s().addSheetGroup('DA')!;
    const sh = s().addSheet('A1', 'Plans', { groupId: g });
    s().openSheet(sh);
    useDisplayPrefs.setState({ navTab: 'sheets', navOpen: { [`sgroup:${g}`]: true } });
    render(<DocNavigator />);
    const sheetRow = () => document.querySelector(`[data-key="sheet:${sh}"]`)!;
    const groupRow = () => document.querySelector(`[data-key="sgroup:${g}"]`)!;
    await userEvent.click(sheetRow());
    expect(sheetRow().className).toContain('on');
    expect(sheetRow().className).not.toContain('away');
    await userEvent.click(groupRow());
    expect(s().railItem).toEqual({ kind: 'sheetGroup', id: g });
    expect(groupRow().className).toContain('sel');
    expect(groupRow()).toHaveAttribute('aria-selected', 'true');
    expect(sheetRow().className).toContain('away');
  });
});

describe('7. a press inside a drawing on the sheet selects it', () => {
  it('with no hover before the press, the press point is ranked', () => {
    // jsdom has no SVG geometry: an identity screen matrix maps client px to page mm.
    const proto = (window as unknown as { SVGSVGElement: { prototype: Record<string, unknown> } }).SVGSVGElement.prototype;
    const ident = { a: 1, d: 1, inverse: () => ident };
    proto.getScreenCTM = () => ident;
    proto.createSVGPoint = () => {
      const p = { x: 0, y: 0, matrixTransform: () => ({ x: p.x, y: p.y }) };
      return p;
    };
    const sh = s().addSheet('A3', 'Plans');
    const vpId = s().placeItemDrawing(sh, 'space_reference', {
      rect: { x: 50, y: 50, w: 100, h: 80 },
    });
    expect(vpId).toBeTruthy();
    s().openSheet(sh);
    useStore.setState({ hover: null, selectedDrawing: null });
    const { container } = render(<SheetView sheetId={sh} />);
    const svg = container.querySelector('svg.sheet-svg')!;
    const page = svg.querySelector('rect')!;
    // A3 landscape page is 297 mm high: paper y 90 (inside 50..130) is page y 207.
    fireEvent.pointerDown(page, { button: 0, clientX: 100, clientY: 207, pointerId: 1 });
    fireEvent.pointerUp(svg, { button: 0, clientX: 100, clientY: 207, pointerId: 1 });
    expect(s().selectedDrawing).toEqual({ sheetId: sh, viewportId: vpId });
  });
});
