/**
 * Display order in print (v106, Dev Note 78e75d34): with an order set, each
 * stacked element prints as one unit (background, then hatch and outline or
 * leaders, then text) at its place: behind the model after the plan's fills,
 * in front of it after the annotations. SVG, PDF and DXF draw the units in the
 * same sequence; a plan with no order prints through the plain path.
 */
import { describe, expect, it } from 'vitest';
import {
  annoStackOn,
  annoStackPrint,
  annotationPrintSet,
  applyStackOrder,
  createFilledRegion,
  createWall,
  emptyModel,
  makeId,
  planPrintEdges,
  planUnderlayPrint,
  reorderStack,
  sheetToSvg,
  sheetsToPdf,
  viewToDxf,
  LEVEL_0_ID,
  type Fill,
  type Id,
  type SceneModel,
  type TextAnno,
  type View,
} from '@core/index';

const view: View = { id: 'v', name: 'Plan', kind: 'plan', levelId: LEVEL_0_ID, scale: 100 };

/** Two overlapping regions in strong, distinct colours (solid, so print keeps them opaque). */
const plan = () => {
  const m = emptyModel();
  const fill = (id: string, color: string, extra: Partial<Fill> = {}): string => {
    m.fills[id] = { id, name: id, pattern: 'solid', color, opacity: 1, ...extra } as Fill;
    return id;
  };
  const red = createFilledRegion(m, [[0, 0], [3_000, 0], [3_000, 3_000], [0, 3_000]], 'Red', { fillId: fill('f-red', '#ff0000') });
  const blue = createFilledRegion(m, [[1_000, 1_000], [4_000, 1_000], [4_000, 4_000], [1_000, 4_000]], 'Blue', { fillId: fill('f-blue', '#0000ff') });
  return { m, red, blue, fill };
};

const reorder = (m: SceneModel, kind: 'region' | 'text' | 'polyline', id: Id, op: 'front' | 'back') =>
  applyStackOrder(m, reorderStack(m, [{ kind, id }], op, { levelId: LEVEL_0_ID }));

const sheetOf = (m: SceneModel): Id => {
  m.views[view.id] = view;
  const sheetId = makeId('sheet');
  m.sheets[sheetId] = { id: sheetId, name: 'A-101', size: 'A1', viewports: { vp1: { id: 'vp1', viewId: view.id, sheetRect: { x: 20, y: 60, w: 700, h: 500 } } } };
  return sheetId;
};

describe('units', () => {
  it('a region with a hatched background prints background, hatch, then outline', () => {
    const { m, red, blue, fill } = plan();
    m.filledRegions[red].fillId = fill('f-hatch', '#00aa00', { pattern: 'hatch45', background: '#ffff00' });
    reorder(m, 'region', red, 'front');
    const { above, below } = annoStackPrint(m, view, LEVEL_0_ID, null, 100);
    expect(below.map((u) => u.ref.id)).toEqual([blue]);
    expect(above.map((u) => u.ref.id)).toEqual([red]);
    const u = above.find((x) => x.ref.id === red)!;
    expect(u.fills.map((f) => f.color)).toEqual(['#ffff00']);
    expect(u.strokes[0].color).toBe('#00aa00'); // the hatch first
    expect(u.strokes.length).toBeGreaterThan(1); // then the outline
    // The plain passes leave the region out.
    expect(planUnderlayPrint(m, view, LEVEL_0_ID, null, 100).fills.some((f) => f.id === red)).toBe(false);
    const outline = new Set(m.profiles[m.filledRegions[red].outerProfileId].edgeIds);
    expect(planPrintEdges(m, view, LEVEL_0_ID, null).some((e) => outline.has(e.edge.id))).toBe(false);
  });

  it('a note sent behind the model prints as a below unit, not with the annotations', () => {
    const { m } = plan();
    const t = makeId('text');
    m.annotations[t] = { id: t, kind: 'text', position: [500, 500], text: 'BEHIND', levelId: LEVEL_0_ID, background: true } as TextAnno;
    reorder(m, 'text', t, 'back');
    const { below } = annoStackPrint(m, view, LEVEL_0_ID, null, 100);
    const unit = below.find((u) => u.ref.id === t)!;
    expect(unit.fills[0].paper).toBe(true);
    expect(unit.texts.map((x) => x.text)).toEqual(['BEHIND']);
    expect(annotationPrintSet(m, view, LEVEL_0_ID).texts.map((x) => x.text)).not.toContain('BEHIND');
    // The frame fit still counts it, so ordering never moves a placed plan.
    expect(annotationPrintSet(m, view, LEVEL_0_ID, { includeStacked: true }).texts.map((x) => x.text)).toContain('BEHIND');
  });
});

describe('SVG, PDF and DXF agree', () => {
  const svgOrder = (svg: string): string[] =>
    [...svg.matchAll(/fill="(#ff0000|#0000ff)"/g)].map((x) => (x[1] === '#ff0000' ? 'red' : 'blue'));
  const pdfOrder = (pdf: string): string[] =>
    [...pdf.matchAll(/(1\.000 0\.000 0\.000|0\.000 0\.000 1\.000) rg/g)].map((x) => (x[1].startsWith('1') ? 'red' : 'blue'));
  // ACI 1 = red, 5 = blue; only the hatches carry them here.
  const dxfOrder = (dxf: string): string[] =>
    [...dxf.matchAll(/HATCH\n(?:[^\n]*\n)*? 62\n(\d+)\n/g)].map((x) => (x[1] === '1' ? 'red' : x[1] === '5' ? 'blue' : x[1]));

  it('legacy: the regions print in record order, red then blue', () => {
    const { m } = plan();
    const sheetId = sheetOf(m);
    expect(annoStackOn(m)).toBe(false);
    expect(svgOrder(sheetToSvg(m, sheetId))).toEqual(['red', 'blue']);
    expect(pdfOrder(new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId])))).toEqual(['red', 'blue']);
    expect(dxfOrder(viewToDxf(m, view))).toEqual(['red', 'blue']);
  });

  it('red brought to the front prints after blue in all three', () => {
    const { m, red } = plan();
    reorder(m, 'region', red, 'front');
    const sheetId = sheetOf(m);
    expect(svgOrder(sheetToSvg(m, sheetId))).toEqual(['blue', 'red']);
    expect(pdfOrder(new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId])))).toEqual(['blue', 'red']);
    expect(dxfOrder(viewToDxf(m, view))).toEqual(['blue', 'red']);
  });

  it('behind the model prints before the walls; in front prints after the annotations', () => {
    const { m, red, blue } = plan();
    createWall(m, [[0, 2_000], [5_000, 2_000]], 'W', { thickness: 200 });
    const t = makeId('text');
    m.annotations[t] = { id: t, kind: 'text', position: [8_000, 8_000], text: 'LAST', levelId: LEVEL_0_ID } as TextAnno;
    reorder(m, 'region', blue, 'back');
    reorder(m, 'region', red, 'front');
    const svg = sheetToSvg(m, sheetOf(m));
    const wall = svg.indexOf('stroke-width', svg.indexOf('fill="#0000ff"'));
    expect(svg.indexOf('fill="#0000ff"')).toBeLessThan(wall);
    expect(svg.indexOf('>LAST</text>')).toBeLessThan(svg.indexOf('fill="#ff0000"'));
    const dxf = viewToDxf(m, view);
    // DXF: blue's unit before everything, red's after the text.
    expect(dxfOrder(dxf)).toEqual(['blue', 'red']);
    expect(dxf.indexOf('\nLAST\n')).toBeLessThan(dxf.lastIndexOf('HATCH'));
  });
});

describe('behind the model, under the walls', () => {
  it("a region sent to the back prints under a wall's fill, and over it before any order", () => {
    const { m, red, fill } = plan();
    const wall = createWall(m, [[0, 1_500], [5_000, 1_500]], 'W', { thickness: 300 });
    m.walls[wall].fillId = fill('f-wall', '#00ff00');
    const sheetId = sheetOf(m);
    const order = (svg: string) => [...svg.matchAll(/fill="(#ff0000|#00ff00)"/g)].map((x) => (x[1] === '#ff0000' ? 'red' : 'wall'));
    // No order: the regions print after the walls' fills (collectFillRegions order).
    expect(order(sheetToSvg(m, sheetId))).toEqual(['wall', 'red']);
    reorder(m, 'region', red, 'back');
    expect(order(sheetToSvg(m, sheetId))).toEqual(['red', 'wall']);
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId]));
    const pdfOrder = [...pdf.matchAll(/(1\.000 0\.000 0\.000|0\.000 1\.000 0\.000) rg/g)].map((x) => (x[1].startsWith('1') ? 'red' : 'wall'));
    expect(pdfOrder).toEqual(['red', 'wall']);
    // Brought to the front, it covers the wall's fill again.
    reorder(m, 'region', red, 'front');
    expect(order(sheetToSvg(m, sheetId))).toEqual(['wall', 'red']);
  });
});
