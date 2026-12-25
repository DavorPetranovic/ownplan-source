/**
 * Minimal **vector** PDF emitter (P8-T2). Writes a multi-page PDF directly (no
 * library — `jspdf`/`pdf-lib` aren't project deps), one page per sheet, drawing
 * the same scaled linework as the SVG emitter through the same scale chain +
 * appearance resolution. PDF user space is points (1pt = 1/72in) with a
 * bottom-left, y-up origin — which matches paper-mm's bottom-left origin, so no
 * Y flip; coordinates are just mm → pt. A 5000mm line @1:100 = 50mm = ~141.73pt,
 * and a 0.25mm pen strokes 0.25mm → ~0.709pt (P8-T3).
 */
import { type SceneModel, type Id, type View, type Sheet, type Wall, type Terrain, type Viewport, type FreeOpening } from '../types';
import { PAPER_SIZES_MM } from '../types';
import { type Vec2 } from '../geometry/vec2';
import { buildLevelIndex, isLayerHidden, isShownOnLevel } from '../model';
import { tessellateEdgePoints, printArcTolerance } from '../geometry/arc';
import {
  resolveWallAppearance,
  resolveTerrainAppearance,
  type ResolvedAppearance,
} from '../appearance/resolve';
import { renoContext } from '../renovation';
import { paperDashArray, lineCap, type DashLike } from '../appearance/lineType';
import { wallOutline } from '../wall/outline';
import { resolveWallBands } from '../wall/junctions';
import { openingsOfWall, openingQuad, openingPlanSymbol, subtractOpeningsFromStrokes } from '../wall/openings';
import { showsWallSkins } from '../wall/wallTypes';
import { wallSkinPlanLines, SKIN_LINE_WEIGHT, SKIN_CORE_LINE_WEIGHT } from '../wall/skins';
import {
  projectModelElevation,
  elevationSegmentsExtent,
  elevationGroundLine,
  projectOpeningLinesElevation,
  ELEVATION_OPENING_DASH,
  ELEVATION_OPENING_WEIGHT,
} from '../view/project';
import { annotationPrintSet, sectionAnnotationPrintSet, withAnnotationBounds, scheduleDrawingPrintSet, type AnnoPrintSet, type AnnoPrintText } from './annoPrint';
import { scheduleDrawingRect } from '../schedule/project';
import { datumLabel, sectionDatumLevels } from '../annotation/levels';
import { glassPrint, seeThroughInput } from '../view/glassPrint';
import { sectionPlantPrint } from '../view/sectionPlants';
import { annoStackPrint, planPrintEdges, planUnderlayPrint, printStairCovers, railingsPrint, siteSetbackPrint, sectionEnvelopePrint, textBoxFramePrint, HATCH_PRINT_WEIGHT, cutLineWeight, CUT_JOINT_WEIGHT, type PlanPrintLayer, type PlanPrintOptions } from './planPrint';
import {
  freeOpeningAppearance,
  freeOpeningsOnPlan,
  stairsOnPlan,
  stairPrint,
  structuralOnPlan,
  structuralPrint,
  underlayPaperPen,
  type StairPrint,
  type StructuralPrint,
} from './svg';
import { isRoofPlanView, roofPlanPrint } from '../roofs/roofPlan2d';
import { partsPlanPrint } from '../parts/plan2d';
import {
  buildSectionDrawingContent,
  sectionCutPaint,
  sectionCutPens,
  ELEVATION_GROUND_INK,
  ELEVATION_GROUND_WEIGHT,
  NATURAL_GROUND_LABEL,
  type SectionDrawingContent,
  groundPocheRings,
} from '../view/sectionScene';
import { GROUND_CAPTION_TEXT, GROUND_CAPTION_WIDTH, groundCaptionAt } from '../view/groundCaption';
import { sectionCutHatches, SECTION_HATCH_WEIGHT } from '../view/sectionHatch';
import { view3dDrawing, VIEW3D_LINE_COLOR, VIEW3D_LINE_WEIGHT } from '../view/view3dDrawing';
import { placeModelPointOnPaper, type PaperRect } from '../paper/scale';
import { emitMasterPdf, sheetMaster, effectiveSheetSize, layoutResolver, type MasterRef } from '../layout/masterContent';
import { hiddenLayerMap, resolveViewSettings, viewScaleOf } from '../doc/viewSettings';
import { sheetNumberOf } from '../doc/numbering';
import { drawingMarks, type PaperMarks } from '../layout/drawingMarks';
import { imagePaperFrame, imageVisibleRings, pdfImageDataSync, planImagePrints } from './imagePrint';
import { pdfWinAnsi, pdfPageText, pdfTextString, escapePdfText as escapePdfLiteral } from './pdfText';
import { PDF_TEXT_FACES, pdfFontName, type TextFace } from '../text/fonts';
import { textLineWidth } from '../annotation/textBackground';
import { planPlacementOrigin } from '../layout/contentBounds';
import { pictureViewOf } from '../doc/pictures';
import { picturePdf } from './picturePrint';
import {
  viewportBoundaryPaperRings,
  ringsPaperBounds,
  resolveDrawing,
  drawingTitle,
  drawingNumber,
  drawingTitleLine,
  titleLineIndex,
  TITLE_LINE_STEP,
  TITLE_LINE_OFFSET,
  DRAWING_TITLE_SIZE,
  titleStripRect,
  plainTitleStripLines,
  type SheetRenderOptions,
  type UnderlayPrint,
  type ImageUnderlayPrint,
  type PdfImageData,
} from '../layout/drawings';

const MM2PT = 72 / 25.4;
const LEVEL_0 = 'level-0';

/** Walls shown on a level's plan (default home = level-0), less those on the view's hidden layers. */
const wallsOnLevel = (m: SceneModel, levelId: string, hidden: Record<Id, boolean> = {}): Wall[] =>
  Object.values(m.walls).filter((w) => (w.levelId ?? LEVEL_0) === levelId && !isLayerHidden(w.layerId, hidden));

/** Terrains shown on a level's plan (default home = level-0), less those on the view's hidden layers. */
const terrainsOnLevel = (m: SceneModel, levelId: string, hidden: Record<Id, boolean> = {}): Terrain[] => {
  const levelIndex = buildLevelIndex(m);
  return Object.values(m.terrains).filter((t) => isShownOnLevel(t, levelId, levelIndex) && !isLayerHidden(t.layerId, hidden));
};

const hexToRgb = (hex: string): [number, number, number] => {
  const h = hex.replace('#', '');
  const n = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const r = parseInt(n.slice(0, 2), 16) / 255;
  const g = parseInt(n.slice(2, 4), 16) / 255;
  const b = parseInt(n.slice(4, 6), 16) / 255;
  return [Number.isFinite(r) ? r : 0, Number.isFinite(g) ? g : 0, Number.isFinite(b) ? b : 0];
};

const f = (n: number) => (n * MM2PT).toFixed(2);

/** Solid stroke state: no dash, butt caps (the PDF defaults). */
const SOLID_DASH = '[] 0 d 0 J';

/**
 * The PDF dash + cap operators for a line type, from the same paper-mm pattern
 * the SVG emitter writes as `stroke-dasharray` (`paperDashArray`), converted to
 * points. A solid line type resets to `[] 0 d`, so a dash set by an earlier
 * stroke never carries into it. Round-ended line types get round caps (`1 J`),
 * as the SVG `stroke-linecap="round"` does.
 */
export const pdfDashOps = (lineType: DashLike, scale: number): string => {
  const arr = paperDashArray(lineType, scale);
  if (!arr) return SOLID_DASH;
  const cap = lineCap(lineType) === 'round' ? 1 : 0;
  return `[${arr.map((n) => (n * MM2PT).toFixed(3)).join(' ')}] 0 d ${cap} J`;
};

/**
 * The font operator for a text size given in paper-mm (the em, as SVG
 * font-size): PDF user space is points with no scaling matrix, so a size
 * written raw would print 72/25.4 times too small.
 */
const tf = (mm: number) => `/F1 ${(mm * MM2PT).toFixed(2)} Tf`;

/**
 * The font resource of a face: /F1 to /F12 in {@link PDF_TEXT_FACES} order, so
 * regular Sans is /F1 Helvetica, the font every page has always named.
 */
const pdfFontResource = (face: TextFace | undefined): string =>
  face ? `F${Math.max(0, PDF_TEXT_FACES.indexOf(pdfFontName(face))) + 1}` : 'F1';

/** {@link tf} in a text style's face (absent = /F1, regular Sans). */
const tfFace = (mm: number, face: TextFace | undefined) => `/${pdfFontResource(face)} ${(mm * MM2PT).toFixed(2)} Tf`;

// The canonical plan placement origin lives in layout/drawings.ts
// (`planPlacementOrigin`) — shared with the screen renderer and the SVG
// emitter so content, boundary and crop land identically everywhere.

// Every string a page prints goes through `pdfWinAnsi` first (pdfText.ts,
// G31): the base-14 Helvetica prints the WinAnsi code page, and one byte per
// character keeps the xref byte offsets right.
const escapePdfText = pdfPageText;

/**
 * Stroke one closed pen-driven loop (a wall band or terrain boundary) at its
 * resolved pen — line width in points (true thickness) while the geometry scales.
 */
const strokeClosedLoop = (
  ring: Vec2[],
  a: ResolvedAppearance,
  origin: Vec2,
  scale: number,
  rect: PaperRect,
  out: string[],
): void => {
  if (ring.length < 3 || a.hidden) return;
  const [r, g, bl] = hexToRgb(a.color);
  out.push(
    `${r.toFixed(3)} ${g.toFixed(3)} ${bl.toFixed(3)} RG`,
    `${(a.weight * MM2PT).toFixed(3)} w`,
    pdfDashOps(a.lineType, scale),
  );
  [...ring, ring[0]].forEach((p, i) => {
    const [x, y] = placeModelPointOnPaper(p, origin, scale, rect);
    out.push(`${f(x)} ${f(y)} ${i === 0 ? 'm' : 'l'}`);
  });
  out.push('S', SOLID_DASH);
};

/**
 * Stroke one wall's plan linework the way the SCREEN draws it (Walls2D):
 * junction-resolved band strokes minus opening spans, jamb lines at the wall
 * pen, then thin symbology (window glazing/faces; door leaf + dashed quarter
 * swing). Mirrors svg.ts:emitWallPlan — reproduction-loop finding L10.
 */
const WALL_SYMBOL_WEIGHT = 0.18; // paper-mm
const strokeWallPlan = (
  m: SceneModel,
  w: Wall,
  a: ResolvedAppearance,
  origin: Vec2,
  scale: number,
  rect: PaperRect,
  out: string[],
  planCut = false,
): void => {
  if (a.hidden) return;
  const band = resolveWallBands(m).get(w.id);
  const rawStrokes: [Vec2, Vec2][] = band
    ? (band.strokes as [Vec2, Vec2][])
    : (() => {
        const ring = wallOutline(m, w);
        return ring.map((p, i) => [p, ring[(i + 1) % ring.length]] as [Vec2, Vec2]);
      })();
  const strokes = subtractOpeningsFromStrokes(m, w.id, rawStrokes);
  const seg = (p: Vec2, q: Vec2): void => {
    const [x1, y1] = placeModelPointOnPaper(p, origin, scale, rect);
    const [x2, y2] = placeModelPointOnPaper(q, origin, scale, rect);
    out.push(`${f(x1)} ${f(y1)} m`, `${f(x2)} ${f(y2)} l`);
  };
  const [r, g, bl] = hexToRgb(a.color);

  // Band strokes + jambs at the wall's pen and line type (svg.ts parity).
  out.push(
    `${r.toFixed(3)} ${g.toFixed(3)} ${bl.toFixed(3)} RG`,
    `${(a.weight * MM2PT).toFixed(3)} w`,
    pdfDashOps(a.lineType, scale),
  );
  for (const [p, q] of strokes) seg(p, q);
  const openings = openingsOfWall(m, w.id);
  for (const o of openings) {
    const quad = openingQuad(m, o);
    if (!quad) continue;
    seg(quad.jambs[0][0], quad.jambs[0][1]);
    seg(quad.jambs[1][0], quad.jambs[1][1]);
  }
  out.push('S');

  // Skin lines of a typed wall (v96), at 1:100 and larger (svg.ts parity).
  // Under the plan cut the cut print draws the skins (Walls2D `!planCut` parity).
  if (!planCut && showsWallSkins(scale)) {
    const sk = wallSkinPlanLines(m, w.id);
    for (const [segs, weight] of [[sk.lines, SKIN_LINE_WEIGHT], [sk.coreLines, SKIN_CORE_LINE_WEIGHT]] as const) {
      if (segs.length === 0) continue;
      out.push(SOLID_DASH, `${(weight * MM2PT).toFixed(3)} w`);
      for (const [p, q] of segs) seg(p, q);
      out.push('S');
    }
  }

  // Thin symbology is always solid, whatever the wall's line type.
  out.push(SOLID_DASH, `${(WALL_SYMBOL_WEIGHT * MM2PT).toFixed(3)} w`);
  // One source for every emitter (openingPlanSymbol). Windows stroke before
  // doors, as they always have, so the content stream keeps its order.
  const symbols = openings.map((o) => ({ o, sym: openingPlanSymbol(m, o) }));
  const polyline = (pts: Vec2[]): void => {
    for (let i = 0; i + 1 < pts.length; i++) seg(pts[i], pts[i + 1]);
  };
  /** One run from end to end, so that the dashes run on over the short pieces of an arc. */
  const path = (pts: Vec2[]): void =>
    pts.forEach((p, i) => {
      const [x, y] = placeModelPointOnPaper(p, origin, scale, rect);
      out.push(`${f(x)} ${f(y)} ${i ? 'l' : 'm'}`);
    });
  let anyThin = false;
  for (const kind of ['window', 'door'] as const) {
    for (const { o, sym } of symbols) {
      if (!sym || o.kind !== kind) continue;
      for (const pl of sym.solid) polyline(pl);
      if (sym.solid.length) anyThin = true;
    }
  }
  if (anyThin) out.push('S');

  // Dashed quarter swing arcs and sectional panels, then reset the dash.
  let anySwing = false;
  out.push(`[${(2.2 * MM2PT).toFixed(2)} ${(1.4 * MM2PT).toFixed(2)}] 0 d`);
  for (const { sym } of symbols) {
    if (!sym) continue;
    for (const pl of sym.dashed) path(pl);
    if (sym.dashed.length) anySwing = true;
  }
  if (anySwing) out.push('S');
  out.push('[] 0 d');
};

/**
 * Stroke one free door or window (v118, svg.ts emitFreeOpeningPlan parity):
 * its jambs at the pen weight, its symbol thin, the swing dashed. Leaves the
 * stroke state solid.
 */
const strokeFreeOpeningPlan = (
  m: SceneModel,
  o: FreeOpening,
  a: ResolvedAppearance,
  origin: Vec2,
  scale: number,
  rect: PaperRect,
  out: string[],
): void => {
  if (a.hidden) return;
  const quad = openingQuad(m, o);
  const sym = openingPlanSymbol(m, o);
  if (!quad || !sym) return;
  const seg = (p: Vec2, q: Vec2): void => {
    const [x1, y1] = placeModelPointOnPaper(p, origin, scale, rect);
    const [x2, y2] = placeModelPointOnPaper(q, origin, scale, rect);
    out.push(`${f(x1)} ${f(y1)} m`, `${f(x2)} ${f(y2)} l`);
  };
  const polyline = (pts: Vec2[]): void => {
    for (let i = 0; i + 1 < pts.length; i++) seg(pts[i], pts[i + 1]);
  };
  const [r, g, bl] = hexToRgb(a.color);
  out.push(`${r.toFixed(3)} ${g.toFixed(3)} ${bl.toFixed(3)} RG`, SOLID_DASH, `${(a.weight * MM2PT).toFixed(3)} w`);
  seg(quad.jambs[0][0], quad.jambs[0][1]);
  seg(quad.jambs[1][0], quad.jambs[1][1]);
  out.push('S');
  if (sym.solid.length) {
    out.push(`${(WALL_SYMBOL_WEIGHT * MM2PT).toFixed(3)} w`);
    sym.solid.forEach(polyline);
    out.push('S');
  }
  if (sym.dashed.length) {
    out.push(`${(WALL_SYMBOL_WEIGHT * MM2PT).toFixed(3)} w`, `[${(2.2 * MM2PT).toFixed(2)} ${(1.4 * MM2PT).toFixed(2)}] 0 d`);
    // One run from end to end: the dashes run on over the short pieces of an arc.
    for (const pl of sym.dashed)
      pl.forEach((p, i) => {
        const [x, y] = placeModelPointOnPaper(p, origin, scale, rect);
        out.push(`${f(x)} ${f(y)} ${i ? 'l' : 'm'}`);
      });
    out.push('S', '[] 0 d');
  }
};

/**
 * Stroke one stair's plan symbol (svg.ts emitStairPlan parity): one stroke run
 * per symbol stroke at its pen colour, weight and line type, then the filled
 * arrow heads. Leaves the stroke state solid.
 */
const strokeStairPlan = (print: StairPrint, origin: Vec2, scale: number, rect: PaperRect, out: string[]): void => {
  for (const s of print.strokes) {
    const [r, g, bl] = hexToRgb(s.a.color);
    out.push(
      `${r.toFixed(3)} ${g.toFixed(3)} ${bl.toFixed(3)} RG`,
      `${(s.a.weight * MM2PT).toFixed(3)} w`,
      s.dashed ? pdfDashOps(s.a.lineType, scale) : SOLID_DASH,
    );
    for (const [p, q] of s.segments) {
      const [x1, y1] = placeModelPointOnPaper(p, origin, scale, rect);
      const [x2, y2] = placeModelPointOnPaper(q, origin, scale, rect);
      out.push(`${f(x1)} ${f(y1)} m ${f(x2)} ${f(y2)} l`);
    }
    out.push('S');
  }
  for (const fl of print.fills) {
    const [r, g, bl] = hexToRgb(fl.color);
    out.push(`${r.toFixed(3)} ${g.toFixed(3)} ${bl.toFixed(3)} rg`);
    fl.ring.forEach((p, i) => {
      const [x, y] = placeModelPointOnPaper(p, origin, scale, rect);
      out.push(`${f(x)} ${f(y)} ${i === 0 ? 'm' : 'l'}`);
    });
    out.push('h f');
  }
  out.push(SOLID_DASH);
};

/**
 * Draw one beam or column (svg.ts emitStructuralPlan parity): the filled rings
 * (even-odd, so a hollow section keeps its hole), the outline at its pen, then
 * a beam's dash-dot axis. Leaves the stroke state solid.
 */
const strokeStructuralPlan = (print: StructuralPrint, origin: Vec2, scale: number, rect: PaperRect, out: string[]): void => {
  const pathRings = (): void => {
    for (const ring of print.rings) {
      ring.forEach((p, i) => {
        const [x, y] = placeModelPointOnPaper(p, origin, scale, rect);
        out.push(`${f(x)} ${f(y)} ${i === 0 ? 'm' : 'l'}`);
      });
      out.push('h');
    }
  };
  if (print.fill) {
    const [r, g, bl] = hexToRgb(print.fill);
    out.push(`${r.toFixed(3)} ${g.toFixed(3)} ${bl.toFixed(3)} rg`);
    pathRings();
    out.push('f*');
  }
  const o = print.outline;
  const [r, g, bl] = hexToRgb(o.color);
  out.push(`${r.toFixed(3)} ${g.toFixed(3)} ${bl.toFixed(3)} RG`, `${(o.weight * MM2PT).toFixed(3)} w`, pdfDashOps(o.lineType, scale));
  const pathSegments = (segs: [Vec2, Vec2][]): void => {
    for (const [p, q] of segs) {
      const [x1, y1] = placeModelPointOnPaper(p, origin, scale, rect);
      const [x2, y2] = placeModelPointOnPaper(q, origin, scale, rect);
      out.push(`${f(x1)} ${f(y1)} m ${f(x2)} ${f(y2)} l`);
    }
  };
  if (print.cut) pathSegments(print.cut.outline);
  else pathRings();
  out.push('S');
  if (print.axis) {
    const a = print.axis.a;
    const [ar, ag, ab] = hexToRgb(a.color);
    out.push(
      `${ar.toFixed(3)} ${ag.toFixed(3)} ${ab.toFixed(3)} RG`,
      `${(a.weight * MM2PT).toFixed(3)} w`,
      pdfDashOps(a.lineType, scale),
    );
    pathSegments(print.cut?.axis ?? [print.axis.segment]);
    out.push(
      'S',
    );
  }
  out.push(SOLID_DASH);
};

const DEFAULT_POCHE: [number, number, number] = [0.667, 0.714, 0.769]; // #aab6c4
const GROUND_POCHE: [number, number, number] = [0.851, 0.812, 0.745]; // #d9cfbe
const CUT_LINE: [number, number, number] = [0.059, 0.09, 0.165]; // #0f172a
const BEYOND_LINE: [number, number, number] = [0.278, 0.333, 0.412]; // #475569 (edgeStyle COLORS.plain)

/** One (h, v) point → PDF points (no y-flip — PDF user space is already y-up). */
const pdfPt = (p: Vec2, origin: Vec2, scale: number, rect: PaperRect): [string, string] => {
  const [x, y] = placeModelPointOnPaper(p, origin, scale, rect);
  return [f(x), f(y)];
};

/**
 * Emit a section drawing (Sections stage 4) as PDF content-stream ops: cut
 * poché (material colour, even-odd holes fill) under heavy cut outlines,
 * ground poché under terrain profiles, thin HLR beyond linework, and dashed
 * storey datum lines — the same visual language as the live canvas
 * (SectionView2D.tsx) and the SVG emitter, at paper scale.
 */
const sectionDrawingOps = (
  content: SectionDrawingContent,
  scale: number,
  rect: PaperRect,
  out: string[],
  m?: SceneModel,
  annos?: AnnoPrintSet,
  /** The drawing point at the rect's corner; absent = the content's own corner. */
  origin: Vec2 = [content.bounds.hMin, content.bounds.vMin],
): void => {
  const pt = (p: Vec2) => pdfPt(p, origin, scale, rect);
  // A renovation override's line type (v86) as dash ops; solid when none.
  const dashOps = (lineTypeId?: Id): string => {
    const lt = lineTypeId && m ? m.lineTypes[lineTypeId] : undefined;
    return lt ? pdfDashOps(lt, scale) : SOLID_DASH;
  };
  const rgb = (hex: string, op: 'RG' | 'rg'): string => {
    const [r, g, b] = hexToRgb(hex);
    return `${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} ${op}`;
  };
  const pathRing = (points: Vec2[]): void => {
    points.forEach((p, i) => {
      const [x, y] = pt(p);
      out.push(`${x} ${y} ${i === 0 ? 'm' : 'l'}`);
    });
    out.push('h');
  };

  // The planning envelope (v93, svg.ts parity): breach tint first, under everything drawn.
  const envelope = content.envelope ? sectionEnvelopePrint(content.envelope, scale) : null;
  const ptStr: PdfPlace = (p) => pt(p).join(' ');
  // See-through glass (v128, svg.ts parity).
  const glass = content.glass && m ? glassPrint(m, content.glass, scale) : null;
  if (glass) printFillOps(glass, ptStr, out);
  if (envelope) printFillOps(envelope, ptStr, out);
  // Ground poché: close each terrain chain down to a baseline.
  for (const cut of content.cuts) {
    for (const ring of groundPocheRings(cut, content.groundBaseline)) {
      const [r, g, b] = cut.color ? hexToRgb(cut.color) : GROUND_POCHE;
      out.push(`${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg`);
      pathRing(ring);
      out.push('f*');
    }
  }
  // Cut poché fills (outer + holes, even-odd); a typed wall fills skin by skin (v96).
  const segs = (list: readonly [Vec2, Vec2][]): void => {
    for (const [a, b] of list) {
      const [x1, y1] = pt(a);
      const [x2, y2] = pt(b);
      out.push(`${x1} ${y1} m`, `${x2} ${y2} l`);
    }
    out.push('S');
  };
  for (const cut of content.cuts) {
    const paint = sectionCutPaint(cut, scale);
    for (const { region, color } of paint.fills) {
      const [r, g, b] = color ? hexToRgb(color) : DEFAULT_POCHE;
      out.push(`${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg`);
      pathRing(region.outer);
      for (const hole of region.holes) pathRing(hole);
      out.push('f*');
    }
    for (const h of paint.hatch) {
      out.push(rgb(h.color, 'RG'), SOLID_DASH, `${(HATCH_PRINT_WEIGHT * MM2PT).toFixed(3)} w`);
      segs(h.segments);
    }
    for (const [list, weight] of [[paint.lines, SKIN_LINE_WEIGHT], [paint.coreLines, SKIN_CORE_LINE_WEIGHT]] as const) {
      if (list.length === 0) continue;
      out.push(`${CUT_LINE[0]} ${CUT_LINE[1]} ${CUT_LINE[2]} RG`, SOLID_DASH, `${(weight * MM2PT).toFixed(3)} w`);
      segs(list);
    }
  }
  // Material hatches over the poché (G23), at the drawing scale (svg.ts parity).
  for (const h of sectionCutHatches(m, content.cuts, scale, content.groundBaseline)) {
    out.push(rgb(h.color, 'RG'), `${(SECTION_HATCH_WEIGHT * MM2PT).toFixed(3)} w`);
    for (const [a, b] of h.segments) {
      const [x1, y1] = pt(a);
      const [x2, y2] = pt(b);
      out.push(`${x1} ${y1} m ${x2} ${y2} l`);
    }
    out.push('S');
  }
  out.push(SOLID_DASH);
  if (glass) {
    printStrokeOps(glass, ptStr, out);
    out.push(SOLID_DASH);
  }
  if (m) printStrokeOps(sectionPlantPrint(m, content.plants, scale), ptStr, out);
  // Beyond linework (HLR-resolved, thin).
  if (content.beyond.length > 0) {
    out.push(`${BEYOND_LINE[0]} ${BEYOND_LINE[1]} ${BEYOND_LINE[2]} RG`, `${(0.18 * MM2PT).toFixed(3)} w`);
    for (const [a, b] of content.beyond) {
      const [x1, y1] = pt(a);
      const [x2, y2] = pt(b);
      out.push(`${x1} ${y1} m ${x2} ${y2} l S`);
    }
  }
  // Beyond lines under a renovation override (v86), in that look (svg.ts parity).
  for (const g of content.beyondStyled) {
    out.push(g.color ? rgb(g.color, 'RG') : `${BEYOND_LINE[0]} ${BEYOND_LINE[1]} ${BEYOND_LINE[2]} RG`, `${(0.18 * MM2PT).toFixed(3)} w`, dashOps(g.lineTypeId));
    for (const [a, b] of g.segments) {
      const [x1, y1] = pt(a);
      const [x2, y2] = pt(b);
      out.push(`${x1} ${y1} m ${x2} ${y2} l S`);
    }
    out.push(SOLID_DASH);
  }
  // Opening lines of the doors and windows beyond (v81): solid toward the viewer, dashed away (mirrors svg.ts).
  const ol = content.openingLines;
  if (ol.solid.length + ol.dashed.length > 0) {
    out.push(`${BEYOND_LINE[0]} ${BEYOND_LINE[1]} ${BEYOND_LINE[2]} RG`, `${(ELEVATION_OPENING_WEIGHT * MM2PT).toFixed(3)} w`);
    for (const [list, dashed] of [[ol.solid, false], [ol.dashed, true]] as const) {
      if (list.length === 0) continue;
      if (dashed) out.push(`[${ELEVATION_OPENING_DASH.map((d) => (d * MM2PT).toFixed(2)).join(' ')}] 0 d`);
      for (const [a, b] of list) {
        const [x1, y1] = pt(a);
        const [x2, y2] = pt(b);
        out.push(`${x1} ${y1} m ${x2} ${y2} l S`);
      }
      if (dashed) out.push('[] 0 d');
    }
  }
  // Heavy cut outlines over the lines beyond (svg.ts parity).
  out.push(`${CUT_LINE[0]} ${CUT_LINE[1]} ${CUT_LINE[2]} RG`, `${(cutLineWeight(scale) * MM2PT).toFixed(3)} w`);
  const pens = sectionCutPens(content.cuts, scale);
  for (const [at, cut] of content.cuts.entries()) {
    // A renovation override (v86) strokes in its own ink and line type.
    const own = !!(cut.ink || cut.lineTypeId);
    if (own) out.push(cut.ink ? rgb(cut.ink, 'RG') : `${CUT_LINE[0]} ${CUT_LINE[1]} ${CUT_LINE[2]} RG`, dashOps(cut.lineTypeId));
    const run = (points: readonly Vec2[], closed = false): void => {
      points.forEach((p, i) => {
        const [x, y] = pt(p);
        out.push(`${x} ${y} ${i === 0 ? 'm' : 'l'}`);
      });
      out.push(closed ? 'h S' : 'S');
    };
    for (const { points, closed } of pens[at].outer) run(points, closed);
    for (const chain of cut.chains) run(chain);
    // Where two cut bodies touch, the line they share is thin (cutPen.ts).
    if (pens[at].joints.length) {
      out.push(`${(CUT_JOINT_WEIGHT * MM2PT).toFixed(3)} w`);
      segs(pens[at].joints);
      out.push(`${(cutLineWeight(scale) * MM2PT).toFixed(3)} w`);
    }
    if (own) out.push(`${CUT_LINE[0]} ${CUT_LINE[1]} ${CUT_LINE[2]} RG`, SOLID_DASH);
  }
  // An elevation's ground line (v84), captioned when read from the terrain (mirrors svg.ts).
  if (content.ground) {
    const [r, g, b] = hexToRgb(ELEVATION_GROUND_INK);
    out.push(`${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} RG`, `${(ELEVATION_GROUND_WEIGHT * MM2PT).toFixed(3)} w`);
    for (const [a, c] of content.ground.segments) {
      const [x1, y1] = pt(a);
      const [x2, y2] = pt(c);
      out.push(`${x1} ${y1} m ${x2} ${y2} l S`);
    }
    const caption = content.ground.natural ? groundCaptionAt(content.ground.segments, scale, origin, rect, content.ground.keepClear) : null;
    if (caption) {
      const [gx, gy] = placeModelPointOnPaper(caption, origin, scale, rect);
      out.push(
        `BT ${tf(GROUND_CAPTION_TEXT)} ${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg`,
        `${f(gx - GROUND_CAPTION_WIDTH)} ${f(gy)} Td (${escapePdfText(NATURAL_GROUND_LABEL)}) Tj ET`,
      );
    }
  }
  // The envelope's lines and captions (svg.ts parity).
  if (envelope) {
    printStrokeOps(envelope, ptStr, out);
    printTextOps(envelope.texts, origin, scale, rect, out);
  }
  // Storey datums (dashed).
  const { hMin, hMax } = content.bounds;
  const pad = Math.max(500, (hMax - hMin) * 0.08);
  out.push('0.580 0.639 0.722 RG', `${(0.15 * MM2PT).toFixed(3)} w`, `[${(2.2 * MM2PT).toFixed(2)} ${(1.4 * MM2PT).toFixed(2)}] 0 d`);
  for (const lv of content.levels) {
    const [x1, y1] = pt([hMin - pad, lv.at]);
    const [x2, y2] = pt([hMax + pad, lv.at]);
    out.push(`${x1} ${y1} m ${x2} ${y2} l S`);
  }
  out.push('[] 0 d'); // reset to solid so the dash doesn't leak into later strokes
  for (const lv of content.levels) {
    const [, ly] = placeModelPointOnPaper([hMin - pad, lv.at], origin, scale, rect);
    // Frame-anchored + RL spelled out (visual finding V12).
    out.push(
      `BT ${tf(3.5)} 0.404 0.455 0.545 rg`,
      `${f(rect.x + 1)} ${f(ly + 0.8)} Td (${escapePdfText(datumLabel(m ?? {}, lv.name, lv.at))}) Tj ET`,
    );
  }
  // Annotations hosted on this view (v86): dimensions and notes in (h, v).
  if (annos) annoSetOps(annos, (p) => placeModelPointOnPaper(p, origin, scale, rect), out);
};

/** PDF ops for flattened annotations through a model-to-paper mapping (svg.ts emitAnnoSet parity). */
const annoSetOps = (annos: AnnoPrintSet, place: (p: Vec2) => [number, number], out: string[]): void => {
  out.push(SOLID_DASH);
  for (const fl of annos.fills) {
    const [r, g, bl] = hexToRgb(fl.color);
    out.push(`${r.toFixed(3)} ${g.toFixed(3)} ${bl.toFixed(3)} rg`);
    fl.ring.forEach((p, i) => {
      const [x, y] = place(p);
      out.push(`${f(x)} ${f(y)} ${i === 0 ? 'm' : 'l'}`);
    });
    out.push('h f');
  }
  for (const l of annos.lines) {
    const [r, g, bl] = hexToRgb(l.color);
    const [x1, y1] = place(l.a);
    const [x2, y2] = place(l.b);
    out.push(`${r.toFixed(3)} ${g.toFixed(3)} ${bl.toFixed(3)} RG`, `${(l.weight * MM2PT).toFixed(3)} w`, `${f(x1)} ${f(y1)} m ${f(x2)} ${f(y2)} l S`);
  }
  for (const t of annos.texts) {
    const [r, g, bl] = hexToRgb(t.color);
    const [x, y] = place(t.at);
    const w = textLineWidth(t.text, t.height, t.face);
    const back = t.anchor === 'middle' ? -w / 2 : t.anchor === 'end' ? -w : 0;
    const c = Math.cos(t.rotation ?? 0);
    const s = Math.sin(t.rotation ?? 0);
    out.push(
      'BT',
      `${tfFace(t.height, t.face)} ${r.toFixed(3)} ${g.toFixed(3)} ${bl.toFixed(3)} rg`,
      `${c.toFixed(4)} ${s.toFixed(4)} ${(-s).toFixed(4)} ${c.toFixed(4)} ${f(x + back * c)} ${f(y + back * s)} Tm`,
      `(${escapePdfText(t.text)}) Tj`,
      'ET',
    );
  }
};

/** A placed point as PDF "x y" (points, y-up). */
type PdfPlace = (p: Vec2) => string;

const rgbOps = (hex: string, op: 'RG' | 'rg'): string => {
  const [r, g, b] = hexToRgb(hex);
  return `${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} ${op}`;
};

/** Plan print fills (svg.ts emitPrintFills parity): one even-odd fill per area. */
const printFillOps = (layer: PlanPrintLayer, pt: PdfPlace, out: string[]): void => {
  for (const fl of layer.fills) {
    const rings = fl.rings.filter((r) => r.length >= 3);
    if (rings.length === 0) continue;
    out.push(rgbOps(fl.color, 'rg'));
    for (const ring of rings) {
      ring.forEach((p, i) => out.push(`${pt(p)} ${i === 0 ? 'm' : 'l'}`));
      out.push('h');
    }
    out.push('f*');
  }
};

/** Plan print strokes (svg.ts emitPrintStrokes parity): one stroke run per pen. Leaves the dash solid. */
const printStrokeOps = (layer: PlanPrintLayer, pt: PdfPlace, out: string[]): void => {
  let any = false;
  for (const s of layer.strokes) {
    if (s.segments.length === 0) continue;
    any = true;
    out.push(
      rgbOps(s.color, 'RG'),
      `${(s.weight * MM2PT).toFixed(3)} w`,
      s.dash ? `[${s.dash.map((n) => (n * MM2PT).toFixed(3)).join(' ')}] 0 d` : SOLID_DASH,
    );
    if (s.chains) for (const c of s.chains) out.push(`${pt(c.pts[0])} m ${c.pts.slice(1).map((q) => `${pt(q)} l`).join(' ')}${c.closed ? ' h' : ''}`);
    else for (const [a, b] of s.segments) out.push(`${pt(a)} m ${pt(b)} l`);
    out.push('S');
  }
  // A plan with nothing to add keeps its content stream byte for byte.
  if (any) out.push(SOLID_DASH);
};

/** Print texts (annotations, site levels): approximate anchoring, rotation through a Tm matrix (y-up). */
const printTextOps = (texts: AnnoPrintText[], origin: Vec2, scale: number, rect: PaperRect, out: string[]): void => {
  for (const t of texts) {
    const [r, g, bl] = hexToRgb(t.color);
    const [x, y] = placeModelPointOnPaper(t.at, origin, scale, rect);
    // A styled text is placed by its face's advance widths, the rest by the character estimate.
    const w = textLineWidth(t.text, t.height, t.face);
    const back = t.anchor === 'middle' ? -w / 2 : t.anchor === 'end' ? -w : 0;
    const c = Math.cos(t.rotation ?? 0);
    const s = Math.sin(t.rotation ?? 0);
    out.push(
      'BT',
      // Size in points, unit rotation matrix (the old form scaled the matrix
      // by mm-to-pt instead, which printed the same size by accident).
      `${tfFace(t.height, t.face)} ${r.toFixed(3)} ${g.toFixed(3)} ${bl.toFixed(3)} rg`,
      `${c.toFixed(4)} ${s.toFixed(4)} ${(-s).toFixed(4)} ${c.toFixed(4)} ${f(x + back * c)} ${f(y + back * s)} Tm`,
      `(${escapePdfText(t.text)}) Tj`,
      'ET',
    );
  }
};

/** PDF content-stream ops for one viewport (paper-mm in, points out).
 *  `sectionBeyond` (optional) is precomputed HLR beyond segments keyed by
 *  section view id (v86: each view under its own filter); computing HLR needs the render-layer engine, which
 *  this (core) module must not depend on, so the caller supplies it. */
const viewportOps = (
  m: SceneModel,
  view: View,
  rect: PaperRect,
  out: string[],
  clip?: { outer: Vec2[]; holes: Vec2[][] },
  sectionBeyond?: Record<Id, Float32Array>,
  originOverride?: Vec2,
  item?: { underlays: UnderlayPrint[]; images?: ImageUnderlayPrint[] },
  plan: PlanPrintOptions = {},
  res?: PdfResources,
): void => {
  const underlays = item?.underlays;
  const scale = viewScaleOf(view, m);
  const cropOrigin = originOverride ?? (view.kind === 'plan' ? planPlacementOrigin(m, view) : null);
  out.push('q');
  if (clip && clip.outer.length >= 3 && cropOrigin) {
    // The boundary IS the frame: clip by the crop polygon alone (it may reach
    // beyond the placed rect after an Add area, matching screen + SVG).
    for (const ring of [clip.outer, ...clip.holes]) {
      if (ring.length < 3) continue;
      ring.forEach((p, i) => {
        const [x, y] = placeModelPointOnPaper(p, cropOrigin, scale, rect);
        out.push(`${f(x)} ${f(y)} ${i === 0 ? 'm' : 'l'}`);
      });
      out.push('h');
    }
    out.push('W* n');
  } else {
    // Uncropped: clip to the viewport rectangle.
    out.push(`${f(rect.x)} ${f(rect.y)} ${f(rect.w)} ${f(rect.h)} re W n`);
  }
  // Image references (G30), under the linework (svg.ts parity): a 2D drawing's
  // own, and on a plan the model's (the plan canvas draws them). Then a 2D
  // drawing's vector underlays (DXF, vector PDF), under its own content: a PDF
  // fill may be opaque.
  const images = item ? (item.images ?? []) : view.kind === 'plan' ? planImagePrints(m) : [];
  if (res && cropOrigin) for (const img of images) imageOps(img, cropOrigin, scale, rect, res, out);
  if (originOverride && view.kind === 'plan')
    for (const u of underlays ?? []) underlayOps(u, originOverride, scale, rect, out, res);

  // A 3D view (G22): its visible edges from the saved camera, centred in the frame. Mirrors svg.ts.
  if (view.kind === '3d') {
    const d = view3dDrawing(m, view, rect, plan.view3d?.[view.id]);
    if (d && d.segments.length > 0) {
      const [r, g, bl] = hexToRgb(VIEW3D_LINE_COLOR);
      out.push(`${r.toFixed(3)} ${g.toFixed(3)} ${bl.toFixed(3)} RG`, `${(VIEW3D_LINE_WEIGHT * MM2PT).toFixed(3)} w`);
      for (const [a, b] of d.segments) {
        const [x1, y1] = placeModelPointOnPaper(a, d.origin, scale, rect);
        const [x2, y2] = placeModelPointOnPaper(b, d.origin, scale, rect);
        out.push(`${f(x1)} ${f(y1)} m ${f(x2)} ${f(y2)} l`);
      }
      out.push('S');
    }
    out.push('Q');
    return;
  }

  const line = view.sectionLineId ? m.sectionLines[view.sectionLineId] : undefined;
  if (line) {
    const settings = resolveViewSettings(view, m);
    const reno = renoContext(m, resolveViewSettings(view, m).renovationFilterId);
    const content = buildSectionDrawingContent(m, line, hiddenLayerMap(settings), sectionBeyond?.[view.id], settings.openingLines, reno, seeThroughInput(view.id, settings, sectionBeyond));
    if (content) {
      // Hosted annotations (v86) widen the drawing so they print inside the frame.
      const annos = sectionAnnotationPrintSet(m, view);
      sectionDrawingOps(withAnnotationBounds(content, annos, scale), scale, rect, out, m, annos, originOverride);
    }
    out.push('Q');
    return;
  }

  if (view.kind === 'elevation' || view.kind === 'section') {
    const axis = view.elevationAxis ?? 'x';
    const segs = projectModelElevation(m, axis);
    // Natural ground line + storey RL datums — the graphic a height limit is
    // read against (v69, visual finding V11); mirrors svg.ts.
    const ground = elevationGroundLine(m, axis, view.groundAt);
    // Shared with sheet authors (elevationDrawingExtent) — mirrors svg.ts.
    const ext = elevationSegmentsExtent([...segs, ...ground]);
    if (ext) {
      const { minH, maxH, minV } = ext;
      const origin: Vec2 = originOverride ?? [minH, minV];
      const seg = (a: Vec2, b: Vec2): void => {
        const [x1, y1] = placeModelPointOnPaper(a, origin, scale, rect);
        const [x2, y2] = placeModelPointOnPaper(b, origin, scale, rect);
        out.push(`${f(x1)} ${f(y1)} m ${f(x2)} ${f(y2)} l`);
      };
      const levels = sectionDatumLevels(m);
      if (levels.length > 0 && maxH > minH) {
        const pad = Math.max(500, (maxH - minH) * 0.05);
        out.push(
          '0.580 0.639 0.722 RG',
          `${(0.15 * MM2PT).toFixed(3)} w`,
          `[${(2.2 * MM2PT).toFixed(2)} ${(1.4 * MM2PT).toFixed(2)}] 0 d`,
        );
        for (const lv of levels) seg([minH - pad, lv.elevation], [maxH + pad, lv.elevation]);
        out.push('S', '[] 0 d');
        for (const lv of levels) {
          // Anchored to the FRAME edge, not the model extent (visual finding
          // V12): model-anchored labels fall outside the viewport clip.
          const [, ly] = placeModelPointOnPaper([minH, lv.elevation], origin, scale, rect);
          out.push(
            `BT ${tf(3.5)} 0.404 0.455 0.545 rg`,
            `${f(rect.x + 1)} ${f(ly + 0.8)} Td (${escapePdfText(datumLabel(m, lv.name, lv.elevation))}) Tj ET`,
          );
        }
      }
      if (segs.length > 0) {
        out.push('0.12 0.16 0.23 RG', `${(0.25 * MM2PT).toFixed(3)} w`);
        for (const [a, b] of segs) seg(a, b);
        out.push('S');
      }
      // Opening lines (v81): thin, solid toward the viewer, dashed away (mirrors svg.ts).
      const ol = projectOpeningLinesElevation(m, axis, resolveViewSettings(view, m).openingLines);
      if (ol.solid.length + ol.dashed.length > 0) {
        out.push('0.12 0.16 0.23 RG', `${(ELEVATION_OPENING_WEIGHT * MM2PT).toFixed(3)} w`);
        if (ol.solid.length > 0) {
          for (const [a, b] of ol.solid) seg(a, b);
          out.push('S');
        }
        if (ol.dashed.length > 0) {
          out.push(`[${ELEVATION_OPENING_DASH.map((d) => (d * MM2PT).toFixed(2)).join(' ')}] 0 d`);
          for (const [a, b] of ol.dashed) seg(a, b);
          out.push('S', '[] 0 d');
        }
      }
      if (ground.length > 0) {
        out.push('0.486 0.361 0.180 RG', `${(0.5 * MM2PT).toFixed(3)} w`);
        for (const [a, b] of ground) seg(a, b);
        out.push('S');
        // Caption at the ground line's right end, lifted above it (V14; SVG parity).
        const caption = groundCaptionAt(ground, scale, origin, rect);
        if (caption) {
          const [gx, gy] = placeModelPointOnPaper(caption, origin, scale, rect);
          out.push(
            `BT ${tf(GROUND_CAPTION_TEXT)} 0.486 0.361 0.180 rg`,
            `${f(gx - GROUND_CAPTION_WIDTH)} ${f(gy)} Td (${escapePdfText(NATURAL_GROUND_LABEL)}) Tj ET`,
          );
        }
      }
    }
    out.push('Q');
    return;
  }

  // Plan: bucket edges by resolved pen; one stroke op per bucket.
  const levelId = view.levelId ?? LEVEL_0;
  const planOrigin = cropOrigin ?? planPlacementOrigin(m, view);
  if (planOrigin) {
    const origin: [number, number] = [planOrigin[0], planOrigin[1]];
    // The view's renovation filter folds in (hide + override), matching the SVG
    // emitter and the screen.
    const reno = renoContext(m, resolveViewSettings(view, m).renovationFilterId);
    const ptOf: PdfPlace = (p) => {
      const [x, y] = placeModelPointOnPaper(p, origin, scale, rect);
      return `${f(x)} ${f(y)}`;
    };
    // A roof plan (v87): no plan cut, walls dashed from the roof resolver (svg.ts parity).
    const roofPlan = isRoofPlanView(view);
    if (roofPlan) plan = { ...plan, planCut: false, roofPlan: true };
    // Under the linework (planPrint.ts, svg.ts parity): fills, hatches,
    // hidden-line projections and the plan cut poché.
    const under = planUnderlayPrint(m, view, levelId, reno, scale, plan);
    // A display order (v106, svg.ts parity): stacked elements print as units,
    // behind the model after the fills, in front of it after the annotations.
    const stack = annoStackPrint(m, view, levelId, reno, scale);
    const unitOps = (u: PlanPrintLayer): void => {
      printFillOps(u, ptOf, out);
      printStrokeOps(u, ptOf, out);
      printTextOps(u.texts, origin, scale, rect, out);
    };
    if (stack.below.length) {
      printFillOps({ ...under, fills: under.fills.slice(0, under.belowAt) }, ptOf, out);
      stack.below.forEach(unitOps);
      printFillOps({ ...under, fills: under.fills.slice(under.belowAt) }, ptOf, out);
    } else printFillOps(under, ptOf, out);
    printStrokeOps(under, ptOf, out);
    // Edges with group instances placed; the view's captured layer visibility
    // prints as it displays (SVG parity).
    const buckets = new Map<string, { color: string; weight: number; dash: string; ops: string[] }>();
    for (const { edge: e, a } of planPrintEdges(m, view, levelId, reno, { planCut: plan.planCut })) {
      // Keyed by line type too (svg.ts parity): a dashed edge never shares a
      // stroke run with a solid edge of the same pen.
      const key = `${a.color}|${a.weight}|${a.lineType.id}`;
      let b = buckets.get(key);
      if (!b) {
        b = { color: a.color, weight: a.weight, dash: pdfDashOps(a.lineType, scale), ops: [] };
        buckets.set(key, b);
      }
      // Arc edges emit their tessellated chain as one polyline op run (native
      // PDF arc ops are a later polish — the output is already curve-accurate
      // to the shared tessellation tolerance).
      const chain = tessellateEdgePoints(e, printArcTolerance(scale));
      const [x1, y1] = placeModelPointOnPaper(chain[0], origin, scale, rect);
      let op = `${f(x1)} ${f(y1)} m`;
      for (let i = 1; i < chain.length; i++) {
        const [x, y] = placeModelPointOnPaper(chain[i], origin, scale, rect);
        op += ` ${f(x)} ${f(y)} l`;
      }
      b.ops.push(op);
    }
    for (const b of buckets.values()) {
      const [r, g, bl] = hexToRgb(b.color);
      out.push(`${r.toFixed(3)} ${g.toFixed(3)} ${bl.toFixed(3)} RG`, `${(b.weight * MM2PT).toFixed(3)} w`, b.dash);
      out.push(...b.ops, 'S');
    }
    out.push(SOLID_DASH);
    // Walls: junction-resolved band strokes with opening gaps + symbology —
    // the screen's exact linework (Walls2D), at the resolved pen (L10 fix).
    if (!roofPlan) {
      for (const w of wallsOnLevel(m, levelId, hiddenLayerMap(resolveViewSettings(view, m))))
        strokeWallPlan(m, w, resolveWallAppearance(m, w, reno), origin, scale, rect, out, !!plan.planCut);
      // Free doors and windows (v118): their own storey, layer and status (svg.ts parity).
      for (const o of freeOpeningsOnPlan(m, view, levelId, reno))
        strokeFreeOpeningPlan(m, o, freeOpeningAppearance(m, o, reno), origin, scale, rect, out);
      // Stairs: each stair's plan symbol from its style (svg.ts parity).
      for (const { stair, role } of stairsOnPlan(m, view, levelId, reno))
        strokeStairPlan(stairPrint(m, stair, role, view, levelId, scale, reno), origin, scale, rect, out);
      // Beams and columns (svg.ts parity).
      const covers = printStairCovers(m, view, levelId, reno);
      for (const x of structuralOnPlan(m, view, levelId, reno, !!plan.planCut)) {
        const print = structuralPrint(m, x, reno, covers, scale);
        if (print) strokeStructuralPlan(print, origin, scale, rect, out);
      }
    }
    // Roofs (v87): the overhead outline or the roof plan symbology (svg.ts parity, roofPlan2d.ts).
    const roofs = roofPlanPrint(m, view, levelId, scale, reno);
    printStrokeOps(roofs, ptOf, out);
    printFillOps(roofs, ptOf, out);
    printTextOps(roofs.texts, origin, scale, rect, out);
    // Building parts (v99): ramps, ceilings or footings (svg.ts parity, parts/plan2d.ts).
    const parts = partsPlanPrint(m, view, levelId, scale, reno);
    printStrokeOps(parts, ptOf, out);
    printFillOps(parts, ptOf, out);
    printTextOps(parts.texts, origin, scale, rect, out);
    // Railings (v95, svg.ts parity).
    printStrokeOps(railingsPrint(m, view, levelId, reno), ptOf, out);
    for (const t of terrainsOnLevel(m, levelId, hiddenLayerMap(resolveViewSettings(view, m)))) {
      const a = resolveTerrainAppearance(m, t, reno);
      strokeClosedLoop(t.boundary.map((p) => [p[0], p[1]] as Vec2), a, origin, scale, rect, out);
      for (const h of t.holes ?? [])
        strokeClosedLoop(h.map((p) => [p[0], p[1]] as Vec2), a, origin, scale, rect, out);
    }
    // Site setback lines (v93, svg.ts parity).
    const setbacks = siteSetbackPrint(m, view, levelId, reno);
    printStrokeOps(setbacks, ptOf, out);
    printTextOps(setbacks.texts, origin, scale, rect, out);
    // Annotations (V16): the same core annoPrint primitives svg.ts draws —
    // crops clip them like linework. Text anchoring backsets by the house
    // approximate glyph width; rotation goes through a Tm matrix (y-up, so a
    // model CCW angle is used directly).
    const annos = annotationPrintSet(m, view, levelId, { issueBySheet: plan.issueBySheet });
    // Annotation lines carry no line type (annoPrint): they print solid.
    out.push(SOLID_DASH);
    // Filled marks (v84: elevation marker pointers), svg.ts parity.
    for (const fl of annos.fills) {
      const [r, g, bl] = hexToRgb(fl.color);
      out.push(`${r.toFixed(3)} ${g.toFixed(3)} ${bl.toFixed(3)} rg`);
      fl.ring.forEach((p, i) => {
        const [x, y] = placeModelPointOnPaper(p, origin, scale, rect);
        out.push(`${f(x)} ${f(y)} ${i === 0 ? 'm' : 'l'}`);
      });
      out.push('h f');
    }
    // Framed text box outlines (v112), with their notes: over the backgrounds,
    // under the leaders (printStrokeOps leaves the dash solid again).
    printStrokeOps(textBoxFramePrint(m, view, levelId, reno, scale), ptOf, out);
    for (const l of annos.lines) {
      const [r, g, bl] = hexToRgb(l.color);
      const [x1, y1] = placeModelPointOnPaper(l.a, origin, scale, rect);
      const [x2, y2] = placeModelPointOnPaper(l.b, origin, scale, rect);
      out.push(`${r.toFixed(3)} ${g.toFixed(3)} ${bl.toFixed(3)} RG`, `${(l.weight * MM2PT).toFixed(3)} w`, `${f(x1)} ${f(y1)} m ${f(x2)} ${f(y2)} l S`);
    }
    printTextOps(annos.texts, origin, scale, rect, out);
    stack.above.forEach(unitOps);
  }
  out.push('Q');
};

/** A page's image XObjects and opacity states, named as the content stream uses them. */
export interface PdfResources {
  images: { name: string; key: string; data: PdfImageData }[];
  opacities: { name: string; alpha: number }[];
}

const newResources = (): PdfResources => ({ images: [], opacities: [] });

/**
 * An image reference as PDF ops (G30): clip to the visible region (crop and
 * holes, even-odd), the reference's opacity, then the image XObject mapped
 * onto the placed picture (unit square to its paper parallelogram). A PNG
 * with alpha prints when the export prepared it (`u.pdf`); unprepared, it is
 * left out.
 */
const imageOps = (u: ImageUnderlayPrint, origin: Vec2, scale: number, rect: PaperRect, res: PdfResources, out: string[]): void => {
  const data = u.pdf ?? pdfImageDataSync(u.image);
  if (!data) return;
  const key = `${u.id}|${u.image.data.length}|${u.image.data.slice(0, 64)}`;
  let img = res.images.find((i) => i.key === key);
  if (!img) {
    img = { name: `Im${res.images.length}`, key, data };
    res.images.push(img);
  }
  out.push('q');
  for (const ring of imageVisibleRings(u)) {
    ring.forEach((p, i) => {
      const [x, y] = placeModelPointOnPaper(p, origin, scale, rect);
      out.push(`${f(x)} ${f(y)} ${i === 0 ? 'm' : 'l'}`);
    });
    out.push('h');
  }
  out.push('W* n');
  if (u.opacity < 1) out.push(`/${opacityState(res, u.opacity)} gs`);
  const { o, ex, ey } = imagePaperFrame(u, origin, scale, rect);
  out.push(`${f(ex[0])} ${f(ex[1])} ${f(ey[0])} ${f(ey[1])} ${f(o[0])} ${f(o[1])} cm`, `/${img.name} Do`, 'Q');
};

/** A 3D view's picture as PDF ops (v129): clipped to its frame, its JPEG bytes as stored. */
const pictureOps = (m: SceneModel, vp: Viewport, res: PdfResources, out: string[]): void => {
  const p = picturePdf(m, vp);
  if (!p) return;
  let img = res.images.find((i) => i.key === p.key);
  if (!img) {
    img = { name: `Im${res.images.length}`, key: p.key, data: p.data };
    res.images.push(img);
  }
  const r = vp.sheetRect;
  out.push('q', `${f(r.x)} ${f(r.y)} ${f(r.w)} ${f(r.h)} re W n`, `${f(p.at.w)} 0 0 ${f(p.at.h)} ${f(p.at.x)} ${f(p.at.y)} cm`, `/${img.name} Do`, 'Q');
};

/** Print colour for DXF linework on white paper: near-white pens (DXF colour 7) print dark. */
const paperInkRgb =(hex: string): [number, number, number] => {
  const [r, g, b] = hexToRgb(hex);
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.85 ? [0.118, 0.161, 0.231] : [r, g, b];
};

/** The DXF cap-height-to-em ratio (svg.ts parity); line pens come from svg.ts underlayPaperPen. */
const DXF_CAP_RATIO = 0.71;

/** An opacity state's name on the page, added to the page resources on first use. */
const opacityState = (res: PdfResources, opacity: number): string => {
  const alpha = Math.max(0, Math.round(opacity * 1000) / 1000);
  let gs = res.opacities.find((g) => g.alpha === alpha);
  if (!gs) {
    gs = { name: `GS${res.opacities.length}`, alpha };
    res.opacities.push(gs);
  }
  return gs.name;
};

/**
 * A 2D drawing's vector underlay (DXF, vector PDF) as PDF ops: its fills in
 * paint order (even-odd, each its own colour, a translucent one through an
 * opacity state), its linework by colour and paper pen, then its labels
 * (approximate anchoring). Wrapped in q/Q so the drawing's own content after
 * it starts from a clean state. `scale` is the drawing's scale denominator.
 * Without `res` a translucent fill prints opaque.
 */
const underlayOps = (u: UnderlayPrint, origin: Vec2, scale: number, rect: PaperRect, out: string[], res?: PdfResources): void => {
  if (!u.fills?.length && !u.lines.length && !u.texts.length) return;
  out.push('q');
  const pt = (p: Vec2): string => {
    const [x, y] = placeModelPointOnPaper(p, origin, scale, rect);
    return `${f(x)} ${f(y)}`;
  };
  for (const fl of u.fills ?? []) {
    const rings = fl.rings.filter((r) => r.length >= 3);
    if (!rings.length) continue;
    const gs = res && fl.opacity != null && fl.opacity < 1 ? opacityState(res, fl.opacity) : null;
    if (gs) out.push('q', `/${gs} gs`);
    // A fill keeps its own colour (no paper ink mapping): a white mask prints white.
    out.push(rgbOps(fl.color, 'rg'));
    for (const ring of rings) {
      ring.forEach((p, i) => out.push(`${pt(p)} ${i === 0 ? 'm' : 'l'}`));
      out.push('h');
    }
    out.push('f*');
    if (gs) out.push('Q');
  }
  const byPen = new Map<string, string[]>();
  for (const l of u.lines) {
    if (l.points.length < 2) continue;
    const rgb = paperInkRgb(l.color).map((c) => c.toFixed(3)).join(' ');
    const key = `${rgb} RG|${(underlayPaperPen(l.weight, scale) * MM2PT).toFixed(3)} w`;
    let op = '';
    l.points.forEach((p, i) => {
      op += `${i === 0 ? '' : ' '}${pt(p)} ${i === 0 ? 'm' : 'l'}`;
    });
    const list = byPen.get(key) ?? [];
    list.push(op);
    byPen.set(key, list);
  }
  for (const [key, ops] of byPen) out.push(...key.split('|'), ...ops, 'S');
  for (const t of u.texts) {
    const size = t.height / scale / DXF_CAP_RATIO;
    const text = pdfWinAnsi(t.text);
    if (!(size > 0.2) || !text) continue;
    const [x, y] = placeModelPointOnPaper(t.at, origin, scale, rect);
    const w = text.length * size * 0.5;
    const back = t.anchorX === 'center' ? -w / 2 : t.anchorX === 'right' ? -w : 0;
    const up = t.anchorY === 'top' ? -size * 0.71 : t.anchorY === 'middle' ? -size * 0.35 : 0;
    const c = Math.cos(t.rotation);
    const s = Math.sin(t.rotation);
    const [r, g, b] = paperInkRgb(t.color);
    out.push(
      'BT',
      `/F1 ${(size * MM2PT).toFixed(2)} Tf ${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg`,
      `${c.toFixed(4)} ${s.toFixed(4)} ${(-s).toFixed(4)} ${c.toFixed(4)} ${f(x + back * c - up * s)} ${f(y + back * s + up * c)} Tm`,
      `(${escapePdfLiteral(text)}) Tj`,
      'ET',
    );
  }
  out.push('Q');
};

/**
 * Paper-mm marks (scale bar, north point; G20) as PDF ops: fills, then
 * strokes, then texts (approximate anchoring, as every PDF text here).
 * Mirrors svg.ts paperMarksSvg. Leaves the stroke state solid.
 */
export const paperMarksPdf = (marks: PaperMarks, out: string[]): void => {
  if (!marks.fills.length && !marks.lines.length && !marks.texts.length) return;
  out.push(SOLID_DASH);
  for (const fl of marks.fills) {
    out.push(rgbOps(fl.color, 'rg'));
    fl.ring.forEach((p, i) => out.push(`${f(p[0])} ${f(p[1])} ${i === 0 ? 'm' : 'l'}`));
    out.push('h f');
  }
  for (const l of marks.lines)
    out.push(rgbOps(l.color, 'RG'), `${(l.weight * MM2PT).toFixed(3)} w`, `${f(l.a[0])} ${f(l.a[1])} m ${f(l.b[0])} ${f(l.b[1])} l S`);
  for (const t of marks.texts) {
    const text = pdfWinAnsi(t.text);
    const w = text.length * t.height * 0.55;
    const back = t.anchor === 'middle' ? -w / 2 : t.anchor === 'end' ? -w : 0;
    out.push(`BT ${tf(t.height)} ${rgbOps(t.color, 'rg')}`, `${f(t.at[0] + back)} ${f(t.at[1])} Td (${escapePdfText(t.text)}) Tj ET`);
  }
};

/** A schedule drawing (v111): its table, paper mm in, points out. */
const scheduleOps = (m: SceneModel, vp: Viewport, sheet: Sheet, opts: SheetRenderOptions, out: string[]): void => {
  const set = scheduleDrawingPrintSet(m, vp, opts.issueBySheet, sheet, ' - ');
  if (!set) return;
  // No frame: PDF strokes none around any drawing.
  out.push(SOLID_DASH);
  for (const l of set.lines) {
    const [cr, cg, cb] = hexToRgb(l.color);
    out.push(`${cr.toFixed(3)} ${cg.toFixed(3)} ${cb.toFixed(3)} RG`, `${(l.weight * MM2PT).toFixed(3)} w`, `${f(l.a[0])} ${f(l.a[1])} m ${f(l.b[0])} ${f(l.b[1])} l S`);
  }
  printTextOps(set.texts, [0, 0], 1, { x: 0, y: 0, w: 0, h: 0 }, out);
};

/** The content stream (points) for one sheet. */
const sheetContent = (
  m: SceneModel,
  sheet: Sheet,
  masters?: Record<string, MasterRef>,
  sectionBeyond?: Record<Id, Float32Array>,
  opts: SheetRenderOptions = {},
  res: PdfResources = newResources(),
): string => {
  const out: string[] = [];
  const master = sheetMaster(sheet, masters);
  const size = effectiveSheetSize(sheet, masters);
  // Page border, unless the sheet turns it off (v110).
  const page = PAPER_SIZES_MM[size];
  if (sheet.pageBorder !== false) out.push('0.12 0.16 0.23 RG', '0.4 w', `0 0 ${f(page.width)} ${f(page.height)} re S`);
  // Master content (titleblock linework/fills/autotext) draws under the viewports.
  if (master) {
    const layoutNumber = sheetNumberOf(m, sheet);
    const issue = opts.issueBySheet?.[sheet.id] ?? opts.issue;
    emitMasterPdf(master.model, layoutResolver(m, sheet, layoutNumber, size, issue, master.model), out, (face) => `/${pdfFontResource(face)}`);
  }
  for (const vp of Object.values(sheet.viewports)) {
    if (vp.scheduleId) {
      scheduleOps(m, vp, sheet, opts, out);
      continue;
    }
    const d = resolveDrawing(m, sheet, vp, opts.items);
    if (!d) continue;
    const { view, origin, into } = d;
    if (pictureViewOf(m, vp)) pictureOps(m, vp, res, out);
    else viewportOps(d.model, view, into.rect, out, vp.clip, sectionBeyond, into.origin ?? undefined, d.item, opts, res);
    // Scale bar and north point (G20), over the frame (svg.ts parity).
    paperMarksPdf(drawingMarks(m, sheet, vp, opts.items), out);
    // Drawing title: number - title - scale at the boundary's bottom-left (SVG /
    // screen parity; ASCII separator keeps the byte-offset xref assumption safe).
    const title = drawingTitleLine(m, sheet, vp, opts.items, ' - ', size);
    if (!title) continue;
    const rings = origin ? viewportBoundaryPaperRings(d.model, view, vp, origin) : null;
    const anchor = rings ? ringsPaperBounds(rings).min : [vp.sheetRect.x, vp.sheetRect.y];
    const dy = TITLE_LINE_STEP * titleLineIndex(m, sheet, vp);
    // Title BELOW the drawing (drafting convention; mirrors svg.ts — an
    // inside label collides with frame-anchored RL datum text, V15).
    // Same baseline and size as svg.ts and the screen (paper-mm, y-up here).
    out.push(
      `BT ${tf(DRAWING_TITLE_SIZE)} 0.39 0.455 0.545 rg`,
      `${f(anchor[0] + 1)} ${f(anchor[1] - TITLE_LINE_OFFSET - dy)} Td (${escapePdfText(title)}) Tj ET`,
    );
  }
  // Plain title strip, only for sheets without a template (the template IS the
  // title block). Same lines as svg.ts and the screen (plainTitleStripLines).
  if (!master) {
    const strip = titleStripRect(page, sheet);
    out.push('0.12 0.16 0.23 RG', sheet.titleStrip === 'margin' ? `${(0.4 * MM2PT).toFixed(3)} w` : '0.4 w', `${f(strip.x)} ${f(strip.y)} ${f(strip.w)} ${f(strip.h)} re S`);
    for (const l of plainTitleStripLines(m, sheet, opts.issueBySheet?.[sheet.id] ?? opts.issue)) {
      const ink = l.heading ? '0.118 0.161 0.231' : '0.392 0.455 0.545';
      out.push(`BT ${tf(l.size)} ${ink} rg`, `${f(strip.x + 4)} ${f(strip.y + strip.h - l.y)} Td (${escapePdfText(l.text)}) Tj ET`);
    }
  }
  return out.join('\n');
};

/**
 * One sheet as a PDF page: its size in points, its label (the sheet number,
 * shown as the page label in a PDF viewer) and its content stream. The issue
 * publisher renders sheet by sheet with this (yielding between sheets, UI-88)
 * and assembles the file once (`assemblePdf`).
 */
export interface PdfPage {
  width: number;
  height: number;
  label: string;
  /** The page's bookmark, "DA-020 Site plan" (OUT-37); none when absent. */
  bookmark?: string;
  /** Bookmarks nested under the page's (G31): one per drawing, "1 Ground floor plan", zooming to its frame (points, y-up). */
  drawings?: { title: string; rect: { x: number; y: number; w: number; h: number } }[];
  content: string;
  /** Image XObjects and opacity states the content uses (G30); absent = text and vectors only. */
  resources?: PdfResources;
}

/** The drawing bookmarks of one sheet: number and title, and the frame each zooms to (points). */
const drawingBookmarks = (m: SceneModel, sheet: Sheet, opts: SheetRenderOptions): NonNullable<PdfPage['drawings']> => {
  const out: NonNullable<PdfPage['drawings']> = [];
  // In drawing-number order (2 before 10), as every other drawing list reads.
  const byNumber = Object.values(sheet.viewports).sort((a, b) =>
    drawingNumber(sheet.viewports, a.id).localeCompare(drawingNumber(sheet.viewports, b.id), undefined, { numeric: true }),
  );
  for (const vp of byNumber) {
    if (vp.scheduleId) {
      if (!m.schedules?.[vp.scheduleId]) continue;
      const r = scheduleDrawingRect(m, vp);
      out.push({
        title: `${drawingNumber(sheet.viewports, vp.id)} ${drawingTitle(m, vp, opts.items)}`.trim(),
        rect: { x: r.x * MM2PT, y: r.y * MM2PT, w: r.w * MM2PT, h: r.h * MM2PT },
      });
      continue;
    }
    const d = resolveDrawing(m, sheet, vp, opts.items);
    if (!d) continue;
    const rings = d.origin ? viewportBoundaryPaperRings(d.model, d.view, vp, d.origin) : null;
    const bb = rings ? ringsPaperBounds(rings) : { min: [vp.sheetRect.x, vp.sheetRect.y], max: [vp.sheetRect.x + vp.sheetRect.w, vp.sheetRect.y + vp.sheetRect.h] };
    out.push({
      title: `${drawingNumber(sheet.viewports, vp.id)} ${drawingTitle(m, vp, opts.items)}`.trim(),
      rect: { x: bb.min[0] * MM2PT, y: bb.min[1] * MM2PT, w: (bb.max[0] - bb.min[0]) * MM2PT, h: (bb.max[1] - bb.min[1]) * MM2PT },
    });
  }
  return out;
};

export const pdfPageOf = (
  m: SceneModel,
  sheet: Sheet,
  masters?: Record<Id, MasterRef>,
  sectionBeyond?: Record<Id, Float32Array>,
  opts: SheetRenderOptions = {},
): PdfPage => {
  const page = PAPER_SIZES_MM[effectiveSheetSize(sheet, masters)];
  const label = sheetNumberOf(m, sheet);
  const res = newResources();
  const content = sheetContent(m, sheet, masters, sectionBeyond, opts, res);
  return {
    width: page.width * MM2PT,
    height: page.height * MM2PT,
    label,
    bookmark: `${label} ${sheet.name}`.trim(),
    drawings: drawingBookmarks(m, sheet, opts),
    content,
    ...(res.images.length || res.opacities.length ? { resources: res } : {}),
  };
};

/** The document information a PDF carries (never printed on a page). */
export interface PdfInfo {
  title?: string;
  /** e.g. 'Ownplan 1a2b3c4' (the app build). */
  producer?: string;
  /** ISO timestamp. */
  createdAt?: string;
}

/** `D:YYYYMMDDHHmmSSZ` from an ISO timestamp (UTC), or null. */
const pdfDate = (iso: string): string | null => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const p = (n: number) => String(n).padStart(2, '0');
  return `D:${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
};

/**
 * Write pages into one PDF (bytes): page labels are the sheet numbers, one
 * bookmark per page names its sheet, and an Info dictionary carries the
 * title, producer and creation date when given.
 */
export const assemblePdf = (pages: PdfPage[], info: PdfInfo = {}): Uint8Array => {
  // Object numbering: 1 Catalog, 2 Pages, 3 Font, then (page, content) pairs, then Info.
  const N = pages.length;
  const pageObjNum = (i: number) => 4 + i * 2;
  const contentObjNum = (i: number) => 5 + i * 2;
  const infoObjNum = 4 + N * 2;

  const objects: string[] = [];
  const labels = pages.map((p, i) => `${i} << /P ${pdfTextString(p.label)} >>`).join(' ');
  objects[1] = `<< /Type /Catalog /Pages 2 0 R${N ? ` /PageLabels << /Nums [${labels}] >>` : ''} >>`;
  objects[2] = `<< /Type /Pages /Kids [${pages.map((_, i) => `${pageObjNum(i)} 0 R`).join(' ')}] /Count ${N} >>`;
  // WinAnsiEncoding (G31): page text is written as WinAnsi bytes (pdfWinAnsi).
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  pages.forEach((page, i) => {
    objects[pageObjNum(i)] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.width.toFixed(2)} ${page.height.toFixed(2)}] ` +
      `/Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObjNum(i)} 0 R >>`;
    objects[contentObjNum(i)] = `<< /Length ${page.content.length} >>\nstream\n${page.content}\nendstream`;
  });
  const infoParts: string[] = [];
  if (info.title) infoParts.push(`/Title ${pdfTextString(info.title)}`);
  if (info.producer) infoParts.push(`/Producer ${pdfTextString(info.producer)}`);
  const created = info.createdAt ? pdfDate(info.createdAt) : null;
  if (created) infoParts.push(`/CreationDate (${created})`);
  const hasInfo = infoParts.length > 0;
  if (hasInfo) objects[infoObjNum] = `<< ${infoParts.join(' ')} >>`;

  // Bookmarks (OUT-37, G31): one outline entry per page that names one, with
  // its drawings nested under it; a drawing's entry zooms to its frame.
  const marked = pages.map((p, i) => ({ title: p.bookmark, i })).filter((b): b is { title: string; i: number } => !!b.title);
  const outlinesObjNum = infoObjNum + 1;
  if (marked.length) {
    let next = outlinesObjNum + 1;
    const sheetNums = marked.map(() => next++);
    const childNums = marked.map((b) => (pages[b.i].drawings ?? []).map(() => next++));
    const siblings = (nums: number[], k: number): string =>
      [k > 0 ? `/Prev ${nums[k - 1]} 0 R` : '', k < nums.length - 1 ? `/Next ${nums[k + 1]} 0 R` : ''].filter(Boolean).map((s) => ` ${s}`).join('');
    const totalOpen = marked.length + childNums.reduce((n, c) => n + c.length, 0);
    objects[outlinesObjNum] =
      `<< /Type /Outlines /First ${sheetNums[0]} 0 R /Last ${sheetNums[sheetNums.length - 1]} 0 R /Count ${totalOpen} >>`;
    marked.forEach((b, k) => {
      const kids = childNums[k];
      const nest = kids.length ? ` /First ${kids[0]} 0 R /Last ${kids[kids.length - 1]} 0 R /Count ${kids.length}` : '';
      objects[sheetNums[k]] =
        `<< /Title ${pdfTextString(b.title)} /Parent ${outlinesObjNum} 0 R${siblings(sheetNums, k)}${nest} ` +
        `/Dest [${pageObjNum(b.i)} 0 R /Fit] >>`;
      (pages[b.i].drawings ?? []).forEach((d, j) => {
        const { x, y, w, h } = d.rect;
        objects[kids[j]] =
          `<< /Title ${pdfTextString(d.title)} /Parent ${sheetNums[k]} 0 R${siblings(kids, j)} ` +
          `/Dest [${pageObjNum(b.i)} 0 R /FitR ${x.toFixed(2)} ${y.toFixed(2)} ${(x + w).toFixed(2)} ${(y + h).toFixed(2)}] >>`;
      });
    });
    objects[1] = objects[1].replace(/ >>$/, ` /Outlines ${outlinesObjNum} 0 R >>`);
  }

  // Image XObjects and opacity states (G30), numbered after everything else.
  // The same picture on several pages is written once (its key names its bytes).
  let nextObj = objects.length;
  const written = new Map<string, number>();
  pages.forEach((page, i) => {
    const r = page.resources;
    if (!r) return;
    const xo = r.images.map(({ name, key, data: img }) => {
      const known = written.get(key);
      if (known !== undefined) return `/${name} ${known} 0 R`;
      const num = nextObj++;
      written.set(key, num);
      let smask = '';
      if (img.alpha) {
        const sn = nextObj++;
        objects[sn] =
          `<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceGray /BitsPerComponent 8 ` +
          `/Filter /FlateDecode /Length ${img.alpha.length} >>\nstream\n${img.alpha}\nendstream`;
        smask = ` /SMask ${sn} 0 R`;
      }
      objects[num] =
        `<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /${img.colorSpace} /BitsPerComponent 8 ` +
        `${img.filter}${smask} /Length ${img.data.length} >>\nstream\n${img.data}\nendstream`;
      return `/${name} ${num} 0 R`;
    });
    const gs = r.opacities.map((g) => `/${g.name} << /Type /ExtGState /ca ${g.alpha} /CA ${g.alpha} >>`);
    const extra = `${xo.length ? ` /XObject << ${xo.join(' ')} >>` : ''}${gs.length ? ` /ExtGState << ${gs.join(' ')} >>` : ''}`;
    objects[pageObjNum(i)] = objects[pageObjNum(i)].replace('/Font << /F1 3 0 R >> >>', `/Font << /F1 3 0 R >>${extra} >>`);
  });

  // The text styles' other faces (Serif, Mono, bold, italic): each one a page
  // selects gets its base-14 font object, shared by every page, numbered last.
  // A document in regular Sans alone keeps the single /F1 and its bytes.
  const faceObj = new Map<number, number>();
  pages.forEach((page, i) => {
    const used = new Set<number>();
    for (const hit of page.content.matchAll(/\/F(\d+) [\d.]+ Tf/g)) {
      const k = Number(hit[1]);
      if (k > 1 && k <= PDF_TEXT_FACES.length) used.add(k);
    }
    if (!used.size) return;
    const names = [...used].sort((a, b) => a - b).map((k) => {
      let num = faceObj.get(k);
      if (num === undefined) {
        num = nextObj++;
        faceObj.set(k, num);
        objects[num] = `<< /Type /Font /Subtype /Type1 /BaseFont /${PDF_TEXT_FACES[k - 1]} /Encoding /WinAnsiEncoding >>`;
      }
      return ` /F${k} ${num} 0 R`;
    });
    objects[pageObjNum(i)] = objects[pageObjNum(i)].replace('/Font << /F1 3 0 R >>', `/Font << /F1 3 0 R${names.join('')} >>`);
  });

  // Assemble with byte offsets (one char per byte: page text is WinAnsi bytes,
  // everything else ASCII, so char index == byte offset). The comment line of
  // high bytes marks the file as binary for transfer tools (PDF 7.5.2).
  let body = '%PDF-1.4\n%âãÏÓ\n';
  const offsets: number[] = [];
  for (let n = 1; n < objects.length; n++) {
    if (!objects[n]) continue;
    offsets[n] = body.length;
    body += `${n} 0 obj\n${objects[n]}\nendobj\n`;
  }
  const xrefStart = body.length;
  const count = objects.length; // includes index 0
  let xref = `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (let n = 1; n < count; n++) {
    // An unused number (no Info, say, before the bookmarks) is a free entry.
    xref += offsets[n] === undefined ? '0000000000 65535 f \n' : `${String(offsets[n]).padStart(10, '0')} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${count} /Root 1 0 R${hasInfo ? ` /Info ${infoObjNum} 0 R` : ''} >>\nstartxref\n${xrefStart}\n%%EOF`;
  const pdf = body + xref + trailer;

  const bytes = new Uint8Array(pdf.length);
  for (let i = 0; i < pdf.length; i++) bytes[i] = pdf.charCodeAt(i) & 0xff;
  return bytes;
};

/** Serialise the given sheets to a single multi-page vector PDF (bytes). */
export const sheetsToPdf = (
  m: SceneModel,
  sheetIds: Id[],
  masters?: Record<Id, MasterRef>,
  sectionBeyond?: Record<Id, Float32Array>,
  opts: SheetRenderOptions = {},
  info: PdfInfo = {},
): Uint8Array => {
  const sheets = sheetIds.map((id) => m.sheets[id]).filter(Boolean) as Sheet[];
  return assemblePdf(
    sheets.map((sheet) => pdfPageOf(m, sheet, masters, sectionBeyond, opts)),
    info,
  );
};
