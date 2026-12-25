/**
 * Vector PDF underlays print their fills (SVG, PDF, DXF): a fill comes through
 * as a fill in paint order with its own colour (a white mask stays white), a
 * line prints at its own width at the drawing's scale, a fill's outline is
 * never printed as a line, the underlay paints under the drawing's own
 * content, and a crop cuts the fills.
 */
import { describe, expect, it } from 'vitest';
import {
  emptyModel,
  placeModelPointOnPaper,
  resolveDrawing,
  sheetToSvg,
  sheetsToPdf,
  sheetToDxf,
  type ItemDrawings,
  type Reference,
  type SceneModel,
} from '@core/index';
import { underlayPrims } from '../src/core/export/dxfPrims';
import { underlayPrintOf } from '@state/itemDrawings';
import type { PreparedDxf, Vec2 } from '@state/dxf/prepareDxf';

const sq = (a: number, b: number): Vec2[] => [
  [a, a],
  [b, a],
  [b, b],
  [a, b],
];

/** A page (paper mm): a black square, a white mask inside it, a 0.5 mm black line across both. */
const page = (): PreparedDxf =>
  ({
    polylines: [
      [...sq(0, 100), [0, 0]],
      [
        [10, 50],
        [90, 50],
      ],
    ],
    polylineMeta: [
      { layer: 'pdf', color: null, fillEdge: true },
      { layer: 'pdf', color: null, width: 0.5 },
    ],
    fills: [
      { polys: [{ outer: sq(0, 100), holes: [] }], color: null, layer: 'pdf' },
      { polys: [{ outer: sq(25, 75), holes: [] }], color: 0xffffff, layer: 'pdf #ffffff' },
    ],
    textLabels: [],
    layers: {},
    bounds: null,
    entityCount: 2,
    renderedCount: 2,
    skipped: {},
  }) as unknown as PreparedDxf;

/** The page placed at 1:100 paper-to-model (100 mm of page is 10 m). */
const ref = (clip?: Reference['clip']): Reference =>
  ({ id: 'r', name: 'plan.pdf', kind: 'pdf', placement: { x: 0, y: 0, scale: 100, rotation: 0 }, ...(clip ? { clip } : {}) }) as Reference;

/** A host sheet holding the 2D drawing `item` at 1:100; the drawing's own content is one line below the page. */
const fixture = (r: Reference = ref()): { host: SceneModel; items: ItemDrawings } => {
  const host = emptyModel();
  host.sheets.s1 = {
    id: 's1',
    name: 'Plan',
    size: 'A3',
    number: 'A-001',
    viewports: { d1: { id: 'd1', viewId: '', itemId: 'item', number: '1', scale: 100, sheetRect: { x: 30, y: 40, w: 200, h: 150 } } },
  };
  host.sheetOrder = ['s1'];
  const model = emptyModel();
  model.edges.own = { id: 'own', start: [0, -2000], end: [10000, -2000] };
  const items: ItemDrawings = { item: { name: 'Plan', model, underlays: [underlayPrintOf(r, page())] } };
  return { host, items };
};

const latin1 = (b: Uint8Array): string => Array.from(b, (c) => String.fromCharCode(c)).join('');

describe('underlayPrintOf: fills and pens', () => {
  it('keeps the fills in paint order with their own colours, drops fill edges, carries the pen in model mm', () => {
    const u = underlayPrintOf(ref(), page());
    expect(u.fills).toHaveLength(2);
    expect(u.fills![0].color).toBe('#475569'); // the underlay's own ink, as a line
    expect(u.fills![1].color).toBe('#ffffff'); // a white mask stays white
    expect(u.fills![1].rings[0]).toEqual([
      [2500, 2500],
      [7500, 2500],
      [7500, 7500],
      [2500, 7500],
    ]);
    expect(u.lines).toHaveLength(1);
    expect(u.lines[0]).toMatchObject({ weight: 50, points: [[1000, 5000], [9000, 5000]] });
  });

  it('a crop cuts the fills in the drawing frame', () => {
    const u = underlayPrintOf(ref({ outer: sq(0, 50), holes: [] }), page());
    const xs = u.fills!.flatMap((f) => f.rings.flat().map((p) => p[0]));
    expect(Math.max(...xs)).toBeCloseTo(5000);
    expect(u.fills![1].rings[0]).toHaveLength(4);
    expect(Math.min(...u.fills![1].rings[0].map((p) => p[0]))).toBeCloseTo(2500);
  });

  it('a fill on a hidden layer is dropped', () => {
    const p = page();
    (p as { layers: PreparedDxf['layers'] }).layers = { 'pdf #ffffff': { visible: false, color: 0 } } as unknown as PreparedDxf['layers'];
    expect(underlayPrintOf(ref(), p).fills).toHaveLength(1);
  });
});

describe('vector underlay fills in the SVG', () => {
  it('prints fills in order (white kept), the line at its paper width, no fill edge, all under the drawing', () => {
    const { host, items } = fixture();
    const svg = sheetToSvg(host, 's1', undefined, undefined, { items });
    const black = svg.indexOf('fill="#475569" fill-rule="evenodd"');
    const white = svg.indexOf('fill="#ffffff" fill-rule="evenodd"');
    expect(black).toBeGreaterThan(0);
    expect(white).toBeGreaterThan(black);
    // 50 model mm at 1:100 is 0.5 mm on paper; the fill edge is no line.
    expect(svg).toContain('stroke-width="0.5"');
    expect(svg).not.toContain('stroke-width="0.13"');
    // The drawing's own line paints after the underlay.
    const d = resolveDrawing(host, host.sheets.s1, host.sheets.s1.viewports.d1, items)!;
    const [x, y] = placeModelPointOnPaper([0, -2000], d.origin!, 100, host.sheets.s1.viewports.d1.sheetRect);
    const own = svg.indexOf(`${x.toFixed(3)} ${(297 - y).toFixed(3)}`);
    expect(own).toBeGreaterThan(svg.indexOf('stroke-width="0.5"'));
  });
});

describe('vector underlay fills in the PDF', () => {
  it('prints fills in order (white kept, even-odd), the line at its paper width, all under the drawing', () => {
    const { host, items } = fixture();
    const pdf = latin1(sheetsToPdf(host, ['s1'], undefined, undefined, { items }));
    const black = pdf.indexOf('0.278 0.333 0.412 rg');
    const white = pdf.indexOf('1.000 1.000 1.000 rg');
    expect(black).toBeGreaterThan(0);
    expect(white).toBeGreaterThan(black);
    expect(pdf.slice(white, pdf.indexOf('f*', white))).toContain(' m\n');
    // One line run only (the fill edge is no line), at 0.5 mm.
    const pen = `${((0.5 * 72) / 25.4).toFixed(3)} w`;
    expect(pdf).toContain(pen);
    expect(pdf).not.toContain(`${((0.13 * 72) / 25.4).toFixed(3)} w`);
    const d = resolveDrawing(host, host.sheets.s1, host.sheets.s1.viewports.d1, items)!;
    const [x, y] = placeModelPointOnPaper([0, -2000], d.origin!, 100, host.sheets.s1.viewports.d1.sheetRect);
    const own = pdf.indexOf(`${((x * 72) / 25.4).toFixed(2)} ${((y * 72) / 25.4).toFixed(2)} m`);
    expect(own).toBeGreaterThan(pdf.indexOf(pen));
  });

  it('a translucent fill prints through an opacity state', () => {
    const { host, items } = fixture();
    items.item.underlays[0].fills![1].opacity = 0.4;
    const pdf = latin1(sheetsToPdf(host, ['s1'], undefined, undefined, { items }));
    expect(pdf).toMatch(/\/ExtGState << \/GS0 << \/Type \/ExtGState \/ca 0.4 \/CA 0.4 >> >>/);
    expect(pdf).toContain('q\n/GS0 gs\n1.000 1.000 1.000 rg');
  });
});

describe('vector underlay fills in the DXF', () => {
  it('underlayPrims returns the fills (a white one plots white) and the line pen in paper mm', () => {
    const up = underlayPrims(underlayPrintOf(ref(), page()), 100);
    expect(up.fills.map((f) => f.color)).toEqual(['#475569', '#ffffff']);
    expect(up.fills[1].aci).toBe(255);
    expect(up.fills[0].aci).toBeUndefined();
    expect(up.strokes).toHaveLength(1);
    expect(up.strokes[0].weight).toBeCloseTo(0.5);
  });

  it('the sheet DXF writes the fills as hatches before the drawing, with the line at lineweight 50', () => {
    const { host, items } = fixture();
    const dxf = sheetToDxf(host, 's1', { items });
    const hatch = dxf.indexOf('\nHATCH\n');
    expect(hatch).toBeGreaterThan(0);
    expect(dxf.indexOf('\nHATCH\n', hatch + 1)).toBeGreaterThan(hatch);
    expect(dxf).toMatch(/\n370\n50\n/);
    // The underlay's own draw sequence goes first: its hatches and line, then the frame and the drawing.
    const ents = dxf.slice(dxf.indexOf('ENTITIES'));
    const firstPoly = ents.indexOf('\nLWPOLYLINE\n');
    expect(ents.indexOf('\nHATCH\n')).toBeLessThan(firstPoly);
    expect(ents.slice(firstPoly, ents.indexOf('\n  0\n', firstPoly + 1) > 0 ? ents.indexOf('\n  0\n', firstPoly + 1) : undefined)).toContain('Underlay');
    expect(ents.indexOf('\nFrame\n')).toBeGreaterThan(firstPoly);
    expect(ents.indexOf('\nLines\n')).toBeGreaterThan(firstPoly);
  });

  it('cuts a fill with a hole to the frame, keeping the hole (even-odd)', () => {
    const { host, items } = fixture();
    // The black square with the mask as a hole, half outside a narrow frame.
    items.item.underlays[0].fills = [{ color: '#000000', rings: [sq(0, 10000), sq(2500, 7500)] }];
    host.sheets.s1.viewports.d1.sheetRect = { x: 30, y: 40, w: 90, h: 150 };
    const dxf = sheetToDxf(host, 's1', { items });
    const ents = dxf.slice(dxf.indexOf('ENTITIES'));
    const at = ents.indexOf('\nHATCH\n');
    const body = ents.slice(at, ents.indexOf('\nENDSEC', at));
    // Two boundary paths: the cut outer and the hole.
    expect(body).toMatch(/\n 91\n2\n/);
  });

  it('cuts a fill with more than 400 rings to the frame as ONE even-odd hatch (the holes stay holes)', () => {
    const { host, items } = fixture();
    // The black square with 400 small holes, half outside a narrow frame.
    const holes: Vec2[][] = [];
    for (let i = 0; i < 20; i++)
      for (let j = 0; j < 20; j++) {
        const x = 1000 + i * 100;
        const y = 1000 + j * 100;
        holes.push([
          [x, y],
          [x + 50, y],
          [x + 50, y + 50],
          [x, y + 50],
        ]);
      }
    items.item.underlays[0].fills = [{ color: '#000000', rings: [sq(0, 10000), ...holes] }];
    host.sheets.s1.viewports.d1.sheetRect = { x: 30, y: 40, w: 90, h: 150 };
    const dxf = sheetToDxf(host, 's1', { items });
    const ents = dxf.slice(dxf.indexOf('ENTITIES'));
    // One hatch: the cut outer and every hole as boundary paths of the same even-odd fill.
    expect(ents.split('\nHATCH\n')).toHaveLength(2);
    const at = ents.indexOf('\nHATCH\n');
    const body = ents.slice(at, ents.indexOf('\nENDSEC', at));
    const paths = Number(/\n 91\n(\d+)\n/.exec(body)?.[1]);
    expect(paths).toBe(401);
  });
});

describe('underlayPrims: which fills plot white', () => {
  const fillPrims = (color: string) =>
    underlayPrims({ ...underlayPrintOf(ref(), page()), fills: [{ color, rings: [sq(0, 100)] }] }, 100).fills[0];

  it('yellow and light grey keep their colour; only a near-white fill is ACI 255', () => {
    expect(fillPrims('#ffff00').aci).toBeUndefined();
    expect(fillPrims('#d9d9d9').aci).toBeUndefined();
    expect(fillPrims('#ffffff').aci).toBe(255);
    expect(fillPrims('#f5f5f5').aci).toBe(255);
  });
});
