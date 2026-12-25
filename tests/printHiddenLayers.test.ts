/**
 * Plan print leaves out walls and terrain outlines on the view's hidden layers, as the canvas does
 * (stairs, beams, roofs and annotations already did). Found reproducing an Archicad site plan:
 * every storey's walls printed through a drawing whose layer set hides them.
 */
import { describe, expect, it } from 'vitest';
import { createWall, emptyModel, makeId, sheetToSvg, sheetsToPdf, viewToDxf, type Id, type SceneModel } from '@core/index';

const sheetOf = (m: SceneModel): { sheetId: Id; viewId: Id } => {
  const viewId = makeId('view');
  m.views[viewId] = { id: viewId, name: 'Plan', kind: 'plan', levelId: 'level-0', scale: 100 };
  const sheetId = makeId('sheet');
  m.sheets[sheetId] = { id: sheetId, name: 'A-101', size: 'A1', viewports: { vp1: { id: 'vp1', viewId, sheetRect: { x: 20, y: 60, w: 700, h: 500 } } } };
  return { sheetId, viewId };
};
const pdfOf = (m: SceneModel, sheetId: Id): string => new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId]));

/** A model with a kept wall, plus (optionally) a second wall and a terrain on a layer the view hides. */
const build = (withHidden: boolean) => {
  const m = emptyModel();
  createWall(m, [[0, 0], [6000, 0]], 'Kept', { thickness: 200 });
  const layerId = 'layer-other';
  m.layers[layerId] = { id: layerId, name: 'Other storey walls' };
  if (withHidden) {
    const w = createWall(m, [[0, 3000], [6000, 3000]], 'Hidden', { thickness: 200 });
    m.walls[w].layerId = layerId;
  }
  const { sheetId, viewId } = sheetOf(m);
  m.views[viewId].hiddenLayers = [layerId];
  return { m, sheetId, viewId };
};

describe('plan print and hidden layers', () => {
  it('a wall on a hidden layer prints nothing in the SVG or the PDF', () => {
    const a = build(true);
    const b = build(false);
    // Same drawing as the model without that wall (ids differ, so compare the stroke geometry).
    const strokes = (s: string) => (s.match(/<path d="[^"]*"/g) ?? []).sort();
    expect(strokes(sheetToSvg(a.m, a.sheetId))).toEqual(strokes(sheetToSvg(b.m, b.sheetId)));
    const ops = (s: string) => s.split('\n').filter((l) => / [ml]$/.test(l)).sort();
    expect(ops(pdfOf(a.m, a.sheetId))).toEqual(ops(pdfOf(b.m, b.sheetId)));
  });

  it('shows the wall again when its layer is visible', () => {
    const a = build(true);
    a.m.views[a.viewId].hiddenLayers = [];
    const b = build(false);
    expect(pdfOf(a.m, a.sheetId).length).toBeGreaterThan(pdfOf(b.m, b.sheetId).length);
  });
});

describe('DXF plan export and hidden layers', () => {
  it('leaves out a wall and a terrain on a hidden layer, as the SVG and PDF do', () => {
    const terrainOn = (m: SceneModel, layerId?: string) => {
      m.terrains.t = {
        id: 't',
        name: 'Site',
        boundary: [
          [-2000, -2000, 0],
          [8000, -2000, 0],
          [8000, 6000, 0],
          [-2000, 6000, 0],
        ],
        points: {},
        contours: {},
        regions: {},
        ...(layerId ? { layerId } : {}),
      };
    };
    const a = build(true);
    terrainOn(a.m, 'layer-other');
    const b = build(false);
    const shown = build(true);
    terrainOn(shown.m, 'layer-other');
    shown.m.views[shown.viewId].hiddenLayers = [];
    const entities = (s: string) => s.split(/\r?\n/).filter((l) => l === 'LWPOLYLINE' || l === 'LINE' || l === 'HATCH' || l === 'POLYLINE').length;
    expect(entities(viewToDxf(a.m, a.m.views[a.viewId]))).toBe(entities(viewToDxf(b.m, b.m.views[b.viewId])));
    expect(entities(viewToDxf(shown.m, shown.m.views[shown.viewId]))).toBeGreaterThan(entities(viewToDxf(b.m, b.m.views[b.viewId])));
  });
});
