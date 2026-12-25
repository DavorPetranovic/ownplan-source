// @vitest-environment jsdom
/**
 * Drawings on sheets take the scale their view resolves to (round 16 retest,
 * K-44 A): a view following a view preset with scale 200 places, labels,
 * renders and exports at 1:200 even though its own scale is 100, and editing
 * the preset's scale moves every drawing of it. Also: Move to sheet on the
 * drawing action palette lists the other sheets and is one undo step.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import {
  emptyModel,
  drawingScaleOf,
  drawingTitleLine,
  planPlacementOrigin,
  placeModelPointOnPaper,
  sheetToSvg,
  sheetsToPdf,
  viewNaturalPaperSize,
  viewportBoundaryModelRing,
  viewportBoundaryPaperRings,
  sheetTextTokens,
  type SceneModel,
} from '../src/core/index';
import { setDrawingAlign } from '../src/core/doc/ops';
import { useStore } from '@state/store';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { DrawingActions } from '@ui/palette/DrawingActions';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});
const s = () => useStore.getState();

/** One 10 x 6 m box on level 0; vMan is manual 1:100, vPre follows a 1:200 preset with own scale 100. */
const fixture = (): SceneModel => {
  const m = emptyModel();
  const edge = (id: string, a: [number, number], b: [number, number]) => (m.edges[id] = { id, start: a, end: b });
  edge('e1', [0, 0], [10000, 0]);
  edge('e2', [10000, 0], [10000, 6000]);
  edge('e3', [10000, 6000], [0, 6000]);
  edge('e4', [0, 6000], [0, 0]);
  m.viewPresets.p200 = { id: 'p200', name: 'Plans 1:200', settings: { scale: 200 } };
  m.views.vMan = { id: 'vMan', name: 'Manual', kind: 'plan', levelId: 'level-0', scale: 100 };
  m.views.vPre = { id: 'vPre', name: 'Preset', kind: 'plan', levelId: 'level-0', scale: 100, settingsMode: 'preset', viewPresetId: 'p200' };
  m.sheets.s1 = { id: 's1', name: 'Plans', number: '1', size: 'A1', viewports: {} };
  m.sheets.s2 = { id: 's2', name: 'More', number: '2', size: 'A1', viewports: {} };
  m.sheetOrder = ['s1', 's2'];
  return m;
};

const load = (m: SceneModel = fixture()) => useStore.setState({ model: m, history: { past: [], future: [] } });

/** The SVG x of the box's far corner (10000, 0) for a drawing placed at `rect`. */
const farCornerX = (m: SceneModel, viewId: string, rect: { x: number; y: number; w: number; h: number }, scale: number) =>
  placeModelPointOnPaper([10000, 0], planPlacementOrigin(m, m.views[viewId])!, scale, rect)[0];

describe('drawings follow their view preset scale', () => {
  it('places, frames and labels at the preset scale, not the view\'s own', () => {
    load();
    const man = s().addDrawing('s1', 'vMan')!;
    const pre = s().addDrawing('s1', 'vPre')!;
    const m = s().model;
    const sheet = m.sheets.s1;
    expect(drawingScaleOf(m, sheet, sheet.viewports[pre])).toBe(200);
    expect(drawingScaleOf(m, sheet, sheet.viewports[man])).toBe(100);
    // The frame hugs the content at 1:200: content half the size of the 1:100 frame.
    const PAD = 8;
    const a = sheet.viewports[man].sheetRect;
    const b = sheet.viewports[pre].sheetRect;
    expect(b.w - PAD).toBeCloseTo((a.w - PAD) / 2, 6);
    expect(b.h - PAD).toBeCloseTo((a.h - PAD) / 2, 6);
    expect(viewNaturalPaperSize(m, m.views.vPre, { width: 841, height: 594 }).w).toBeCloseTo(10000 / 200 + PAD, 6);
    expect(drawingTitleLine(m, sheet, sheet.viewports[pre], undefined, ' · ', 'A1')).toContain('1:200 @ A1');
    // {{Scale}} / {{Scales}} title-block fields read the resolved scale too.
    // Store models are frozen in tests (incremental scale stage 4): a copy carries the extra drawing.
    const s2 = { ...m.sheets.s2, viewports: { ...m.sheets.s2.viewports, only: { id: 'only', viewId: 'vPre', sheetRect: { x: 10, y: 10, w: 100, h: 80 }, number: '1' } } };
    const fields = sheetTextTokens({ ...m, sheets: { ...m.sheets, s2 } }, s2, 'A1');
    expect(fields.Scale).toBe('1:200');
    expect(fields.Scales).toBe('1:200 @ A1');
  });

  it('renders the drawing at 1:200 in SVG and PDF', () => {
    const m = fixture();
    const rect = { x: 20, y: 20, w: 200, h: 150 };
    m.sheets.s1.viewports.d = { id: 'd', viewId: 'vPre', sheetRect: rect, number: '1' };
    const svg = sheetToSvg(m, 's1');
    const x200 = farCornerX(m, 'vPre', rect, 200).toFixed(3);
    const x100 = farCornerX(m, 'vPre', rect, 100).toFixed(3);
    expect(svg).toContain(`L${x200} `);
    expect(svg).not.toContain(`L${x100} `);
    expect(svg).toContain('1:200');
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, ['s1']));
    expect(pdf).toContain(`${(farCornerX(m, "vPre", rect, 200) * PT).toFixed(2)} `);
    expect(pdf).not.toContain(`${(farCornerX(m, "vPre", rect, 100) * PT).toFixed(2)} `);
  });

  it('crop boundaries convert paper and model at the preset scale', () => {
    const m = fixture();
    const rect = { x: 0, y: 0, w: 40, h: 20 };
    const vp = { id: 'd', viewId: 'vPre', sheetRect: rect, number: '1' };
    const ring = viewportBoundaryModelRing(m, m.views.vPre, vp)!;
    // A 40 paper-mm wide frame covers 8000 model-mm at 1:200.
    expect(ring[1][0] - ring[0][0]).toBeCloseTo(8000, 6);
    const origin = planPlacementOrigin(m, m.views.vPre)!;
    const rings = viewportBoundaryPaperRings(m, m.views.vPre, { ...vp, clip: { outer: ring, holes: [] } }, origin)!;
    expect(rings[0][1][0] - rings[0][0][0]).toBeCloseTo(40, 6);
  });

  it('changing the preset\'s scale updates every drawing of it', () => {
    load();
    const pre = s().addDrawing('s1', 'vPre')!;
    s().updateViewPreset('p200', { settings: { scale: 50 } });
    const m = s().model;
    expect(drawingScaleOf(m, m.sheets.s1, m.sheets.s1.viewports[pre])).toBe(50);
    expect(drawingTitleLine(m, m.sheets.s1, m.sheets.s1.viewports[pre])).toContain('1:50');
  });

  it('a lined-up 2D drawing standing alone keeps the plan drawing\'s resolved scale', () => {
    const m = fixture();
    const vps = m.sheets.s1.viewports;
    vps.host = { id: 'host', viewId: 'vPre', sheetRect: { x: 10, y: 10, w: 100, h: 80 }, number: '1' };
    vps.item = { id: 'item', viewId: '', itemId: 'ref', sheetRect: { x: 10, y: 10, w: 100, h: 80 }, number: '2', alignWith: 'host' };
    expect(drawingScaleOf(m, m.sheets.s1, vps.item)).toBe(200);
    expect(setDrawingAlign(m, 's1', 'item', null)).toBe(true);
    expect(vps.item.scale).toBe(200);
  });

  it('removing the plan drawing leaves its lined-up 2D drawing at the resolved scale', () => {
    const m = fixture();
    const vps = m.sheets.s1.viewports;
    vps.host = { id: 'host', viewId: 'vPre', sheetRect: { x: 10, y: 10, w: 100, h: 80 }, number: '1' };
    vps.item = { id: 'item', viewId: '', itemId: 'ref', sheetRect: { x: 10, y: 10, w: 100, h: 80 }, number: '2', alignWith: 'host' };
    load(m);
    s().removeViewport('s1', 'host');
    const item = s().model.sheets.s1.viewports.item;
    expect(item.alignWith).toBeUndefined();
    expect(item.scale).toBe(200);
  });
});

const PT = 72 / 25.4;

describe('drawing palette: Move to sheet', () => {
  it('lists the other sheets and moves the drawing in one undo step', () => {
    load();
    const id = s().addDrawing('s1', 'vMan')!;
    const palette = { target: { kind: 'drawing' as const, sheetId: 's1', id }, x: 0, y: 0 };
    s().openPalette(palette.target, 0, 0);
    render(<DrawingActions palette={palette} />);
    expect(screen.queryByRole('menu', { name: 'Move to sheet' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Move to sheet' }));
    const items = screen.getAllByRole('menuitem');
    // Only the other sheet is offered, never the drawing's own.
    expect(items.map((b) => b.textContent)).toEqual(['2 More']);
    const before = structuredClone(s().model);
    const past = s().history.past.length;
    fireEvent.click(items[0]);
    expect(s().model.sheets.s1.viewports[id]).toBeUndefined();
    expect(s().model.sheets.s2.viewports[id]?.viewId).toBe('vMan');
    expect(s().history.past.length).toBe(past + 1);
    expect(s().palette).toBeNull();
    s().undo();
    expect(s().model).toEqual(before);
  });

  it('offers no Move to sheet when the project has one sheet', () => {
    const m = fixture();
    delete m.sheets.s2;
    m.sheetOrder = ['s1'];
    load(m);
    const id = s().addDrawing('s1', 'vMan')!;
    render(<DrawingActions palette={{ target: { kind: 'drawing', sheetId: 's1', id }, x: 0, y: 0 }} />);
    expect(screen.queryByRole('button', { name: 'Move to sheet' })).toBeNull();
  });
});
