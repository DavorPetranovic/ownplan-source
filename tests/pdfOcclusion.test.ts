/**
 * Painter's order for vector PDF underlays (pdfOcclusion.ts): an opaque fill
 * hides the line work and labels painted before it. Synthetic operator lists.
 */
import { describe, expect, it } from 'vitest';
import { PDF_DRAW, PDF_OPS, textLabelsOf, walkOperatorList, type Affine } from '@state/pdfVector';
import { OCCLUDE_EDGE } from '@state/pdfOcclusion';

const ID: Affine = [1, 0, 0, 1, 0, 0];
const { moveTo: M, lineTo: L, curveTo: C, closePath: Z } = PDF_DRAW;
const path = (paint: number, ...buf: number[]) => [paint, [new Float32Array(buf)], null];
const ops = (...list: [number, unknown[] | null][]) => ({ fnArray: list.map(([f]) => f), argsArray: list.map(([, a]) => a) });
const walk = (...list: [number, unknown[] | null][]) => walkOperatorList(ops(...list), ID, 0.01);
const rect = (paint: number, x0: number, y0: number, x1: number, y1: number) => path(paint, M, x0, y0, L, x1, y0, L, x1, y1, L, x0, y1, Z);
const stroke = (x0: number, y0: number, x1: number, y1: number): [number, unknown[]] => [PDF_OPS.constructPath, path(PDF_OPS.stroke, M, x0, y0, L, x1, y1)];
const xs = (pls: number[][][]) => pls.map((pl) => [pl[0][0], pl[pl.length - 1][0]]);

describe('an opaque fill hides what was painted before it', () => {
  it('a line under a later white fill is cut to the parts outside it; the white fill draws no outline', () => {
    const w = walk(stroke(-10, 5, 20, 5), [PDF_OPS.setFillRGBColor, ['#ffffff']], [PDF_OPS.constructPath, rect(PDF_OPS.fill, 0, 0, 10, 10)]);
    expect(w.polylines).toHaveLength(2);
    const [[a0, a1], [b0, b1]] = xs(w.polylines);
    expect(a0).toBe(-10);
    expect(a1).toBeCloseTo(OCCLUDE_EDGE, 9);
    expect(b0).toBeCloseTo(10 - OCCLUDE_EDGE, 9);
    expect(b1).toBe(20);
  });

  it('a line drawn after the fill stays, and so does the fill outline', () => {
    const w = walk([PDF_OPS.setFillRGBColor, ['#808080']], [PDF_OPS.constructPath, rect(PDF_OPS.fill, 0, 0, 10, 10)], stroke(-10, 5, 20, 5));
    expect(w.polylines).toHaveLength(2);
    expect(w.polylines[0]).toHaveLength(5); // the outline
    expect(w.polylines[1]).toEqual([[-10, 5], [20, 5]]);
  });

  it('line work on the fill boundary stays (rectangle and polygon)', () => {
    const w = walk(
      stroke(0, 0, 10, 0), // the bottom edge
      stroke(10, 10, 0, 10), // the top edge
      [PDF_OPS.setFillRGBColor, ['#ffffff']],
      [PDF_OPS.constructPath, rect(PDF_OPS.fill, 0, 0, 10, 10)],
    );
    expect(w.polylines).toEqual([[[0, 0], [10, 0]], [[10, 10], [0, 10]]]);
    const t = walk(stroke(0, 0, 10, 10), stroke(2, 1, 9, 1), [PDF_OPS.setFillRGBColor, ['#ffffff']], [PDF_OPS.constructPath, path(PDF_OPS.fill, M, 0, 0, L, 10, 0, L, 10, 10, Z)]);
    // The hypotenuse stays; the line inside the triangle (1 above its base) goes.
    expect(t.polylines).toEqual([[[0, 0], [10, 10]]]);
  });

  it('a line along a fill edge that runs on past the corner into the fill is cut at the corner', () => {
    // The fill's edge runs up the line to (x(5), 5), then turns left; above
    // y = 5 the fill spans both sides of the line, so the line's top part is hidden.
    const x = (y: number) => 10.016 - (0.016 * y) / 8;
    for (const top of [8, 7.3, 9.1]) {
      const w = walk(
        [PDF_OPS.constructPath, path(PDF_OPS.stroke, M, x(0), 0, L, x(top), top)],
        [PDF_OPS.setFillRGBColor, ['#dadada']],
        [PDF_OPS.constructPath, path(PDF_OPS.fill, M, x(0), 0, L, 20, 0, L, 20, 10, L, 0, 10, L, 0, 5, L, x(5), 5, Z)],
      );
      const line = w.polylines.filter((pl) => pl.length === 2);
      expect(line).toHaveLength(1);
      expect(line[0][0][1]).toBe(0);
      expect(line[0][1][1]).toBeGreaterThan(5);
      expect(line[0][1][1]).toBeLessThan(5 + 2 * OCCLUDE_EDGE);
    }
  });

  it('an even-odd zone with a hole keeps the line inside the hole', () => {
    const w = walk(
      stroke(-10, 50, 110, 50),
      [PDF_OPS.setFillRGBColor, ['#c0c0c0']],
      [PDF_OPS.constructPath, path(PDF_OPS.eoFill, M, 0, 0, L, 100, 0, L, 100, 100, L, 0, 100, Z, M, 40, 40, L, 60, 40, L, 60, 60, L, 40, 60, Z)],
    );
    const lines = w.polylines.filter((pl) => pl.length === 2);
    expect(lines).toHaveLength(3);
    const ends = xs(lines);
    expect(ends[0][0]).toBe(-10);
    expect(ends[0][1]).toBeCloseTo(0, 1);
    expect(ends[1][0]).toBeCloseTo(40, 1);
    expect(ends[1][1]).toBeCloseTo(60, 1);
    expect(ends[2][0]).toBeCloseTo(100, 1);
    expect(ends[2][1]).toBe(110);
    // The same rings filled nonzero, both turning one way: the hole is painted too.
    const nz = walk(
      stroke(-10, 50, 110, 50),
      [PDF_OPS.setFillRGBColor, ['#c0c0c0']],
      [PDF_OPS.constructPath, path(PDF_OPS.fill, M, 0, 0, L, 100, 0, L, 100, 100, L, 0, 100, Z, M, 40, 40, L, 60, 40, L, 60, 60, L, 40, 60, Z)],
    );
    expect(nz.polylines.filter((pl) => pl.length === 2)).toHaveLength(2);
  });

  it('a fill + stroke path hides earlier lines but keeps its own stroke', () => {
    const w = walk(
      stroke(-10, 5, 20, 5),
      [PDF_OPS.setFillRGBColor, ['#ffffff']],
      [PDF_OPS.setStrokeRGBColor, ['#ff0000']],
      [PDF_OPS.constructPath, rect(PDF_OPS.fillStroke, 0, 0, 10, 10)],
    );
    expect(w.paths).toBe(2);
    expect(xs(w.polylines.slice(0, 2)).map(([a, b]) => [Math.round(a), Math.round(b)])).toEqual([[-10, 0], [10, 20]]);
    expect(w.polylines[2]).toEqual([[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]);
    expect(w.meta[2].color).toBe(0xff0000);
    expect(w.polylines).toHaveLength(3); // no fill outline under the stroke
  });

  it('a semi-transparent, a blended or a small fill hides nothing', () => {
    const under = stroke(-10, 5, 20, 5);
    const half = walk(under, [PDF_OPS.setGState, [[['ca', 0.5]]]], [PDF_OPS.constructPath, rect(PDF_OPS.fill, 0, 0, 10, 10)]);
    expect(half.polylines[0]).toEqual([[-10, 5], [20, 5]]);
    const multiply = walk(under, [PDF_OPS.setGState, [[['BM', 'multiply']]]], [PDF_OPS.constructPath, rect(PDF_OPS.fill, 0, 0, 10, 10)]);
    expect(multiply.polylines[0]).toEqual([[-10, 5], [20, 5]]);
    const dot = walk(stroke(4, 5, 6, 5), [PDF_OPS.constructPath, rect(PDF_OPS.fill, 4.6, 4.6, 5.4, 5.4)]); // 0.64 mm2
    expect(dot.polylines[0]).toEqual([[4, 5], [6, 5]]);
  });

  it('a curved fill (many edges) cuts a line where it crosses the curve', () => {
    // A circle of radius 20 at the origin, four cubics.
    const k = 0.5523 * 20;
    const w = walk(
      stroke(-30, 0, 30, 0),
      [PDF_OPS.setFillRGBColor, ['#ffffff']],
      [PDF_OPS.constructPath, path(PDF_OPS.fill, M, 20, 0, C, 20, k, k, 20, 0, 20, C, -k, 20, -20, k, -20, 0, C, -20, -k, -k, -20, 0, -20, C, k, -20, 20, -k, 20, 0, Z)],
    );
    expect(w.polylines).toHaveLength(2);
    const [[, a1], [b0]] = xs(w.polylines);
    expect(a1).toBeCloseTo(-20, 1);
    expect(b0).toBeCloseTo(20, 1);
  });

  it('under a clip, the fill hides only the clipped region', () => {
    const w = walk(
      stroke(-10, 5, 20, 5), // under the clipped fill: cut
      stroke(-10, 50, 120, 50), // under the fill but outside the clip: stays
      [PDF_OPS.save, null],
      [PDF_OPS.clip, []],
      [PDF_OPS.constructPath, rect(PDF_OPS.endPath, 0, 0, 10, 10)],
      [PDF_OPS.setFillRGBColor, ['#ffffff']],
      [PDF_OPS.constructPath, rect(PDF_OPS.fill, -50, -50, 100, 100)],
      [PDF_OPS.restore, null],
    );
    expect(xs(w.polylines).map(([a, b]) => [Math.round(a), Math.round(b)])).toEqual([[-10, 0], [10, 20], [-10, 120]]);
  });

  it('a fill inside a form XObject hides what the page drew before the form', () => {
    const w = walk(
      stroke(-10, 5, 20, 5),
      [PDF_OPS.paintFormXObjectBegin, [[2, 0, 0, 2, 0, 0], [-1, -1, 6, 6]]], // its BBox holds the fill
      [PDF_OPS.setFillRGBColor, ['#ffffff']],
      [PDF_OPS.constructPath, rect(PDF_OPS.fill, 0, 0, 5, 5)], // 0..10 on the page
      [PDF_OPS.paintFormXObjectEnd, null],
      stroke(-10, 6, 20, 6),
    );
    expect(xs(w.polylines).map(([a, b]) => [Math.round(a), Math.round(b)])).toEqual([[-10, 0], [10, 20], [-10, 20]]);
  });
});

describe('labels under a later fill', () => {
  const glyphs = (s: string) => [...s].map((c) => ({ unicode: c, width: 500, isSpace: c === ' ' }));
  const text = (x: number, y: number, s: string): [number, unknown[] | null][] => [
    [PDF_OPS.beginText, []],
    [PDF_OPS.setFont, ['F1', 10]],
    [PDF_OPS.setTextMatrix, [[1, 0, 0, 1, x, y]]],
    [PDF_OPS.showText, [glyphs(s)]],
  ];
  const item = (x: number, y: number, str: string) => ({ str, transform: [10, 0, 0, 10, x, y] });

  it('a label under a later fill goes, one painted over it stays, white text on a bar painted before it stays', () => {
    const w = walk(
      ...text(10, 10, 'Under'),
      ...text(10, 50, 'Beside'),
      [PDF_OPS.setFillRGBColor, ['#ffffff']],
      [PDF_OPS.constructPath, rect(PDF_OPS.fill, 0, 0, 100, 30)],
      [PDF_OPS.setFillRGBColor, ['#000000']],
      ...text(10, 20, 'Over'),
      [PDF_OPS.constructPath, rect(PDF_OPS.fill, 200, 0, 300, 20)],
      [PDF_OPS.setFillRGBColor, ['#ffffff']],
      ...text(210, 5, 'Bar'),
    );
    const labels = textLabelsOf([item(10, 10, 'Under'), item(10, 50, 'Beside'), item(10, 20, 'Over'), item(210, 5, 'Bar')], ID, w);
    expect(labels.map((t) => t.text)).toEqual(['Beside', 'Over', 'Bar']);
  });

  it('a label whose baseline mostly runs out of the fill stays', () => {
    // 'Longer' runs from x 95 to 125 (0.5 em per glyph); the fill ends at 100.
    const w = walk(...text(95, 10, 'Longer'), [PDF_OPS.setFillRGBColor, ['#ffffff']], [PDF_OPS.constructPath, rect(PDF_OPS.fill, 0, 0, 100, 30)]);
    expect(textLabelsOf([item(95, 10, 'Longer')], ID, w).map((t) => t.text)).toEqual(['Longer']);
  });

  it('a label sitting on a later fill, or only partly covered by one, stays', () => {
    // Cap height 7.1. 'OnTop' sits with its baseline 0.05 inside the fill's top
    // edge; 'Half' has its lower half covered; 'Inside' is covered whole.
    const w = walk(
      ...text(10, 29.95, 'OnTop'),
      ...text(10, 60, 'Half'),
      ...text(10, 10, 'Inside'),
      [PDF_OPS.setFillRGBColor, ['#ffffff']],
      [PDF_OPS.constructPath, rect(PDF_OPS.fill, 0, 0, 100, 30)],
      [PDF_OPS.constructPath, rect(PDF_OPS.fill, 0, 55, 100, 63.5)],
    );
    const labels = textLabelsOf([item(10, 29.95, 'OnTop'), item(10, 60, 'Half'), item(10, 10, 'Inside')], ID, w);
    expect(labels.map((t) => t.text)).toEqual(['OnTop', 'Half']);
  });

  it('a label over two runs goes only when both are covered', () => {
    const w = walk(...text(10, 10, 'Left'), ...text(40, 10, 'Right'), [PDF_OPS.setFillRGBColor, ['#ffffff']], [PDF_OPS.constructPath, rect(PDF_OPS.fill, 0, 0, 35, 30)]);
    expect(textLabelsOf([item(10, 10, 'Left Right')], ID, w).map((t) => t.text)).toEqual(['Left Right']);
    const all = walk(...text(10, 10, 'Left'), ...text(40, 10, 'Right'), [PDF_OPS.setFillRGBColor, ['#ffffff']], [PDF_OPS.constructPath, rect(PDF_OPS.fill, 0, 0, 100, 30)]);
    expect(textLabelsOf([item(10, 10, 'Left Right')], ID, all)).toEqual([]);
  });
});

describe('layers (optional content) and form BBoxes', () => {
  const OFF = { type: 'OCG', id: 'off' };
  const ON = { type: 'OCG', id: 'on' };
  const layers = { isVisible: (oc: unknown) => (oc as { id?: string } | null)?.id !== 'off' };
  const walkL = (...list: [number, unknown[] | null][]) => walkOperatorList(ops(...list), ID, 0.01, undefined, layers);
  const oc = (group: unknown): [number, unknown[]] => [PDF_OPS.beginMarkedContentProps, ['OC', group]];
  const emc: [number, unknown[]] = [PDF_OPS.endMarkedContent, []];
  const grey: [number, unknown[]] = [PDF_OPS.setFillRGBColor, ['#999999']];
  const glyphs = (s: string) => [...s].map((c) => ({ unicode: c, width: 500 }));
  const text = (x: number, y: number, s: string): [number, unknown[] | null][] => [
    [PDF_OPS.beginText, []],
    [PDF_OPS.setFont, ['F1', 10]],
    [PDF_OPS.setTextMatrix, [[1, 0, 0, 1, x, y]]],
    [PDF_OPS.showText, [glyphs(s)]],
  ];
  const item = (x: number, y: number, str: string) => ({ str, transform: [10, 0, 0, 10, x, y] });

  it('a fill on a layer switched off is not drawn and hides nothing', () => {
    const w = walkL(stroke(-10, 5, 20, 5), oc(OFF), grey, [PDF_OPS.constructPath, rect(PDF_OPS.fill, 0, 0, 10, 10)], emc);
    expect(w.polylines).toEqual([[[-10, 5], [20, 5]]]);
    expect(w).toMatchObject({ paths: 1, fillBoxes: [], occluders: [] });
  });

  it('the same fill on a layer switched on is drawn and hides the line', () => {
    const w = walkL(stroke(-10, 5, 20, 5), oc(ON), grey, [PDF_OPS.constructPath, rect(PDF_OPS.fill, 0, 0, 10, 10)], emc);
    expect(w.paths).toBe(2);
    expect(w.polylines.filter((pl) => pl.length === 5)).toHaveLength(1); // the outline
    expect(xs(w.polylines.filter((pl) => pl.length === 2)).map(([a, b]) => [Math.round(a), Math.round(b)])).toEqual([[-10, 0], [10, 20]]);
    // No layer config: every layer is on.
    expect(walk(stroke(-10, 5, 20, 5), oc(OFF), grey, [PDF_OPS.constructPath, rect(PDF_OPS.fill, 0, 0, 10, 10)], emc).paths).toBe(2);
  });

  it('nested marked content: anything inside a layer switched off stays hidden until its EMC', () => {
    const w = walkL(
      oc(OFF),
      [PDF_OPS.beginMarkedContent, ['Artifact']],
      stroke(0, 0, 10, 0), // hidden: inside the off layer
      emc,
      oc(ON),
      stroke(0, 1, 10, 1), // hidden: an on layer inside an off one
      emc,
      [PDF_OPS.beginMarkedContentProps, ['Span', 3]],
      stroke(0, 2, 10, 2), // hidden
      emc,
      [PDF_OPS.paintImageXObject, ['img', 1, 1]],
      [PDF_OPS.shadingFill, ['sh']],
      emc,
      [PDF_OPS.beginMarkedContentProps, ['Span', 4]],
      stroke(0, 3, 10, 3), // shown: a plain tag
      emc,
      stroke(0, 4, 10, 4), // shown
    );
    expect(w.polylines.map((pl) => pl[0][1])).toEqual([3, 4]);
    expect(w).toMatchObject({ images: 0, imageArea: 0, shadings: 0 });
  });

  it('text on a layer switched off loses its label, also when the same word shows elsewhere', () => {
    const w = walkL(oc(OFF), ...text(10, 10, 'LOT'), ...text(10, 30, 'Gone'), emc, ...text(100, 10, 'LOT'));
    expect(w.shownText).toBe('LOT');
    expect(w.hiddenText).toBe('LOTGone');
    const labels = textLabelsOf([item(10, 10, 'LOT'), item(10, 30, 'Gone'), item(100, 10, 'LOT')], ID, w);
    expect(labels.map((t) => [t.text, t.x])).toEqual([['LOT', 100]]);
    // A page whose only text sits on a layer switched off shows none.
    expect(textLabelsOf([item(10, 10, 'LOT')], ID, walkL(oc(OFF), ...text(10, 10, 'LOT'), emc))).toEqual([]);
  });

  it("a form's BBox cuts its opaque fill, the fill's outline and its strokes", () => {
    const w = walk(
      stroke(-10, 5, 20, 5),
      [PDF_OPS.paintFormXObjectBegin, [[1, 0, 0, 1, 0, 0], [0, 0, 4, 10]]],
      grey,
      [PDF_OPS.constructPath, rect(PDF_OPS.fill, 0, 0, 10, 10)],
      stroke(-5, 8, 15, 8),
      [PDF_OPS.paintFormXObjectEnd, null],
      stroke(-10, 9, 20, 9), // after the form: free
    );
    // The page line is hidden only within the BBox (x 0..4).
    const page = w.polylines.filter((pl) => pl.length === 2 && pl[0][1] === 5);
    expect(xs(page).map(([a, b]) => [Math.round(a), Math.round(b)])).toEqual([[-10, 0], [4, 20]]);
    expect(w.polylines.find((pl) => pl.length === 5)).toEqual([[0, 0], [4, 0], [4, 10], [0, 10], [0, 0]]);
    const formStroke = w.polylines.find((pl) => pl[0][1] === 8)!;
    expect(formStroke[0][0]).toBeCloseTo(-0.05, 9);
    expect(formStroke[1][0]).toBeCloseTo(4.05, 9);
    expect(w.polylines.find((pl) => pl[0][1] === 9)).toEqual([[-10, 9], [20, 9]]);
  });

  it('a turned BBox clips as a polygon; a transparency group clips to its BBox through its matrix', () => {
    const c = Math.SQRT1_2;
    const turned = walk([PDF_OPS.paintFormXObjectBegin, [[c, c, -c, c, 0, 0], [0, 0, 10, 10]]], stroke(-5, 5, 15, 5), [PDF_OPS.paintFormXObjectEnd, null]);
    const [seg] = turned.polylines;
    expect(Math.hypot(seg[1][0] - seg[0][0], seg[1][1] - seg[0][1])).toBeCloseTo(10, 6); // a polygon clip cuts at its edges
    const grouped = walk(
      [PDF_OPS.beginGroup, [{ matrix: [2, 0, 0, 2, 0, 0], bbox: [0, 0, 2, 10] }]],
      [PDF_OPS.paintFormXObjectBegin, [[2, 0, 0, 2, 0, 0], null]],
      stroke(0, 1, 10, 1), // 0..20 on the page; the group's BBox ends at x 4
      [PDF_OPS.paintFormXObjectEnd, null],
      [PDF_OPS.endGroup, [{}]],
      stroke(0, 9, 10, 9),
    );
    expect(grouped.polylines[0][1][0]).toBeCloseTo(4.05, 9);
    expect(grouped.polylines[1]).toEqual([[0, 9], [10, 9]]);
  });
});

describe('soft masks and stray marked-content ends', () => {
  const OFF = { type: 'OCG', id: 'off' };
  const layers = { isVisible: (oc: unknown) => (oc as { id?: string } | null)?.id !== 'off' };
  const walkL = (...list: [number, unknown[] | null][]) => walkOperatorList(ops(...list), ID, 0.01, undefined, layers);
  const white: [number, unknown[]] = [PDF_OPS.setFillRGBColor, ['#ffffff']];
  const black: [number, unknown[]] = [PDF_OPS.setFillRGBColor, ['#000000']];

  it("a soft mask's own content paints nothing and hides nothing", () => {
    const w = walk(
      stroke(-10, 5, 20, 5),
      [PDF_OPS.beginGroup, [{ matrix: [1, 0, 0, 1, 0, 0], bbox: [-20, -20, 40, 40], smask: true }]],
      white,
      [PDF_OPS.constructPath, rect(PDF_OPS.fill, -20, -20, 40, 40)], // the luminosity backdrop
      black,
      [PDF_OPS.constructPath, rect(PDF_OPS.fill, 0, 0, 10, 10)], // the mask's shape
      [PDF_OPS.endGroup, [{ smask: true }]],
      stroke(-10, 7, 20, 7),
    );
    expect(w.polylines).toEqual([
      [[-10, 5], [20, 5]],
      [[-10, 7], [20, 7]],
    ]);
    expect(w).toMatchObject({ paths: 2, fillBoxes: [], occluders: [] });
  });

  it('a stray end of marked content inside a hidden form does not let the rest of the form show', () => {
    const w = walkL(
      [PDF_OPS.beginMarkedContentProps, ['OC', OFF]],
      [PDF_OPS.paintFormXObjectBegin, [[1, 0, 0, 1, 0, 0], [-20, -20, 40, 40]]],
      [PDF_OPS.endMarkedContent, []], // stray: closes nothing the form opened
      stroke(0, 1, 10, 1),
      [PDF_OPS.paintFormXObjectEnd, null],
      [PDF_OPS.endMarkedContent, []],
      stroke(0, 2, 10, 2),
    );
    expect(w.polylines).toEqual([[[0, 2], [10, 2]]]);
  });

  it('a layer test that throws counts the layer as on', () => {
    const w = walkOperatorList(
      ops([PDF_OPS.beginMarkedContentProps, ['OC', OFF]], stroke(0, 1, 10, 1), [PDF_OPS.endMarkedContent, []]),
      ID,
      0.01,
      undefined,
      { isVisible: () => { throw new Error('bad group'); } },
    );
    expect(w.polylines).toHaveLength(1);
  });
});
