// @vitest-environment jsdom
/**
 * Fix round 25, sheet group:
 * 1. A plan drawing's frame holds its annotations: planContentBounds folds in
 *    printed text (with its extent) and dimensions, so a note outside the
 *    linework is no longer cut off by the frame in the issued SVG.
 * 2. A drawing palette never covers the sheet tile's bottom bar: placePalette
 *    flips above the click point and stays inside the viewport.
 * 3. Move to sheet targets are a menu labelled 'Move to sheet'.
 */
import './ui/indexedDBStub';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';

import {
  emptyModel,
  createPolygonProfile,
  makeId,
  planContentBounds,
  planPlacementOrigin,
  sheetToSvg,
  textAdvance,
  viewNaturalPaperSize,
  type SceneModel,
  type Id,
  type TextAnno,
} from '../src/core/index';
import { ContextPalette, placePalette, PALETTE_OFFSET } from '@ui/ContextPalette';
import { useStore } from '@state/store';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

/** A 5000 x 3000 solid on level-0, a 1:100 plan view and an A1 sheet showing it. */
const sheetModel = (): { m: SceneModel; sheetId: Id; viewId: Id } => {
  const m = emptyModel();
  const pid = createPolygonProfile(m, [[0, 0], [5000, 0], [5000, 3000], [0, 3000]], 'P');
  const exId = makeId('extrusion');
  m.extrusions[exId] = { id: exId, name: 'S', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 3000 };
  const viewId = makeId('view');
  m.views[viewId] = { id: viewId, name: 'Plan', kind: 'plan', levelId: 'level-0', scale: 100 };
  const sheetId = makeId('sheet');
  m.sheets[sheetId] = {
    id: sheetId,
    name: 'A-101',
    size: 'A1',
    viewports: { vp1: { id: 'vp1', viewId, sheetRect: { x: 20, y: 60, w: 500, h: 350 } } },
    titleBlock: { project: 'Test House', drawingNo: 'A-101' },
  };
  return { m, sheetId, viewId };
};

const addNote = (m: SceneModel, at: [number, number], text: string) => {
  const t: TextAnno = { id: makeId('anno'), kind: 'text', position: at, text, levelId: 'level-0' };
  m.annotations[t.id] = t;
  return t;
};

describe('plan drawing frame holds its annotations', () => {
  it('a text left of the linework extends the content bounds by its printed extent', () => {
    const { m, viewId } = sheetModel();
    const before = planContentBounds(m, 'level-0', m.views[viewId])!;
    expect(before.min[0]).toBe(0);
    addNote(m, [-3400, 1500], '123 Sample Street');
    const b = planContentBounds(m, 'level-0', m.views[viewId])!;
    // Centred on x = -3400: half the text runs further left than the anchor.
    expect(b.min[0]).toBeLessThan(-3400);
    expect(b.max[0]).toBe(5000);
    expect(planPlacementOrigin(m, m.views[viewId])![0]).toBe(b.min[0]);
    // The dropped frame grows to hold it.
    const page = { width: 841, height: 594 };
    const narrow = viewNaturalPaperSize(sheetModel().m, sheetModel().m.views[viewId] ?? m.views[viewId], page);
    expect(viewNaturalPaperSize(m, m.views[viewId], page).w).toBeGreaterThan(narrow.w);
  });

  it('a dimension outside the linework extends the content bounds', () => {
    const { m, viewId } = sheetModel();
    const id = makeId('anno');
    // Measures the top edge, its line offset 1500 mm above the solid.
    m.annotations[id] = { id, kind: 'dimension', dimType: 'aligned', a: { point: [0, 3000] }, b: { point: [5000, 3000] }, offset: 1500 };
    const b = planContentBounds(m, 'level-0', m.views[viewId]);
    expect(b).not.toBeNull();
    expect(b!.max[1]).toBeGreaterThan(3000);
  });

  it('the exported SVG draws the note inside the drawing frame', () => {
    const { m, sheetId } = sheetModel();
    addNote(m, [-3400, 1500], '123 Sample Street');
    const svg = sheetToSvg(m, sheetId);
    const match = svg.match(/<text x="([-\d.]+)" y="[-\d.]+" text-anchor="middle"[^>]*>123 Sample Street<\/text>/);
    expect(match).not.toBeNull();
    const x = Number(match![1]);
    // The note's printed advance (Helvetica AFM) at its paper height: its left end stays right of the frame's left edge (x = 20).
    const halfWidth = 0.5 * textAdvance('123 Sample Street', {}, 2.5);
    expect(x - halfWidth).toBeGreaterThanOrEqual(20 - 1e-3);
  });
});

describe('palette placement keeps clear of the tile bar', () => {
  const vp = { w: 1280, h: 820 };
  const size = { w: 240, h: 276 };

  it('opens below-right of the point when nothing is in the way', () => {
    expect(placePalette({ x: 100, y: 100 }, size, vp, [])).toEqual({ x: 100, y: 100 });
  });

  it('flips above the point when it would cover the bar', () => {
    const bar = { left: 300, top: 440, right: 500, bottom: 470 }; // Reset view / Place view
    const p = placePalette({ x: 320, y: 325 }, size, vp, [bar]);
    expect(p.x).toBe(320);
    expect(p.y + PALETTE_OFFSET + size.h).toBeLessThanOrEqual(325);
    const bottom = p.y + PALETTE_OFFSET + size.h;
    expect(bottom <= bar.top || p.y + PALETTE_OFFSET >= bar.bottom).toBe(true);
  });

  it('in a tile smaller than the palette, moves to the nearest spot clear of header and bar', () => {
    // Browser case: a 174 x 166 px sheet tile, header controls at the top, bar at the bottom.
    const avoid = [
      { left: 664, top: 257, right: 769, bottom: 287 },
      { left: 877, top: 258, right: 953, bottom: 286 },
      { left: 725, top: 384, right: 822, bottom: 421 },
      { left: 821, top: 384, right: 918, bottom: 421 },
    ];
    const p = placePalette({ x: 752, y: 356 }, size, vp, avoid);
    const r = { left: p.x + PALETTE_OFFSET, top: p.y + PALETTE_OFFSET, right: p.x + PALETTE_OFFSET + size.w, bottom: p.y + PALETTE_OFFSET + size.h };
    for (const a of avoid) expect(r.left < a.right && a.left < r.right && r.top < a.bottom && a.top < r.bottom).toBe(false);
    expect(r.right).toBeLessThanOrEqual(vp.w);
    expect(r.bottom).toBeLessThanOrEqual(vp.h);
  });

  it('stays inside the viewport near its right and bottom edges', () => {
    const p = placePalette({ x: 1270, y: 810 }, size, vp, []);
    expect(p.x + PALETTE_OFFSET + size.w).toBeLessThanOrEqual(vp.w);
    expect(p.y + PALETTE_OFFSET + size.h).toBeLessThanOrEqual(vp.h);
    expect(p.y + PALETTE_OFFSET).toBeGreaterThanOrEqual(0);
  });
});

describe('Move to sheet targets', () => {
  it('render as a menu labelled Move to sheet with one menu item per other sheet', async () => {
    const { m, sheetId } = sheetModel();
    const other = makeId('sheet');
    m.sheets[other] = { id: other, name: 'Sheet 2', size: 'A1', viewports: {}, titleBlock: {} } as unknown as SceneModel['sheets'][string];
    m.sheetOrder = [sheetId, other];
    useStore.setState({ model: m, palette: { target: { kind: 'drawing', sheetId, id: 'vp1' }, x: 100, y: 100 } });
    render(<ContextPalette />);
    await userEvent.click(screen.getByRole('button', { name: /Move to sheet/ }));
    const menu = screen.getByRole('menu', { name: 'Move to sheet' });
    expect(menu).toBeInTheDocument();
    const items = screen.getAllByRole('menuitem');
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent('Sheet 2');
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  });
});
