/**
 * PDF fills and pens (Dev Note: "what is a fill in Acrobat comes through as a
 * fill"): the walker keeps each fill as the polygons it paints, in paint
 * order, white masks included, and each stroke's width in paper units.
 */
import { describe, expect, it } from 'vitest';
import { PDF_DRAW, PDF_OPS, clipToPage, preparedOf, walkOperatorList, type Affine } from '@state/pdfVector';
import { fillPolys, polyRings, type FillPoly } from '@state/pdfFill';
import type { Vec2 } from '@state/dxf/prepareDxf';

const ID: Affine = [1, 0, 0, 1, 0, 0];
const { moveTo: M, lineTo: L, closePath: Z } = PDF_DRAW;
const path = (paint: number, ...buf: number[]) => [paint, [new Float32Array(buf)], null];
const ops = (...list: [number, unknown[] | null][]) => ({ fnArray: list.map(([f]) => f), argsArray: list.map(([, a]) => a) });
const sq = (x: number, y: number, s: number, ccw = true): Vec2[] =>
  ccw
    ? [
        [x, y],
        [x + s, y],
        [x + s, y + s],
        [x, y + s],
      ]
    : [
        [x, y],
        [x, y + s],
        [x + s, y + s],
        [x + s, y],
      ];

/** Whether polygons read even-odd (as paper and the page cut read them) cover p. */
const covers = (polys: FillPoly[], p: Vec2): boolean => {
  let inside = false;
  for (const r of polyRings(polys))
    for (let i = 1; i < r.length; i++) {
      const a = r[i - 1];
      const b = r[i];
      if (a[1] > p[1] !== b[1] > p[1] && p[0] < a[0] + ((p[1] - a[1]) * (b[0] - a[0])) / (b[1] - a[1])) inside = !inside;
    }
  return inside;
};
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];
/** A path buffer of closed rings (M L ... Z each). */
const ringsBuf = (rings: Vec2[][]): number[] => rings.flatMap((r) => [M, r[0][0], r[0][1], ...r.slice(1).flatMap(([x, y]) => [L, x, y]), Z]);
/** n glyph "O"s in a row: an outer square and a reversed inner one each. */
const glyphOs = (n: number): Vec2[][] => Array.from({ length: n }, (_, i) => [sq(i * 2, 0, 1.5), sq(i * 2 + 0.5, 0.5, 0.5, false)]).flat();

describe('a fill as the polygons it paints', () => {
  it('a ring inside a ring turning the other way is a hole under either rule (a glyph "O")', () => {
    for (const evenOdd of [false, true]) {
      const polys = fillPolys([sq(0, 0, 10), sq(3, 3, 4, false)], evenOdd);
      expect(polys).toHaveLength(1);
      expect(polys[0].holes).toHaveLength(1);
    }
  });

  it('a ring inside one turning the same way: a hole under even-odd, filled over under nonzero', () => {
    expect(fillPolys([sq(0, 0, 10), sq(3, 3, 4)], true)[0].holes).toHaveLength(1);
    const nz = fillPolys([sq(0, 0, 10), sq(3, 3, 4)], false);
    expect(nz).toHaveLength(1);
    expect(nz[0].holes).toEqual([]);
  });

  it('an island in a hole is a polygon of its own; separate rings are separate polygons', () => {
    const polys = fillPolys([sq(0, 0, 10), sq(2, 2, 6, false), sq(4, 4, 2), sq(20, 0, 3)], false);
    expect(polys).toHaveLength(3);
    expect(polys.map((p) => p.holes.length).sort()).toEqual([0, 0, 1]);
    // Closed rings back for a boolean or paper: every ring, first point repeated.
    expect(polyRings(polys)).toHaveLength(4);
    expect(polyRings(polys)[0][0]).toEqual(polyRings(polys)[0][4]);
  });
});

describe('rings whose sides share paint', () => {
  it('a quad filled as two triangles sharing the diagonal covers the quad', () => {
    for (const evenOdd of [false, true]) {
      const polys = fillPolys(
        [
          [
            [0, 0],
            [10, 0],
            [10, 10],
          ],
          [
            [0, 0],
            [10, 10],
            [0, 10],
          ],
        ],
        evenOdd,
      );
      expect(polys).toHaveLength(1);
      expect(covers(polys, [7, 3])).toBe(true);
      expect(covers(polys, [3, 7])).toBe(true);
    }
  });

  it('a nonzero plus sign of two overlapping bars covers both bars, and no polygons overlap', () => {
    const polys = fillPolys([rect(0, 4, 10, 6), rect(4, 0, 6, 10)], false);
    expect(polys).toHaveLength(1);
    for (const p of [
      [1, 5],
      [9, 5],
      [5, 1],
      [5, 9],
      [5, 5],
    ] as Vec2[])
      expect(covers(polys, p)).toBe(true);
    expect(covers(polys, [1, 1])).toBe(false);
  });

  it('abutting squares are both kept', () => {
    const polys = fillPolys([sq(0, 0, 10), sq(10, 0, 10)], false);
    expect(covers(polys, [5, 5])).toBe(true);
    expect(covers(polys, [15, 5])).toBe(true);
  });

  it('a run of 2,500 glyph "O"s (5,000 rings) keeps every hole', () => {
    const polys = fillPolys(glyphOs(2500), false);
    expect(polys).toHaveLength(2500);
    expect(polys.every((p) => p.holes.length === 1)).toBe(true);
  });

  it('a 20,000-ring glyph fill walks in reasonable time', { retry: 3 }, () => {
    const t0 = performance.now();
    const w = walkOperatorList(ops([PDF_OPS.constructPath, [PDF_OPS.fill, [new Float32Array(ringsBuf(glyphOs(10000)))], null]]), ID, 0.01);
    const ms = performance.now() - t0;
    expect(w.fills[0].polys).toHaveLength(10000);
    expect(w.fills[0].polys.every((p) => p.holes.length === 1)).toBe(true);
    expect(ms).toBeLessThan(2000);
  });
});

describe('fills cut by the page and by clips', () => {
  it('a nonzero overlapping pair cut by the page still covers the overlap', () => {
    const base = walkOperatorList(ops(), ID, 0.01);
    const walk = { ...base, fills: [{ polys: [{ outer: rect(-5, 0, 6, 10), holes: [] }, { outer: rect(0, 2, 10, 8), holes: [] }], color: null, layer: 'pdf' }] };
    const cut = clipToPage(walk, [], 100, 100).walk;
    // Polygons of a walk do not overlap (fillPolys); these do, so each is read on its own.
    const coversAny = (p: Vec2) => cut.fills[0].polys.some((q) => covers([q], p));
    expect(coversAny([3, 5])).toBe(true);
    expect(coversAny([1, 1])).toBe(true);
    expect(coversAny([8, 5])).toBe(true);
    expect(coversAny([-1, 5])).toBe(false);
  });

  it('a 250-ring fill cut by a clip keeps its visible pieces', () => {
    const squares = Array.from({ length: 250 }, (_, i) => sq(i * 2, 0, 1));
    const w = walkOperatorList(
      ops(
        [PDF_OPS.clip, []],
        [PDF_OPS.constructPath, path(PDF_OPS.endPath, M, -1, -1, L, 249.5, -1, L, 249.5, 2, L, -1, 2, Z)],
        [PDF_OPS.constructPath, path(PDF_OPS.eoFill, ...ringsBuf(squares))],
      ),
      ID,
      0.01,
    );
    expect(w.fills).toHaveLength(1);
    const polys = w.fills[0].polys;
    expect(covers(polys, [0.5, 0.5])).toBe(true);
    expect(covers(polys, [248.5, 0.5])).toBe(true);
    expect(covers(polys, [250.5, 0.5])).toBe(false);
    expect(polys).toHaveLength(125);
  });
});

describe('fills that do not paint plainly', () => {
  const lineThenFill = (...state: [number, unknown[] | null][]) =>
    walkOperatorList(
      ops(
        [PDF_OPS.constructPath, path(PDF_OPS.stroke, M, 0, 5, L, 10, 5)],
        ...state,
        [PDF_OPS.constructPath, path(PDF_OPS.fill, M, 0, 0, L, 10, 0, L, 10, 10, L, 0, 10, Z)],
      ),
      ID,
      0.01,
    );

  it('a soft-masked fill is no fill and hides nothing', () => {
    const w = lineThenFill([PDF_OPS.setGState, [[['SMask', { subtype: 'Alpha' }]]]]);
    expect(w.fills).toEqual([]);
    expect(w.polylines[0]).toEqual([[0, 5], [10, 5]]);
  });

  it('a multiply fill keeps its colour and hides nothing under it; a white one is a no-op', () => {
    const w = lineThenFill([PDF_OPS.setGState, [[['BM', 'multiply']]]], [PDF_OPS.setFillRGBColor, ['#ff0000']]);
    expect(w.fills).toEqual([expect.objectContaining({ color: 0xff0000 })]);
    expect(w.fills[0].alpha).toBeUndefined();
    expect(w.polylines[0]).toEqual([[0, 5], [10, 5]]);
    expect(lineThenFill([PDF_OPS.setGState, [[['BM', 'multiply']]]], [PDF_OPS.setFillRGBColor, ['#ffffff']]).fills).toEqual([]);
  });

  it('a white sheet painted first is the page background and is skipped; a later white mask is kept', () => {
    const w = walkOperatorList(
      ops(
        [PDF_OPS.setFillRGBColor, ['#ffffff']],
        [PDF_OPS.constructPath, path(PDF_OPS.fill, M, 0, 0, L, 100, 0, L, 100, 100, L, 0, 100, Z)],
        [PDF_OPS.constructPath, path(PDF_OPS.stroke, M, 0, 50, L, 30, 50)],
        [PDF_OPS.constructPath, path(PDF_OPS.fill, M, 60, 60, L, 70, 60, L, 70, 70, L, 60, 70, Z)],
      ),
      ID,
      0.01,
    );
    expect(w.fills).toHaveLength(1);
    expect(w.fills[0].color).toBe(0xffffff);
    expect(covers(w.fills[0].polys, [65, 65])).toBe(true);
    expect(w.polylines).toEqual([
      [
        [0, 50],
        [30, 50],
      ],
    ]);
  });
});

describe('the walker keeps fills and pens', () => {
  it('fills in paint order: a white mask is kept (it covers the fill before it) and draws no line', () => {
    const w = walkOperatorList(
      ops(
        [PDF_OPS.constructPath, path(PDF_OPS.fill, M, 0, 0, L, 10, 0, L, 10, 10, L, 0, 10, Z)],
        [PDF_OPS.setFillRGBColor, ['#ffffff']],
        [PDF_OPS.constructPath, path(PDF_OPS.fill, M, 2, 2, L, 8, 2, L, 8, 8, L, 2, 8, Z)],
      ),
      ID,
      0.01,
    );
    expect(w.fills.map((f) => f.color)).toEqual([0, 0xffffff]);
    expect(w.fills[0].layer).toBe('pdf');
    // Only the black fill's edge comes back as a line, flagged as a fill edge (it snaps, the fill draws it).
    expect(w.meta).toEqual([{ layer: 'pdf', color: 0, fillEdge: true }]);
  });

  it('a fill under a stroke is a fill; the stroke carries its pen in paper units', () => {
    const w = walkOperatorList(
      ops(
        [PDF_OPS.setFillRGBColor, ['#00ff00']],
        [PDF_OPS.transform, [0.5, 0, 0, 0.5, 0, 0]],
        [PDF_OPS.setLineWidth, [2]],
        [PDF_OPS.constructPath, path(PDF_OPS.fillStroke, M, 0, 0, L, 10, 0, L, 10, 10, Z)],
      ),
      ID,
      0.01,
    );
    expect(w.fills).toHaveLength(1);
    expect(w.fills[0].color).toBe(0x00ff00);
    expect(w.meta).toEqual([{ layer: 'pdf', color: 0, width: 1 }]); // 2 units at half scale
  });

  it('ExtGState LW sets the pen, and 0 stays the thinnest line', () => {
    const w = walkOperatorList(
      ops(
        [PDF_OPS.setGState, [[['LW', 0.7]]]],
        [PDF_OPS.constructPath, path(PDF_OPS.stroke, M, 0, 0, L, 10, 0)],
        [PDF_OPS.setLineWidth, [0]],
        [PDF_OPS.constructPath, path(PDF_OPS.stroke, M, 0, 5, L, 10, 5)],
        [PDF_OPS.save, null],
        [PDF_OPS.setLineWidth, [3]],
        [PDF_OPS.restore, null],
        [PDF_OPS.constructPath, path(PDF_OPS.stroke, M, 0, 9, L, 10, 9)],
      ),
      ID,
      0.01,
    );
    expect(w.meta.map((m) => m.width)).toEqual([0.7, 0, 0]);
  });

  it('a translucent fill keeps its colour and opacity, and hides nothing', () => {
    const w = walkOperatorList(
      ops(
        [PDF_OPS.constructPath, path(PDF_OPS.stroke, M, 0, 5, L, 10, 5)],
        [PDF_OPS.setGState, [[['ca', 0.5]]]],
        [PDF_OPS.setFillRGBColor, ['#0000ff']],
        [PDF_OPS.constructPath, path(PDF_OPS.fill, M, 0, 0, L, 10, 0, L, 10, 10, L, 0, 10, Z)],
      ),
      ID,
      0.01,
    );
    expect(w.fills).toEqual([expect.objectContaining({ color: 0x0000ff, alpha: 0.5 })]);
    expect(w.polylines[0]).toEqual([[0, 5], [10, 5]]); // the line under it stays whole
  });

  it('a fill reaching off the page is cut to it, and counts in the bounds', () => {
    const w = walkOperatorList(ops([PDF_OPS.constructPath, path(PDF_OPS.fill, M, -10, 10, L, 50, 10, L, 50, 50, L, -10, 50, Z)]), ID, 0.01);
    const cut = clipToPage(w, [], 100, 100).walk;
    const xs = cut.fills[0].polys[0].outer.map((p) => p[0]);
    expect(Math.min(...xs)).toBeCloseTo(0);
    expect(Math.max(...xs)).toBeCloseTo(50);
    const prepared = preparedOf({ ...cut, polylines: [] }, []);
    expect(prepared.fills).toHaveLength(1);
    expect(prepared.bounds).toEqual({ min: [0, 10], max: [50, 50] });
    // A page with no fills carries no fills field.
    expect('fills' in preparedOf({ ...cut, fills: [] }, [])).toBe(false);
  });
});
