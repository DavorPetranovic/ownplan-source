/**
 * Roof parts in print (v90, gap G04): the roof plan prints the fascia and
 * gutter edges, the downpipes and the skylight holes, and a floor plan prints
 * the downpipes, from one resolver (`roofPlanPrint`) in both sheet emitters.
 */
import { describe, expect, it } from 'vitest';
import {
  emptyModel,
  insertRoofDemo,
  patchRoof,
  roofPartsSegments,
  roofPlanPrint,
  roofPlanSymbol,
  sheetToSvg,
  sheetsToPdf,
  siteScheduleTable,
  ROOF_PRINT_WEIGHTS,
  type SceneModel,
  type View,
} from '../src/core/index';

const PARTS = {
  fascia: { depth: 200, thickness: 25 },
  gutter: { profile: 'quad' as const, size: 125 },
  downpipes: [
    { id: 'dp1', at: [-450, -450] as [number, number] },
    { id: 'dp2', at: [12450, 6450] as [number, number] },
  ],
  openings: [{ id: 'sk', at: [9000, 1500] as [number, number], width: 780, length: 980 }],
};

/** The ?demo=roof house on an A1 sheet, with or without its parts. */
const sheet = (view: Partial<View>, parts: boolean): { m: SceneModel; roofId: string; sheetId: string } => {
  const m = emptyModel();
  const { roofId } = insertRoofDemo(m);
  if (parts) patchRoof(m, roofId, PARTS);
  m.views['view-rp'] = { id: 'view-rp', name: 'Plan', kind: 'plan', levelId: 'level-0', scale: 100, ...view };
  m.sheets['sheet-rp'] = {
    id: 'sheet-rp',
    name: 'A-201',
    size: 'A1',
    viewports: { vp1: { id: 'vp1', viewId: 'view-rp', sheetRect: { x: 40, y: 60, w: 600, h: 450 } } },
    titleBlock: { project: 'Roofs', drawingNo: 'A-201' },
  };
  return { m, roofId, sheetId: 'sheet-rp' };
};

const pdfText = (m: SceneModel, sheetId: string): string => Buffer.from(sheetsToPdf(m, [sheetId])).toString('latin1');
const svgMoves = (svg: string): number => (svg.match(/M-?\d/g) ?? []).length;
const pdfMoves = (pdf: string): number => (pdf.match(/ m(?=[ \n])/g) ?? []).length;

describe('roof parts on the roof plan', () => {
  it('prints the same part segments in SVG and PDF', () => {
    const on = sheet({ roofPlan: true }, true);
    const off = sheet({ roofPlan: true }, false);
    const sym = roofPlanSymbol(on.m, on.m.roofs![on.roofId], 100);
    const segs = roofPartsSegments(sym.parts!);
    // Fascia and gutter edges on the five pitched eaves, two 16-sided downpipes, one hole with its diagonals.
    expect(segs.trim).toHaveLength(10);
    expect(segs.downpipe).toHaveLength(32);
    expect(segs.opening).toHaveLength(6);
    const layer = roofPlanPrint(on.m, on.m.views['view-rp'], 'level-0', 100, null);
    expect(layer.strokes.find((s) => s.weight === ROOF_PRINT_WEIGHTS.downpipe)!.segments).toHaveLength(32);
    // The skylight's hole also splits its face outline: count the whole layer difference.
    const count = (m: SceneModel) =>
      roofPlanPrint(m, m.views['view-rp'], 'level-0', 100, null).strokes.reduce((n, s) => n + s.segments.length, 0);
    const expected = count(on.m) - count(off.m);
    expect(expected).toBe(10 + 32 + 6);
    expect(svgMoves(sheetToSvg(on.m, on.sheetId)) - svgMoves(sheetToSvg(off.m, off.sheetId))).toBe(expected);
    expect(pdfMoves(pdfText(on.m, on.sheetId)) - pdfMoves(pdfText(off.m, off.sheetId))).toBe(expected);
  });

  it('prints the downpipes on the floor plan in both emitters', () => {
    const on = sheet({}, true);
    const layer = roofPlanPrint(on.m, on.m.views['view-rp'], 'level-0', 100, null);
    const pipes = layer.strokes.find((s) => s.weight === ROOF_PRINT_WEIGHTS.downpipe)!;
    expect(pipes.segments).toHaveLength(32);
    // Only the downpipes change the floor plan's roof layer.
    const bare = sheet({}, false);
    const bareLayer = roofPlanPrint(bare.m, bare.m.views['view-rp'], 'level-0', 100, null);
    expect(layer.strokes.length - bareLayer.strokes.length).toBe(1);
    const svg = sheetToSvg(on.m, on.sheetId);
    expect(svg).toContain(`stroke-width="${ROOF_PRINT_WEIGHTS.downpipe}" fill="none"><path`);
    const pdf = pdfText(on.m, on.sheetId);
    expect(pdf).toContain(`${((ROOF_PRINT_WEIGHTS.downpipe * 72) / 25.4).toFixed(3)} w`);
  });
});

describe('roof catchment schedule', () => {
  it('lists the area each downpipe drains under its roof', () => {
    const { m } = sheet({}, true);
    const t = siteScheduleTable(m, 'roofCatchment');
    expect(t.rows.map((r) => r[0].trim())).toEqual(['Demo roof', 'DP1', 'DP2']);
    const [roof, a, b] = t.rows.map((r) => Number(r[1]));
    expect(a + b).toBeCloseTo(roof, 0);
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(0);
  });
});
