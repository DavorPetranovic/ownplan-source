/**
 * The cut line of a surface (a terrain) is open: every printed section ends it
 * where the surface ends, with no straight line back to its first point. The
 * outline of a cut solid stays closed.
 */
import { describe, expect, it } from 'vitest';
import {
  buildSectionScene,
  createPolygonProfile,
  emptyModel,
  sheetToSvg,
  sheetsToPdf,
  type SceneModel,
  type SectionLine,
} from '../src/core/index';
import { viewDrawingPrims } from '../src/core/export/dxfPrims';

/** A mound under a slab, cut across; `own` = the terrain has its own section pen (its line draws in a group of its own). */
const scene = (own: boolean): SceneModel => {
  const m = emptyModel();
  m.terrains.t1 = {
    id: 't1',
    name: 'Ground',
    boundary: [[0, 0, 0], [10000, 0, 0], [10000, 10000, 0], [0, 10000, 0]],
    points: { p: { id: 'p', position: [5000, 5000, 2000] } },
    contours: {},
    regions: {},
    ...(own ? { sectionDisplay: { penId: 'brown' } } : {}),
  } as unknown as SceneModel['terrains'][string];
  m.pens.brown = { ...Object.values(m.pens)[0], id: 'brown', name: 'Brown', color: '#7c5c2e' };
  const outline = createPolygonProfile(m, [[2000, 2000], [8000, 2000], [8000, 8000], [2000, 8000]], 'P');
  m.extrusions.slab = { id: 'slab', name: 'Slab', type: 'extrudeRegion', outerProfileId: outline, holeProfileIds: [], height: 200, baseOffset: 4000 };
  m.sectionLines.sl = { id: 'sl', name: 'S', a: [-1000, 5000], b: [11000, 5000], side: 1, viewId: 'v' } as SectionLine;
  m.views.v = { id: 'v', name: 'S', kind: 'section', scale: 100, sectionLineId: 'sl' };
  m.sheets.s = { id: 's', name: 'A-1', size: 'A1', viewports: { vp: { id: 'vp', viewId: 'v', sheetRect: { x: 20, y: 60, w: 400, h: 300 } } } } as SceneModel['sheets'][string];
  return m;
};

const chainOf = (m: SceneModel) => {
  const chains = buildSectionScene(m, m.sectionLines.sl).cuts.find((c) => c.solidId === 't1')!.chains;
  expect(chains).toHaveLength(1);
  // It rises over the mound and ends away from where it starts.
  expect(chains[0].length).toBeGreaterThan(2);
  return chains[0];
};

describe.each([['in the cut ink', false], ['in its own pen', true]])('an open cut line %s', (_, own) => {
  it('ends where the ground ends in the SVG', () => {
    const m = scene(own);
    const n = chainOf(m).length;
    const svg = sheetToSvg(m, 's');
    const heavy = [...svg.matchAll(/<g stroke="[^"]*" stroke-width="0.35" fill="none"[^>]*>(.*?)<\/g>/gs)].flatMap((g) => [...g[1].matchAll(/<path d="([^"]*)"/g)].map((p) => p[1]));
    const open = heavy.filter((d) => !d.endsWith('Z'));
    expect(open).toHaveLength(1);
    const pts = open[0].split(/[ML]/).slice(1);
    expect(pts).toHaveLength(n);
    expect(pts[0]).not.toBe(pts[n - 1]);
    // The slab's outline is still closed.
    expect(heavy.filter((d) => d.endsWith('Z'))).toHaveLength(1);
  });

  it('ends where the ground ends in the PDF', () => {
    const m = scene(own);
    const n = chainOf(m).length;
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, ['s']));
    const paths = pdf.split(/ m\r?\n/).map((p) => p.split(/\r?\n/));
    // A path of the chain's length, stroked without being closed first.
    const open = paths.filter((p) => p.slice(0, n - 1).every((l) => l.endsWith(' l')) && p[n - 1] === 'S');
    expect(open.length).toBeGreaterThan(0);
  });

  it('is an open polyline in the DXF', () => {
    const m = scene(own);
    const chain = chainOf(m);
    const prims = viewDrawingPrims(m, m.views.v)!;
    const line = prims.strokes.filter((s) => s.weight === 0.35 && s.pts.length === chain.length && s.pts[0][0] === chain[0][0]);
    expect(line).toHaveLength(1);
    expect(line[0].closed ?? false).toBe(false);
  });
});
