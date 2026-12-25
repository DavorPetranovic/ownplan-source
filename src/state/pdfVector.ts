/**
 * A PDF page as vector line work (Dev Note 29b1670f, follow-up to PR #137): the
 * page's pdf.js operator list is walked here and turned into the same prepared
 * form a DXF underlay has (`PreparedDxf`), so a placed PDF page draws, zooms,
 * snaps, picks, crops and prints through the DXF path. pdf.js 6 has no SVG
 * renderer, so the walk is ours.
 *
 * Coordinates are paper mm, origin at the page's lower-left corner, y up: the
 * page lands at true paper size with the default placement (scale 1). The
 * page's own rotation and crop box come from pdf.js' viewport; line work and
 * text outside the crop box are cut off (`clipToPage`), as pdf.js does.
 *
 * What the walk keeps:
 *   - every stroked path (lines, rectangles, curves flattened at a tolerance
 *     tied to the paper size), in its stroke colour (opacity blended toward the
 *     paper), dashed when the page says so;
 *   - filled paths as their outline (DXF draws a SOLID the same way), in the
 *     fill colour; a near-white fill is a paper mask or background and is left
 *     out, and so is a ring too thin to paint anything;
 *   - painter's order: an opaque fill (any colour, white masks too) hides the
 *     line work and labels painted before it (`pdfOcclusion.ts`);
 *   - text, from pdf.js' text content (position, size, angle), as text labels in
 *     their paint colour; invisible text (render mode 3 or 7: OCR and search
 *     layers) and white text on paper are left out.
 * Clipping paths (W / W*) and form BBoxes cut strokes, fills and labels to what
 * the page shows; content on a layer (optional content) switched off paints
 * nothing and hides nothing.
 * Colours are kept as painted, black included (`trueColor`).
 * Raster images and shadings are not line work: the walk counts them
 * (`skipped`) and bounds them (`picturesRect`) for the pictures layer, and an
 * opaque picture hides what was painted before it (`pdfPictures.ts`). Pattern
 * fills (hatches, gradients used as a colour) are counted, not drawn.
 *
 * Whether a page goes in as lines or as a picture is the user's choice when
 * it is placed (`PdfPageDialog`); a page with nothing to draw has no lines
 * (`hasLineWork`).
 *
 * Pure apart from pdf.js itself, which is handed in (`PdfPageSource`), so the
 * walker runs on a synthetic operator list in tests.
 */
import type { DxfText, PolylineMeta, PreparedDxf, PreparedFill, Vec2 } from './dxf/prepareDxf';
import { fillPolys, polyRings } from './pdfFill';
import { boxClip, boxesOf, clipChains, clipFillRings, clipSegment, closedRing, cutChain, inBox, insideClip, isSliver, makeClip, type Box, type Clip } from './pdfClip';
import { labelOcclusion, makeOccluder, occludeLines, type LabelOcclusion, type Occluder } from './pdfOcclusion';
import { compose, curveTolerance, dashChain, isAffine, lengthScale, pathChains, unitSquareArea, type Affine } from './pdfPath';
import { PDF_OPS, cutFillsUnderPictures, opaqueImageRefs, paintPicture, pictureTransforms, type FillCut, type OpList } from './pdfPictures';

export { clipChains, insideClip, makeClip, type Clip } from './pdfClip';
export { PDF_DRAW, curveTolerance, dashChain, pathChains, unitSquareArea, type Affine } from './pdfPath';
export { PDF_OPS } from './pdfPictures';

const MM_PER_PT = 25.4 / 72;
/** DXF text height is the capital height; the renderer scales it back up by this. */
const CAP_RATIO = 0.71;

/** "#rrggbb" to 24-bit RGB; null for anything else. */
const hexToNum = (v: unknown): number | null => {
  if (typeof v !== 'string' || !/^#[0-9a-f]{6}$/i.test(v)) return null;
  return parseInt(v.slice(1), 16);
};
/** Near-white: every channel at or above 0xF0 (paper masks, page backgrounds). */
const isNearWhite = (c: number): boolean => ((c >> 16) & 255) >= 0xf0 && ((c >> 8) & 255) >= 0xf0 && (c & 255) >= 0xf0;

/**
 * One layer per pen colour, so the per-layer renderer keeps each colour (no
 * layer table: the Layers window lists none). Black keeps the plain 'pdf'
 * layer; its colour stays 0 and draws black (`PreparedDxf.trueColor`).
 */
const layerOf = (c: number | null): string => (c == null || c === 0 ? 'pdf' : `pdf #${c.toString(16).padStart(6, '0')}`);

interface GState {
  ctm: Affine;
  stroke: number | null; // null = transparent
  fill: number | null;
  /** The stroke or fill colour is a pattern (a hatch or a gradient): not drawn. */
  strokePattern: boolean;
  fillPattern: boolean;
  dash: number[];
  dashPhase: number;
  /** Line width (w, ExtGState LW) in user space; 0 is the thinnest line the device draws. */
  lineWidth: number;
  /** Text render mode (Tr): 3 and 7 paint nothing. */
  tr: number;
  /** Text state, for where a text run starts and ends: font size, Tc, Tw, Tz (as a factor), TL, Ts. */
  fontSize: number;
  charSpacing: number;
  wordSpacing: number;
  hScale: number;
  leading: number;
  rise: number;
  /** Constant opacity (ExtGState CA and ca). */
  strokeAlpha: number;
  fillAlpha: number;
  /** A blend mode other than Normal (BM), a soft mask (SMask): a fill under either does not hide what is under it. */
  blendMode: boolean;
  softMask: boolean;
  /** A glyph clip (text in render mode 4-7) is in force: its shape is not known here, so a picture under it hides nothing. */
  textClip: boolean;
  /** The clipping paths in force, outermost first (never mutated: a new clip makes a new array). */
  clips: Clip[];
}
const freshState = (ctm: Affine): GState => ({
  ctm,
  stroke: 0,
  fill: 0,
  strokePattern: false,
  fillPattern: false,
  dash: [],
  dashPhase: 0,
  lineWidth: 1,
  tr: 0,
  fontSize: 0,
  charSpacing: 0,
  wordSpacing: 0,
  hScale: 1,
  leading: 0,
  rise: 0,
  strokeAlpha: 1,
  fillAlpha: 1,
  blendMode: false,
  softMask: false,
  textClip: false,
  clips: [],
});

/** One text-showing op: its characters (whitespace removed), the clips and the colour it paints in. */
export interface TextRun {
  text: string;
  clips: Clip[];
  /** Paint colour (opacity blended), null when transparent or a pattern. */
  color: number | null;
  /** How many entries of `fillBoxes` were painted before it. */
  fillsBefore: number;
  /** Where its baseline starts and ends, in output units (text items are matched to runs by place). */
  from: Vec2;
  to: Vec2;
  /** Shown inside optional content that is switched off: its label goes. */
  hidden?: boolean;
}

/** What the walk found, before text is added. */
export interface PdfWalk {
  polylines: Vec2[][];
  meta: PolylineMeta[];
  /** The fills, in paint order (white masks too), as the polygons they paint. */
  fills: PreparedFill[];
  /** Painted paths (stroke or fill ops that drew something). */
  paths: number;
  /** Raster images painted (image XObjects, inline images, image masks). */
  images: number;
  /** Shading fills (gradients), not drawn. */
  shadings: number;
  /** Paths painted with a pattern (a hatch or a gradient as the colour), not drawn. */
  patterns: number;
  /** Paper area the pictures cover, in output units squared (clipped to the page when it is given). */
  imageArea: number;
  /** The text the page shows, and the text it hides (render mode 3 / 7, a layer switched off), whitespace removed. */
  shownText: string;
  hiddenText: string;
  /** Every text-showing op in order (shown and hidden), for the labels' clips and colours. */
  runs: TextRun[];
  /** Bounding boxes of the non-white fills and the pictures drawn, in order (white text on them is kept). */
  fillBoxes: Box[];
  /** The opaque fills and pictures, in paint order, with what they hide (`pdfOcclusion.ts`); the polylines are already cut by them. */
  occluders?: Occluder[];
  /** Bounds of the pictures painted (images, image masks, shadings), cut to their clips and the page; null when none. */
  picturesRect?: Box | null;
  /** Op indices of the fills a picture that hides nothing paints over: the pictures render paints them under it (`cutFillsUnderPictures`). */
  pictureFills?: number[];
}

/** A colour at an opacity, blended toward white paper. */
const blend = (c: number, alpha: number): number => {
  if (alpha >= 1) return c;
  const ch = (v: number) => Math.round(255 - (255 - v) * alpha);
  return (ch((c >> 16) & 255) << 16) | (ch((c >> 8) & 255) << 8) | ch(c & 255);
};

/** The characters of a pdf.js showText glyph list (spacing numbers skipped), whitespace removed. */
const glyphText = (glyphs: unknown): string => {
  if (!Array.isArray(glyphs)) return '';
  let s = '';
  for (const gl of glyphs) {
    const u = (gl as { unicode?: unknown } | null)?.unicode;
    if (typeof u === 'string') s += u;
  }
  return s.replace(/\s+/g, '');
};

const num = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

/** How far a showText moves the pen along the baseline, in text space (horizontal writing, 1/1000 glyph units). */
const textAdvance = (glyphs: unknown, g: Pick<GState, 'fontSize' | 'charSpacing' | 'wordSpacing' | 'hScale'>): number => {
  if (!Array.isArray(glyphs)) return 0;
  let x = 0;
  for (const gl of glyphs) {
    if (typeof gl === 'number') {
      x -= (gl * g.fontSize) / 1000;
      continue;
    }
    const o = gl as { width?: unknown; isSpace?: unknown } | null;
    x += (num(o?.width) * g.fontSize) / 1000 + g.charSpacing + (o?.isSpace ? g.wordSpacing : 0);
  }
  return x * g.hScale;
};

/** Whether an optional content group or membership (pdf.js' parsed `/OC` properties) is on. */
export type OcVisibility = (oc: unknown) => boolean;

/**
 * Walk a pdf.js operator list: the transform stack, path painting, colours
 * and dashes. `base` maps PDF user space to output (paper mm, y up); `tol` is
 * the curve tolerance in output units. `isVisible` says which optional content
 * (layers) is on, as pdf.js' canvas asks its OptionalContentConfig; without it
 * every layer is on. `opaqueImages` holds the images known to paint every
 * pixel (`opaqueImageRefs`: XObject ids, inline image data); only they hide.
 */
export const walkOperatorList = (
  list: OpList,
  base: Affine,
  tol: number,
  page?: { width: number; height: number },
  opts: { isVisible?: OcVisibility; opaqueImages?: ReadonlySet<unknown>; occludeByPictures?: boolean } = {},
): PdfWalk => {
  const out: PdfWalk = {
    polylines: [],
    meta: [],
    fills: [],
    paths: 0,
    images: 0,
    shadings: 0,
    patterns: 0,
    imageArea: 0,
    shownText: '',
    hiddenText: '',
    runs: [],
    fillBoxes: [],
    occluders: [],
    picturesRect: null,
  };
  const occluders = out.occluders!;
  /** Pictures' regions and how many fills came before each (cut from those fills at the end). */
  const fillCuts: FillCut[] = [];
  /** The op each fill was painted by, and the op in hand. */
  const fillOps: number[] = [];
  let opIndex = 0;
  /** A text object showed text in a clipping render mode (it clips from its end on). */
  let textClips = false;
  const byPictures = opts.occludeByPictures !== false;
  let g: GState = freshState(base);
  /** A W / W* waiting for the next path (0 none, 1 nonzero, 2 even-odd). */
  let pendingClip: 0 | 1 | 2 = 0;
  const stack: GState[] = [];
  const push = () => stack.push({ ...g, dash: g.dash, clips: g.clips });
  const pop = () => {
    const s = stack.pop();
    if (s) g = s;
  };
  // Marked content: what an optional content group switched off encloses paints nothing (pdf.js' markedContentStack).
  const isVisible = opts.isVisible ?? (() => true);
  const marked: boolean[] = [];
  // Marked content a form opened is closed at its end; a stray end inside a form never reaches outside it.
  const formFloors: number[] = [];
  // Soft-mask groups open: their content shapes a mask and never paints.
  let masks = 0;
  let visible = true;
  const refresh = () => {
    visible = masks === 0 && marked.every(Boolean);
  };
  const mark = (on: boolean | null) => {
    if (on != null) marked.push(on);
    else if (marked.length > (formFloors[formFloors.length - 1] ?? 0)) marked.pop();
    refresh();
  };
  const layerOn = (oc: unknown): boolean => {
    try {
      return isVisible(oc);
    } catch {
      return true;
    }
  };
  /** A form's or group's BBox (in its own space, `m` = the CTM with its matrix) as a clip. */
  const clipToBox = (bbox: unknown, m: Affine) => {
    if (!bbox || (bbox as ArrayLike<number>).length !== 4) return;
    const b = Array.from(bbox as ArrayLike<number>);
    if (b.every(Number.isFinite)) g.clips = [...g.clips, boxClip(b, m)];
  };
  const emit = (chains: Vec2[][], color: number, pen: Pick<PolylineMeta, 'width' | 'fillEdge'>) => {
    const meta: PolylineMeta = { layer: layerOf(color), color, ...pen };
    for (const c of chains) {
      out.polylines.push(c);
      out.meta.push(meta);
    }
  };
  const setDash = (arr: unknown, phase: unknown) => {
    g.dash = Array.isArray(arr) ? arr.filter((x): x is number => typeof x === 'number') : [];
    g.dashPhase = typeof phase === 'number' ? phase : 0;
  };
  // The text matrix and the pen in text space (pdf.js' canvas: x / y and lineX / lineY).
  let tm: Affine = [1, 0, 0, 1, 0, 0];
  let tx = 0;
  let ty = 0;
  let lx = 0;
  let ly = 0;
  const moveText = (x: number, y: number) => {
    tx = lx += x;
    ty = ly += y;
  };
  /**
   * A fill (painted before a stroke of the same path): the area it paints, in
   * paint order (a white mask too, so it covers the fills before it), its edge
   * as snap lines when `outline`, and an occluder when opaque.
   */
  const paintFill = (buf: ArrayLike<number>, evenOdd: boolean, outline: boolean): void => {
    if (g.fill == null || !(g.fillAlpha > 0)) return;
    const color = blend(g.fill, g.fillAlpha);
    const white = isNearWhite(color);
    const opaque = g.fillAlpha >= 1 && !g.blendMode && !g.softMask;
    if (!opaque && white) return; // translucent or blended white: a no-op
    // A white sheet painted before anything else is the page background: it would hide what lies under the underlay.
    if (white && !out.fills.length && !out.polylines.length && !out.runs.length && !out.images && !out.shadings) return;
    // Every ring closed; a ring too thin to paint anything goes.
    let rings = pathChains(buf, g.ctm, tol)
      .map(closedRing)
      .filter((r) => r.length > 3 && !isSliver(r));
    if (!rings.length) return;
    const raw = rings;
    let region: Vec2[][] | null = rings;
    if (g.clips.length) {
      region = clipFillRings(rings, evenOdd, g.clips);
      rings = region ?? clipChains(rings, g.clips);
      if (!rings.length) return;
    }
    // A region a clip boolean made is outer rings and holes: even-odd reads it.
    const rule = region === raw ? evenOdd : true;
    if (opaque && region) {
      const o = makeOccluder(region, rule, out.polylines.length, out.runs.length);
      if (o) occluders.push(o);
    }
    // Under a soft mask the coverage is unknown: no fill (and, not opaque, no occluder).
    const polys = region && !g.softMask ? fillPolys(region, rule) : [];
    if (polys.length) {
      const ink = opaque ? color : g.fill;
      out.fills.push({ polys, color: ink, layer: layerOf(ink), ...(g.fillAlpha < 1 ? { alpha: g.fillAlpha } : {}) });
      fillOps.push(opIndex);
    }
    if (white) return; // a paper mask: it covers, it draws no line
    if (!opaque && !outline) return;
    out.fillBoxes.push(boxesOf(rings));
    if (!outline) return;
    out.paths++;
    emit(rings, color, { fillEdge: true });
  };
  const paintPath = (paint: number, buf: ArrayLike<number>): void => {
    if (!visible) return;
    const strokes =
      paint === PDF_OPS.stroke ||
      paint === PDF_OPS.closeStroke ||
      paint === PDF_OPS.fillStroke ||
      paint === PDF_OPS.eoFillStroke ||
      paint === PDF_OPS.closeFillStroke ||
      paint === PDF_OPS.closeEOFillStroke;
    const evenOdd = paint === PDF_OPS.eoFill || paint === PDF_OPS.eoFillStroke || paint === PDF_OPS.closeEOFillStroke;
    const fills = evenOdd || paint === PDF_OPS.fill || paint === PDF_OPS.fillStroke || paint === PDF_OPS.closeFillStroke;
    const strokeShows = strokes && !g.strokePattern && g.stroke != null && g.strokeAlpha > 0;
    // A fill under a stroke hides what is under it; its outline is drawn only when the stroke paints nothing.
    if (fills && !g.fillPattern) paintFill(buf, evenOdd, !strokes || (!strokeShows && !g.strokePattern));
    if ((strokes && g.strokePattern) || (fills && !strokes && g.fillPattern)) {
      out.patterns++;
      return;
    }
    if (strokeShows) {
      let chains = pathChains(buf, g.ctm, tol);
      if (!chains.length) return;
      if (g.dash.length && g.dash.some((d) => d > 0)) {
        const k = lengthScale(g.ctm);
        const dash = g.dash.map((d) => d * k);
        const cut: Vec2[][] = [];
        for (const c of chains) cut.push(...(dashChain(c, dash, g.dashPhase * k) ?? [c]));
        chains = cut;
      }
      if (g.clips.length) chains = clipChains(chains, g.clips);
      if (!chains.length) return;
      out.paths++;
      emit(chains, blend(g.stroke!, g.strokeAlpha), { width: g.lineWidth * lengthScale(g.ctm) });
    }
  };

  for (let i = 0; i < list.fnArray.length; i++) {
    const fn = list.fnArray[i];
    const args = (list.argsArray[i] ?? []) as unknown[];
    opIndex = i;
    switch (fn) {
      case PDF_OPS.save:
        push();
        break;
      case PDF_OPS.restore:
        pop();
        break;
      case PDF_OPS.transform:
        if (args.length >= 6) g.ctm = compose(g.ctm, args as number[]);
        break;
      // A form draws through its matrix, clipped to its BBox; a transparency group's BBox comes on beginGroup.
      // pdf.js skips both when hidden; the state is kept here anyway (nothing paints inside).
      case PDF_OPS.paintFormXObjectBegin:
        formFloors.push(marked.length);
        push();
        if (isAffine(args[0])) g.ctm = compose(g.ctm, args[0]);
        clipToBox(args[1], g.ctm);
        break;
      case PDF_OPS.beginGroup: {
        push();
        const grp = args[0] as { matrix?: unknown; bbox?: unknown; smask?: unknown } | null;
        clipToBox(grp?.bbox, isAffine(grp?.matrix) ? compose(g.ctm, grp.matrix) : g.ctm);
        if (grp?.smask) masks++;
        refresh();
        break;
      }
      case PDF_OPS.endGroup: {
        const grp = args[0] as { smask?: unknown } | null;
        if (grp?.smask && masks > 0) masks--;
        refresh();
        pop();
        break;
      }
      case PDF_OPS.paintFormXObjectEnd:
        marked.length = Math.max(0, Math.min(marked.length, formFloors.pop() ?? marked.length));
        refresh();
        pop();
        break;
      case PDF_OPS.beginMarkedContent:
        mark(true);
        break;
      case PDF_OPS.beginMarkedContentProps:
        mark(args[0] === 'OC' ? layerOn(args[1]) : true);
        break;
      case PDF_OPS.endMarkedContent:
        mark(null);
        break;
      case PDF_OPS.beginAnnotation:
        // An annotation appearance draws in the page's base frame, then its own two transforms.
        push();
        g = freshState(base);
        if (isAffine(args[2])) g.ctm = compose(g.ctm, args[2]);
        if (isAffine(args[3])) g.ctm = compose(g.ctm, args[3]);
        break;
      case PDF_OPS.endAnnotation:
        pop();
        break;
      case PDF_OPS.setStrokeRGBColor:
        g.stroke = hexToNum(args[0]) ?? 0;
        g.strokePattern = false;
        break;
      case PDF_OPS.setFillRGBColor:
        g.fill = hexToNum(args[0]) ?? 0;
        g.fillPattern = false;
        break;
      case PDF_OPS.setStrokeTransparent:
        g.stroke = null;
        g.strokePattern = false;
        break;
      case PDF_OPS.setFillTransparent:
        g.fill = null;
        g.fillPattern = false;
        break;
      // pdf.js turns every plain colour into RGB; these carry a pattern (tiling or shading).
      case PDF_OPS.setStrokeColorN:
        g.strokePattern = true;
        break;
      case PDF_OPS.setFillColorN:
        g.fillPattern = true;
        break;
      case PDF_OPS.setTextRenderingMode:
        g.tr = typeof args[0] === 'number' ? args[0] : 0;
        break;
      // Text state and position, as pdf.js' canvas keeps them (x, y in text space).
      case PDF_OPS.beginText:
        tm = [1, 0, 0, 1, 0, 0];
        tx = lx = ty = ly = 0;
        textClips = false;
        break;
      case PDF_OPS.endText:
        if (textClips) g.textClip = true;
        textClips = false;
        break;
      case PDF_OPS.setCharSpacing:
        g.charSpacing = num(args[0]);
        break;
      case PDF_OPS.setWordSpacing:
        g.wordSpacing = num(args[0]);
        break;
      case PDF_OPS.setHScale:
        g.hScale = num(args[0], 100) / 100;
        break;
      case PDF_OPS.setLeading:
        g.leading = -num(args[0]);
        break;
      case PDF_OPS.setFont:
        g.fontSize = Math.abs(num(args[1]));
        break;
      case PDF_OPS.setTextRise:
        g.rise = num(args[0]);
        break;
      case PDF_OPS.setLeadingMoveText:
        g.leading = num(args[1]);
        moveText(num(args[0]), num(args[1]));
        break;
      case PDF_OPS.moveText:
        moveText(num(args[0]), num(args[1]));
        break;
      case PDF_OPS.setTextMatrix: {
        const m = isAffine(args[0]) ? args[0] : args;
        if (isAffine(m)) tm = [m[0], m[1], m[2], m[3], m[4], m[5]];
        tx = lx = ty = ly = 0;
        break;
      }
      case PDF_OPS.nextLine:
        moveText(0, g.leading);
        break;
      case PDF_OPS.showText:
      case PDF_OPS.showSpacedText:
      case PDF_OPS.nextLineShowText:
      case PDF_OPS.nextLineSetSpacingShowText: {
        if (fn === PDF_OPS.nextLineSetSpacingShowText) {
          g.wordSpacing = num(args[0]);
          g.charSpacing = num(args[1]);
        }
        if (fn === PDF_OPS.nextLineShowText || fn === PDF_OPS.nextLineSetSpacingShowText) moveText(0, g.leading);
        const glyphs = fn === PDF_OPS.nextLineSetSpacingShowText ? args[2] : args[0];
        const s = glyphText(glyphs);
        const tt = compose(g.ctm, tm);
        const at = (x: number, y: number): Vec2 => [tt[0] * x + tt[2] * y + tt[4], tt[1] * x + tt[3] * y + tt[5]];
        const from = at(tx, ty + g.rise);
        tx += textAdvance(glyphs, g);
        const to = at(tx, ty + g.rise);
        if (g.tr >= 4) textClips = true;
        if (g.tr === 3 || g.tr === 7 || !visible) out.hiddenText += s;
        else out.shownText += s;
        const m = g.tr % 4; // 0 fill, 1 stroke, 2 both (clip modes 4-6 paint the same)
        const fillInk = g.fillPattern || g.fill == null || !(g.fillAlpha > 0) ? null : blend(g.fill, g.fillAlpha);
        const strokeInk = g.strokePattern || g.stroke == null || !(g.strokeAlpha > 0) ? null : blend(g.stroke, g.strokeAlpha);
        out.runs.push({ text: s, clips: g.clips, color: m === 1 ? strokeInk : m === 2 ? (fillInk ?? strokeInk) : fillInk, fillsBefore: out.fillBoxes.length, from, to, ...(visible ? {} : { hidden: true }) });
        break;
      }
      case PDF_OPS.setDash:
        setDash(args[0], args[1]);
        break;
      case PDF_OPS.setLineWidth:
        g.lineWidth = Math.max(0, num(args[0], 1));
        break;
      case PDF_OPS.setGState:
        for (const entry of (Array.isArray(args[0]) ? args[0] : []) as unknown[]) {
          if (!Array.isArray(entry)) continue;
          if (entry[0] === 'D' && Array.isArray(entry[1])) setDash(entry[1][0], entry[1][1]);
          else if (entry[0] === 'LW' && typeof entry[1] === 'number') g.lineWidth = Math.max(0, entry[1]);
          else if (entry[0] === 'CA' && typeof entry[1] === 'number') g.strokeAlpha = entry[1];
          else if (entry[0] === 'ca' && typeof entry[1] === 'number') g.fillAlpha = entry[1];
          else if (entry[0] === 'BM') g.blendMode = entry[1] !== 'source-over';
          else if (entry[0] === 'SMask') g.softMask = !!entry[1];
        }
        break;
      case PDF_OPS.clip:
        pendingClip = 1;
        break;
      case PDF_OPS.eoClip:
        pendingClip = 2;
        break;
      case PDF_OPS.constructPath:
      case PDF_OPS.rawFillPath: {
        const paint = fn === PDF_OPS.rawFillPath ? PDF_OPS.fill : (args[0] as number);
        const buf = (fn === PDF_OPS.rawFillPath ? args[0] : (args[1] as unknown[] | undefined)?.[0]) as ArrayLike<number> | null;
        // A pending clip takes this path; it applies after the path's own paint, as pdf.js' canvas does.
        const clip = pendingClip && buf ? makeClip(pathChains(buf, g.ctm, tol), pendingClip === 2) : null;
        pendingClip = 0;
        if (buf && paint !== PDF_OPS.endPath) paintPath(paint, buf);
        if (clip) g.clips = [...g.clips, clip];
        break;
      }
      case PDF_OPS.paintImageXObject:
      case PDF_OPS.paintInlineImageXObject:
      case PDF_OPS.paintImageMaskXObject:
      case PDF_OPS.paintInlineImageXObjectGroup:
      case PDF_OPS.paintImageXObjectRepeat:
      case PDF_OPS.paintImageMaskXObjectGroup:
      case PDF_OPS.paintImageMaskXObjectRepeat:
      case PDF_OPS.paintSolidColorImageMask:
      case PDF_OPS.shadingFill: {
        if (!visible) break;
        const shading = fn === PDF_OPS.shadingFill;
        const image = fn === PDF_OPS.paintImageXObject || fn === PDF_OPS.paintInlineImageXObject;
        if (shading) out.shadings++;
        else out.images++;
        // A picture fills the unit square through the transform.
        if (image || fn === PDF_OPS.paintImageMaskXObject) out.imageArea += unitSquareArea(g.ctm, page);
        const opaque = byPictures && image && g.fillAlpha >= 1 && !g.softMask && !g.blendMode && !g.textClip && !!opts.opaqueImages?.has(args[0]);
        const pic = paintPicture(shading ? null : pictureTransforms(fn, args, g.ctm), g.clips, page, opaque, { lines: out.polylines.length, runs: out.runs.length });
        if (!pic.box) break;
        const r = out.picturesRect;
        out.picturesRect = r ? [Math.min(r[0], pic.box[0]), Math.min(r[1], pic.box[1]), Math.max(r[2], pic.box[2]), Math.max(r[3], pic.box[3])] : pic.box;
        out.fillBoxes.push(pic.box); // white text on a picture shows
        if (pic.occluder) occluders.push(pic.occluder);
        if (byPictures && out.fills.length) {
          if (pic.region) fillCuts.push({ region: pic.region, fills: out.fills.length });
          // Under a glyph clip the picture's shape is unknown: the fills under it stay as they are.
          else if (pic.area && !g.textClip) fillCuts.push({ region: pic.area, fills: out.fills.length, raster: true });
        }
        break;
      }
      default:
        break;
    }
  }
  // Painter's order: what a later opaque fill covers is not seen.
  if (occluders.length) Object.assign(out, occludeLines(out.polylines, out.meta, occluders));
  if (fillCuts.length) {
    // Fills draw above the pictures layer: what a picture painted after them covers is cut away.
    const cut = cutFillsUnderPictures(out.fills, fillCuts);
    out.fills = cut.fills;
    if (cut.raster.size) out.pictureFills = [...cut.raster].sort((a, b) => a - b).map((k) => fillOps[k]);
  }
  return out;
};

/** One pdf.js text content item (the fields read here). */
interface TextItemLike {
  str?: unknown;
  transform?: unknown;
}

/**
 * pdf.js text content as text labels (anchored at the baseline start, like a
 * DXF TEXT). pdf.js' text content does not say which text is invisible, so
 * `hidden` (from the walk) names it: an item whose characters only the hidden
 * text holds is left out, and so is every item when the page shows no text.
 */
export const textLabelsOf = (
  items: ArrayLike<unknown>,
  base: Affine,
  hidden?: Pick<PdfWalk, 'shownText' | 'hiddenText'> & Partial<Pick<PdfWalk, 'runs' | 'fillBoxes' | 'occluders'>>,
): DxfText[] => {
  if (hidden && hidden.hiddenText && !hidden.shownText) return [];
  const out: Array<{ label: DxfText | null; chars: string }> = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i] as TextItemLike;
    if (typeof it.str !== 'string' || !it.str.trim()) continue;
    const chars = it.str.replace(/\s+/g, '');
    // An item left out still moves the run cursor past its characters.
    if (!isAffine(it.transform) || (hidden?.hiddenText && hidden.hiddenText.includes(chars) && !hidden.shownText.includes(chars))) {
      out.push({ label: null, chars });
      continue;
    }
    const t = compose(base, it.transform);
    const size = Math.hypot(t[2], t[3]);
    if (!(size > 0)) {
      out.push({ label: null, chars });
      continue;
    }
    out.push({
      chars,
      label: {
        text: it.str,
        x: t[4],
        y: t[5],
        height: size * CAP_RATIO,
        rotation: (Math.atan2(t[1], t[0]) * 180) / Math.PI,
        layer: 'pdf',
        color: 0, // the PDF default fill, black; a matched run gives its own
        anchorX: 'left',
        anchorY: 'bottom',
      },
    });
  }
  return applyRuns(out, { runs: hidden?.runs ?? [], fillBoxes: hidden?.fillBoxes ?? [], occluders: hidden?.occluders });
};

/** The pdf.js page calls the conversion makes (a `PDFPageProxy` fits). */
export interface PdfPageSource {
  getViewport: (p: { scale: number }) => { width: number; height: number; transform: number[] };
  getOperatorList: () => Promise<{ fnArray: ArrayLike<number>; argsArray: ArrayLike<unknown> }>;
  getTextContent: () => Promise<{ items: ArrayLike<unknown> }>;
}

/** Which layers are on (pdf.js' `OptionalContentConfig`, from `PDFDocumentProxy.getOptionalContentConfig()`). */
export interface OptionalContentLike {
  isVisible: (group: unknown) => boolean;
}

/** A pdf.js page's document layers, the way `page.render` reaches them (its transport); null when the page has none. */
const pageLayers = async (page: PdfPageSource): Promise<OptionalContentLike | null> => {
  const t = (page as { _transport?: { getOptionalContentConfig?: () => Promise<OptionalContentLike> } })._transport;
  try {
    return (await t?.getOptionalContentConfig?.()) ?? null;
  } catch {
    return null;
  }
};

/** Whether a walked page has anything to draw as lines: painted paths or visible text. */
export const hasLineWork = (walk: Pick<PdfWalk, 'paths'>, texts: number): boolean => walk.paths > 0 || texts > 0;

/**
 * Text labels kept by the clips and colours of the text runs that showed them
 * (`walk.runs`): an item maps to a run holding its characters (whitespace
 * removed) whose baseline passes through the item's anchor, the next one in
 * order when it fits, else the nearest. A label whose anchor a clip hides goes,
 * so does one an opaque fill painted after its run covers (`labelOcclusion`),
 * and so does near-white text unless it sits on a non-white fill painted before
 * it (a title bar); the rest take their run's colour. An item no run matches is
 * kept as it is.
 */
const applyRuns = (labels: Array<{ label: DxfText | null; chars: string }>, walk: Pick<PdfWalk, 'runs' | 'fillBoxes' | 'occluders'>): DxfText[] => {
  const runs = walk.runs;
  if (!runs.length) return labels.flatMap((l) => (l.label ? [l.label] : []));
  const occluded = labelOcclusion(walk.occluders);
  const starts: number[] = [];
  let all = '';
  for (const r of runs) {
    starts.push(all.length);
    all += r.text;
  }
  /** Index of the run holding character `at`. */
  const runIdx = (at: number): number => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= at) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const runAt = (at: number): TextRun => runs[runIdx(at)];
  /** Distance from a point to a run's baseline. */
  const off = (r: TextRun, p: Vec2): number => {
    const dx = r.to[0] - r.from[0];
    const dy = r.to[1] - r.from[1];
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - r.from[0]) * dx + (p[1] - r.from[1]) * dy) / l2)) : 0;
    return Math.hypot(r.from[0] + dx * t - p[0], r.from[1] + dy * t - p[1]);
  };
  /**
   * Whether every run the label's characters (at, at + n) span has its part of
   * the baseline (by character share) hidden, glyph bodies and all.
   */
  const glyphsHidden = (occluded: LabelOcclusion, label: DxfText, at: number, n: number): boolean => {
    const r = (label.rotation * Math.PI) / 180;
    const up: Vec2 = [-Math.sin(r) * label.height, Math.cos(r) * label.height];
    let any = false;
    for (let k = runIdx(at); k < runs.length && starts[k] < at + n; k++) {
      const len = runs[k].text.length;
      if (!len) continue;
      const f0 = (Math.max(at, starts[k]) - starts[k]) / len;
      const f1 = (Math.min(at + n, starts[k] + len) - starts[k]) / len;
      const { from, to } = runs[k];
      const lerp = (f: number): Vec2 => [from[0] + (to[0] - from[0]) * f, from[1] + (to[1] - from[1]) * f];
      if (!occluded(lerp(f0), lerp(f1), up, k)) return false;
      any = true;
    }
    return any;
  };
  let cursor = 0;
  const out: DxfText[] = [];
  for (const { label, chars } of labels) {
    if (!label) continue;
    const p: Vec2 = [label.x, label.y];
    const reach = (0.5 * label.height) / CAP_RATIO + 0.5;
    let at = chars ? all.indexOf(chars, cursor) : -1;
    if (chars && (at < 0 || off(runAt(at), p) > reach)) {
      // Out of order or a repeat elsewhere (a copy of a sheet): the nearest run that fits.
      let best = -1;
      let bestD = reach;
      for (let k = all.indexOf(chars), n = 0; k >= 0 && n < 500; k = all.indexOf(chars, k + 1), n++) {
        const d = off(runAt(k), p);
        if (d <= bestD) {
          bestD = d;
          best = k;
        }
      }
      at = best;
    }
    if (at < 0) {
      out.push(label);
      continue;
    }
    cursor = at + chars.length;
    const first = runAt(at);
    if (!first.clips.every((c) => insideClip(c, p))) continue;
    let shown = false; // on a layer switched off when every run it spans is
    for (let k = runIdx(at); k < runs.length && starts[k] < at + chars.length && !shown; k++) shown = !runs[k].hidden;
    if (!shown) continue;
    if (occluded && glyphsHidden(occluded, label, at, chars.length)) continue; // under fills painted after it
    // A label can span several runs (a white "-" used as an indent before black
    // text): it is white only when every run it spans is, and takes the colour
    // of the first run that is not.
    let run = first;
    for (let k = runIdx(at); k < runs.length && starts[k] < at + chars.length; k++) {
      const c = runs[k].color;
      if (c == null || !isNearWhite(c)) {
        run = runs[k];
        break;
      }
    }
    if (run.color != null && isNearWhite(run.color)) {
      let onFill = false;
      for (let k = 0; k < run.fillsBefore && !onFill; k++) onFill = inBox(p, walk.fillBoxes[k]);
      if (!onFill) continue;
    }
    out.push(run.color == null ? label : { ...label, color: run.color });
  }
  return out;
};

/** Distance (mm) a point may lie outside the page and still count as on it: float32 path coordinates on the crop box. */
const PAGE_EPS = 1e-3;

/**
 * Cut the walk's line work and the labels to the page rectangle [0, w] x [0, h]
 * (the crop box, as pdf.js clips when it renders). A chain leaving the page
 * splits where it crosses the edge; a label whose anchor is off the page goes.
 */
export const clipToPage = (walk: PdfWalk, labels: DxfText[], w: number, h: number): { walk: PdfWalk; labels: DxfText[] } => {
  const eps = PAGE_EPS;
  const inside = (p: Vec2) => p[0] >= -eps && p[1] >= -eps && p[0] <= w + eps && p[1] <= h + eps;
  const polylines: Vec2[][] = [];
  const meta: PdfWalk['meta'] = [];
  const clamp = (p: Vec2): Vec2 => [Math.min(w, Math.max(0, p[0])), Math.min(h, Math.max(0, p[1]))];
  walk.polylines.forEach((pl, i) => {
    if (pl.every(inside)) {
      polylines.push(pl);
      meta.push(walk.meta[i]);
      return;
    }
    const before = polylines.length;
    cutChain(
      pl,
      (a, b) => {
        const t = clipSegment(a, b, -eps, -eps, w + eps, h + eps);
        return t && t[1] - t[0] > 0 ? [t] : [];
      },
      polylines,
    );
    for (let k = before; k < polylines.length; k++) {
      const run = polylines[k];
      run[0] = clamp(run[0]);
      run[run.length - 1] = clamp(run[run.length - 1]);
      meta.push(walk.meta[i]);
    }
  });
  // Fills reaching off the page are cut to it; a fill wholly on it stays as it is.
  const page = [boxClip([0, 0, w, h], [1, 0, 0, 1, 0, 0])];
  const fills: PreparedFill[] = [];
  for (const f of walk.fills) {
    if (f.polys.every((p) => p.outer.every(inside))) {
      fills.push(f);
      continue;
    }
    // Each polygon on its own: two that overlap under nonzero must not cancel under the cut's even-odd.
    const polys = f.polys.flatMap((p) => {
      if (p.outer.every(inside)) return [p];
      const cut = clipFillRings(polyRings([p]), true, page);
      return cut ? fillPolys(cut, true) : [];
    });
    if (polys.length) fills.push({ ...f, polys });
  }
  return { walk: { ...walk, polylines, meta, fills }, labels: labels.filter((t) => inside([t.x, t.y])) };
};

/** The output frame for a page: PDF user space to paper mm, lower-left origin, y up. */
export const pageFrame = (viewport: { height: number; transform: ArrayLike<number> }): Affine =>
  compose([MM_PER_PT, 0, 0, -MM_PER_PT, 0, viewport.height * MM_PER_PT], viewport.transform);

/**
 * A page as a prepared vector drawing, or null when it has nothing to draw as
 * lines (`hasLineWork`; `force` returns the empty drawing anyway, for a page
 * placed as lines before). Images, shadings and patterns it leaves out are counted in
 * `skipped`. Content on a layer switched off (`layers`, by default the
 * document's own, as `page.render` uses it) is left out.
 */
export const preparePdfPage = async (page: PdfPageSource, opts: PreparePdfOptions = {}): Promise<PreparedDxf | null> =>
  (await preparePdfPageParts(page, opts)).prepared;

export interface PreparePdfOptions {
  force?: boolean;
  layers?: OptionalContentLike | Promise<OptionalContentLike>;
  /**
   * Whether pictures hide and cut what was painted before them (default
   * true). False when the pictures layer is not drawn (its render failed):
   * no image counts as opaque, so the line work and fills come back whole.
   */
  occludeByPictures?: boolean;
}

/**
 * `preparePdfPage`, with what the pictures layer needs from the same walk:
 * the operator list and the pictures' bounds (paper mm, null when none).
 */
export const preparePdfPageParts = async (
  page: PdfPageSource,
  opts: PreparePdfOptions = {},
): Promise<{ prepared: PreparedDxf | null; ops: OpList; picturesRect: Box | null; pictureFills: number[] }> => {
  const viewport = page.getViewport({ scale: 1 });
  const base = pageFrame(viewport);
  const w = viewport.width * MM_PER_PT;
  const h = viewport.height * MM_PER_PT;
  const tol = curveTolerance(w, h);
  const [ops, text, layers] = await Promise.all([page.getOperatorList(), page.getTextContent(), opts.layers ? Promise.resolve(opts.layers).catch(() => null) : pageLayers(page)]);
  const isVisible = layers ? (oc: unknown) => layers.isVisible(oc) : undefined;
  const byPictures = opts.occludeByPictures !== false;
  const opaqueImages = byPictures ? await opaqueImageRefs(page, ops) : undefined;
  const raw = walkOperatorList(ops, base, tol, { width: w, height: h }, { isVisible, opaqueImages, occludeByPictures: byPictures });
  const clipped = clipToPage(raw, textLabelsOf(text.items, base, raw), w, h);
  const keep = opts.force || hasLineWork(clipped.walk, clipped.labels.length);
  return { prepared: keep ? preparedOf(clipped.walk, clipped.labels) : null, ops, picturesRect: raw.picturesRect ?? null, pictureFills: raw.pictureFills ?? [] };
};

/** The walk and the labels in the DXF prepared form. */
export const preparedOf = (walk: PdfWalk, textLabels: DxfText[]): PreparedDxf => {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const track = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };
  for (const pl of walk.polylines) for (const [x, y] of pl) track(x, y);
  for (const f of walk.fills) for (const p of f.polys) for (const [x, y] of p.outer) track(x, y);
  for (const t of textLabels) track(t.x, t.y);
  const skipped: Record<string, number> = {};
  if (walk.images) skipped.image = walk.images;
  if (walk.shadings) skipped.shading = walk.shadings;
  if (walk.patterns) skipped.pattern = walk.patterns;
  const drawn = walk.paths + textLabels.length;
  return {
    polylines: walk.polylines,
    polylineMeta: walk.meta,
    ...(walk.fills.length ? { fills: walk.fills } : {}),
    textLabels,
    layers: {},
    bounds: Number.isFinite(minX) ? { min: [minX, minY], max: [maxX, maxY] } : null,
    entityCount: drawn + walk.images + walk.shadings + walk.patterns,
    renderedCount: drawn,
    skipped,
    trueColor: true,
  };
};
