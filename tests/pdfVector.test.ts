/**
 * Vector PDF underlays (Dev Note 29b1670f, v109): a page's pdf.js operator
 * list walks into the DXF prepared form. The walker is checked on synthetic
 * operator lists; a generated PDF then goes end to end through pdf.js (the
 * legacy build runs in node), and an image-only page stays raster.
 */
import { describe, expect, it } from 'vitest';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import {
  PDF_DRAW,
  PDF_OPS,
  clipToPage,
  curveTolerance,
  dashChain,
  hasLineWork,
  pageFrame,
  pathChains,
  preparePdfPage,
  textLabelsOf,
  unitSquareArea,
  walkOperatorList,
  type Affine,
  type PdfWalk,
} from '@state/pdfVector';
import { isPdfBytes, loadPdfVectorPage, type PdfOpener } from '@state/pdfReference';
import { densePageContent, minimalPdf } from './helpers/minimalPdf';

const K = 25.4 / 72; // mm per point
const ID: Affine = [1, 0, 0, 1, 0, 0];
const { moveTo: M, lineTo: L, curveTo: C, closePath: Z } = PDF_DRAW;
const path = (paint: number, ...buf: number[]) => [paint, [new Float32Array(buf)], null];
const ops = (...list: [number, unknown[] | null][]) => ({ fnArray: list.map(([f]) => f), argsArray: list.map(([, a]) => a) });

describe('the op walker', () => {
  it('pins the pdf.js operator codes it reads', () => {
    for (const [name, code] of Object.entries(PDF_OPS)) expect((pdfjs.OPS as Record<string, number>)[name], name).toBe(code);
  });

  it('draws a stroked line and a rectangle in their stroke colours', () => {
    const w = walkOperatorList(
      ops(
        [PDF_OPS.setStrokeRGBColor, ['#ff0000']],
        [PDF_OPS.constructPath, path(PDF_OPS.stroke, M, 0, 0, L, 10, 0)],
        [PDF_OPS.setStrokeRGBColor, ['#000000']],
        [PDF_OPS.constructPath, path(PDF_OPS.stroke, M, 0, 0, L, 5, 0, L, 5, 5, L, 0, 5, Z)],
      ),
      ID,
      0.01,
    );
    expect(w.paths).toBe(2);
    expect(w.polylines[0]).toEqual([[0, 0], [10, 0]]);
    expect(w.meta[0]).toEqual({ layer: 'pdf #ff0000', color: 0xff0000, width: 1 }); // the default 1-unit pen
    // A closed rectangle comes back to its start; black is the underlay's own ink.
    expect(w.polylines[1]).toEqual([[0, 0], [5, 0], [5, 5], [0, 5], [0, 0]]);
    expect(w.meta[1]).toEqual({ layer: 'pdf', color: 0, width: 1 });
  });

  it('flattens a curve within the tolerance', () => {
    // A quarter circle as a cubic (radius 100, kappa 0.5523).
    const k = 55.23;
    const w = walkOperatorList(ops([PDF_OPS.constructPath, path(PDF_OPS.stroke, M, 100, 0, C, 100, k, k, 100, 0, 100)]), ID, 0.05);
    const pts = w.polylines[0];
    expect(pts.length).toBeGreaterThan(8);
    expect(pts[0]).toEqual([100, 0]);
    expect(pts[pts.length - 1][0]).toBeCloseTo(0, 5);
    expect(pts[pts.length - 1][1]).toBeCloseTo(100, 5);
    for (const [x, y] of pts) expect(Math.abs(Math.hypot(x, y) - 100)).toBeLessThan(0.1);
    // Mid-chord deviation from the true arc stays near the tolerance.
    for (let i = 1; i < pts.length; i++) {
      const mx = (pts[i][0] + pts[i - 1][0]) / 2;
      const my = (pts[i][1] + pts[i - 1][1]) / 2;
      expect(100 - Math.hypot(mx, my)).toBeLessThan(0.1);
    }
  });

  it('applies transforms, and restore brings back the outer transform and colour', () => {
    const w = walkOperatorList(
      ops(
        [PDF_OPS.save, null],
        [PDF_OPS.transform, [2, 0, 0, 2, 100, 50]],
        [PDF_OPS.setStrokeRGBColor, ['#00ff00']],
        [PDF_OPS.constructPath, path(PDF_OPS.stroke, M, 0, 0, L, 10, 0)],
        [PDF_OPS.restore, null],
        [PDF_OPS.constructPath, path(PDF_OPS.stroke, M, 0, 0, L, 10, 0)],
        [PDF_OPS.paintFormXObjectBegin, [[0, 1, -1, 0, 0, 0], [0, -1, 10, 1]]], // its BBox holds the line
        [PDF_OPS.constructPath, path(PDF_OPS.stroke, M, 0, 0, L, 10, 0)],
        [PDF_OPS.paintFormXObjectEnd, null],
      ),
      [1, 0, 0, 1, 1, 1],
      0.01,
    );
    expect(w.polylines[0]).toEqual([[101, 51], [121, 51]]);
    expect(w.meta[0].color).toBe(0x00ff00);
    expect(w.polylines[1]).toEqual([[1, 1], [11, 1]]);
    expect(w.meta[1].color).toBe(0);
    // The form's matrix turns its line work a quarter turn.
    expect(w.polylines[2]).toEqual([[1, 1], [1, 11]]);
  });

  it('draws a fill as its outline in the fill colour, leaves out white masks and unpainted paths', () => {
    const w = walkOperatorList(
      ops(
        [PDF_OPS.setFillRGBColor, ['#ffffff']],
        [PDF_OPS.constructPath, path(PDF_OPS.fill, M, 0, 0, L, 100, 0, L, 100, 100, Z)],
        [PDF_OPS.setFillRGBColor, ['#808080']],
        [PDF_OPS.constructPath, path(PDF_OPS.fill, M, 0, 0, L, 4, 0, L, 4, 4, L, 0, 4)],
        [PDF_OPS.constructPath, path(PDF_OPS.endPath, M, 0, 0, L, 9, 9)],
        [PDF_OPS.setStrokeTransparent, []],
        [PDF_OPS.constructPath, path(PDF_OPS.stroke, M, 0, 0, L, 9, 9)],
      ),
      ID,
      0.01,
    );
    expect(w.paths).toBe(1);
    expect(w.polylines).toEqual([[[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]]]);
    expect(w.meta[0].color).toBe(0x808080);
  });

  it('cuts dashed strokes, scaled by the transform', () => {
    const w = walkOperatorList(
      ops(
        [PDF_OPS.transform, [2, 0, 0, 2, 0, 0]],
        [PDF_OPS.setDash, [[2, 3], 0]],
        [PDF_OPS.constructPath, path(PDF_OPS.stroke, M, 0, 0, L, 10, 0)],
      ),
      ID,
      0.01,
    );
    // 20 units long, dash 4 on / 6 off: dashes at 0-4, 10-14.
    expect(w.polylines).toEqual([
      [[0, 0], [4, 0]],
      [[10, 0], [14, 0]],
    ]);
    expect(dashChain([[0, 0], [10, 0]], [2, 2], 1)).toEqual([
      [[0, 0], [1, 0]],
      [[3, 0], [5, 0]],
      [[7, 0], [9, 0]],
    ]);
  });

  it('counts images and shadings, which it does not draw', () => {
    const w = walkOperatorList(ops([PDF_OPS.paintImageXObject, ['img_1', 10, 10]], [PDF_OPS.shadingFill, ['sh']], [PDF_OPS.paintInlineImageXObject, [{}]]), ID, 0.01);
    expect(w).toMatchObject({ paths: 0, images: 2, shadings: 1, polylines: [] });
  });

  it('a page covered by a picture still has line work when it has markup on it', () => {
    const page = { width: 100, height: 200 };
    // A full-page scan plus one markup line.
    const scan = walkOperatorList(
      ops(
        [PDF_OPS.save, null],
        [PDF_OPS.transform, [100, 0, 0, 200, 0, 0]],
        [PDF_OPS.paintImageXObject, ['img_1', 10, 10]],
        [PDF_OPS.restore, null],
        [PDF_OPS.constructPath, path(PDF_OPS.stroke, M, 10, 10, L, 50, 10)],
      ),
      ID,
      0.01,
      page,
    );
    expect(scan.imageArea).toBeCloseTo(20000);
    expect(scan.paths).toBe(1);
    // How much of the page pictures cover decides nothing: the user picks lines or picture.
    expect(hasLineWork(scan, 0)).toBe(true);
    expect(hasLineWork({ paths: 0 }, 3)).toBe(true); // a text-only page has lines
    expect(hasLineWork({ paths: 0 }, 0)).toBe(false); // an image-only or empty page
    // A picture's footprint is clipped to the page: one hanging half off counts half.
    expect(unitSquareArea([100, 0, 0, 100, 50, 0], page)).toBeCloseTo(5000);
    expect(unitSquareArea([0, 100, -100, 0, 0, 0])).toBeCloseTo(10000); // rotated: area kept
  });

  it('a pattern fill or stroke (hatch, gradient as colour) is counted, not drawn as an outline', () => {
    const w = walkOperatorList(
      ops(
        [PDF_OPS.setFillColorN, ['TilingPattern', null, [], [1, 0, 0, 1, 0, 0], [0, 0, 5, 5], 5, 5, 1]],
        [PDF_OPS.constructPath, path(PDF_OPS.fill, M, 0, 0, L, 4, 0, L, 4, 4, Z)],
        [PDF_OPS.setStrokeColorN, ['Shading', 'RadialAxial']],
        [PDF_OPS.constructPath, path(PDF_OPS.stroke, M, 0, 0, L, 9, 0)],
        [PDF_OPS.setFillRGBColor, ['#ff0000']],
        [PDF_OPS.constructPath, path(PDF_OPS.fill, M, 0, 0, L, 4, 0, L, 4, 4, Z)],
      ),
      ID,
      0.01,
    );
    expect(w.patterns).toBe(2);
    expect(w.paths).toBe(1); // the plain red fill after the patterns
    expect(w.meta).toEqual([{ layer: 'pdf #ff0000', color: 0xff0000, fillEdge: true }]);
    expect(w.fills).toHaveLength(1); // pattern fills are not filled either
  });

  it('tracks invisible text (render mode 3 and 7) through save and restore', () => {
    const glyphs = (s: string) => [...s].map((c) => ({ unicode: c }));
    const w = walkOperatorList(
      ops(
        [PDF_OPS.showText, [glyphs('Plan A')]],
        [PDF_OPS.save, null],
        [PDF_OPS.setTextRenderingMode, [3]],
        [PDF_OPS.showText, [[...glyphs('OCR'), -250, ...glyphs('words')]]],
        [PDF_OPS.restore, null],
        [PDF_OPS.showText, [glyphs('B')]],
      ),
      ID,
      0.01,
    );
    expect(w.shownText).toBe('PlanAB');
    expect(w.hiddenText).toBe('OCRwords');
    const items = [
      { str: 'Plan A', transform: [10, 0, 0, 10, 0, 0] },
      { str: 'OCR words', transform: [10, 0, 0, 10, 0, 20] },
      { str: 'B', transform: [10, 0, 0, 10, 0, 40] },
    ];
    expect(textLabelsOf(items, ID, w).map((t) => t.text)).toEqual(['Plan A', 'B']);
    // A page that only hides its text shows none.
    expect(textLabelsOf(items, ID, { shownText: '', hiddenText: 'x' })).toEqual([]);
  });

  it('cuts line work and labels to the page (the crop box)', () => {
    const walk: PdfWalk = {
      polylines: [
        [[10, 10], [20, 10]], // inside
        [[-10, 50], [50, 50], [50, 150]], // leaves left and top
        [[-20, -20], [-10, -20]], // wholly outside
      ],
      meta: [
        { layer: 'pdf', color: null },
        { layer: 'pdf #ff0000', color: 0xff0000 },
        { layer: 'pdf', color: null },
      ],
      paths: 3,
      images: 0,
      shadings: 0,
      patterns: 0,
      imageArea: 0,
      shownText: '',
      hiddenText: '',
      runs: [],
      fillBoxes: [],
      fills: [],
    };
    const label = (x: number, y: number) => ({ text: 't', x, y, height: 1, rotation: 0, layer: 'pdf', color: null, anchorX: 'left' as const, anchorY: 'bottom' as const });
    const out = clipToPage(walk, [label(5, 5), label(-1, 5)], 100, 100);
    expect(out.walk.polylines).toEqual([
      [[10, 10], [20, 10]],
      [[0, 50], [50, 50], [50, 100]],
    ]);
    expect(out.walk.meta[1].color).toBe(0xff0000);
    expect(out.labels).toHaveLength(1);
  });

  it('a large curve still flattens within the tolerance', () => {
    // A quarter circle of radius 600 mm (a big arc on an A1 sheet) at the A1 tolerance.
    const r = 600;
    const k = 0.5523 * r;
    const tol = curveTolerance(841, 594);
    const pts = walkOperatorList(ops([PDF_OPS.constructPath, path(PDF_OPS.stroke, M, r, 0, C, r, k, k, r, 0, r)]), ID, tol).polylines[0];
    for (let i = 1; i < pts.length; i++) {
      const mx = (pts[i][0] + pts[i - 1][0]) / 2;
      const my = (pts[i][1] + pts[i - 1][1]) / 2;
      // The chord's middle against the cubic (which itself is within 0.03 % of the circle).
      expect(r - Math.hypot(mx, my)).toBeLessThan(tol + r * 3e-4);
    }
    expect(pts.length - 1).toBeGreaterThan(64);
  });

  it('turns text items into labels at their baseline, size and angle', () => {
    const [t, rot] = textLabelsOf(
      [
        { str: 'Hello', transform: [12, 0, 0, 12, 72, 700] },
        { str: '  ' },
        { str: 'Up', transform: [0, 10, -10, 0, 50, 50] },
      ],
      [K, 0, 0, K, 0, 0],
    );
    // No run to take a colour from: black, the PDF default fill (null would draw in the muted ink).
    expect(t).toMatchObject({ text: 'Hello', anchorX: 'left', anchorY: 'bottom', rotation: 0, color: 0 });
    expect(rot.color).toBe(0);
    expect(t.x).toBeCloseTo(72 * K);
    expect(t.y).toBeCloseTo(700 * K);
    // The renderer draws the em size as height / 0.71: 12 pt.
    expect(t.height / 0.71).toBeCloseTo(12 * K);
    expect(rot.rotation).toBeCloseTo(90);
  });

  it('the page frame maps points to paper mm, lower-left origin, y up', () => {
    // pdf.js' viewport transform for an unrotated A4 page flips y.
    const f = pageFrame({ height: 842, transform: [1, 0, 0, -1, 0, 842] });
    const [a, b, c, d, e, g] = f;
    const at = (x: number, y: number) => [a * x + c * y + e, b * x + d * y + g];
    expect(at(0, 0)[0]).toBeCloseTo(0);
    expect(at(0, 0)[1]).toBeCloseTo(0);
    expect(at(595, 842)[0]).toBeCloseTo(595 * K);
    expect(at(595, 842)[1]).toBeCloseTo(842 * K);
    expect(curveTolerance(210, 297)).toBeCloseTo(0.01);
    expect(curveTolerance(1189, 841)).toBeCloseTo(0.029, 3);
  });

  it('stops reading a path at a code it does not know', () => {
    expect(pathChains([M, 0, 0, L, 1, 0, 99, L, 2, 0], ID, 0.01)).toEqual([[[0, 0], [1, 0]]]);
  });
});

const openLegacy = async (bytes: Uint8Array) => pdfjs.getDocument({ data: bytes.slice() }).promise;

describe('a generated PDF through pdf.js', () => {
  const vectorPdf = () =>
    minimalPdf([
      {
        widthPt: 595,
        heightPt: 842,
        content: [
          '1 0 0 RG 10 10 m 200 10 l 200 100 l S',
          '0 0 1 rg 50 50 30 20 re f',
          'q 2 0 0 2 300 300 cm 0 0 m 10 0 10 10 0 10 c S Q',
          'BT /F1 12 Tf 72 700 Td (Ground floor plan) Tj ET',
        ].join('\n'),
      },
      { widthPt: 200, heightPt: 100, content: 'q 100 0 0 50 10 10 cm /Im0 Do Q', images: [[4, 4]] },
    ]);

  it('a vector page becomes line work and text in paper mm', async () => {
    const bytes = vectorPdf();
    expect(isPdfBytes(bytes.buffer as ArrayBuffer)).toBe(true);
    const doc = await openLegacy(bytes);
    const prepared = await preparePdfPage(await doc.getPage(1));
    await doc.loadingTask.destroy();
    expect(prepared).not.toBeNull();
    const p = prepared!;
    // The red polyline, in mm.
    const red = p.polylines.find((_, i) => p.polylineMeta[i].color === 0xff0000)!;
    expect(red).toHaveLength(3);
    expect(red[0][0]).toBeCloseTo(10 * K, 4);
    expect(red[2][1]).toBeCloseTo(100 * K, 4);
    // The blue filled rectangle's outline.
    const blue = p.polylines.find((_, i) => p.polylineMeta[i].color === 0x0000ff)!;
    expect(blue).toHaveLength(5);
    expect(blue[2][0]).toBeCloseTo(80 * K, 4);
    expect(blue[2][1]).toBeCloseTo(70 * K, 4);
    // The curve, scaled 2x about (300, 300).
    const curve = p.polylines.find((pl) => pl.length > 5)!;
    expect(curve[0][0]).toBeCloseTo(300 * K, 3);
    expect(curve[curve.length - 1][1]).toBeCloseTo(320 * K, 3);
    expect(p.textLabels).toHaveLength(1);
    expect(p.textLabels[0]).toMatchObject({ text: 'Ground floor plan' });
    expect(p.textLabels[0].x).toBeCloseTo(72 * K, 3);
    expect(p.textLabels[0].y).toBeCloseTo(700 * K, 3);
    expect(p.layers).toEqual({});
    expect(p.renderedCount).toBe(4);
    expect(p.bounds!.max[1]).toBeCloseTo(700 * K, 2);
  });

  it('an image-only page stays raster (null); a reload converts the page it is given, sharing one document', async () => {
    const doc = await openLegacy(vectorPdf());
    expect(await preparePdfPage(await doc.getPage(2))).toBeNull();
    await doc.loadingTask.destroy();
    let opened = 0;
    let destroyed = 0;
    const open: PdfOpener = async (b) => {
      opened++;
      const d = await openLegacy(b);
      return {
        pages: Array.from({ length: d.numPages }, (_, i) => ({ page: i + 1, widthPt: 1, heightPt: 1 })),
        render: async () => null,
        vector: async (n, o) => preparePdfPage(await d.getPage(n), o),
        destroy: () => {
          destroyed++;
          void d.loadingTask.destroy();
        },
      };
    };
    const buf = vectorPdf().buffer as ArrayBuffer;
    // Two pages of one stored file loading together open it once.
    const [p1, p2] = await Promise.all([loadPdfVectorPage(buf, 1, open, 'k'), loadPdfVectorPage(buf, 2, open, 'k')]);
    expect(opened).toBe(1);
    await new Promise((r) => setTimeout(r, 0));
    expect(destroyed).toBe(1);
    expect(p1.textLabels).toHaveLength(1);
    expect(p2.polylines).toEqual([]);
    expect(p2.skipped).toEqual({ image: 1 });
    await expect(loadPdfVectorPage(buf, 5, open)).rejects.toThrow(/no page 5/);
  });

  it('a scan with a markup line, a border and an OCR layer converts its line work when asked for lines', async () => {
    const bytes = minimalPdf([
      {
        widthPt: 595,
        heightPt: 842,
        content: [
          'q 595 0 0 842 0 0 cm /Im0 Do Q',
          '1 0 0 RG 100 100 m 200 100 l S',
          '0 0 0 RG 10 10 575 822 re S',
          'BT 3 Tr /F1 8 Tf 100 700 Td (OCR invisible text) Tj ET',
        ].join('\n'),
        images: [[4, 4]],
      },
    ]);
    const doc = await openLegacy(bytes);
    const p = (await preparePdfPage(await doc.getPage(1)))!;
    expect(p).not.toBeNull();
    expect(p.polylines.length).toBeGreaterThanOrEqual(2); // the markup line and the border
    expect(p.textLabels).toEqual([]); // the OCR layer is invisible text
    expect(p.skipped).toEqual({ image: 1 });
    await doc.loadingTask.destroy();
  });

  it('leaves out invisible text, cuts to the crop box, and counts a gradient fill', async () => {
    const shading =
      '/Pattern << /P1 << /PatternType 2 /Shading << /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 100 0] ' +
      '/Function << /FunctionType 2 /Domain [0 1] /C0 [1 0 0] /C1 [0 0 1] /N 1 >> >> >> >>';
    const bytes = minimalPdf([
      {
        widthPt: 595,
        heightPt: 842,
        pageExtra: '/CropBox [50 50 545 792]',
        resourcesExtra: shading,
        content: [
          '72 72 m 144 72 l S', // inside the crop
          '10 10 m 20 10 l S', // outside it
          '/Pattern cs /P1 scn 100 200 50 50 re f',
          'BT /F1 12 Tf 100 700 Td (Shown) Tj ET',
          'BT 3 Tr /F1 12 Tf 100 600 Td (InvisibleOCR) Tj ET',
          'BT /F1 12 Tf 10 20 Td (Offpage) Tj ET',
        ].join('\n'),
      },
    ]);
    const doc = await openLegacy(bytes);
    const p = (await preparePdfPage(await doc.getPage(1)))!;
    await doc.loadingTask.destroy();
    expect(p.textLabels.map((t) => t.text)).toEqual(['Shown']);
    // The crop's lower-left corner is the paper origin: the line at 72 pt sits 22 pt in.
    expect(p.polylines).toHaveLength(1);
    expect(p.polylines[0][0][0]).toBeCloseTo(22 * K, 3);
    expect(p.polylines[0][0][1]).toBeCloseTo(22 * K, 3);
    expect(p.bounds!.min[0]).toBeGreaterThanOrEqual(0);
    expect(p.bounds!.min[1]).toBeGreaterThanOrEqual(0);
    expect(p.skipped).toEqual({ pattern: 1 });
  });

  it('a dense A1 sheet: 100k+ segments convert, timed', async () => {
    const A1 = { w: 2384, h: 1684 };
    const bytes = minimalPdf([{ widthPt: A1.w, heightPt: A1.h, content: densePageContent(A1.w, A1.h, 140, 140) }]);
    const t0 = performance.now();
    const doc = await openLegacy(bytes);
    const page = await doc.getPage(1);
    const list = await page.getOperatorList();
    const t1 = performance.now();
    const viewport = page.getViewport({ scale: 1 });
    const walk = walkOperatorList(list, pageFrame(viewport), curveTolerance(A1.w * K, A1.h * K));
    const t2 = performance.now();
    await doc.loadingTask.destroy();
    let segments = 0;
    for (const pl of walk.polylines) segments += pl.length - 1;
    console.info(
      `dense A1: ${(bytes.length / 1e6).toFixed(1)} MB, ${walk.paths} paths, ${segments} segments; pdf.js parse ${(t1 - t0).toFixed(0)} ms, walk ${(t2 - t1).toFixed(0)} ms`,
    );
    expect(segments).toBeGreaterThan(100_000);
  }, 60_000);
});

describe('what the page hides: clips, opacity, white text, slivers, the page edge', () => {
  const glyphs = (s: string) => [...s].map((c) => ({ unicode: c, width: 500, isSpace: c === ' ' }));
  const text = (x: number, y: number, s: string): [number, unknown[] | null][] => [
    [PDF_OPS.beginText, []],
    [PDF_OPS.setFont, ['F1', 10]],
    [PDF_OPS.setTextMatrix, [[1, 0, 0, 1, x, y]]],
    [PDF_OPS.showText, [glyphs(s)]],
  ];
  const item = (x: number, y: number, str: string) => ({ str, transform: [10, 0, 0, 10, x, y] });
  const area = (r: number[][]) => {
    let s = 0;
    for (let i = 1; i < r.length; i++) s += r[i - 1][0] * r[i][1] - r[i][0] * r[i - 1][1];
    return Math.abs(s) / 2;
  };

  it('a W n rectangle clip cuts strokes until restore (edges grown by 0.05)', () => {
    const w = walkOperatorList(
      ops(
        [PDF_OPS.save, null],
        [PDF_OPS.clip, []],
        [PDF_OPS.constructPath, path(PDF_OPS.endPath, M, 0, 0, L, 10, 0, L, 10, 10, L, 0, 10, Z)],
        [PDF_OPS.constructPath, path(PDF_OPS.stroke, M, -5, 5, L, 20, 5)],
        [PDF_OPS.constructPath, path(PDF_OPS.stroke, M, 30, 30, L, 40, 30)], // wholly outside
        [PDF_OPS.restore, null],
        [PDF_OPS.constructPath, path(PDF_OPS.stroke, M, -5, 5, L, 20, 5)],
      ),
      ID,
      0.01,
    );
    expect(w.paths).toBe(2);
    expect(w.polylines[0][0][0]).toBeCloseTo(-0.05, 9);
    expect(w.polylines[0][1][0]).toBeCloseTo(10.05, 9);
    expect(w.polylines[1]).toEqual([[-5, 5], [20, 5]]);
  });

  it('a clip applies after the path that makes it is painted (W S)', () => {
    const w = walkOperatorList(
      ops([PDF_OPS.clip, []], [PDF_OPS.constructPath, path(PDF_OPS.stroke, M, 0, 0, L, 10, 0)], [PDF_OPS.constructPath, path(PDF_OPS.stroke, M, 0, 5, L, 10, 5)]),
      ID,
      0.01,
    );
    expect(w.polylines[0]).toEqual([[0, 0], [10, 0]]);
    expect(w.polylines).toHaveLength(1); // a zero-area clip hides what follows
  });

  it('a W* n zone with a hole cuts a hatch line around the hole', () => {
    const w = walkOperatorList(
      ops(
        [PDF_OPS.eoClip, []],
        [PDF_OPS.constructPath, path(PDF_OPS.endPath, M, 0, 0, L, 100, 0, L, 100, 100, L, 0, 100, Z, M, 40, 40, L, 60, 40, L, 60, 60, L, 40, 60, Z)],
        [PDF_OPS.constructPath, path(PDF_OPS.stroke, M, -10, 50, L, 110, 50)],
        [PDF_OPS.constructPath, path(PDF_OPS.stroke, M, 5, -10, L, 5, 110)],
      ),
      ID,
      0.01,
    );
    expect(w.polylines).toHaveLength(3);
    const [a, b, c] = w.polylines;
    expect(a[0][0]).toBeCloseTo(0, 9);
    expect(a[1][0]).toBeCloseTo(40, 9);
    expect(b[0][0]).toBeCloseTo(60, 9);
    expect(b[1][0]).toBeCloseTo(100, 9);
    expect(c[0][1]).toBeCloseTo(0, 9);
    expect(c[1][1]).toBeCloseTo(100, 9);
  });

  it('a rectangle fill under a polygon clip draws the clipped region (re f)', () => {
    const w = walkOperatorList(
      ops(
        [PDF_OPS.clip, []],
        [PDF_OPS.constructPath, path(PDF_OPS.endPath, M, 0, 0, L, 10, 0, L, 0, 10, Z)],
        [PDF_OPS.setFillRGBColor, ['#ff0000']],
        [PDF_OPS.constructPath, path(PDF_OPS.fill, M, 0, 0, L, 10, 0, L, 10, 10, L, 0, 10, Z)],
        [PDF_OPS.constructPath, path(PDF_OPS.fill, M, 20, 20, L, 30, 20, L, 30, 30, Z)], // outside
      ),
      ID,
      0.01,
    );
    expect(w.paths).toBe(1);
    expect(w.polylines).toHaveLength(1);
    const r = w.polylines[0];
    expect(r[0]).toEqual(r[r.length - 1]);
    expect(r).toHaveLength(4); // the triangle, closed
    expect(area(r)).toBeCloseTo(50, 6);
    // A rectangle fill under a rectangle clip is the rectangles' overlap.
    const q = walkOperatorList(
      ops(
        [PDF_OPS.clip, []],
        [PDF_OPS.constructPath, path(PDF_OPS.endPath, M, 0, 0, L, 10, 0, L, 10, 10, L, 0, 10, Z)],
        [PDF_OPS.constructPath, path(PDF_OPS.fill, M, 5, 5, L, 20, 5, L, 20, 20, L, 5, 20, Z)],
      ),
      ID,
      0.01,
    );
    expect(q.polylines[0]).toEqual([[5, 5], [10, 5], [10, 10], [5, 10], [5, 5]]);
  });

  it('a label inside a clip stays, one a clip hides goes, and text after restore is free', () => {
    const w = walkOperatorList(
      ops(
        [PDF_OPS.save, null],
        [PDF_OPS.clip, []],
        [PDF_OPS.constructPath, path(PDF_OPS.endPath, M, 0, 0, L, 50, 0, L, 50, 50, L, 0, 50, Z)],
        ...text(10, 10, 'In'),
        ...text(80, 10, 'Out'),
        [PDF_OPS.restore, null],
        ...text(80, 30, 'Free'),
      ),
      ID,
      0.01,
    );
    expect(w.runs.map((r) => r.text)).toEqual(['In', 'Out', 'Free']);
    // The run's baseline: from its origin, 0.5 em per glyph.
    expect(w.runs[1].from).toEqual([80, 10]);
    expect(w.runs[1].to[0]).toBeCloseTo(95);
    const labels = textLabelsOf([item(10, 10, 'In'), item(80, 10, 'Out'), item(80, 30, 'Free'), item(5, 5, 'Unmatched')], ID, w);
    expect(labels.map((t) => t.text)).toEqual(['In', 'Free', 'Unmatched']);
    expect(labels[2].color).toBe(0); // no run matched it: black
    // A repeated word maps by place: the copy the clip hides goes, the other stays.
    const twice = walkOperatorList(
      ops(
        [PDF_OPS.save, null],
        [PDF_OPS.clip, []],
        [PDF_OPS.constructPath, path(PDF_OPS.endPath, M, 0, 0, L, 50, 0, L, 50, 50, L, 0, 50, Z)],
        ...text(100, 10, 'LOT'),
        [PDF_OPS.restore, null],
        ...text(10, 10, 'LOT'),
      ),
      ID,
      0.01,
    );
    expect(textLabelsOf([item(10, 10, 'LOT'), item(100, 10, 'LOT')], ID, twice).map((t) => t.x)).toEqual([10]);
  });

  it('opacity blends toward the paper; nothing is drawn at 0, and a faint fill is a mask', () => {
    const w = walkOperatorList(
      ops(
        [PDF_OPS.setGState, [[['CA', 0.5]]]],
        [PDF_OPS.constructPath, path(PDF_OPS.stroke, M, 0, 0, L, 10, 0)],
        [PDF_OPS.setGState, [[['ca', 0]]]],
        [PDF_OPS.constructPath, path(PDF_OPS.fill, M, 0, 0, L, 4, 0, L, 4, 4, Z)],
        [PDF_OPS.setGState, [[['ca', 0.05]]]],
        [PDF_OPS.constructPath, path(PDF_OPS.fill, M, 0, 0, L, 4, 0, L, 4, 4, Z)],
        [PDF_OPS.setGState, [[['ca', 0.5]]]],
        [PDF_OPS.setFillRGBColor, ['#0000ff']],
        [PDF_OPS.constructPath, path(PDF_OPS.fill, M, 0, 0, L, 4, 0, L, 4, 4, Z)],
      ),
      ID,
      0.01,
    );
    expect(w.paths).toBe(2);
    expect(w.meta.map((m) => m.color)).toEqual([0x808080, 0x8080ff]);
  });

  it('white text on paper goes; white text on a dark bar stays, and text keeps its colour', () => {
    const w = walkOperatorList(
      ops(
        [PDF_OPS.setFillRGBColor, ['#ffffff']],
        ...text(10, 10, 'Stamp'),
        [PDF_OPS.setFillRGBColor, ['#000000']],
        [PDF_OPS.constructPath, path(PDF_OPS.fill, M, 50, 0, L, 150, 0, L, 150, 20, L, 50, 20, Z)],
        [PDF_OPS.setFillRGBColor, ['#ffffff']],
        ...text(60, 5, 'Bar'),
        [PDF_OPS.setFillRGBColor, ['#464646']],
        ...text(10, 40, 'Title'),
      ),
      ID,
      0.01,
    );
    const labels = textLabelsOf([item(10, 10, 'Stamp'), item(60, 5, 'Bar'), item(10, 40, 'Title')], ID, w);
    expect(labels.map((t) => [t.text, t.color])).toEqual([
      ['Bar', 0xffffff],
      ['Title', 0x464646],
    ]);
  });

  it('a label that starts with a white indent run keeps the colour of the text after it', () => {
    const w = walkOperatorList(
      ops(
        [PDF_OPS.setFillRGBColor, ['#ffffff']],
        ...text(10, 10, '-'),
        [PDF_OPS.setFillRGBColor, ['#000000']],
        ...text(12, 10, 'Note'),
      ),
      ID,
      0.01,
    );
    const labels = textLabelsOf([item(10, 10, '- Note')], ID, w);
    expect(labels.map((t) => [t.text, t.color])).toEqual([['- Note', 0]]);
  });

  it('a fill ring too thin to paint is left out; a thin filled strip used as a line stays', () => {
    const w = walkOperatorList(
      ops(
        [PDF_OPS.setFillRGBColor, ['#ff9900']],
        [PDF_OPS.constructPath, path(PDF_OPS.fill, M, 0, 0, L, 66, 0, L, 66, 0.002, L, 0, 0.002, Z)],
        [PDF_OPS.constructPath, path(PDF_OPS.fill, M, 0, 10, L, 66, 10, L, 66, 10.1, L, 0, 10.1, Z)],
      ),
      ID,
      0.01,
    );
    expect(w.paths).toBe(1);
    expect(w.polylines).toHaveLength(1);
    expect(w.polylines[0][0][1]).toBeCloseTo(10, 5);
  });

  it('a border on the crop box keeps all four edges (float32 path coordinates)', () => {
    const W = 2383.94;
    const H = 1683.78;
    const f = (v: number) => Math.fround(v) * K;
    const walk: PdfWalk = {
      polylines: [[[0, 0], [f(W), 0], [f(W), f(H)], [0, f(H)], [0, 0]]],
      meta: [{ layer: 'pdf', color: null }],
      paths: 1,
      images: 0,
      shadings: 0,
      patterns: 0,
      imageArea: 0,
      shownText: '',
      hiddenText: '',
      runs: [],
      fillBoxes: [],
      fills: [],
    };
    expect(f(H)).toBeGreaterThan(H * K); // the case: just outside the page
    const out = clipToPage(walk, [], W * K, H * K);
    expect(out.walk.polylines).toHaveLength(1);
    expect(out.walk.polylines[0]).toHaveLength(5);
  });

  it('through pdf.js: a W n clip, CA opacity and a border on the crop box', async () => {
    const W = 2383.94;
    const H = 1683.78;
    const bytes = minimalPdf([
      {
        widthPt: W,
        heightPt: H,
        resourcesExtra: '/ExtGState << /G1 << /CA 0.5 >> >>',
        content: [
          `0 0 ${W} ${H} re S`,
          'q 100 100 200 200 re W n 0 0 0 RG 0 200 m 2000 200 l S',
          'BT /F1 12 Tf 150 150 Td (Inside) Tj ET',
          'BT /F1 12 Tf 1000 150 Td (Hidden) Tj ET Q',
          'q /G1 gs 0 0 0 RG 100 1000 m 200 1000 l S Q',
        ].join(' '),
      },
    ]);
    const doc = await openLegacy(bytes);
    const p = (await preparePdfPage(await doc.getPage(1)))!;
    await doc.loadingTask.destroy();
    expect(p.textLabels.map((t) => t.text)).toEqual(['Inside']);
    let border = 0;
    let hatch: number[][] | undefined;
    for (const pl of p.polylines) {
      if (pl.length === 5) for (let i = 1; i < pl.length; i++) border += Math.hypot(pl[i][0] - pl[i - 1][0], pl[i][1] - pl[i - 1][1]);
      if (pl.length === 2 && Math.abs(pl[0][1] - 200 * K) < 1e-3) hatch = pl;
    }
    expect(border).toBeCloseTo(2 * (W + H) * K, 2);
    expect(hatch![0][0]).toBeCloseTo(100 * K - 0.05, 3);
    expect(hatch![1][0]).toBeCloseTo(300 * K + 0.05, 3);
    expect(p.polylineMeta.map((m) => m.color)).toContain(0x808080);
  });

  it('through pdf.js: a layer switched off paints and hides nothing; a form BBox cuts its fill and strokes', async () => {
    const form = '1 g 0 0 595 842 re f 0 0 1 RG 0 600 m 595 600 l S';
    const bytes = minimalPdf(
      [
        {
          widthPt: 595,
          heightPt: 842,
          resourcesExtra: '/Properties << /L1 4 0 R >> /XObject << /Fm0 5 0 R >>',
          content: [
            '0 0 0 RG 20 400 m 500 400 l S',
            '/OC /L1 BDC 0.6 g 200 300 200 200 re f BT /F1 12 Tf 250 450 Td (Secret) Tj ET EMC',
            'BT /F1 12 Tf 100 700 Td (Shown) Tj ET',
            '/Fm0 Do', // a white page-size fill, its BBox only x 0..50
          ].join('\n'),
        },
      ],
      {
        catalogExtra: '/OCProperties << /OCGs [4 0 R] /D << /OFF [4 0 R] >> >>',
        objects: [
          '<< /Type /OCG /Name (Hidden) >>',
          `<< /Type /XObject /Subtype /Form /BBox [0 0 50 842] /Length ${form.length} >>\nstream\n${form}\nendstream`,
        ],
      },
    );
    const doc = await openLegacy(bytes);
    const page = await doc.getPage(1);
    // The document's layers, found from the page or handed in.
    for (const p of [(await preparePdfPage(page))!, (await preparePdfPage(page, { layers: doc.getOptionalContentConfig() }))!]) {
      expect(p.textLabels.map((t) => t.text)).toEqual(['Shown']);
      expect(p.polylineMeta.map((m) => m.color)).not.toContain(0x999999); // the grey rectangle
      // The black line: only its part under the BBox (x 20..50) is hidden.
      const line = p.polylines.filter((_, i) => p.polylineMeta[i].color === 0);
      expect(line).toHaveLength(1);
      expect(line[0][0][0]).toBeCloseTo(50 * K, 1);
      expect(line[0][1][0]).toBeCloseTo(500 * K, 3);
      // The form's blue stroke, cut to the BBox.
      const blue = p.polylines.find((_, i) => p.polylineMeta[i].color === 0x0000ff)!;
      expect(blue[1][0]).toBeCloseTo(50 * K + 0.05, 3);
    }
    await doc.loadingTask.destroy();
  });
});
