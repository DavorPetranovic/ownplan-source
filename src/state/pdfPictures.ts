/**
 * A vector PDF page's pictures (raster images, image masks, shadings): the
 * operator codes the walk reads, where its pictures lie, which of them hide
 * what was painted before them, and the page rendered with its pictures only.
 *
 * The walker (`pdfVector.ts`) turns paths and text into line work; the
 * pictures layer carries everything else the page paints. pdf.js renders the
 * page with its path painting and text showing filtered out (state, clips,
 * forms, groups, images and shadings kept) onto a transparent canvas covering
 * the pictures' bounds; the result is placed under the line work as an image
 * (`PreparedDxf.pictures`, `pdfPicturesImage`).
 *
 * Painter's order: an opaque picture (an image without alpha, painted at full
 * opacity, no soft mask, normal blend) hides the line work, labels and fills
 * painted before it, as an opaque fill does (`pdfOcclusion.ts`). Image masks,
 * shadings and anything uncertain hide nothing.
 */
import { polyBool } from '@core/blocks/polygon-boolean-2d';
import type { EmbeddedImage } from '@core/index';
import type { PreparedFill, PreparedPictures, Vec2 } from './dxf/prepareDxf';
import { boxesOf, clipFillRings, type Box, type Clip } from './pdfClip';
import { encodeDrawable } from './imageReference';
import { fillPolys } from './pdfFill';
import { makeOccluder, type Occluder } from './pdfOcclusion';
import { compose, isAffine, type Affine } from './pdfPath';

/** pdf.js 6 operator codes the walk and the pictures filter read (`OPS` in pdfjs-dist; a test pins them). */
export const PDF_OPS = {
  setLineWidth: 2,
  setDash: 6,
  setGState: 9,
  save: 10,
  restore: 11,
  transform: 12,
  beginText: 31,
  endText: 32,
  setCharSpacing: 33,
  setWordSpacing: 34,
  setHScale: 35,
  setLeading: 36,
  setFont: 37,
  setTextRenderingMode: 38,
  setTextRise: 39,
  moveText: 40,
  setLeadingMoveText: 41,
  setTextMatrix: 42,
  nextLine: 43,
  showText: 44,
  showSpacedText: 45,
  nextLineShowText: 46,
  nextLineSetSpacingShowText: 47,
  setStrokeColorN: 53,
  setFillColorN: 55,
  stroke: 20,
  closeStroke: 21,
  fill: 22,
  eoFill: 23,
  fillStroke: 24,
  eoFillStroke: 25,
  closeFillStroke: 26,
  closeEOFillStroke: 27,
  endPath: 28,
  clip: 29,
  eoClip: 30,
  setStrokeRGBColor: 58,
  setFillRGBColor: 59,
  shadingFill: 62,
  beginMarkedContent: 69,
  beginMarkedContentProps: 70,
  endMarkedContent: 71,
  paintFormXObjectBegin: 74,
  paintFormXObjectEnd: 75,
  beginGroup: 76,
  endGroup: 77,
  beginAnnotation: 80,
  endAnnotation: 81,
  paintImageMaskXObject: 83,
  paintImageMaskXObjectGroup: 84,
  paintImageXObject: 85,
  paintInlineImageXObject: 86,
  paintInlineImageXObjectGroup: 87,
  paintImageXObjectRepeat: 88,
  paintImageMaskXObjectRepeat: 89,
  paintSolidColorImageMask: 90,
  constructPath: 91,
  setStrokeTransparent: 92,
  setFillTransparent: 93,
  rawFillPath: 94,
} as const;

/** An operator list, as pdf.js gives it. */
export interface OpList {
  fnArray: ArrayLike<number>;
  argsArray: ArrayLike<unknown>;
}

const MM_PER_PT = 25.4 / 72;

/**
 * The transforms a picture op paints the unit square through (`ctm` composed
 * with each tile's own matrix); empty for an op that is not a picture.
 */
export const pictureTransforms = (fn: number, args: unknown[], ctm: Affine): Affine[] => {
  const tiles = (positions: unknown, m: (x: number, y: number) => number[]): Affine[] => {
    const p = Array.from((positions ?? []) as ArrayLike<number>);
    const out: Affine[] = [];
    for (let i = 0; i + 1 < p.length; i += 2) out.push(compose(ctm, m(p[i], p[i + 1])));
    return out;
  };
  const each = (list: unknown): Affine[] =>
    Array.isArray(list) ? list.flatMap((e) => (isAffine((e as { transform?: unknown })?.transform) ? [compose(ctm, (e as { transform: number[] }).transform)] : [])) : [];
  const n = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  switch (fn) {
    case PDF_OPS.paintImageXObject:
    case PDF_OPS.paintInlineImageXObject:
    case PDF_OPS.paintImageMaskXObject:
    case PDF_OPS.paintSolidColorImageMask:
      return [ctm];
    case PDF_OPS.paintImageMaskXObjectGroup:
      return each(args[0]);
    case PDF_OPS.paintInlineImageXObjectGroup:
      return each(args[1]);
    case PDF_OPS.paintImageXObjectRepeat:
      return tiles(args[3], (x, y) => [n(args[1], 1), 0, 0, n(args[2], 1), x, y]);
    case PDF_OPS.paintImageMaskXObjectRepeat:
      return tiles(args[5], (x, y) => [n(args[1], 1), n(args[2]), n(args[3]), n(args[4], 1), x, y]);
    default:
      return [];
  }
};

/** The unit square through a transform, as a closed ring. */
const unitRing = (m: Affine): Vec2[] => {
  const at = (x: number, y: number): Vec2 => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  return [at(0, 0), at(1, 0), at(1, 1), at(0, 1), at(0, 0)];
};

const meet = (a: Box, b: Box): Box | null => {
  const o: Box = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
  return o[2] > o[0] && o[3] > o[1] ? o : null;
};
const join = (a: Box | null, b: Box): Box => (a ? [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])] : b);

/** What a painted picture leaves for the walk: where it lies, and what it hides when it is opaque. */
export interface PicturePaint {
  /** Its bounds, cut to the clips and the page; null when it shows nowhere. */
  box: Box | null;
  /** An opaque picture's occluder for earlier lines and labels (null: hides none of them). */
  occluder: Occluder | null;
  /** An opaque picture's region (outer rings and holes, even-odd), for the fills painted before it. */
  region: Vec2[][] | null;
  /**
   * Where the picture paints, opaque or not (its region, or its box when it
   * has several tiles or is a shading); null when it shows nowhere.
   */
  area: Vec2[][] | null;
}

const boxRing = (b: Box): Vec2[] => [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]];

/**
 * One picture op: the unit square through each of `ms`, or (a shading,
 * `ms` null) the whole of the clips in force or the page. `opaque` says the
 * picture paints every pixel of its square; `before` is how many polylines and
 * text runs were painted before it.
 */
export const paintPicture = (
  ms: Affine[] | null,
  clips: Clip[],
  page: { width: number; height: number } | undefined,
  opaque: boolean,
  before: { lines: number; runs: number },
): PicturePaint => {
  let limit: Box | null = page ? [0, 0, page.width, page.height] : [-Infinity, -Infinity, Infinity, Infinity];
  for (const c of clips) limit = limit && meet(limit, c.bbox);
  const none: PicturePaint = { box: null, occluder: null, region: null, area: null };
  if (!limit) return none;
  if (!ms) {
    const box = Number.isFinite(limit[0] + limit[1] + limit[2] + limit[3]) ? limit : null;
    return { ...none, box, area: box && [boxRing(box)] };
  }
  let box: Box | null = null;
  for (const m of ms) {
    const b = meet(boxesOf([unitRing(m)]), limit);
    if (b) box = join(box, b);
  }
  if (!box) return none;
  if (ms.length !== 1) return { ...none, box, area: [boxRing(box)] };
  const ring = unitRing(ms[0]);
  const region = clips.length ? clipFillRings([ring], false, clips) : [ring];
  const area = region && region.length ? region : [boxRing(box)];
  if (!opaque || !region || !region.length) return { ...none, box, area };
  return { box, occluder: makeOccluder(region, true, before.lines, before.runs), region, area };
};

/**
 * The fills with what opaque pictures painted after them cover cut away
 * (`cuts`: a picture's region and how many fills came before it). A fill a
 * picture covers whole goes; one the cut cannot be made for stays as it is.
 */
export const cutFillsUnder = (fills: PreparedFill[], cuts: FillCut[]): PreparedFill[] => cutFillsUnderPictures(fills, cuts).fills;

/** A picture's region and how many fills came before it; `raster`: the fills it cuts are painted in the pictures render instead. */
export interface FillCut {
  region: Vec2[][];
  fills: number;
  raster?: boolean;
}

/**
 * `cutFillsUnder`, also naming the fills (indices into `fills`) a `raster`
 * cut changed: a picture that does not hide them (alpha, an image mask, a
 * shading) is painted over them, so they go into the pictures render, under
 * it, and leave the vector fills (which draw above the pictures layer) there.
 */
export const cutFillsUnderPictures = (fills: PreparedFill[], cuts: FillCut[]): { fills: PreparedFill[]; raster: Set<number> } => {
  const raster = new Set<number>();
  if (!cuts.length) return { fills, raster };
  const prepared = cuts.map((c) => ({ ...c, polys: fillPolys(c.region, true), box: boxesOf(c.region) }));
  const out = fills.flatMap((f, i) => {
    let polys = f.polys;
    for (const c of prepared) {
      if (c.fills <= i || !polys.length) continue;
      if (!meet(boxesOf(polys.map((p) => p.outer)), c.box)) continue;
      const r = polyBool('difference', polys, c.polys);
      if (!r.ok) continue;
      if (c.raster) raster.add(i);
      polys = r.value;
    }
    if (polys === f.polys) return [f];
    return polys.length ? [{ ...f, polys }] : [];
  });
  return { fills: out, raster };
};

const TEXT_SHOW: ReadonlySet<number> = new Set([PDF_OPS.showText, PDF_OPS.showSpacedText, PDF_OPS.nextLineShowText, PDF_OPS.nextLineSetSpacingShowText]);
/** Ops that save the canvas state (pdf.js' canvas calls `save`) and the ones that restore it. */
const SAVES: ReadonlySet<number> = new Set([PDF_OPS.save, PDF_OPS.paintFormXObjectBegin, PDF_OPS.beginGroup, PDF_OPS.beginAnnotation]);
const RESTORES: ReadonlySet<number> = new Set([PDF_OPS.restore, PDF_OPS.paintFormXObjectEnd, PDF_OPS.endGroup, PDF_OPS.endAnnotation]);
/** A fill-and-stroke paint as the fill alone. */
const FILL_ONLY: Readonly<Record<number, number>> = {
  [PDF_OPS.fillStroke]: PDF_OPS.fill,
  [PDF_OPS.closeFillStroke]: PDF_OPS.fill,
  [PDF_OPS.eoFillStroke]: PDF_OPS.eoFill,
  [PDF_OPS.closeEOFillStroke]: PDF_OPS.eoFill,
};

/**
 * What the pictures render needs to know about the ops before op i, read once
 * per list as it grows (pdf.js streams the render's list in chunks): whether
 * an op sits inside a soft mask's own content, the text render mode in force
 * at it, and which paths take a pending clip.
 */
interface OpScan {
  n: number;
  inMask: number[];
  tr: number[];
  clipPaths: Set<number>;
  masks: boolean[];
  depth: number;
  trNow: number;
  trStack: number[];
  pendingClip: boolean;
}
const scans = new WeakMap<object, OpScan>();

const scanOf = (list: OpList): OpScan => {
  let s = scans.get(list);
  if (!s || s.n > list.fnArray.length) {
    s = { n: 0, inMask: [], tr: [], clipPaths: new Set(), masks: [], depth: 0, trNow: 0, trStack: [], pendingClip: false };
    scans.set(list, s);
  }
  for (let i = s.n; i < list.fnArray.length; i++) {
    const fn = list.fnArray[i];
    const args = (list.argsArray[i] ?? []) as unknown[];
    if (fn === PDF_OPS.beginGroup) {
      const m = !!(args[0] as { smask?: unknown } | null)?.smask;
      s.masks.push(m);
      if (m) s.depth++;
    }
    s.inMask[i] = s.depth > 0 ? 1 : 0;
    if (fn === PDF_OPS.endGroup && s.masks.pop()) s.depth--;
    if (SAVES.has(fn)) s.trStack.push(s.trNow);
    else if (RESTORES.has(fn)) s.trNow = s.trStack.length ? s.trStack.pop()! : s.trNow;
    else if (fn === PDF_OPS.setTextRenderingMode) s.trNow = typeof args[0] === 'number' ? args[0] : 0;
    s.tr[i] = s.trNow;
    if (fn === PDF_OPS.clip || fn === PDF_OPS.eoClip) s.pendingClip = true;
    else if (fn === PDF_OPS.constructPath || fn === PDF_OPS.rawFillPath) {
      if (s.pendingClip && fn === PDF_OPS.constructPath) s.clipPaths.add(i);
      s.pendingClip = false;
    }
  }
  s.n = list.fnArray.length;
  return s;
};

/** How the pictures render runs one op: `keep`, and the paint a kept path takes instead of its own. */
export interface PicturesOp {
  keep: boolean;
  paint?: number;
}

/**
 * How the pictures render runs op i of `list`. Path painting and text showing
 * are left out, everything else (state, transforms, clips, forms, groups,
 * marked content, images, shadings) runs, with these exceptions:
 *   - inside a soft mask's own content (its /G form) every op runs: it shapes
 *     the mask the picture it applies to is drawn through;
 *   - text shown in a clipping render mode (Tr 4-7) runs, so the glyph clip
 *     pdf.js builds at the text's end clips the pictures after it (modes 4-6
 *     also paint their glyphs into the layer);
 *   - a path that takes a clip ("W f") runs painting nothing (`paint`:
 *     endPath), so the clip still applies to the pictures after it;
 *   - a fill in `keepFills` (op indices) runs as its fill alone, painted under
 *     the picture that covers it (`cutFillsUnderPictures`).
 * A clip taken by a raw fill path is left out with it (rare). `full` is the
 * complete list when `list` is still streaming, for the op after a clip.
 */
export const picturesOp = (list: OpList, i: number, full?: OpList, keepFills?: ReadonlySet<number>): PicturesOp => {
  const s = scanOf(list);
  if (s.inMask[i]) return { keep: true };
  const fn = list.fnArray[i];
  if (TEXT_SHOW.has(fn)) return { keep: s.tr[i] >= 4 };
  if (fn === PDF_OPS.constructPath) {
    const paint = (list.argsArray[i] as unknown[] | null)?.[0] as number;
    if (paint === PDF_OPS.endPath) return { keep: true };
    if (keepFills?.has(i) && paint !== PDF_OPS.stroke && paint !== PDF_OPS.closeStroke) return { keep: true, paint: FILL_ONLY[paint] ?? paint };
    return s.clipPaths.has(i) ? { keep: true, paint: PDF_OPS.endPath } : { keep: false };
  }
  if (fn === PDF_OPS.rawFillPath) return { keep: !!keepFills?.has(i) };
  if (fn === PDF_OPS.clip || fn === PDF_OPS.eoClip) {
    const next = i + 1 < list.fnArray.length ? list : full;
    const raw = !!next && i + 1 < next.fnArray.length && next.fnArray[i + 1] === PDF_OPS.rawFillPath;
    return { keep: !raw || !!keepFills?.has(i + 1) };
  }
  return { keep: true };
};

/** Whether the pictures render runs op i (`picturesOp`; a kept path may paint differently). */
export const picturesKeepOp = (list: OpList, i: number, full?: OpList, keepFills?: ReadonlySet<number>): boolean => picturesOp(list, i, full, keepFills).keep;

/** A canvas the pictures render onto (an HTML canvas, an OffscreenCanvas or @napi-rs/canvas in tests). */
export interface PicturesCanvas {
  width: number;
  height: number;
  getContext: (type: '2d') => unknown;
}

/** The pdf.js page calls the pictures render makes (a `PDFPageProxy` fits). */
export interface PicturesPage {
  getViewport: (p: { scale: number }) => { width: number; height: number; transform: number[] };
  render(p: {
    canvas: HTMLCanvasElement | null;
    canvasContext?: unknown;
    viewport: unknown;
    transform?: number[];
    background?: unknown;
    operationsFilter?: (i: number, list: { fnArray: number[]; argsArray: unknown[] }) => boolean;
    optionalContentConfigPromise?: Promise<unknown>;
  }): { promise: Promise<unknown> };
}

export interface PicturesRenderOptions {
  /** Longest side in pixels, and the finest resolution in dots per inch. */
  maxDim: number;
  maxDpi: number;
  /** The document's layers, as `page.render` takes them. */
  layers?: Promise<unknown>;
  /** A fresh canvas; by default an HTML canvas. */
  createCanvas?: (w: number, h: number) => PicturesCanvas;
  /** Encodes the rendered canvas (alpha kept); by default `encodeDrawable`. */
  encode?: (canvas: PicturesCanvas, w: number, h: number) => Promise<EmbeddedImage | null>;
  /** Fill ops painted in the render, under the pictures over them (`PdfWalk.pictureFills`). */
  keepFills?: ReadonlySet<number>;
}

const htmlCanvas = (w: number, h: number): PicturesCanvas => {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c as unknown as PicturesCanvas;
};

/**
 * The page's pictures alone, rendered over `rect` (paper mm, page frame, y
 * up) on a transparent background, with the rect snapped out to whole pixels.
 * `ops` is the page's operator list. PDF.js passes the renderer's own list
 * to the filter, so the op indices always match. Null when there is nothing to
 * render or encode.
 */
export const renderPdfPictures = async (
  page: PicturesPage,
  ops: OpList,
  rect: Box,
  opts: PicturesRenderOptions,
): Promise<PreparedPictures | null> => {
  const vp1 = page.getViewport({ scale: 1 });
  const [x0, y0, x1, y1] = rect.map((v) => v / MM_PER_PT);
  const longest = Math.max(x1 - x0, y1 - y0);
  if (!(x1 > x0 && y1 > y0)) return null;
  const scale = Math.min(opts.maxDpi / 72, (opts.maxDim - 2) / longest);
  // Pixel bounds in the viewport at `scale` (y down from the page top).
  const px0 = Math.max(0, Math.floor(x0 * scale));
  const px1 = Math.min(Math.ceil(vp1.width * scale), Math.ceil(x1 * scale));
  const py0 = Math.max(0, Math.floor((vp1.height - y1) * scale));
  const py1 = Math.min(Math.ceil(vp1.height * scale), Math.ceil((vp1.height - y0) * scale));
  const w = px1 - px0;
  const h = py1 - py0;
  if (!(w > 0 && h > 0)) return null;
  const canvas = (opts.createCanvas ?? htmlCanvas)(w, h);
  // A context with alpha (pdf.js asks its own canvas for an opaque one).
  const canvasContext = canvas.getContext('2d');
  if (!canvasContext) return null;
  // A kept path that paints differently gets its paint swapped in the list pdf.js is about to run (it reads
  // the op's arguments after asking the filter); the originals go back once the render settles, since pdf.js
  // caches the list for later renders of the page.
  const swapped: { args: unknown[]; i: number; was: unknown }[] = [];
  const filter = (i: number, list: OpList): boolean => {
    const d = picturesOp(list, i, ops, opts.keepFills);
    const args = list.argsArray as unknown[];
    const was = args[i];
    if (d.keep && d.paint != null && Array.isArray(was) && was[0] !== d.paint) {
      swapped.push({ args, i, was });
      args[i] = [d.paint, ...was.slice(1)];
    }
    return d.keep;
  };
  try {
    const render = page.render({
      canvas: null,
      canvasContext,
      viewport: page.getViewport({ scale }),
      transform: [1, 0, 0, 1, -px0, -py0],
      background: 'rgba(0,0,0,0)',
      operationsFilter: filter,
      ...(opts.layers ? { optionalContentConfigPromise: opts.layers } : {}),
    });
    await render.promise;
  } finally {
    for (const s of swapped.reverse()) s.args[s.i] = s.was;
  }
  const encode = opts.encode ?? ((c, cw, ch) => encodeDrawable(c as unknown as CanvasImageSource, cw, ch, opts.maxDim));
  const image = await encode(canvas, w, h);
  if (!image) return null;
  const k = MM_PER_PT / scale; // paper mm per pixel
  const top = vp1.height * MM_PER_PT;
  return { image, rect: [px0 * k, top - py1 * k, px1 * k, top - py0 * k] };
};

/** pdf.js decoded image data (the fields read here). */
interface ImageDataLike {
  kind?: number;
  data?: ArrayLike<number>;
  bitmap?: CanvasImageSource & { width: number; height: number };
  width?: number;
  height?: number;
}
/** pdf.js ImageKind: 1 grayscale 1 bpp, 2 RGB 24 bpp, 3 RGBA 32 bpp. */
const GRAYSCALE_1BPP = 1;
const RGB_24BPP = 2;
const RGBA_32BPP = 3;
/** Pixels in one band of a decoded bitmap read for its alpha (full resolution, a band at a time). */
const ALPHA_BAND_PIXELS = 4 * 1024 * 1024;

/** Whether decoded image data paints every pixel (no alpha below 255); false when that cannot be told. */
export const imageDataOpaque = (img: unknown): boolean => {
  const d = img as ImageDataLike | null;
  if (!d || typeof d !== 'object') return false;
  if (d.bitmap) return bitmapOpaque(d.bitmap);
  if (d.kind === GRAYSCALE_1BPP || d.kind === RGB_24BPP) return true;
  if (d.kind !== RGBA_32BPP || !d.data) return false;
  for (let i = 3; i < d.data.length; i += 4) if (d.data[i] !== 255) return false;
  return true;
};

/**
 * Whether a decoded bitmap has no alpha below 255, read at full resolution in
 * horizontal bands (a scaled-down copy skips pixels, so a small transparent
 * area would pass as opaque); stops at the first transparent pixel.
 */
const bitmapOpaque = (bitmap: CanvasImageSource & { width: number; height: number }): boolean => {
  try {
    const w = Math.max(1, Math.floor(bitmap.width));
    const h = Math.max(1, Math.floor(bitmap.height));
    const band = Math.max(1, Math.min(h, Math.floor(ALPHA_BAND_PIXELS / w)));
    const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, band) : typeof document !== 'undefined' ? htmlCanvas(w, band) : null;
    const ctx = canvas?.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null | undefined;
    if (!ctx) return false;
    for (let y = 0; y < h; y += band) {
      const bh = Math.min(band, h - y);
      ctx.clearRect(0, 0, w, band);
      ctx.drawImage(bitmap, 0, y, w, bh, 0, 0, w, bh);
      const px = ctx.getImageData(0, 0, w, bh).data;
      for (let i = 3; i < px.length; i += 4) if (px[i] !== 255) return false;
    }
    return true;
  } catch {
    return false;
  }
};

/** pdf.js' object pools on a page (`PDFPageProxy.objs` / `commonObjs`). */
interface ObjPool {
  get: (id: string, callback: (data: unknown) => void) => unknown;
}

/** How long one image's decoded data is waited for before it counts as uncertain (ms). */
const IMAGE_WAIT_MS = 5000;

/**
 * The images of an operator list known to paint every pixel: image XObject
 * ids and inline image data objects (the first argument of their paint op),
 * read from the page's decoded objects. A page without them (a synthetic one)
 * has none.
 */
export const opaqueImageRefs = async (page: unknown, ops: OpList): Promise<Set<unknown>> => {
  const out = new Set<unknown>();
  const p = page as { objs?: ObjPool; commonObjs?: ObjPool } | null;
  const wait = (pool: ObjPool | undefined, id: string): Promise<unknown> =>
    new Promise((resolve) => {
      if (!pool) return resolve(null);
      const t = setTimeout(() => resolve(null), IMAGE_WAIT_MS);
      try {
        pool.get(id, (data) => {
          clearTimeout(t);
          resolve(data);
        });
      } catch {
        clearTimeout(t);
        resolve(null);
      }
    });
  const seen = new Map<string, Promise<unknown>>();
  const jobs: Promise<void>[] = [];
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i];
    const ref = ((ops.argsArray[i] ?? []) as unknown[])[0];
    if (fn === PDF_OPS.paintInlineImageXObject) {
      if (imageDataOpaque(ref)) out.add(ref);
    } else if (fn === PDF_OPS.paintImageXObject && typeof ref === 'string' && !seen.has(ref)) {
      const data = wait(ref.startsWith('g_') ? p?.commonObjs : p?.objs, ref);
      seen.set(ref, data);
      jobs.push(data.then((d) => void (imageDataOpaque(d) && out.add(ref))));
    }
  }
  await Promise.all(jobs);
  return out;
};
