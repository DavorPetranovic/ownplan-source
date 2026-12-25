// @vitest-environment jsdom
/**
 * Crops take Add area / Subtract area like a fill: the underlay palette starts
 * the shared region draw on a `referenceCrop` target (off, with the reason,
 * while a vector underlay's frame is unknown); the drawing palette starts it on
 * a `drawingCrop` target, and the sheet draws it with the shared steps and HUD
 * (a rectangle here), its paper points landing in the crop's model coordinates.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { useStore } from '@state/store';
import { renderPalette } from '@ui/selection/palettes';
import { ReferenceActions } from '@ui/palette/ReferenceActions';
import { SheetView } from '@ui/SheetView';
import { emptyModel, LEVEL_0_ID, type Reference } from '@core/index';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});
const s = () => useStore.getState();

const withUnderlay = (r: Reference) => {
  const m = emptyModel();
  m.references[r.id] = r;
  useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, hiddenLayerIds: {} });
};

describe('underlay palette: Add area / Subtract area', () => {
  it('starts the shared region draw on the underlay crop', () => {
    withUnderlay({ id: 'img', name: 'Photo', kind: 'image', image: { mime: 'image/png', data: '', width: 10, height: 10 } });
    render(<ReferenceActions referenceId="img" />);
    const add = screen.getByRole('button', { name: 'Add area' });
    expect(add).toBeEnabled();
    expect(add.getAttribute('title')).toBe('Add area: draw a shape overlapping the underlay to merge it in');
    fireEvent.click(add);
    expect(s().draw?.mode).toBe('regionAdd');
    expect(s().draw?.regionTarget).toEqual({ kind: 'referenceCrop', id: 'img' });
    cleanup();
    render(<ReferenceActions referenceId="img" />);
    const sub = screen.getByRole('button', { name: 'Subtract area' });
    expect(sub.getAttribute('title')).toBe('Subtract area: draw a shape overlapping the underlay to carve it out');
    fireEvent.click(sub);
    expect(s().draw?.mode).toBe('regionSubtract');
  });

  it('is off with the reason while a vector underlay has no crop and its drawing is not read', () => {
    withUnderlay({ id: 'dxf', name: 'Survey', kind: 'dxf', placement: { x: 0, y: 0, scale: 1, rotation: 0 } });
    render(<ReferenceActions referenceId="dxf" />);
    for (const name of ['Add area', 'Subtract area']) {
      const b = screen.getByRole('button', { name });
      expect(b).toBeDisabled();
      expect(b.getAttribute('title')).toBe('The underlay has not loaded yet');
    }
  });
});

describe('drawing palette and sheet: Add area / Subtract area', () => {
  const setup = () => {
    const m = emptyModel();
    m.edges.e1 = { id: 'e1', start: [0, 0], end: [5000, 0] };
    m.edges.e2 = { id: 'e2', start: [0, 0], end: [0, 3000] };
    m.edges.e3 = { id: 'e3', start: [5000, 0], end: [5000, 3000] };
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, hiddenLayerIds: {} });
    const viewId = s().addView('plan', 'Plan', { levelId: LEVEL_0_ID, scale: 100 });
    const sheetId = s().addSheet('A1');
    const vpId = s().addViewport(sheetId, viewId, { x: 20, y: 60, w: 50, h: 30 })!;
    return { sheetId, vpId };
  };

  it('the drawing palette starts the shared region draw on the drawing crop', () => {
    const { sheetId, vpId } = setup();
    s().openPalette({ kind: 'drawing', sheetId, id: vpId }, 0, 0);
    render(<>{renderPalette(s().palette!)}</>);
    const add = screen.getByRole('button', { name: 'Add area' });
    expect(add.getAttribute('title')).toBe('Add area: draw a shape overlapping the drawing to merge it in');
    fireEvent.click(screen.getByRole('button', { name: 'Subtract area' }));
    expect(s().draw?.mode).toBe('regionSubtract');
    expect(s().draw?.regionTarget).toEqual({ kind: 'drawingCrop', sheetId, viewportId: vpId });
    expect(s().sheetTool).toBeNull();
  });

  it('the sheet draws it: HUD, a rectangle by two clicks on the paper, the crop in model coordinates', () => {
    // jsdom has no SVG geometry: an identity screen matrix maps client px to page mm.
    const proto = (window as unknown as { SVGSVGElement: { prototype: Record<string, unknown> } }).SVGSVGElement.prototype;
    const ident = { a: 1, d: 1, inverse: () => ident };
    proto.getScreenCTM = () => ident;
    proto.createSVGPoint = () => {
      const p = { x: 0, y: 0, matrixTransform: () => ({ x: p.x, y: p.y }) };
      return p;
    };
    const { sheetId, vpId } = setup();
    s().openSheet(sheetId);
    const { container } = render(<SheetView sheetId={sheetId} />);
    const svg = container.querySelector('svg.sheet-svg') as SVGSVGElement;
    act(() => s().startRegionSubtract({ kind: 'drawingCrop', sheetId, viewportId: vpId }));
    // The HUD is the shared draw HUD, on the sheet.
    expect(screen.getByText('Subtract area')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Rectangle' }));
    expect(s().draw?.shape).toBe('rectangle');
    // A1 is 594 mm high: paper (60, 50) is page (60, 544), paper (80, 100) page (80, 494).
    const at = (x: number, y: number) => ({ clientX: x, clientY: y, detail: 1 });
    fireEvent.pointerMove(svg, at(60, 544));
    fireEvent.click(svg, at(60, 544));
    expect(s().draw?.points).toEqual([[4000, -1000]]);
    fireEvent.pointerMove(svg, at(80, 494));
    expect(container.querySelector('[data-testid="sheet-region-draw"] polygon')).not.toBeNull();
    fireEvent.click(svg, at(80, 494));
    expect(s().draw).toBeNull();
    const clip = s().model.sheets[sheetId].viewports[vpId].clip!;
    expect(Math.max(...clip.outer.map((p) => p[0]))).toBeCloseTo(4000, 6);
    expect(Math.min(...clip.outer.map((p) => p[1]))).toBeCloseTo(0, 6);
  });

  it('Escape on the sheet cancels the draw and keeps the sheet open', () => {
    const { sheetId, vpId } = setup();
    s().openSheet(sheetId);
    render(<SheetView sheetId={sheetId} />);
    act(() => s().startRegionAdd({ kind: 'drawingCrop', sheetId, viewportId: vpId }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(s().draw).toBeNull();
    expect(s().activeSheetId).toBe(sheetId);
  });
});
