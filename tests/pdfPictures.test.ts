/**
 * Vector PDF underlays, "true black and pictures should show": black ink keeps
 * colour 0 (the prepared drawing says `trueColor`), the walk bounds the page's
 * pictures, an opaque picture hides the line work, labels and fills painted
 * before it, and the page renders with its pictures only (paths and text
 * filtered out, transparent elsewhere) through pdf.js in node.
 */
import { describe, expect, it, vi } from 'vitest';
import { createCanvas } from '@napi-rs/canvas';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PDF_DRAW, PDF_OPS, preparePdfPage, preparedOf, textLabelsOf, walkOperatorList, type Affine } from '@state/pdfVector';
import { cutFillsUnder, imageDataOpaque, opaqueImageRefs, picturesKeepOp, picturesOp, renderPdfPictures, type PicturesCanvas, type PicturesPage } from '@state/pdfPictures';
import { PDF_MAX_DIM, PDF_MAX_DPI, preparePdfPageWithPictures } from '@state/pdfReference';
import type { EmbeddedImage } from '@core/index';
import type { Vec2 } from '@state/dxf/prepareDxf';
import { minimalPdf } from './helpers/minimalPdf';

const K = 25.4 / 72;
const ID: Affine = [1, 0, 0, 1, 0, 0];
const { moveTo: M, lineTo: L, closePath: Z } = PDF_DRAW;
const path = (paint: number, ...buf: number[]) => [paint, [new Float32Array(buf)], null];
const ops = (...list: [number, unknown[] | null][]) => ({ fnArray: list.map(([f]) => f), argsArray: list.map(([, a]) => a) });
const square = (x0: number, y0: number, x1: number, y1: number) => [M, x0, y0, L, x1, y0, L, x1, y1, L, x0, y1, Z];
const PAGE = { width: 200, height: 200 };
/** An image painted over [x, x + w] x [y, y + h]. */
const image = (id: unknown, x: number, y: number, w: number, h: number, fn: number = PDF_OPS.paintImageXObject): [number, unknown[] | null][] => [
  [PDF_OPS.save, null],
  [PDF_OPS.transform, [w, 0, 0, h, x, y]],
  [fn, [id, 2, 2]],
  [PDF_OPS.restore, null],
];
const covers = (polys: { outer: Vec2[]; holes: Vec2[][] }[], p: Vec2): boolean => {
  let inside = false;
  for (const poly of polys)
    for (const r of [poly.outer, ...poly.holes])
      for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        const a = r[j];
        const b = r[i];
        if (a[1] > p[1] !== b[1] > p[1] && p[0] < a[0] + ((p[1] - a[1]) * (b[0] - a[0])) / (b[1] - a[1])) inside = !inside;
      }
  return inside;
};

describe('true black', () => {
  it('black strokes, fills and text keep colour 0 on the plain pdf layer; the drawing says trueColor', () => {
    const glyphs = [...'Plan'].map((c) => ({ unicode: c, width: 500 }));
    const w = walkOperatorList(
      ops(
        [PDF_OPS.constructPath, path(PDF_OPS.stroke, M, 0, 0, L, 10, 0)],
        [PDF_OPS.constructPath, path(PDF_OPS.fill, ...square(20, 20, 30, 30))],
        [PDF_OPS.beginText, []],
        [PDF_OPS.setFont, ['F1', 10]],
        [PDF_OPS.setTextMatrix, [[1, 0, 0, 1, 50, 50]]],
        [PDF_OPS.showText, [glyphs]],
      ),
      ID,
      0.01,
    );
    expect(w.meta[0]).toEqual({ layer: 'pdf', color: 0, width: 1 });
    expect(w.fills[0]).toMatchObject({ color: 0, layer: 'pdf' });
    const labels = textLabelsOf([{ str: 'Plan', transform: [10, 0, 0, 10, 50, 50] }], ID, w);
    expect(labels[0].color).toBe(0);
    const p = preparedOf(w, labels);
    expect(p.trueColor).toBe(true);
    expect(Object.keys(p.layers)).toEqual([]);
  });
});

describe('the pictures the walk bounds', () => {
  it('an image is the unit square through its transform; none is null', () => {
    expect(walkOperatorList(ops([PDF_OPS.constructPath, path(PDF_OPS.stroke, M, 0, 0, L, 1, 0)]), ID, 0.01, PAGE).picturesRect).toBeNull();
    const w = walkOperatorList(ops(...image('img_1', 10, 20, 50, 30)), ID, 0.01, PAGE);
    expect(w.picturesRect).toEqual([10, 20, 60, 50]);
    expect(w.images).toBe(1);
  });

  it('cut by the clips in force and the page; the bounds of several join', () => {
    const w = walkOperatorList(
      ops(
        [PDF_OPS.save, null],
        [PDF_OPS.clip, []],
        [PDF_OPS.constructPath, path(PDF_OPS.endPath, ...square(0, 0, 30, 30))],
        ...image('img_1', 10, 10, 100, 100),
        [PDF_OPS.restore, null],
        ...image('img_2', 150, 150, 100, 20, PDF_OPS.paintImageMaskXObject),
      ),
      ID,
      0.01,
      PAGE,
    );
    // The clip's bounds are grown by 0.05; the second image stops at the page edge.
    expect(w.picturesRect![0]).toBeCloseTo(10);
    expect(w.picturesRect![1]).toBeCloseTo(10);
    expect(w.picturesRect![2]).toBe(200);
    expect(w.picturesRect![3]).toBe(170);
  });

  it('a shading covers its clip, or the page; tiles of a repeat each count', () => {
    const shaded = walkOperatorList(
      ops([PDF_OPS.clip, []], [PDF_OPS.constructPath, path(PDF_OPS.endPath, ...square(40, 40, 60, 80))], [PDF_OPS.shadingFill, ['sh']]),
      ID,
      0.01,
      PAGE,
    );
    expect(shaded.picturesRect![0]).toBeCloseTo(39.95);
    expect(shaded.picturesRect![3]).toBeCloseTo(80.05);
    expect(walkOperatorList(ops([PDF_OPS.shadingFill, ['sh']]), ID, 0.01, PAGE).picturesRect).toEqual([0, 0, 200, 200]);
    const tiles = walkOperatorList(ops([PDF_OPS.paintImageXObjectRepeat, ['img_1', 10, 10, [0, 0, 50, 70]]]), ID, 0.01, PAGE);
    expect(tiles.picturesRect).toEqual([0, 0, 60, 80]);
  });

  it('a picture on a layer switched off is not counted', () => {
    const w = walkOperatorList(
      ops([PDF_OPS.beginMarkedContentProps, ['OC', { id: 'off' }]], ...image('img_1', 0, 0, 10, 10), [PDF_OPS.endMarkedContent, null]),
      ID,
      0.01,
      PAGE,
      { isVisible: () => false },
    );
    expect(w.images).toBe(0);
    expect(w.picturesRect).toBeNull();
  });

  it('a white sheet painted after a picture is a mask over it, not the page background', () => {
    const w = walkOperatorList(
      ops(...image('img_1', 0, 0, 100, 100), [PDF_OPS.setFillRGBColor, ['#ffffff']], [PDF_OPS.constructPath, path(PDF_OPS.fill, ...square(0, 0, 50, 50))]),
      ID,
      0.01,
      PAGE,
    );
    expect(w.fills).toHaveLength(1);
    expect(w.fills[0].color).toBe(0xffffff);
  });
});

describe('an opaque picture hides what was painted before it', () => {
  const opaque = new Set<unknown>(['img_1']);
  const lineUnder = (...state: [number, unknown[] | null][]) =>
    walkOperatorList(
      ops([PDF_OPS.constructPath, path(PDF_OPS.stroke, M, 0, 50, L, 100, 50)], ...state, ...image('img_1', 20, 20, 40, 40)),
      ID,
      0.01,
      PAGE,
      { opaqueImages: opaque },
    );

  it('line work under it is cut; line work after it stays', () => {
    const w = lineUnder();
    expect(w.polylines).toHaveLength(2);
    expect(w.polylines[0][1][0]).toBeCloseTo(20.02);
    expect(w.polylines[1][0][0]).toBeCloseTo(59.98);
    const after = walkOperatorList(ops(...image('img_1', 20, 20, 40, 40), [PDF_OPS.constructPath, path(PDF_OPS.stroke, M, 0, 50, L, 100, 50)]), ID, 0.01, PAGE, {
      opaqueImages: opaque,
    });
    expect(after.polylines).toEqual([[[0, 50], [100, 50]]]);
  });

  it('an image not known opaque, a translucent, soft-masked or blended one, and an image mask hide nothing', () => {
    expect(walkOperatorList(ops([PDF_OPS.constructPath, path(PDF_OPS.stroke, M, 0, 50, L, 100, 50)], ...image('img_2', 20, 20, 40, 40)), ID, 0.01, PAGE, { opaqueImages: opaque }).polylines).toHaveLength(1);
    expect(lineUnder([PDF_OPS.setGState, [[['ca', 0.5]]]]).polylines).toHaveLength(1);
    expect(lineUnder([PDF_OPS.setGState, [[['SMask', { subtype: 'Alpha' }]]]]).polylines).toHaveLength(1);
    expect(lineUnder([PDF_OPS.setGState, [[['BM', 'multiply']]]]).polylines).toHaveLength(1);
    const mask = walkOperatorList(
      ops([PDF_OPS.constructPath, path(PDF_OPS.stroke, M, 0, 50, L, 100, 50)], ...image('img_1', 20, 20, 40, 40, PDF_OPS.paintImageMaskXObject)),
      ID,
      0.01,
      PAGE,
      { opaqueImages: opaque },
    );
    expect(mask.polylines).toHaveLength(1);
  });

  it('cut by its clip: only the clipped part hides', () => {
    const w = walkOperatorList(
      ops(
        [PDF_OPS.constructPath, path(PDF_OPS.stroke, M, 0, 50, L, 100, 50)],
        [PDF_OPS.save, null],
        [PDF_OPS.clip, []],
        [PDF_OPS.constructPath, path(PDF_OPS.endPath, ...square(20, 20, 40, 60))],
        ...image('img_1', 20, 20, 40, 40),
        [PDF_OPS.restore, null],
      ),
      ID,
      0.01,
      PAGE,
      { opaqueImages: opaque },
    );
    expect(w.polylines).toHaveLength(2);
    expect(w.polylines[1][0][0]).toBeCloseTo(40, 1);
  });

  it('an inline image is matched by its data object', () => {
    const data = { kind: 2, width: 2, height: 2, data: new Uint8Array(12) };
    const w = walkOperatorList(
      ops([PDF_OPS.constructPath, path(PDF_OPS.stroke, M, 0, 50, L, 100, 50)], ...image(data, 20, 20, 40, 40, PDF_OPS.paintInlineImageXObject)),
      ID,
      0.01,
      PAGE,
      { opaqueImages: new Set([data]) },
    );
    expect(w.polylines).toHaveLength(2);
  });

  it('a label under it goes; one painted after it stays', () => {
    const glyphs = [...'AB'].map((c) => ({ unicode: c, width: 500 }));
    const text = (x: number): [number, unknown[] | null][] => [
      [PDF_OPS.beginText, []],
      [PDF_OPS.setFont, ['F1', 10]],
      [PDF_OPS.setTextMatrix, [[1, 0, 0, 1, x, 40]]],
      [PDF_OPS.showText, [glyphs]],
    ];
    const w = walkOperatorList(ops(...text(30), ...image('img_1', 20, 20, 40, 40), ...text(150)), ID, 0.01, PAGE, { opaqueImages: opaque });
    const labels = textLabelsOf(
      [
        { str: 'AB', transform: [10, 0, 0, 10, 30, 40] },
        { str: 'AB', transform: [10, 0, 0, 10, 150, 40] },
      ],
      ID,
      w,
    );
    expect(labels.map((l) => l.x)).toEqual([150]);
  });

  it('white text on a picture shows', () => {
    const glyphs = [...'N'].map((c) => ({ unicode: c, width: 500 }));
    const w = walkOperatorList(
      ops(
        ...image('img_2', 0, 0, 100, 100),
        [PDF_OPS.setFillRGBColor, ['#ffffff']],
        [PDF_OPS.beginText, []],
        [PDF_OPS.setFont, ['F1', 10]],
        [PDF_OPS.setTextMatrix, [[1, 0, 0, 1, 50, 50]]],
        [PDF_OPS.showText, [glyphs]],
      ),
      ID,
      0.01,
      PAGE,
    );
    const labels = textLabelsOf([{ str: 'N', transform: [10, 0, 0, 10, 50, 50] }], ID, w);
    expect(labels).toHaveLength(1);
    expect(labels[0].color).toBe(0xffffff);
  });

  it('fills painted before it are cut (or go when covered whole); fills after it stay', () => {
    const w = walkOperatorList(
      ops(
        [PDF_OPS.setFillRGBColor, ['#ff0000']],
        [PDF_OPS.constructPath, path(PDF_OPS.fill, ...square(0, 0, 40, 40))], // half under the picture
        [PDF_OPS.setFillRGBColor, ['#00ff00']],
        [PDF_OPS.constructPath, path(PDF_OPS.fill, ...square(25, 25, 35, 35))], // wholly under it
        ...image('img_1', 20, 20, 40, 40),
        [PDF_OPS.setFillRGBColor, ['#0000ff']],
        [PDF_OPS.constructPath, path(PDF_OPS.fill, ...square(30, 30, 50, 50))],
      ),
      ID,
      0.01,
      PAGE,
      { opaqueImages: opaque },
    );
    expect(w.fills.map((f) => f.color)).toEqual([0xff0000, 0x0000ff]);
    expect(covers(w.fills[0].polys, [10, 10])).toBe(true);
    expect(covers(w.fills[0].polys, [30, 30])).toBe(false);
    expect(covers(w.fills[1].polys, [40, 40])).toBe(true);
  });

  it('cutFillsUnder leaves fills alone with no cuts, and fills after a cut', () => {
    const fills = [{ polys: [{ outer: [[0, 0], [10, 0], [10, 10], [0, 10]] as Vec2[], holes: [] }], color: 0, layer: 'pdf' }];
    expect(cutFillsUnder(fills, [])).toBe(fills);
    const region: Vec2[][] = [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]];
    expect(cutFillsUnder(fills, [{ region, fills: 0 }])).toEqual(fills);
    expect(cutFillsUnder(fills, [{ region, fills: 1 }])).toEqual([]);
  });
});

describe('the pictures render filter', () => {
  it('drops path painting and text; keeps state, clips, images and shadings; a painting path that takes a clip paints nothing', () => {
    const list = ops(
      [PDF_OPS.save, null], // 0
      [PDF_OPS.clip, []], // 1: taken by an endPath: kept
      [PDF_OPS.constructPath, path(PDF_OPS.endPath, ...square(0, 0, 1, 1))], // 2
      [PDF_OPS.constructPath, path(PDF_OPS.fill, ...square(0, 0, 1, 1))], // 3
      [PDF_OPS.rawFillPath, [new Float32Array(square(0, 0, 1, 1))]], // 4
      [PDF_OPS.showText, [[]]], // 5
      [PDF_OPS.showSpacedText, [[]]], // 6
      [PDF_OPS.nextLineShowText, [[]]], // 7
      [PDF_OPS.nextLineSetSpacingShowText, [0, 0, []]], // 8
      [PDF_OPS.paintImageXObject, ['img_1', 2, 2]], // 9
      [PDF_OPS.shadingFill, ['sh']], // 10
      [PDF_OPS.eoClip, []], // 11: taken by a fill ("W* f"): kept
      [PDF_OPS.constructPath, path(PDF_OPS.fill, ...square(0, 0, 1, 1))], // 12: kept, painting nothing
      [PDF_OPS.restore, null], // 13
      [PDF_OPS.clip, []], // 14: taken by a raw fill path: dropped with it
      [PDF_OPS.rawFillPath, [new Float32Array(square(0, 0, 1, 1))]], // 15
    );
    const kept = Array.from({ length: list.fnArray.length }, (_, i) => i).filter((i) => picturesKeepOp(list, i));
    expect(kept).toEqual([0, 1, 2, 9, 10, 11, 12, 13]);
    expect(picturesOp(list, 12)).toEqual({ keep: true, paint: PDF_OPS.endPath });
    expect(picturesOp(list, 2)).toEqual({ keep: true });
  });

  it('a clip at the end of a streaming chunk looks ahead in the complete list', () => {
    const full = ops([PDF_OPS.save, null], [PDF_OPS.clip, []], [PDF_OPS.rawFillPath, [new Float32Array(square(0, 0, 1, 1))]]);
    const chunk = { fnArray: Array.from(full.fnArray).slice(0, 2), argsArray: Array.from(full.argsArray).slice(0, 2) };
    expect(picturesKeepOp(chunk, 1, full)).toBe(false);
    expect(picturesKeepOp(chunk, 1)).toBe(true); // nothing to look at: kept
  });

  it("keeps everything inside a soft mask's own content, also as the list grows", () => {
    const smask = { smask: { subtype: 'Luminosity' } };
    const fnArray: number[] = [];
    const argsArray: unknown[] = [];
    const list = { fnArray, argsArray };
    const add = (...l: [number, unknown[] | null][]) => l.forEach(([f, a]) => (fnArray.push(f), argsArray.push(a)));
    add([PDF_OPS.beginGroup, [smask]], [PDF_OPS.paintFormXObjectBegin, [null, null]]);
    expect(picturesKeepOp(list, 1)).toBe(true);
    add(
      [PDF_OPS.constructPath, path(PDF_OPS.fill, ...square(0, 0, 1, 1))], // 2: the mask's shape
      [PDF_OPS.showText, [[]]], // 3
      [PDF_OPS.beginGroup, [{}]], // 4: a plain group inside the mask
      [PDF_OPS.constructPath, path(PDF_OPS.stroke, ...square(0, 0, 1, 1))], // 5
      [PDF_OPS.endGroup, [{}]], // 6
      [PDF_OPS.paintFormXObjectEnd, []], // 7
      [PDF_OPS.endGroup, [smask]], // 8
      [PDF_OPS.setGState, [[['SMask', smask]]]], // 9
      [PDF_OPS.constructPath, path(PDF_OPS.fill, ...square(0, 0, 1, 1))], // 10: page content again: dropped
    );
    const kept = fnArray.map((_, i) => i).filter((i) => picturesKeepOp(list, i));
    expect(kept).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('text in a clipping render mode runs (it builds the glyph clip); other text does not; q / Q and forms keep the mode', () => {
    const list = ops(
      [PDF_OPS.setTextRenderingMode, [7]], // 0
      [PDF_OPS.showText, [[]]], // 1: kept
      [PDF_OPS.save, null], // 2
      [PDF_OPS.setTextRenderingMode, [0]], // 3
      [PDF_OPS.showText, [[]]], // 4: dropped
      [PDF_OPS.restore, null], // 5
      [PDF_OPS.showSpacedText, [[]]], // 6: mode 7 again: kept
      [PDF_OPS.paintFormXObjectBegin, [null, null]], // 7
      [PDF_OPS.setTextRenderingMode, [1]], // 8
      [PDF_OPS.nextLineShowText, [[]]], // 9: dropped
      [PDF_OPS.paintFormXObjectEnd, []], // 10
      [PDF_OPS.nextLineSetSpacingShowText, [0, 0, []]], // 11: kept
      [PDF_OPS.setTextRenderingMode, [4]], // 12
      [PDF_OPS.showText, [[]]], // 13: kept
    );
    const shows = [1, 4, 6, 9, 11, 13].filter((i) => picturesKeepOp(list, i));
    expect(shows).toEqual([1, 6, 11, 13]);
  });

  it('a fill kept for the pictures render runs as its fill alone; a stroke never does', () => {
    const list = ops(
      [PDF_OPS.constructPath, path(PDF_OPS.fillStroke, ...square(0, 0, 1, 1))], // 0
      [PDF_OPS.constructPath, path(PDF_OPS.closeEOFillStroke, ...square(0, 0, 1, 1))], // 1
      [PDF_OPS.rawFillPath, [new Float32Array(square(0, 0, 1, 1))]], // 2
      [PDF_OPS.constructPath, path(PDF_OPS.stroke, ...square(0, 0, 1, 1))], // 3
      [PDF_OPS.constructPath, path(PDF_OPS.fill, ...square(0, 0, 1, 1))], // 4: not named
    );
    const keep = new Set([0, 1, 2, 3]);
    expect([0, 1, 2, 3, 4].map((i) => picturesOp(list, i, undefined, keep))).toEqual([
      { keep: true, paint: PDF_OPS.fill },
      { keep: true, paint: PDF_OPS.eoFill },
      { keep: true },
      { keep: false },
      { keep: false },
    ]);
  });

  it("renderPdfPictures swaps a kept path's paint while the render runs and puts it back after", async () => {
    const list = ops(
      [PDF_OPS.clip, []],
      [PDF_OPS.constructPath, path(PDF_OPS.fill, ...square(0, 0, 1, 1))],
      [PDF_OPS.paintImageXObject, ['img_1', 2, 2]],
    );
    const original = list.argsArray[1];
    const seen: unknown[] = [];
    const page: PicturesPage = {
      getViewport: ({ scale }) => ({ width: 100 * scale, height: 100 * scale, transform: [scale, 0, 0, -scale, 0, 100 * scale] }),
      render: (params) => ({
        promise: Promise.resolve().then(() => {
          for (let i = 0; i < list.fnArray.length; i++) if (params.operationsFilter!(i, list)) seen.push([list.fnArray[i], list.argsArray[i]]);
          throw new Error('render failed');
        }),
      }),
    };
    const encode = async () => ({ mime: 'image/png', data: 'x', width: 1, height: 1 });
    await expect(renderPdfPictures(page, list, [0, 0, 10, 10], { maxDim: 64, maxDpi: 72, createCanvas: (w, h) => createCanvas(w, h) as unknown as PicturesCanvas, encode })).rejects.toThrow();
    expect(seen.map((s) => (s as unknown[])[0])).toEqual([PDF_OPS.clip, PDF_OPS.constructPath, PDF_OPS.paintImageXObject]);
    expect(((seen[1] as unknown[])[1] as unknown[])[0]).toBe(PDF_OPS.endPath); // painted nothing during the render
    expect(list.argsArray[1]).toBe(original); // and is back as it was
  });

  it('decoded image data is opaque when it has no alpha below 255', () => {
    expect(imageDataOpaque({ kind: 1 })).toBe(true);
    expect(imageDataOpaque({ kind: 2 })).toBe(true);
    expect(imageDataOpaque({ kind: 3, data: new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 255]) })).toBe(true);
    expect(imageDataOpaque({ kind: 3, data: new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 0]) })).toBe(false);
    expect(imageDataOpaque(null)).toBe(false);
    expect(imageDataOpaque({})).toBe(false);
  });
});

describe('a generated PDF: pictures through pdf.js', () => {
  // A 300 pt page: a gray image XObject at (20, 20) 20 pt square, a 2x2 inline
  // RGB image (red green / green red) over (150..250, 50..150), then a black
  // square, a black line and black text painted over the inline image.
  const pdf = () =>
    minimalPdf([
      {
        widthPt: 300,
        heightPt: 300,
        content: [
          '1 0 0 RG 2 w 0 30 m 60 30 l S',
          'q 20 0 0 20 20 20 cm /Im0 Do Q',
          'q 100 0 0 100 150 50 cm BI /W 2 /H 2 /CS /RGB /BPC 8 /F /AHx ID FF000000FF0000FF00FF0000> EI Q',
          '0 0 0 rg 140 40 30 30 re f',
          '0 0 0 RG 3 w 150 100 m 250 100 l S',
          'BT /F1 30 Tf 200 60 Td (XX) Tj ET',
        ].join('\n'),
        images: [[4, 4]],
      },
    ]);
  const napiCanvas = (w: number, h: number) => createCanvas(w, h) as unknown as PicturesCanvas;
  const pixels: { data: Uint8ClampedArray; w: number; h: number }[] = [];
  const encode = async (c: PicturesCanvas, w: number, h: number): Promise<EmbeddedImage> => {
    const ctx = c.getContext('2d') as { getImageData: (x: number, y: number, w: number, h: number) => { data: Uint8ClampedArray } };
    pixels.push({ data: ctx.getImageData(0, 0, w, h).data, w, h });
    return { mime: 'image/png', data: 'x', width: w, height: h };
  };

  it('renders the pictures alone, transparent elsewhere, and hides the red line under the gray image', async () => {
    const doc = await pdfjs.getDocument({ data: pdf() }).promise;
    const page = await doc.getPage(1);
    const ops = await page.getOperatorList();
    // Both images are known opaque from the page's decoded objects.
    expect((await opaqueImageRefs(page, ops)).size).toBe(2);
    pixels.length = 0;
    const p = (await preparePdfPageWithPictures(page as unknown as Parameters<typeof preparePdfPageWithPictures>[0], { createCanvas: napiCanvas, encode }))!;
    await doc.loadingTask.destroy();
    expect(p).not.toBeNull();
    expect(p.trueColor).toBe(true);
    expect(p.skipped).toEqual({});
    const pic = p.pictures!;
    expect(pic.rect[0]).toBeCloseTo(20 * K, 0);
    expect(pic.rect[1]).toBeCloseTo(20 * K, 0);
    expect(pic.rect[2]).toBeCloseTo(250 * K, 0);
    expect(pic.rect[3]).toBeCloseTo(150 * K, 0);
    // At 300 dpi: about 230 pt x 130 pt.
    expect(pic.image.width).toBeCloseTo((230 * PDF_MAX_DPI) / 72, -1);
    const { data, w, h } = pixels[0];
    const at = (xPt: number, yPt: number) => {
      const col = Math.floor(((xPt * K - pic.rect[0]) / (pic.rect[2] - pic.rect[0])) * w);
      const row = Math.floor(((pic.rect[3] - yPt * K) / (pic.rect[3] - pic.rect[1])) * h);
      const i = (row * w + col) * 4;
      return [data[i], data[i + 1], data[i + 2], data[i + 3]];
    };
    const isRed = ([r, g, b, a]: number[]) => r > 200 && g < 60 && b < 60 && a === 255;
    const isGreen = ([r, g, b, a]: number[]) => g > 200 && r < 60 && b < 60 && a === 255;
    expect(isRed(at(175, 125))).toBe(true); // top left of the inline image
    expect(isGreen(at(225, 125))).toBe(true);
    expect(isGreen(at(160, 60))).toBe(true); // under the black square: not drawn
    expect(isRed(at(215, 70))).toBe(true); // under the black text: not drawn
    expect(isRed(at(165, 100)) || isGreen(at(165, 100))).toBe(true); // under the black line: not drawn
    expect(at(30, 30)).toEqual([65, 65, 65, 255]); // the gray image
    expect(at(100, 100)[3]).toBe(0); // between the pictures: transparent
    // The red line under the gray image is cut where the image covers it (20..40 pt).
    const red = p.polylines.filter((_, i) => p.polylineMeta[i].color === 0xff0000);
    expect(red).toHaveLength(2);
    expect(red[0][1][0]).toBeCloseTo(20 * K, 1);
    expect(red[1][0][0]).toBeCloseTo(40 * K, 1);
    // The black square drawn after the picture stays black, on the plain layer.
    expect(p.fills!.some((f) => f.color === 0 && f.layer === 'pdf')).toBe(true);
  });

  it('a pictures render that fails leaves the line work, with a warning', async () => {
    const doc = await pdfjs.getDocument({ data: pdf() }).promise;
    const page = await doc.getPage(1);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const p = await preparePdfPageWithPictures(page as unknown as Parameters<typeof preparePdfPageWithPictures>[0], {
      createCanvas: () => {
        throw new Error('no canvas');
      },
    });
    await doc.loadingTask.destroy();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
    expect(p!.pictures).toBeUndefined();
    expect(p!.skipped).toEqual({ image: 2 });
    expect(p!.polylines.length).toBeGreaterThan(0);
    // No picture is drawn, so none hides anything: the red line under the gray image is whole.
    const red = p!.polylines.filter((_, i) => p!.polylineMeta[i].color === 0xff0000);
    expect(red).toHaveLength(1);
    expect(red[0][0][0]).toBeCloseTo(0, 3);
    expect(red[0][red[0].length - 1][0]).toBeCloseTo(60 * K, 3);
  });

  it('a pictures render that gives nothing also brings back what the pictures would hide', async () => {
    const doc = await pdfjs.getDocument({ data: pdf() }).promise;
    const page = await doc.getPage(1);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const p = await preparePdfPageWithPictures(page as unknown as Parameters<typeof preparePdfPageWithPictures>[0], { createCanvas: napiCanvas, encode: async () => null });
    await doc.loadingTask.destroy();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
    expect(p!.pictures).toBeUndefined();
    expect(p!.polylines.filter((_, i) => p!.polylineMeta[i].color === 0xff0000)).toHaveLength(1);
  });

  it('a page without pictures renders none; preparePdfPage alone never renders', async () => {
    const doc = await pdfjs.getDocument({ data: minimalPdf([{ widthPt: 100, heightPt: 100, content: '0 0 0 RG 10 10 m 90 90 l S' }]) }).promise;
    const page = await doc.getPage(1);
    const p = await preparePdfPageWithPictures(page as unknown as Parameters<typeof preparePdfPageWithPictures>[0], { createCanvas: napiCanvas, encode });
    expect(p!.pictures).toBeUndefined();
    expect(p!.polylineMeta[0].color).toBe(0);
    const img = await doc.getPage(1);
    expect((await preparePdfPage(img))!.pictures).toBeUndefined();
    await doc.loadingTask.destroy();
  });

  it('renderPdfPictures caps the size at PDF_MAX_DIM and snaps the rect to whole pixels', async () => {
    const seen: Record<string, unknown>[] = [];
    const page: PicturesPage = {
      getViewport: ({ scale }) => ({ width: 5000 * scale, height: 1000 * scale, transform: [scale, 0, 0, -scale, 0, 1000 * scale] }),
      render: (params) => {
        seen.push(params as Record<string, unknown>);
        return { promise: Promise.resolve() };
      },
    };
    const out = await renderPdfPictures(page, ops(), [0, 0, 5000 * K, 1000 * K], { maxDim: PDF_MAX_DIM, maxDpi: PDF_MAX_DPI, createCanvas: napiCanvas, encode });
    expect(out!.image.width).toBeLessThanOrEqual(PDF_MAX_DIM);
    expect(out!.rect[0]).toBe(0);
    expect(out!.rect[2]).toBeCloseTo(5000 * K, 3);
    expect(seen[0].background).toBe('rgba(0,0,0,0)');
    expect(seen[0].canvas).toBeNull(); // its own context, with alpha
    expect(await renderPdfPictures(page, ops(), [10, 10, 10, 20], { maxDim: PDF_MAX_DIM, maxDpi: PDF_MAX_DPI, createCanvas: napiCanvas, encode })).toBeNull();
  });
});

describe('pictures through pdf.js: soft masks, clips, glyph clips and fills under see-through pictures', () => {
  const napiCanvas = (w: number, h: number) => createCanvas(w, h) as unknown as PicturesCanvas;
  /** A 300 pt page with its gray 4x4 image /Im0 (gray 65), prepared with its pictures; `at` reads the pictures layer. */
  const prepare = async (content: string, extra: { resourcesExtra?: string; objects?: string[] } = {}, docOpts: Record<string, unknown> = {}) => {
    const data = minimalPdf([{ widthPt: 300, heightPt: 300, content, images: [[4, 4]], resourcesExtra: extra.resourcesExtra }], { objects: extra.objects });
    const doc = await pdfjs.getDocument({ data, ...docOpts }).promise;
    const page = await doc.getPage(1);
    let px: { data: Uint8ClampedArray; w: number; h: number } | null = null;
    const encode = async (c: PicturesCanvas, w: number, h: number): Promise<EmbeddedImage> => {
      const ctx = c.getContext('2d') as { getImageData: (x: number, y: number, w: number, h: number) => { data: Uint8ClampedArray } };
      px = { data: ctx.getImageData(0, 0, w, h).data, w, h };
      return { mime: 'image/png', data: 'x', width: w, height: h };
    };
    const p = (await preparePdfPageWithPictures(page as unknown as Parameters<typeof preparePdfPageWithPictures>[0], { createCanvas: napiCanvas, encode, force: true }))!;
    await doc.loadingTask.destroy();
    const pic = p.pictures!;
    const at = (xPt: number, yPt: number): number[] => {
      const { data: d, w, h } = px!;
      const col = Math.floor(((xPt * K - pic.rect[0]) / (pic.rect[2] - pic.rect[0])) * w);
      const row = Math.floor(((pic.rect[3] - yPt * K) / (pic.rect[3] - pic.rect[1])) * h);
      const i = (row * w + col) * 4;
      return [d[i], d[i + 1], d[i + 2], d[i + 3]];
    };
    return { p, at };
  };
  const form = (body: string) => `<< /Type /XObject /Subtype /Form /BBox [0 0 300 300] /Group << /S /Transparency /CS /DeviceGray >> /Length ${body.length} >>\nstream\n${body}\nendstream`;

  it('a soft mask drawn by a fill in its own content shapes the picture', async () => {
    const { at } = await prepare('q /GS0 gs 200 0 0 200 50 50 cm /Im0 Do Q', {
      objects: [form('1 g 0 0 150 300 re f')],
      resourcesExtra: '/ExtGState << /GS0 << /SMask << /Type /Mask /S /Luminosity /G 4 0 R >> >> >>',
    });
    expect(at(100, 150)).toEqual([65, 65, 65, 255]); // under the mask's white half
    expect(at(200, 150)[3]).toBe(0); // under its black half
  });

  it('a clip taken by a painting path ("W f") clips the pictures after it', async () => {
    const { at } = await prepare('q 0 0 100 300 re W f 200 0 0 200 50 50 cm /Im0 Do Q\nq 50 0 0 50 240 240 cm /Im0 Do Q');
    expect(at(75, 150)).toEqual([65, 65, 65, 255]); // inside the clip; the clip path's own fill is not in the layer
    expect(at(200, 150)[3]).toBe(0); // outside the clip
    expect(at(260, 260)).toEqual([65, 65, 65, 255]);
  });

  it('a fill under a see-through picture is painted under it in the pictures layer, and cut from the fills above', async () => {
    const { p, at } = await prepare('0 0 0 rg 100 100 100 100 re f\nq /GS1 gs 200 0 0 200 50 50 cm /Im0 Do Q\n0 0 1 rg 260 10 20 20 re f', {
      resourcesExtra: '/ExtGState << /GS1 << /ca 0.5 >> >>',
    });
    // The layer: the black square under the half-transparent gray picture, then the picture alone.
    const mid = at(150, 150);
    expect(mid[3]).toBe(255);
    expect(mid[0]).toBeGreaterThanOrEqual(30);
    expect(mid[0]).toBeLessThanOrEqual(35);
    const edge = at(75, 75);
    expect(edge[3]).toBeGreaterThan(110);
    expect(edge[3]).toBeLessThan(145);
    // The fills drawn above the layer no longer cover the square: the composite shows it under the picture.
    expect((p.fills ?? []).some((f) => f.color === 0 && covers(f.polys, [150 * K, 150 * K]))).toBe(false);
    expect((p.fills ?? []).some((f) => f.color === 0x0000ff)).toBe(true); // a fill the picture does not reach stays
  });

  it('a picture under a glyph clip (text render mode 7) is clipped to the glyphs and hides nothing', async () => {
    const fonts = `${process.cwd().split('\\').join('/')}/node_modules/pdfjs-dist/standard_fonts/`;
    const { p, at } = await prepare(
      '1 0 0 RG 2 w 0 150 m 300 150 l S\nq BT 7 Tr /F1 250 Tf 40 60 Td (W) Tj ET 200 0 0 200 50 50 cm /Im0 Do Q\nq 20 0 0 20 270 270 cm /Im0 Do Q',
      {},
      { standardFontDataUrl: fonts },
    );
    // The red line under the picture is not cut: the clip's shape is not known to the walk.
    expect(p.polylines.filter((_, i) => p.polylineMeta[i].color === 0xff0000)).toHaveLength(1);
    // Some of the picture's square shows, not all of it.
    let shown = 0;
    let total = 0;
    for (let x = 55; x < 250; x += 5)
      for (let y = 55; y < 250; y += 5) {
        total++;
        if (at(x, y)[3] > 0) shown++;
      }
    expect(shown).toBeGreaterThan(0);
    expect(shown).toBeLessThan(total * 0.8);
  });
});

describe('the walk under glyph clips and see-through pictures', () => {
  const lineThenImage = (...between: [number, unknown[] | null][]) =>
    walkOperatorList(
      ops(
        [PDF_OPS.constructPath, path(PDF_OPS.stroke, M, 0, 50, L, 100, 50)],
        [PDF_OPS.save, null],
        ...between,
        ...image('img_1', 20, 20, 40, 40),
        [PDF_OPS.restore, null],
        ...image('img_1', 70, 40, 20, 20),
      ),
      ID,
      0.01,
      PAGE,
      { opaqueImages: new Set(['img_1']) },
    );

  it('an opaque image under a glyph clip hides nothing; after the Q the clip is gone', () => {
    const textClip = (mode: number): [number, unknown[] | null][] => [
      [PDF_OPS.beginText, []],
      [PDF_OPS.setTextRenderingMode, [mode]],
      [PDF_OPS.setFont, ['F1', 10]],
      [PDF_OPS.showText, [[{ unicode: 'W', width: 500 }]]],
      [PDF_OPS.endText, []],
    ];
    // Mode 7: only the image after the Q cuts the line (70..90).
    const clipped = lineThenImage(...textClip(7));
    expect(clipped.polylines).toHaveLength(2);
    expect(clipped.polylines[0][1][0]).toBeCloseTo(70.02);
    // Mode 0: both images cut it.
    expect(lineThenImage(...textClip(0)).polylines).toHaveLength(3);
  });

  it('a fill under a see-through picture is cut and named for the pictures render; one under an opaque picture is only cut', () => {
    const w = walkOperatorList(
      ops(
        [PDF_OPS.constructPath, path(PDF_OPS.fill, ...square(0, 0, 40, 40))], // 0: half under the image mask
        [PDF_OPS.constructPath, path(PDF_OPS.fill, ...square(100, 100, 140, 140))], // 1: under the opaque image
        [PDF_OPS.constructPath, path(PDF_OPS.fill, ...square(150, 0, 160, 10))], // 2: under neither
        ...image('mask', 20, 20, 40, 40, PDF_OPS.paintImageMaskXObject),
        ...image('img_1', 90, 90, 60, 60),
      ),
      ID,
      0.01,
      PAGE,
      { opaqueImages: new Set(['img_1']) },
    );
    expect(w.fills).toHaveLength(2);
    expect(covers(w.fills[0].polys, [10, 10])).toBe(true);
    expect(covers(w.fills[0].polys, [30, 30])).toBe(false);
    expect(w.pictureFills).toEqual([0]);
    // Not occluding by pictures (their render failed): nothing is cut, nothing named.
    const whole = walkOperatorList(
      ops([PDF_OPS.constructPath, path(PDF_OPS.fill, ...square(0, 0, 40, 40))], ...image('mask', 20, 20, 40, 40, PDF_OPS.paintImageMaskXObject)),
      ID,
      0.01,
      PAGE,
      { occludeByPictures: false },
    );
    expect(covers(whole.fills[0].polys, [30, 30])).toBe(true);
    expect(whole.pictureFills).toBeUndefined();
  });
});

describe('a decoded bitmap is read at full resolution for its alpha', () => {
  it('one transparent pixel in a large bitmap makes it not opaque, in any band', () => {
    const g = globalThis as { OffscreenCanvas?: unknown };
    const had = g.OffscreenCanvas;
    g.OffscreenCanvas = function OffscreenCanvas(w: number, h: number) {
      return createCanvas(w, h);
    };
    try {
      const bitmap = (w: number, h: number, hole?: [number, number]) => {
        const c = createCanvas(w, h);
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#808080';
        ctx.fillRect(0, 0, w, h);
        if (hole) ctx.clearRect(hole[0], hole[1], 1, 1);
        return c;
      };
      expect(imageDataOpaque({ bitmap: bitmap(4000, 8) })).toBe(true);
      // A pixel a 1024 px probe would step over.
      for (const x of [1, 2, 3, 1999, 3998]) expect(imageDataOpaque({ bitmap: bitmap(4000, 8, [x, 5]) }), `x ${x}`).toBe(false);
      // Two bands (over 4 M pixels): a hole in the last row.
      expect(imageDataOpaque({ bitmap: bitmap(2100, 2100, [700, 2099]) })).toBe(false);
      expect(imageDataOpaque({ bitmap: bitmap(2100, 2100) })).toBe(true);
    } finally {
      g.OffscreenCanvas = had;
    }
  });
});
