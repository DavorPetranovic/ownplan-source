// @vitest-environment jsdom
/**
 * Browser-test round 26, sheet group:
 * 1. Sheet tile zoom and pan move the whole page (page edge, title block and
 *    drawings) together: the svg covers the tile with a margin around the
 *    page, so a zoomed page is never clipped at the unzoomed page box; the
 *    pointer-to-paper mapping stays exact after zooming.
 * 2. The plain 2D drawing line in Place view explains itself next to its
 *    lined-up siblings.
 * 3. The publish progress button reads Stop while sheets render.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { emptyModel, newIssueDocument, type IssueSet } from '../src/core/index';
import { useStore, projectItems } from '@state/store';
import { SheetView, sheetViewBox, userToPage, zoomViewAt } from '@ui/SheetView';
import { PLACE_ON_ITS_OWN_TITLE, placeMenuLines } from '@ui/navigator/placeMenu';
import { PublishDialog, resetPublishDrafts } from '@ui/issues/PublishDialog';

// A render that never finishes, so the dialog stays on its render step.
vi.mock('@state/issuePublish', async (orig) => ({
  ...(await orig<typeof import('@state/issuePublish')>()),
  renderIssue: vi.fn(() => new Promise(() => {})),
}));

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
  resetPublishDrafts();
});

describe('1. sheet zoom moves the whole page', () => {
  it('the mapping helpers keep the page point under the cursor and invert exactly', () => {
    let v = { k: 1, x: 0, y: 0 };
    const u: [number, number] = [123, 45];
    const before = userToPage(u, v);
    for (let i = 0; i < 5; i++) v = zoomViewAt(v, u, true);
    expect(v.k).toBeCloseTo(1.1 ** 5);
    const after = userToPage(u, v);
    expect(after[0]).toBeCloseTo(before[0]);
    expect(after[1]).toBeCloseTo(before[1]);
    // Any other point: page -> user -> page round-trips.
    const p: [number, number] = [10, 200];
    const back = userToPage([p[0] * v.k + v.x, p[1] * v.k + v.y], v);
    expect(back[0]).toBeCloseTo(10);
    expect(back[1]).toBeCloseTo(200);
  });

  it('the viewBox holds the page with a margin around it', () => {
    const b = sheetViewBox({ width: 420, height: 297 });
    expect(b.x).toBeLessThan(0);
    expect(b.y).toBeLessThan(0);
    expect(b.x + b.w).toBeGreaterThan(420);
    expect(b.y + b.h).toBeGreaterThan(297);
  });

  const setup = () => {
    // jsdom has no SVG geometry: an identity screen matrix maps client px to user units.
    const proto = (window as unknown as { SVGSVGElement: { prototype: Record<string, unknown> } }).SVGSVGElement.prototype;
    const ident = { a: 1, d: 1, inverse: () => ident };
    proto.getScreenCTM = () => ident;
    proto.createSVGPoint = () => {
      const p = { x: 0, y: 0, matrixTransform: () => ({ x: p.x, y: p.y }) };
      return p;
    };
    const sh = s().addSheet('A3', 'Plans');
    const vpId = s().placeItemDrawing(sh, 'space_reference', { rect: { x: 50, y: 50, w: 100, h: 80 } })!;
    s().openSheet(sh);
    useStore.setState({ hover: null, selectedDrawing: null, palette: null });
    const { container } = render(<SheetView sheetId={sh} />);
    const svg = container.querySelector('svg.sheet-svg') as SVGSVGElement;
    const page = svg.querySelector('rect')!;
    return { sh, vpId, svg, page };
  };
  const viewOf = (svg: SVGSVGElement) => {
    const g = svg.firstElementChild as SVGGElement;
    const m = /translate\(([-\d.e]+) ([-\d.e]+)\) scale\(([-\d.e]+)\)/.exec(g.getAttribute('transform') ?? '')!;
    return { g, x: Number(m[1]), y: Number(m[2]), k: Number(m[3]) };
  };

  it('the svg fills the tile and the page is inside the zoom group', () => {
    const { svg, page } = setup();
    expect(svg.style.width).toBe('100%');
    expect(svg.style.height).toBe('100%');
    expect(svg.getAttribute('viewBox')!.split(' ').map(Number)[0]).toBeLessThan(0);
    const { g } = viewOf(svg);
    expect(g.contains(page)).toBe(true);
  });

  it('after a wheel zoom, a press still picks the drawing under it; Reset view restores', () => {
    const { sh, vpId, svg, page } = setup();
    // A3 landscape: paper y 90 is page y 207; page x 100 sits inside 50..150.
    for (let i = 0; i < 4; i++)
      act(() => {
        svg.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, clientX: 300, clientY: 150, bubbles: true, cancelable: true }));
      });
    const v = viewOf(svg);
    expect(v.k).toBeCloseTo(1.1 ** 4);
    // The page point (100, 207) on screen after the zoom.
    const cx = 100 * v.k + v.x;
    const cy = 207 * v.k + v.y;
    fireEvent.pointerDown(page, { button: 0, clientX: cx, clientY: cy, pointerId: 1 });
    fireEvent.pointerUp(svg, { button: 0, clientX: cx, clientY: cy, pointerId: 1 });
    expect(s().selectedDrawing).toEqual({ sheetId: sh, viewportId: vpId });
    fireEvent.click(screen.getByText('Reset view'));
    const r = viewOf(svg);
    expect([r.k, r.x, r.y]).toEqual([1, 0, 0]);
  });
});

describe('2. the plain 2D drawing line in Place view', () => {
  it('carries a title that says it is placed on its own', () => {
    loadDemo();
    const items = projectItems(s());
    expect(items.drawings2d.length).toBeGreaterThan(0);
    const sh = s().addSheet('A3', 'Plans');
    const lines = placeMenuLines(s().model, s().model.sheets[sh], items) as { label?: string; datum?: string; title?: string }[];
    const plain = lines.find((l) => l.label === items.drawings2d[0].name && l.datum === '1:100')!;
    expect(plain).toBeTruthy();
    expect(plain.title).toBe('Placed as a drawing of its own, where you click');
    expect(PLACE_ON_ITS_OWN_TITLE).toBe(plain.title);
  });
});

describe('3. publish progress button', () => {
  it('reads Cancel before the run and Stop while sheets render', () => {
    const m = emptyModel();
    m.views.v1 = { id: 'v1', name: 'Ground', kind: 'plan', levelId: Object.keys(m.levels)[0], scale: 100 };
    m.sheetGroups.da = { id: 'da', name: 'DA', order: 0, numberPrefix: 'DA' };
    m.sheets.s1 = {
      id: 's1', name: 'Site', number: 'DA1', size: 'A1', groupId: 'da',
      viewports: { p1: { id: 'p1', viewId: 'v1', number: '1', sheetRect: { x: 20, y: 60, w: 100, h: 80 } } },
    };
    m.sheetOrder = ['s1'];
    const set: IssueSet = {
      id: 'set', name: 'DA', purposeDefault: 'DA lodgement',
      documents: [newIssueDocument('d1', 'Plans', [{ kind: 'group', groupId: 'da' }])],
    };
    m.issueSets.set = set;
    useStore.setState({ model: m, history: { past: [], future: [] }, issueLedger: 'ready', issues: [] });
    render(<PublishDialog setId="set" />);
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    const go = screen.getByRole('button', { name: 'Publish' });
    expect(go).toBeEnabled();
    act(() => {
      fireEvent.click(go);
    });
    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });
});
