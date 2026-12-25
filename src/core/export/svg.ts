/**
 * SVG sheet emitter (P8-T1). Turns a sheet's scene description into crisp,
 * **scaled vector** SVG — the same appearance-resolution pass that feeds the
 * screen (`resolveAppearance`) and the same scale chain (`core/paper/scale.ts`),
 * so screen and print agree (X-T3). The SVG `viewBox` is in **paper-mm** and pen
 * weights are paper-mm, so a 5000mm line is 50mm at 1:100 and a 0.25mm pen
 * strokes 0.25mm (P8-T3).
 *
 * Edges group into one `<g stroke … stroke-width …>` per pen bucket (P8-T1
 * acceptance); line types map to `stroke-dasharray`; elevation/section views use
 * the flat projector. Emission appends to an array of chunks (stream-friendly,
 * P8-T4) rather than building one giant string by repeated concatenation.
 */
import { type SceneModel, type Id, type View, type Sheet, type Viewport, type Wall, type Terrain, type PaperSize } from '../types';
import { PAPER_SIZES_MM, isFreeOpening, type FreeOpening, type Stair, type StairStoreyRole } from '../types';
import { type Vec2 } from '../geometry/vec2';
import { buildLevelIndex, isShownOnLevel, isLayerHidden, isBooleanTarget, isOperator } from '../model';
import { isArc, arcFromChord } from '../geometry/arc';
import { distance } from '../geometry/vec2';
import {
  resolveWallAppearance,
  resolveTerrainAppearance,
  resolveStairStroke,
  type ResolvedAppearance,
} from '../appearance/resolve';
import { renoContext, isRenoHidden, renoStyle, statusOf, type RenoContext } from '../renovation';
import { structuralMembersOf, structuralOnStorey, structuralPlan } from '../structural';
import { type StructuralMember } from '../types';
import { resolveStair } from '../stairs/resolve';
import { resolveStairStyle, stairStoreyRole } from '../stairs/style';
import { stairPlanSymbol } from '../stairs/planSymbol';
import { stairBreakCutZ } from '../view/stairPlan';
import { glassPrint, seeThroughInput } from '../view/glassPrint';
import { sectionPlantPrint } from '../view/sectionPlants';
import { isRoofPlanView, roofPlanPrint } from '../roofs/roofPlan2d';
import { partsPlanPrint } from '../parts/plan2d';
import { wallOutline } from '../wall/outline';
import { resolveWallBands } from '../wall/junctions';
import { openingsOfWall, openingQuad, openingPlanSymbol, subtractOpeningsFromStrokes } from '../wall/openings';
import { showsWallSkins } from '../wall/wallTypes';
import { wallSkinPlanLines, SKIN_LINE_WEIGHT, SKIN_CORE_LINE_WEIGHT } from '../wall/skins';
import { paperDashArray, lineCap } from '../appearance/lineType';
import { projectModelElevation, elevationSegmentsExtent, elevationGroundLine, projectOpeningLinesElevation, ELEVATION_OPENING_DASH, ELEVATION_OPENING_WEIGHT } from '../view/project';
import { annotationPrintSet, sectionAnnotationPrintSet, withAnnotationBounds, scheduleDrawingPrintSet, type AnnoPrintSet, type AnnoPrintText } from './annoPrint';
import { scheduleDrawingRect } from '../schedule/project';
import { datumLabel, sectionDatumLevels } from '../annotation/levels';
import { beamUnderStairs, type CutBeamPlan, type StairCover } from '../view/stairCover';
import { annoStackPrint, planPrintEdges, planUnderlayPrint, printStairCovers, railingsPrint, siteSetbackPrint, sectionEnvelopePrint, textBoxFramePrint, HATCH_PRINT_WEIGHT, cutLineWeight, CUT_JOINT_WEIGHT, type PlanPrintLayer, type PlanPrintOptions } from './planPrint';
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
import { GROUND_CAPTION_TEXT, groundCaptionAt } from '../view/groundCaption';
import { sectionCutHatches, SECTION_HATCH_WEIGHT } from '../view/sectionHatch';
import { view3dDrawing, VIEW3D_LINE_COLOR, VIEW3D_LINE_WEIGHT } from '../view/view3dDrawing';
import { placeModelPointOnPaper, type PaperRect } from '../paper/scale';
import { svgFaceAttrs } from '../layout/svgText';
import { cssFontFamily } from '../text/fonts';
import type { IssueTextContext } from '../layout/sheetText';
import { emitMasterSvg, sheetMaster, effectiveSheetSize, layoutResolver, type MasterRef } from '../layout/masterContent';
import { planPlacementOrigin } from '../layout/contentBounds';
import { pictureViewOf } from '../doc/pictures';
import { pictureSvg } from './picturePrint';
import {
  viewportBoundaryPaperRings,
  ringsPaperBounds,
  resolveDrawing,
  drawingTitleLine,
  titleLineIndex,
  TITLE_LINE_STEP,
  TITLE_LINE_OFFSET,
  DRAWING_TITLE_SIZE,
  titleStripRect,
  plainTitleStripLines,
  type ItemDrawings,
  type SheetRenderOptions,
  type UnderlayPrint,
  type ImageUnderlayPrint,
} from '../layout/drawings';
import { hiddenLayerMap, resolveViewSettings, viewScaleOf } from '../doc/viewSettings';
import { sheetNumberOf } from '../doc/numbering';
import { drawingMarks, type PaperMarks } from '../layout/drawingMarks';
import { imagePaperFrame, imageVisibleRings, planImagePrints } from './imagePrint';

const LEVEL_0 = 'level-0';

/** Walls shown on a level's plan (default home = level-0). */
const wallsOnLevel = (m: SceneModel, levelId: string, hidden: Record<Id, boolean> = {}): Wall[] =>
  Object.values(m.walls).filter((w) => (w.levelId ?? LEVEL_0) === levelId && !isLayerHidden(w.layerId, hidden));

/** Terrains shown on a level's plan — the same home/span/all rule the canvas
 *  uses (was home-only: a multi-storey terrain never printed elsewhere) —
 *  less those on the view's hidden layers. */
const terrainsOnLevel = (m: SceneModel, levelId: string, hidden: Record<Id, boolean> = {}): Terrain[] => {
  const levelIndex = buildLevelIndex(m);
  return Object.values(m.terrains).filter((t) => isShownOnLevel(t, levelId, levelIndex) && !isLayerHidden(t.layerId, hidden));
};

interface Bucket {
  color: string;
  weight: number;
  dash: string | null;
  cap: 'round' | 'butt';
  d: string[]; // path "M x y L x y" fragments
}

/**
 * Emit one closed pen-driven loop (a wall's band outline or a terrain boundary)
 * as an SVG `<g>` — stroke-width in paper-mm so it plots at true thickness while
 * the loop's geometry scales by `scale`, matching the edge buckets.
 */
const emitClosedLoop = (
  ring: Vec2[],
  a: ResolvedAppearance,
  origin: Vec2,
  scale: number,
  rect: PaperRect,
  flipY: (y: number) => number,
  chunks: string[],
): void => {
  if (ring.length < 3 || a.hidden) return;
  const arr = paperDashArray(a.lineType, scale);
  const dash = arr ? ` stroke-dasharray="${arr.join(' ')}"` : '';
  const cap = arr && lineCap(a.lineType) === 'round' ? ` stroke-linecap="round"` : '';
  let d = '';
  [...ring, ring[0]].forEach((p, i) => {
    const [x, y] = placeModelPointOnPaper(p, origin, scale, rect);
    d += `${i === 0 ? 'M' : 'L'}${x.toFixed(3)} ${flipY(y).toFixed(3)}`;
  });
  chunks.push(`<g stroke="${a.color}" stroke-width="${a.weight}" fill="none"${dash}${cap}><path d="${d}"/></g>`);
};

/**
 * Emit one wall's plan linework the way the SCREEN draws it (Walls2D):
 * junction-resolved band strokes with every opening's span subtracted, then
 * per-opening symbology — jamb lines at the wall pen, a door leaf + dashed
 * quarter swing arc, or a window glazing centreline + thin face lines.
 * Replaces the raw `wallOutline` loop (which printed solid walls through
 * doors — reproduction-loop finding L10). Emitted per wall, not bucketed:
 * wall pens are per-wall resolved and walls are few relative to edges.
 */
const SYMBOL_WEIGHT = 0.18; // paper-mm, matches the beyond-line hairline
const emitWallPlan = (
  m: SceneModel,
  w: Wall,
  a: ResolvedAppearance,
  origin: Vec2,
  scale: number,
  rect: PaperRect,
  flipY: (y: number) => number,
  chunks: string[],
  planCut = false,
): void => {
  if (a.hidden) return;
  const band = resolveWallBands(m).get(w.id);
  // Junction-unresolved fallback (shouldn't happen): the raw outline ring.
  const rawStrokes: [Vec2, Vec2][] = band
    ? (band.strokes as [Vec2, Vec2][])
    : (() => {
        const ring = wallOutline(m, w);
        return ring.map((p, i) => [p, ring[(i + 1) % ring.length]] as [Vec2, Vec2]);
      })();
  const strokes = subtractOpeningsFromStrokes(m, w.id, rawStrokes);
  const pt = (p: Vec2): string => {
    const [x, y] = placeModelPointOnPaper(p, origin, scale, rect);
    return `${x.toFixed(3)} ${flipY(y).toFixed(3)}`;
  };
  const seg = (p: Vec2, q: Vec2): string => `M${pt(p)}L${pt(q)}`;

  const arr = paperDashArray(a.lineType, scale);
  const dash = arr ? ` stroke-dasharray="${arr.join(' ')}"` : '';
  const cap = arr && lineCap(a.lineType) === 'round' ? ` stroke-linecap="round"` : '';
  let d = '';
  for (const [p, q] of strokes) d += seg(p, q);

  // Jambs stroke at the wall's pen weight alongside the band linework.
  const openings = openingsOfWall(m, w.id);
  for (const o of openings) {
    const quad = openingQuad(m, o);
    if (!quad) continue;
    d += seg(quad.jambs[0][0], quad.jambs[0][1]);
    d += seg(quad.jambs[1][0], quad.jambs[1][1]);
  }
  if (d) chunks.push(`<g stroke="${a.color}" stroke-width="${a.weight}" fill="none"${dash}${cap}><path d="${d}"/></g>`);

  // Skin lines of a typed wall (v96), at 1:100 and larger (planPrint parity: same core helper).
  // Under the plan cut the cut print draws the skins (Walls2D `!planCut` parity).
  if (!planCut && showsWallSkins(scale)) {
    const sk = wallSkinPlanLines(m, w.id);
    for (const [segs, weight] of [[sk.lines, SKIN_LINE_WEIGHT], [sk.coreLines, SKIN_CORE_LINE_WEIGHT]] as const) {
      let s = '';
      for (const [p, q] of segs) s += seg(p, q);
      if (s) chunks.push(`<g stroke="${a.color}" stroke-width="${weight}" fill="none"><path d="${s}"/></g>`);
    }
  }

  // Thin symbology: window glazing/faces solid, door leaf solid + dashed swing.
  let thin = '';
  let swing = '';
  // One source for every emitter (openingPlanSymbol): each polyline as segments.
  const polyline = (pts: Vec2[]): string => {
    let s = '';
    for (let i = 0; i + 1 < pts.length; i++) s += seg(pts[i], pts[i + 1]);
    return s;
  };
  for (const o of openings) {
    const sym = openingPlanSymbol(m, o);
    if (!sym) continue;
    for (const pl of sym.solid) thin += polyline(pl);
    // One run from end to end, so that the dashes run on over the short pieces of an arc.
    for (const pl of sym.dashed) swing += pl.map((p, i) => `${i ? 'L' : 'M'}${pt(p)}`).join('');
  }
  if (thin) chunks.push(`<g stroke="${a.color}" stroke-width="${SYMBOL_WEIGHT}" fill="none"><path d="${thin}"/></g>`);
  if (swing)
    chunks.push(
      `<g stroke="${a.color}" stroke-width="${SYMBOL_WEIGHT}" fill="none" stroke-dasharray="2.2 1.4"><path d="${swing}"/></g>`,
    );
};

/**
 * The free doors and windows (v118) a plan view prints on `levelId`: on their
 * own storey, on a layer the view shows, and not hidden by the renovation
 * filter or the eye. A hosted opening prints with its wall (emitWallPlan). The
 * SVG, PDF and DXF emitters share this filter.
 */
export const freeOpeningsOnPlan = (m: SceneModel, view: View, levelId: Id, reno: RenoContext | null): FreeOpening[] => {
  const free = Object.values(m.openings ?? {}).filter(isFreeOpening);
  if (free.length === 0) return [];
  const hiddenLayers = hiddenLayerMap(resolveViewSettings(view, m));
  return free.filter((o) => o.levelId === levelId && !isLayerHidden(o.layerId, hiddenLayers) && !isRenoHidden(o, reno));
};

/** The pen a free opening prints in: the pen-table default, recoloured by its own renovation status. */
export const freeOpeningAppearance = (m: SceneModel, o: FreeOpening, reno: RenoContext | null): ResolvedAppearance =>
  resolveStairStroke(m, {}, statusOf(o), reno);

/** A free opening's plan: its jambs at the pen weight, its symbol thin (the wall's symbology, no band). */
const emitFreeOpeningPlan = (
  m: SceneModel,
  o: FreeOpening,
  a: ResolvedAppearance,
  origin: Vec2,
  scale: number,
  rect: PaperRect,
  flipY: (y: number) => number,
  chunks: string[],
): void => {
  if (a.hidden) return;
  const quad = openingQuad(m, o);
  const sym = openingPlanSymbol(m, o);
  if (!quad || !sym) return;
  const pt = (p: Vec2): string => {
    const [x, y] = placeModelPointOnPaper(p, origin, scale, rect);
    return `${x.toFixed(3)} ${flipY(y).toFixed(3)}`;
  };
  const polyline = (pts: Vec2[]): string => {
    let s = '';
    for (let i = 0; i + 1 < pts.length; i++) s += `M${pt(pts[i])}L${pt(pts[i + 1])}`;
    return s;
  };
  const jambs = polyline(quad.jambs[0]) + polyline(quad.jambs[1]);
  chunks.push(`<g stroke="${a.color}" stroke-width="${a.weight}" fill="none"><path d="${jambs}"/></g>`);
  const thin = sym.solid.map(polyline).join('');
  const swing = sym.dashed.map((pl) => pl.map((p, i) => `${i ? 'L' : 'M'}${pt(p)}`).join('')).join('');
  if (thin) chunks.push(`<g stroke="${a.color}" stroke-width="${SYMBOL_WEIGHT}" fill="none"><path d="${thin}"/></g>`);
  if (swing)
    chunks.push(
      `<g stroke="${a.color}" stroke-width="${SYMBOL_WEIGHT}" fill="none" stroke-dasharray="2.2 1.4"><path d="${swing}"/></g>`,
    );
};

/** One stair stroke ready to print: its resolved pen and line type, and its segments (model mm). */
export interface StairPrintStroke {
  a: ResolvedAppearance;
  /** False for the arrow head and start mark, which always print solid. */
  dashed: boolean;
  segments: [Vec2, Vec2][];
}
/** A filled arrow head ready to print (model mm). */
export interface StairPrintFill {
  color: string;
  ring: Vec2[];
}
export interface StairPrint {
  strokes: StairPrintStroke[];
  fills: StairPrintFill[];
}

/**
 * The stairs a plan view prints on `levelId`, each with its storey role. Left
 * out: a stair on a layer the view hides, one the renovation filter hides, and
 * one its style does not show on this storey. The SVG and the PDF emitter
 * share this filter.
 */
export const stairsOnPlan = (
  m: SceneModel,
  view: View,
  levelId: Id,
  reno: RenoContext | null,
): { stair: Stair; role: StairStoreyRole }[] => {
  const stairs = Object.values(m.stairs ?? {});
  if (stairs.length === 0) return [];
  const hiddenLayers = hiddenLayerMap(resolveViewSettings(view, m));
  const out: { stair: Stair; role: StairStoreyRole }[] = [];
  for (const stair of stairs) {
    if (isLayerHidden(stair.layerId, hiddenLayers) || isRenoHidden(stair, reno)) continue;
    const role = stairStoreyRole(m, stair, levelId);
    if (role) out.push({ stair, role });
  }
  return out;
};

/**
 * One stair's plan symbol resolved for print: the same symbol list, style and
 * stroke resolver the plan uses on screen (stairPlanSymbol, resolveStairStroke),
 * with the break taken at the view's cut height. The SVG and the PDF emitter
 * both draw from this, so they cannot disagree.
 */
export const stairPrint = (
  m: SceneModel,
  stair: Stair,
  role: StairStoreyRole,
  view: View,
  levelId: Id,
  scale: number,
  reno: RenoContext | null,
): StairPrint => {
  const symbol = stairPlanSymbol(resolveStair(m, stair), resolveStairStyle(m, stair), {
    storey: role,
    cutZ: stairBreakCutZ(m, stair, role, levelId, view.cutHeight),
    planScale: scale,
    body: true,
  });
  const status = statusOf(stair);
  const strokes: StairPrintStroke[] = [];
  for (const st of symbol.strokes) {
    const a = resolveStairStroke(m, st.line, status, reno);
    if (a.hidden || st.segments.length === 0) continue;
    strokes.push({ a, dashed: st.role !== 'head', segments: st.segments });
  }
  const fills: StairPrintFill[] = [];
  for (const fl of symbol.fills) {
    const a = resolveStairStroke(m, fl.line, status, reno);
    if (a.hidden || fl.ring.length < 3) continue;
    fills.push({ color: a.color, ring: fl.ring });
  }
  return { strokes, fills };
};

/**
 * Emit one stair's plan symbol: one `<g>` per stroke (pen colour, pen weight in
 * paper-mm, the line type as `stroke-dasharray`) and one filled path per filled
 * arrow head.
 */
const emitStairPlan = (
  print: StairPrint,
  origin: Vec2,
  scale: number,
  rect: PaperRect,
  flipY: (y: number) => number,
  chunks: string[],
): void => {
  const pt = (p: Vec2): string => {
    const [x, y] = placeModelPointOnPaper(p, origin, scale, rect);
    return `${x.toFixed(3)} ${flipY(y).toFixed(3)}`;
  };
  for (const s of print.strokes) {
    const arr = s.dashed ? paperDashArray(s.a.lineType, scale) : null;
    const dash = arr ? ` stroke-dasharray="${arr.join(' ')}"` : '';
    const cap = arr && lineCap(s.a.lineType) === 'round' ? ` stroke-linecap="round"` : '';
    let d = '';
    for (const [p, q] of s.segments) d += `M${pt(p)}L${pt(q)}`;
    chunks.push(`<g stroke="${s.a.color}" stroke-width="${s.a.weight}" fill="none"${dash}${cap}><path d="${d}"/></g>`);
  }
  for (const fl of print.fills) {
    let d = '';
    fl.ring.forEach((p, i) => {
      d += `${i === 0 ? 'M' : 'L'}${pt(p)}`;
    });
    chunks.push(`<path d="${d}Z" fill="${fl.color}" stroke="none"/>`);
  }
};

/**
 * The beams and columns a plan view prints on `levelId`: shown on that storey
 * (the isShownOnLevel rule; members carry no span, so their home storey), on a layer the view shows, and not hidden
 * by the renovation filter (the stairsOnPlan filter). The SVG, PDF and DXF
 * emitters share it. Under the plan cut a member that is a solid-op operand
 * prints no ring symbol: a target's cut poche (planCutPrint) draws its true
 * cut, and an operator is left out of the cut as 3D ghosts it.
 */
export const structuralOnPlan = (
  m: SceneModel,
  view: View,
  levelId: Id,
  reno: RenoContext | null,
  planCut = false,
): StructuralMember[] => {
  const members = structuralMembersOf(m);
  if (members.length === 0) return [];
  const hiddenLayers = hiddenLayerMap(resolveViewSettings(view, m));
  return members.filter(
    (x) =>
      !isLayerHidden(x.layerId, hiddenLayers) &&
      !isRenoHidden(x, reno) &&
      structuralOnStorey(m, x, levelId) &&
      !(planCut && (isBooleanTarget(m, x.id) || isOperator(m, x.id))),
  );
};

/** Plotted weight of a column's outline (paper mm): the cut line weight the section emitters use. */
/** Plotted weight of a beam's axis (paper mm): a thin reference line. */
export const STRUCTURAL_AXIS_WEIGHT = 0.13;
/** The dash-dot line type a beam's axis prints in (the seeded "Center" line type). */
const AXIS_LINE_TYPE_ID = 'line-center';
const AXIS_FALLBACK_DASH = [{ dash: 6, gap: 1.5 }, { dash: 1, gap: 1.5 }];

/** One beam or column resolved for print (model mm). */
export interface StructuralPrint {
  /** Closed plan rings: outer first, then holes. */
  rings: Vec2[][];
  /** Fill colour (a column, cut by the plan) or null (a beam, seen from above). */
  fill: string | null;
  /** The outline's pen: colour, weight and line type. */
  outline: ResolvedAppearance;
  /** A beam's reference line and its dash-dot pen; null for a column. */
  axis: { segment: [Vec2, Vec2]; a: ResolvedAppearance } | null;
  /** A beam that runs under a stair: what is left of its outline and axis, drawn in their place. */
  cut?: CutBeamPlan;
}

/**
 * One member's plan symbol resolved for print: a column is cut by the plan, so
 * its profile prints filled with its material colour under a cut-weight
 * outline; a beam sits above the cut, so its outline prints at the default pen
 * plus a dash-dot axis. Members carry no pen of their own, so both resolve
 * through the pen-table default with the renovation look applied (the same
 * resolver stair strokes use). Null for a degenerate member.
 */
export const structuralPrint = (m: SceneModel, x: StructuralMember, reno: RenoContext | null, covers: StairCover[] = [], scale = 100): StructuralPrint | null => {
  const plan = structuralPlan(m, x);
  if (!plan || plan.rings.length === 0 || plan.rings[0].length < 3) return null;
  const status = statusOf(x);
  const base = resolveStairStroke(m, {}, status, reno);
  if (base.hidden) return null;
  if (x.kind === 'column') {
    const rs = renoStyle(status, reno);
    const mat = (x.materialId && m.materials[x.materialId]) || m.materials['mat-default'];
    return {
      rings: plan.rings.filter((r) => r.length >= 3),
      fill: rs?.fillColor ?? mat?.color ?? DEFAULT_POCHE,
      outline: { ...base, weight: cutLineWeight(scale) },
      axis: null,
    };
  }
  const axisLine = resolveStairStroke(m, { lineTypeId: AXIS_LINE_TYPE_ID }, status, reno);
  const lineType = axisLine.lineType.segments.length > 0 ? axisLine.lineType : { ...axisLine.lineType, segments: AXIS_FALLBACK_DASH };
  const cut = beamUnderStairs(m, x, plan, covers);
  return {
    ...(cut ? { cut } : {}),
    rings: [plan.rings[0]],
    fill: null,
    outline: base,
    axis: { segment: plan.axis, a: { ...axisLine, lineType, weight: STRUCTURAL_AXIS_WEIGHT } },
  };
};

/**
 * Emit one member's plan symbol: the filled rings (even-odd, so a hollow
 * section shows its hole) under the outline, then a beam's dash-dot axis.
 */
const emitStructuralPlan = (
  print: StructuralPrint,
  origin: Vec2,
  scale: number,
  rect: PaperRect,
  flipY: (y: number) => number,
  chunks: string[],
): void => {
  const pt = (p: Vec2): string => {
    const [x, y] = placeModelPointOnPaper(p, origin, scale, rect);
    return `${x.toFixed(3)} ${flipY(y).toFixed(3)}`;
  };
  let rings = '';
  for (const ring of print.rings) ring.forEach((p, i) => (rings += `${i === 0 ? 'M' : 'L'}${pt(p)}${i === ring.length - 1 ? 'Z' : ''}`));
  if (print.fill) chunks.push(`<path d="${rings}" fill="${print.fill}" fill-rule="evenodd" stroke="none"/>`);
  const o = print.outline;
  const arr = paperDashArray(o.lineType, scale);
  const dash = arr ? ` stroke-dasharray="${arr.join(' ')}"` : '';
  const cap = arr && lineCap(o.lineType) === 'round' ? ` stroke-linecap="round"` : '';
  const open = (segs: [Vec2, Vec2][]): string => segs.map(([a, b]) => `M${pt(a)}L${pt(b)}`).join('');
  if (print.cut) rings = open(print.cut.outline);
  chunks.push(`<g stroke="${o.color}" stroke-width="${o.weight}" fill="none"${dash}${cap}><path d="${rings}"/></g>`);
  if (print.axis) {
    const a = print.axis.a;
    const axisArr = paperDashArray(a.lineType, scale);
    const axisDash = axisArr ? ` stroke-dasharray="${axisArr.join(' ')}"` : '';
    chunks.push(`<g stroke="${a.color}" stroke-width="${a.weight}" fill="none"${axisDash}><path d="${open(print.cut?.axis ?? [print.axis.segment])}"/></g>`);
  }
};

export const DEFAULT_POCHE = '#aab6c4'; // solids without a material (matches SectionView2D's canvas default)
export const GROUND_POCHE = '#d9cfbe'; // earth below a terrain's cut profile
export const CUT_LINE = '#0f172a'; // heaviest ink — the cut plane
export const BEYOND_LINE = '#475569'; // thin beyond linework (edgeStyle COLORS.plain)

/** One (h, v) point → paper SVG coords, y-flipped, fixed to 3dp. */
const svgPt = (p: Vec2, origin: Vec2, scale: number, rect: PaperRect, flipY: (y: number) => number): [string, string] => {
  const [x, y] = placeModelPointOnPaper(p, origin, scale, rect);
  return [x.toFixed(3), flipY(y).toFixed(3)];
};

/**
 * Emit a section drawing (Sections stage 4): cut poché (material colour,
 * even-odd holes) under heavy cut outlines, ground poché under terrain
 * profiles, thin HLR beyond linework, and dashed storey datum lines — the
 * same visual language as the live canvas (SectionView2D.tsx), at paper
 * scale. `content.beyond` is whatever the caller supplied (empty if it chose
 * not to compute HLR); everything else is unconditional.
 */
const emitSectionDrawing = (
  content: SectionDrawingContent,
  scale: number,
  rect: PaperRect,
  pageH: number,
  chunks: string[],
  m?: SceneModel,
  annos?: AnnoPrintSet,
  /** The drawing point at the rect's corner; absent = the content's own corner. */
  origin: Vec2 = [content.bounds.hMin, content.bounds.vMin],
): void => {
  const flipY = (paperY: number) => pageH - paperY;
  const pt = (p: Vec2) => svgPt(p, origin, scale, rect, flipY);
  // A renovation override's line type (v86), as a paper dash attribute.
  const dashAttr = (lineTypeId?: Id): string => {
    const lt = lineTypeId && m ? m.lineTypes[lineTypeId] : undefined;
    const arr = lt ? paperDashArray(lt, scale) : null;
    return arr ? ` stroke-dasharray="${arr.join(' ')}"` : '';
  };
  // The points in order; a closed ring adds its own 'Z', an open cut line (a terrain) stays open.
  const ring = (points: Vec2[]): string => {
    let d = '';
    points.forEach((p, i) => {
      const [x, y] = pt(p);
      d += `${i === 0 ? 'M' : 'L'}${x} ${y}`;
    });
    return d;
  };

  // The planning envelope (v93): breach tint first, under everything drawn.
  const envelope = content.envelope ? sectionEnvelopePrint(content.envelope, scale) : null;
  const ptStr: SvgPlace = (p) => pt(p).join(' ');
  // See-through glass (v128): its tint under everything, the lines behind it under the full lines.
  const glass = content.glass && m ? glassPrint(m, content.glass, scale) : null;
  if (glass) emitPrintFills(glass, ptStr, chunks);
  if (envelope) emitPrintFills(envelope, ptStr, chunks);
  // Ground poché: close each terrain chain down to a baseline.
  for (const cut of content.cuts)
    for (const r of groundPocheRings(cut, content.groundBaseline)) chunks.push(`<path d="${ring(r)}Z" fill="${cut.color ?? GROUND_POCHE}" stroke="none"/>`);
  // Cut poché fills (outer + holes, even-odd); a typed wall fills skin by skin (v96).
  const segPath = (segs: readonly [Vec2, Vec2][]): string => {
    let d = '';
    for (const [a, b] of segs) {
      const [x1, y1] = pt(a);
      const [x2, y2] = pt(b);
      d += `M${x1} ${y1}L${x2} ${y2}`;
    }
    return d;
  };
  for (const cut of content.cuts) {
    const paint = sectionCutPaint(cut, scale);
    for (const { region, color } of paint.fills) {
      let d = ring(region.outer) + 'Z';
      for (const hole of region.holes) d += ring(hole) + 'Z';
      chunks.push(`<path d="${d}" fill="${color ?? DEFAULT_POCHE}" fill-rule="evenodd" stroke="none"/>`);
    }
    for (const h of paint.hatch) chunks.push(`<path d="${segPath(h.segments)}" stroke="${h.color}" stroke-width="${HATCH_PRINT_WEIGHT}" fill="none"/>`);
    if (paint.lines.length) chunks.push(`<path d="${segPath(paint.lines)}" stroke="${CUT_LINE}" stroke-width="${SKIN_LINE_WEIGHT}" fill="none"/>`);
    if (paint.coreLines.length) chunks.push(`<path d="${segPath(paint.coreLines)}" stroke="${CUT_LINE}" stroke-width="${SKIN_CORE_LINE_WEIGHT}" fill="none"/>`);
  }
  // Material hatches over the poché (G23), at the drawing scale.
  for (const h of sectionCutHatches(m, content.cuts, scale, content.groundBaseline)) {
    let d = '';
    for (const [a, b] of h.segments) {
      const [x1, y1] = pt(a);
      const [x2, y2] = pt(b);
      d += `M${x1} ${y1}L${x2} ${y2}`;
    }
    chunks.push(`<path class="section-hatch" d="${d}" stroke="${h.color}" stroke-width="${SECTION_HATCH_WEIGHT}" fill="none"/>`);
  }
  if (glass) emitPrintStrokes(glass, ptStr, chunks);
  if (m) emitPrintStrokes(sectionPlantPrint(m, content.plants, scale), ptStr, chunks);
  // Beyond linework (HLR-resolved, thin).
  if (content.beyond.length > 0) {
    let d = '';
    for (const [a, b] of content.beyond) {
      const [x1, y1] = pt(a);
      const [x2, y2] = pt(b);
      d += `M${x1} ${y1}L${x2} ${y2}`;
    }
    chunks.push(`<path d="${d}" stroke="${BEYOND_LINE}" stroke-width="0.18" fill="none"/>`);
  }
  // Beyond lines under a renovation override (v86), in that look.
  for (const g of content.beyondStyled) {
    let d = '';
    for (const [a, b] of g.segments) {
      const [x1, y1] = pt(a);
      const [x2, y2] = pt(b);
      d += `M${x1} ${y1}L${x2} ${y2}`;
    }
    chunks.push(`<path d="${d}" stroke="${g.color ?? BEYOND_LINE}" stroke-width="0.18" fill="none"${dashAttr(g.lineTypeId)}/>`);
  }
  // Opening lines of the doors and windows beyond (v81): solid toward the viewer, dashed away.
  for (const [list, dash] of [[content.openingLines.solid, ''], [content.openingLines.dashed, ` stroke-dasharray="${ELEVATION_OPENING_DASH.join(' ')}"`]] as const) {
    if (list.length === 0) continue;
    let d = '';
    for (const [a, b] of list) {
      const [x1, y1] = pt(a);
      const [x2, y2] = pt(b);
      d += `M${x1} ${y1}L${x2} ${y2}`;
    }
    chunks.push(`<path d="${d}" stroke="${BEYOND_LINE}" stroke-width="${ELEVATION_OPENING_WEIGHT}"${dash} fill="none"/>`);
  }
  // Heavy cut outlines over the lines beyond, which run along the same edges (a renovation override draws in its own ink, below).
  // Where two cut bodies touch, the line they share is thin (cutPen.ts).
  const pens = sectionCutPens(content.cuts, scale);
  const cutPaths = (i: number): void => {
    for (const { points, closed } of pens[i].outer) chunks.push(`<path d="${ring(points)}${closed ? 'Z' : ''}"/>`);
    for (const chain of content.cuts[i].chains) chunks.push(`<path d="${ring(chain)}"/>`);
    if (pens[i].joints.length) chunks.push(`<path stroke-width="${CUT_JOINT_WEIGHT}" d="${segPath(pens[i].joints)}"/>`);
  };
  chunks.push(`<g stroke="${CUT_LINE}" stroke-width="${cutLineWeight(scale)}" fill="none">`);
  content.cuts.forEach((cut, i) => {
    if (!cut.ink && !cut.lineTypeId) cutPaths(i);
  });
  chunks.push(`</g>`);
  content.cuts.forEach((cut, i) => {
    if (!cut.ink && !cut.lineTypeId) return;
    chunks.push(`<g stroke="${cut.ink ?? CUT_LINE}" stroke-width="${cutLineWeight(scale)}" fill="none"${dashAttr(cut.lineTypeId)}>`);
    cutPaths(i);
    chunks.push(`</g>`);
  });
  // An elevation's ground line (v84), captioned when read from the terrain.
  if (content.ground) {
    let d = '';
    for (const [a, b] of content.ground.segments) {
      const [x1, y1] = pt(a);
      const [x2, y2] = pt(b);
      d += `M${x1} ${y1}L${x2} ${y2}`;
    }
    chunks.push(`<path d="${d}" stroke="${ELEVATION_GROUND_INK}" stroke-width="${ELEVATION_GROUND_WEIGHT}" fill="none"/>`);
    const caption = content.ground.natural ? groundCaptionAt(content.ground.segments, scale, origin, rect, content.ground.keepClear) : null;
    if (caption) {
      const [gx, gy] = pt(caption);
      chunks.push(
        `<text x="${gx}" y="${gy}" text-anchor="end" font-size="${GROUND_CAPTION_TEXT}" fill="${ELEVATION_GROUND_INK}">${NATURAL_GROUND_LABEL}</text>`,
      );
    }
  }
  // The envelope's lines (height plane, breach outline, finished ground) and captions.
  if (envelope) {
    emitPrintStrokes(envelope, ptStr, chunks);
    emitPrintTexts(envelope.texts, origin, scale, rect, flipY, chunks);
  }
  // Storey datums.
  const { hMin, hMax } = content.bounds;
  const pad = Math.max(500, (hMax - hMin) * 0.08);
  for (const lv of content.levels) {
    const [x1, y1] = pt([hMin - pad, lv.at]);
    const [x2, y2] = pt([hMax + pad, lv.at]);
    chunks.push(`<path d="M${x1} ${y1}L${x2} ${y2}" stroke="#94a3b8" stroke-width="0.15" stroke-dasharray="2.2 1.4" fill="none"/>`);
    // Frame-anchored, with the RL spelled out (visual finding V12) — a label
    // at the model extent is clipped away by the viewport.
    chunks.push(
      `<text x="${(rect.x + 1).toFixed(3)}" y="${(Number(y1) - 0.8).toFixed(3)}" font-size="3.5" fill="#64748b">${esc(datumLabel(m ?? {}, lv.name, lv.at))}</text>`,
    );
  }
  // Annotations hosted on this view (v86): dimensions and notes in (h, v).
  if (annos) emitAnnoSet(annos, (p) => placeModelPointOnPaper(p, origin, scale, rect), flipY, chunks);
};

/** Emit flattened annotations through a model-to-paper point mapping (paper mm, y-up). */
const emitAnnoSet = (
  annos: AnnoPrintSet,
  place: (p: Vec2) => [number, number],
  flipY: (y: number) => number,
  chunks: string[],
): void => {
  for (const f of annos.fills) {
    const d = f.ring
      .map((p, i) => {
        const [x, y] = place(p);
        return `${i === 0 ? 'M' : 'L'}${x.toFixed(3)} ${flipY(y).toFixed(3)}`;
      })
      .join('');
    chunks.push(`<path d="${d}Z" fill="${f.color}" stroke="none"/>`);
  }
  for (const l of annos.lines) {
    const [x1, y1] = place(l.a);
    const [x2, y2] = place(l.b);
    chunks.push(
      `<path d="M${x1.toFixed(3)} ${flipY(y1).toFixed(3)}L${x2.toFixed(3)} ${flipY(y2).toFixed(3)}" stroke="${l.color}" stroke-width="${l.weight}" fill="none"/>`,
    );
  }
  for (const t of annos.texts) {
    const [x, y] = place(t.at);
    const sy = flipY(y);
    const anchor = t.anchor === 'start' ? '' : ` text-anchor="${t.anchor}"`;
    const rot = t.rotation ? ` transform="rotate(${((-t.rotation * 180) / Math.PI).toFixed(2)}, ${x.toFixed(3)}, ${sy.toFixed(3)})"` : '';
    chunks.push(
      `<text x="${x.toFixed(3)}" y="${sy.toFixed(3)}"${anchor}${rot} font-size="${t.height}" fill="${t.color}"${svgFaceAttrs(t.face)}>${esc(t.text)}</text>`,
    );
  }
};

/** A placed point as SVG text "x y" (paper mm, y-down). */
type SvgPlace = (p: Vec2) => string;

/** Plan print fills: one even-odd filled path each (planPrint.ts). */
const emitPrintFills = (layer: PlanPrintLayer, pt: SvgPlace, chunks: string[]): void => {
  for (const f of layer.fills) {
    let d = '';
    for (const ring of f.rings) {
      if (ring.length < 3) continue;
      ring.forEach((p, i) => {
        d += `${i === 0 ? 'M' : 'L'}${pt(p)}`;
      });
      d += 'Z';
    }
    if (d) chunks.push(`<path d="${d}" fill="${f.color}" fill-rule="evenodd" stroke="none"/>`);
  }
};

/** Plan print strokes: one `<g>` per pen (planPrint.ts). */
const emitPrintStrokes = (layer: PlanPrintLayer, pt: SvgPlace, chunks: string[]): void => {
  for (const s of layer.strokes) {
    if (s.segments.length === 0) continue;
    let d = '';
    if (s.chains) for (const c of s.chains) d += `M${c.pts.map(pt).join('L')}${c.closed ? 'Z' : ''}`;
    else for (const [a, b] of s.segments) d += `M${pt(a)}L${pt(b)}`;
    const dash = s.dash ? ` stroke-dasharray="${s.dash.join(' ')}"` : '';
    chunks.push(`<g stroke="${s.color}" stroke-width="${s.weight}" fill="none"${dash}><path d="${d}"/></g>`);
  }
};

/** Print texts (annotations, site levels): paper-mm height, model-space CCW rotation. */
const emitPrintTexts = (
  texts: AnnoPrintText[],
  origin: Vec2,
  scale: number,
  rect: PaperRect,
  flipY: (y: number) => number,
  chunks: string[],
): void => {
  for (const t of texts) {
    const [x, y] = placeModelPointOnPaper(t.at, origin, scale, rect);
    const sy = flipY(y);
    const anchor = t.anchor === 'start' ? '' : ` text-anchor="${t.anchor}"`;
    // Model-space CCW rotation flips sign in SVG's y-down frame.
    const rot = t.rotation ? ` transform="rotate(${((-t.rotation * 180) / Math.PI).toFixed(2)}, ${x.toFixed(3)}, ${sy.toFixed(3)})"` : '';
    chunks.push(
      `<text x="${x.toFixed(3)}" y="${sy.toFixed(3)}"${anchor}${rot} font-size="${t.height}" fill="${t.color}"${svgFaceAttrs(t.face)}>${esc(t.text)}</text>`,
    );
  }
};

/** Emit a viewport's content (paper-mm, SVG y-down) into `chunks`. The caller
 *  clips it (frame rect, or the drawing's boundary polygon when cropped).
 *  `sectionBeyond` (optional) is precomputed HLR beyond segments keyed by
 *  section view id (v86: each view under its own filter); computing HLR needs the render-layer engine, which
 *  this (core) module must not depend on, so the caller supplies it. */
const emitViewport = (
  m: SceneModel,
  view: View,
  rect: PaperRect,
  pageH: number,
  chunks: string[],
  sectionBeyond?: Record<Id, Float32Array>,
  originOverride?: Vec2,
  plan: PlanPrintOptions = {},
): void => {
  const flipY = (paperY: number) => pageH - paperY;
  const scale = viewScaleOf(view, m);

  // A 3D view (G22): its visible edges from the saved camera, centred in the frame.
  if (view.kind === '3d') {
    const d = view3dDrawing(m, view, rect, plan.view3d?.[view.id]);
    if (!d || d.segments.length === 0) return;
    let path = '';
    for (const [a, b] of d.segments) {
      const [x1, y1] = placeModelPointOnPaper(a, d.origin, scale, rect);
      const [x2, y2] = placeModelPointOnPaper(b, d.origin, scale, rect);
      path += `M${x1.toFixed(3)} ${flipY(y1).toFixed(3)}L${x2.toFixed(3)} ${flipY(y2).toFixed(3)}`;
    }
    chunks.push(`<g stroke="${VIEW3D_LINE_COLOR}" stroke-width="${VIEW3D_LINE_WEIGHT}" fill="none"><path d="${path}"/></g>`);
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
      emitSectionDrawing(withAnnotationBounds(content, annos, scale), scale, rect, pageH, chunks, m, annos, originOverride);
      return;
    }
    return; // an empty section draws nothing (same as the legacy branch below)
  }

  if (view.kind === 'elevation' || view.kind === 'section') {
    const axis = view.elevationAxis ?? 'x';
    const segs = projectModelElevation(m, axis);
    // Natural ground line + storey RL datums (v69, visual finding V11): a DA
    // elevation is where the height limit is read, and it is read FROM the
    // ground line. Ground is part of the drawing's extent, so it folds into
    // the placement origin below.
    const ground = elevationGroundLine(m, axis, view.groundAt);
    // Shared with sheet authors (elevationDrawingExtent): the frame a caller
    // sizes from this extent and the content placed here cannot shear apart.
    const ext = elevationSegmentsExtent([...segs, ...ground]);
    if (!ext) return;
    const { minH, maxH, minV } = ext;
    const origin: Vec2 = originOverride ?? [minH, minV];
    const pt = (p: Vec2): string => {
      const [x, y] = placeModelPointOnPaper(p, origin, scale, rect);
      return `${x.toFixed(3)} ${flipY(y).toFixed(3)}`;
    };
    // Storey datums first (behind), then the building, then the ground line.
    const levels = sectionDatumLevels(m);
    if (levels.length > 0 && maxH > minH) {
      const pad = Math.max(500, (maxH - minH) * 0.05);
      for (const lv of levels) {
        chunks.push(
          `<path d="M${pt([minH - pad, lv.elevation])}L${pt([maxH + pad, lv.elevation])}" stroke="#94a3b8" stroke-width="0.15" stroke-dasharray="2.2 1.4" fill="none"/>`,
        );
        // RL labels anchor to the FRAME's inner edge, never to the model
        // extent: placed at maxH they fall outside the viewport and are
        // clipped away exactly where the reader needs them (browser-verified,
        // visual finding V12).
        const [, ly] = placeModelPointOnPaper([minH, lv.elevation], origin, scale, rect);
        chunks.push(
          `<text x="${(rect.x + 1).toFixed(3)}" y="${(flipY(ly) - 0.8).toFixed(3)}" font-size="3.5" fill="#64748b">${esc(datumLabel(m, lv.name, lv.elevation))}</text>`,
        );
      }
    }
    chunks.push(`<g stroke="#1e293b" stroke-width="0.25" fill="none">`);
    for (const [a, b] of segs) chunks.push(`<path d="M${pt(a)}L${pt(b)}"/>`);
    chunks.push(`</g>`);
    // Opening lines (v81): thin, solid where the panel opens toward the viewer, dashed where it opens away.
    const ol = projectOpeningLinesElevation(m, axis, resolveViewSettings(view, m).openingLines);
    for (const [list, dash] of [[ol.solid, ''], [ol.dashed, ` stroke-dasharray="${ELEVATION_OPENING_DASH.join(' ')}"`]] as const) {
      if (list.length === 0) continue;
      chunks.push(`<g stroke="#1e293b" stroke-width="${ELEVATION_OPENING_WEIGHT}"${dash} fill="none">`);
      for (const [a, b] of list) chunks.push(`<path d="M${pt(a)}L${pt(b)}"/>`);
      chunks.push(`</g>`);
    }
    if (ground.length > 0) {
      let d = '';
      for (const [a, b] of ground) d += `M${pt(a)}L${pt(b)}`;
      chunks.push(`<g stroke="#7c5c2e" stroke-width="0.5" fill="none"><path d="${d}"/></g>`);
      // Caption at the ground line's RIGHT end, lifted above it: the frame's
      // bottom-left corner is the drawing label's spot (visual finding V14).
      const caption = groundCaptionAt(ground, scale, origin, rect);
      if (caption) {
        const [gx, gy] = pt(caption).split(' ');
        chunks.push(`<text x="${gx}" y="${gy}" text-anchor="end" font-size="${GROUND_CAPTION_TEXT}" fill="#7c5c2e">${NATURAL_GROUND_LABEL}</text>`);
      }
    }
    return;
  }

  // Plan: bucket edges by resolved pen → one <g> per bucket. The view's
  // renovation filter folds in here (hide via `a.hidden`, override via colour),
  // so a "Demolition Plan" view prints exactly as it displays.
  const levelId = view.levelId ?? LEVEL_0;
  const origin = originOverride ?? planPlacementOrigin(m, view);
  if (!origin) return;
  const reno = renoContext(m, resolveViewSettings(view, m).renovationFilterId);
  const ptOf: SvgPlace = (p) => {
    const [x, y] = placeModelPointOnPaper(p, origin, scale, rect);
    return `${x.toFixed(3)} ${flipY(y).toFixed(3)}`;
  };
  // A roof plan (v87) looks down on the roofs: no plan cut, and the storey's
  // walls print dashed from the roof resolver instead of cut.
  const roofPlan = isRoofPlanView(view);
  if (roofPlan) plan = { ...plan, planCut: false, roofPlan: true };
  // Under the linework (planPrint.ts): fills and filled regions, material
  // hatches, hidden-line projections and the plan cut poché.
  const under = planUnderlayPrint(m, view, levelId, reno, scale, plan);
  // A display order (v106): the stacked elements print as units, behind the
  // model after the fills, in front of it after the annotations.
  const stack = annoStackPrint(m, view, levelId, reno, scale);
  const emitUnit = (u: PlanPrintLayer): void => {
    emitPrintFills(u, ptOf, chunks);
    emitPrintStrokes(u, ptOf, chunks);
    emitPrintTexts(u.texts, origin, scale, rect, flipY, chunks);
  };
  if (stack.below.length) {
    emitPrintFills({ ...under, fills: under.fills.slice(0, under.belowAt) }, ptOf, chunks);
    stack.below.forEach(emitUnit);
    emitPrintFills({ ...under, fills: under.fills.slice(under.belowAt) }, ptOf, chunks);
  } else emitPrintFills(under, ptOf, chunks);
  emitPrintStrokes(under, ptOf, chunks);
  // Edges with group instances placed (planPrintEdges). The view's captured
  // layer visibility prints as it displays.
  const buckets = new Map<string, Bucket>();
  for (const { edge: e, a } of planPrintEdges(m, view, levelId, reno, { planCut: plan.planCut })) {
    const key = `${a.color}|${a.weight}|${a.lineType.id}`;
    let b = buckets.get(key);
    if (!b) {
      const arr = paperDashArray(a.lineType, scale);
      b = { color: a.color, weight: a.weight, dash: arr ? arr.join(' ') : null, cap: lineCap(a.lineType), d: [] };
      buckets.set(key, b);
    }
    const [x1, y1] = placeModelPointOnPaper(e.start, origin, scale, rect);
    const [x2, y2] = placeModelPointOnPaper(e.end, origin, scale, rect);
    const g = isArc(e.sweep) ? arcFromChord(e.start, e.end, e.sweep) : null;
    if (g) {
      // Native SVG arc — a true curve in print. Paper radius scales with the
      // placed chord; flipY mirrors the plane, so a model-CCW (positive) sweep
      // renders with sweep-flag 0 in SVG's y-down frame.
      const rPaper = g.radius * (Math.hypot(x2 - x1, y2 - y1) / distance(e.start, e.end));
      const large = Math.abs(g.sweep) > Math.PI ? 1 : 0;
      const sf = g.sweep > 0 ? 0 : 1;
      b.d.push(
        `M${x1.toFixed(3)} ${flipY(y1).toFixed(3)}A${rPaper.toFixed(3)} ${rPaper.toFixed(3)} 0 ${large} ${sf} ${x2.toFixed(3)} ${flipY(y2).toFixed(3)}`,
      );
    } else {
      b.d.push(`M${x1.toFixed(3)} ${flipY(y1).toFixed(3)}L${x2.toFixed(3)} ${flipY(y2).toFixed(3)}`);
    }
  }
  for (const b of buckets.values()) {
    const dash = b.dash ? ` stroke-dasharray="${b.dash}"` : '';
    const cap = b.dash && b.cap === 'round' ? ` stroke-linecap="round"` : '';
    chunks.push(
      `<g stroke="${b.color}" stroke-width="${b.weight}" fill="none"${dash}${cap}><path d="${b.d.join('')}"/></g>`,
    );
  }

  // Walls: junction-resolved band strokes with opening gaps + symbology —
  // the screen's exact linework (Walls2D), at the resolved pen (L10 fix).
  if (!roofPlan) {
    for (const w of wallsOnLevel(m, levelId, hiddenLayerMap(resolveViewSettings(view, m))))
      emitWallPlan(m, w, resolveWallAppearance(m, w, reno), origin, scale, rect, flipY, chunks, !!plan.planCut);
    // Free doors and windows (v118): their own storey, layer and status.
    for (const o of freeOpeningsOnPlan(m, view, levelId, reno))
      emitFreeOpeningPlan(m, o, freeOpeningAppearance(m, o, reno), origin, scale, rect, flipY, chunks);
    // Stairs: the plan symbol of each stair's style (break line, the parts below
    // and above it, arrow), on its home storey and, when the style says so, on
    // the storey it arrives at.
    for (const { stair, role } of stairsOnPlan(m, view, levelId, reno))
      emitStairPlan(stairPrint(m, stair, role, view, levelId, scale, reno), origin, scale, rect, flipY, chunks);
    // Beams and columns: a column's cut profile filled under a heavy outline, a
    // beam's outline from above plus its dash-dot axis.
    const covers = printStairCovers(m, view, levelId, reno);
    for (const x of structuralOnPlan(m, view, levelId, reno, !!plan.planCut)) {
      const print = structuralPrint(m, x, reno, covers, scale);
      if (print) emitStructuralPlan(print, origin, scale, rect, flipY, chunks);
    }
  }
  // Roofs (v87): a floor plan's dashed overhead eave outline, or a roof plan's
  // full symbology (roofPlan2d.ts, shared with pdf.ts).
  const roofs = roofPlanPrint(m, view, levelId, scale, reno);
  emitPrintStrokes(roofs, ptOf, chunks);
  emitPrintFills(roofs, ptOf, chunks);
  emitPrintTexts(roofs.texts, origin, scale, rect, flipY, chunks);
  // Building parts (v99): ramp arrows and gradients, a reflected ceiling
  // plan's ceilings or a footing plan's footings (parts/plan2d.ts, shared with pdf.ts).
  const parts = partsPlanPrint(m, view, levelId, scale, reno);
  emitPrintStrokes(parts, ptOf, chunks);
  emitPrintFills(parts, ptOf, chunks);
  emitPrintTexts(parts.texts, origin, scale, rect, flipY, chunks);
  // Railings (v95): rail outline and posts (planPrint.ts railingsPrint).
  emitPrintStrokes(railingsPrint(m, view, levelId, reno), ptOf, chunks);
  for (const t of terrainsOnLevel(m, levelId, hiddenLayerMap(resolveViewSettings(view, m)))) {
    const a = resolveTerrainAppearance(m, t, reno);
    emitClosedLoop(t.boundary.map((p) => [p[0], p[1]] as Vec2), a, origin, scale, rect, flipY, chunks);
    // Mesh-void rims print in the boundary's outline style, like the canvas.
    for (const h of t.holes ?? [])
      emitClosedLoop(h.map((p) => [p[0], p[1]] as Vec2), a, origin, scale, rect, flipY, chunks);
  }
  // Site setback lines (v93), dashed and captioned.
  const setbacks = siteSetbackPrint(m, view, levelId, reno);
  emitPrintStrokes(setbacks, ptOf, chunks);
  emitPrintTexts(setbacks.texts, origin, scale, rect, flipY, chunks);

  // Annotations (V16): dimensions, text, schedules, area labels, tags —
  // flattened by core annoPrint (same value derivation as the canvas) and
  // placed like any other plan content, so crops clip them identically.
  const annos = annotationPrintSet(m, view, levelId, { issueBySheet: plan.issueBySheet });
  // Filled marks (v84: elevation marker pointers).
  for (const f of annos.fills) {
    const d = f.ring
      .map((p, i) => {
        const [x, y] = placeModelPointOnPaper(p, origin, scale, rect);
        return `${i === 0 ? 'M' : 'L'}${x.toFixed(3)} ${flipY(y).toFixed(3)}`;
      })
      .join('');
    chunks.push(`<path d="${d}Z" fill="${f.color}" stroke="none"/>`);
  }
  // Framed text box outlines (v112), with their notes: over the backgrounds, under the leaders.
  emitPrintStrokes(textBoxFramePrint(m, view, levelId, reno, scale), ptOf, chunks);
  for (const l of annos.lines) {
    const [x1, y1] = placeModelPointOnPaper(l.a, origin, scale, rect);
    const [x2, y2] = placeModelPointOnPaper(l.b, origin, scale, rect);
    chunks.push(
      `<path d="M${x1.toFixed(3)} ${flipY(y1).toFixed(3)}L${x2.toFixed(3)} ${flipY(y2).toFixed(3)}" stroke="${l.color}" stroke-width="${l.weight}" fill="none"/>`,
    );
  }
  emitPrintTexts(annos.texts, origin, scale, rect, flipY, chunks);
  stack.above.forEach(emitUnit);
};

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Paper-mm marks (scale bar, north point; G20) as SVG chunks, y flipped to
 * the page's y-down frame. The screen sheet draws the same string.
 */
export const paperMarksSvg = (marks: PaperMarks, pageH: number): string[] => {
  const out: string[] = [];
  const P = (p: Vec2) => `${p[0].toFixed(3)} ${(pageH - p[1]).toFixed(3)}`;
  for (const fl of marks.fills) out.push(`<path d="M${fl.ring.map(P).join('L')}Z" fill="${fl.color}" stroke="none"/>`);
  for (const l of marks.lines) out.push(`<path d="M${P(l.a)}L${P(l.b)}" stroke="${l.color}" stroke-width="${l.weight}" fill="none"/>`);
  for (const t of marks.texts) {
    const anchor = t.anchor === 'start' ? '' : ` text-anchor="${t.anchor}"`;
    out.push(
      `<text x="${t.at[0].toFixed(3)}" y="${(pageH - t.at[1]).toFixed(3)}"${anchor} font-size="${t.height}" fill="${t.color}">${esc(t.text)}</text>`,
    );
  }
  return out.length ? [`<g class="drawing-marks">`, ...out, `</g>`] : out;
};

/**
 * Serialise a sheet to a standalone SVG document string (paper-mm units).
 * `masters` (optional) resolves `sheet.masterId` → the master's page size +
 * model, whose content renders 1:1 under the viewports with autotext resolved
 * for THIS layout; absent / dangling falls back to the legacy title block.
 */
export const sheetToSvg = (
  m: SceneModel,
  sheetId: Id,
  masters?: Record<Id, MasterRef>,
  sectionBeyond?: Record<Id, Float32Array>,
  opts: SheetRenderOptions = {},
): string => {
  const sheet: Sheet | undefined = m.sheets[sheetId];
  if (!sheet) return '';
  const master = sheetMaster(sheet, masters);
  const size = effectiveSheetSize(sheet, masters);
  const page = PAPER_SIZES_MM[size];
  const chunks: string[] = [];
  chunks.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${page.width}mm" height="${page.height}mm" viewBox="0 0 ${page.width} ${page.height}" font-family="${cssFontFamily({})}">`,
  );
  chunks.push(`<rect x="0" y="0" width="${page.width}" height="${page.height}" fill="#ffffff"${sheet.pageBorder === false ? '' : ' stroke="#1e293b" stroke-width="0.4"'}/>`); // v110: pageBorder

  if (master) {
    const layoutNumber = sheetNumberOf(m, sheet);
    const issue = opts.issueBySheet?.[sheet.id] ?? opts.issue;
    emitMasterSvg(master.model, page.height, layoutResolver(m, sheet, layoutNumber, size, issue, master.model), chunks);
  }

  for (const vp of Object.values(sheet.viewports)) {
    chunks.push(...drawingSvgChunks(m, sheet, vp, page.height, opts.items, sectionBeyond, { paper: size }, opts));
  }

  // Legacy title block — only for master-less sheets (the master IS the titleblock).
  if (master) {
    chunks.push(`</svg>`);
    return chunks.join('');
  }
  return legacyTitleBlockSvg(m, sheet, page, opts.issueBySheet?.[sheet.id] ?? opts.issue, chunks);
};

/**
 * One drawing as SVG chunks (paper-mm, y-down): its clip, frame, content and
 * its title line below the frame. Shared by the exporter and the on-screen
 * sheet (2D drawings draw on screen through this same string, A4), so screen
 * and print cannot disagree. Empty when the view or the 2D drawing is gone.
 */
export const drawingSvgChunks = (
  m: SceneModel,
  sheet: Sheet,
  vp: Viewport,
  pageH: number,
  items?: ItemDrawings,
  sectionBeyond?: Record<Id, Float32Array>,
  parts: { frame?: boolean; title?: boolean; paper?: PaperSize; marks?: boolean } = {},
  plan: PlanPrintOptions = {},
): string[] => {
  const chunks: string[] = [];
  const frame = parts.frame ?? true;
  const showTitle = parts.title ?? true;
  // A schedule (v111): its table in paper mm inside its live frame.
  if (vp.scheduleId) {
    const set = scheduleDrawingPrintSet(m, vp, plan.issueBySheet, sheet);
    if (!set) return chunks;
    const r = scheduleDrawingRect(m, vp);
    if (frame) chunks.push(`<rect x="${r.x}" y="${pageH - (r.y + r.h)}" width="${r.w}" height="${r.h}" fill="none" stroke="#94a3b8" stroke-width="0.3"/>`);
    emitAnnoSet(set, (p) => [p[0], p[1]], (y) => pageH - y, chunks);
    return chunks;
  }
  const d = resolveDrawing(m, sheet, vp, items);
  if (!d) return chunks;
  // Scale bar and north point (G20), drawn over the frame, unclipped.
  const marks = () => {
    if (parts.marks ?? true) chunks.push(...paperMarksSvg(drawingMarks(m, sheet, vp, items), pageH));
  };
  const { view, origin, into } = d;
  const scale = viewScaleOf(view, d.model);
  const r = vp.sheetRect;
  const svgY = pageH - (r.y + r.h);
  const clipId = `clip-${vp.id}`;
  const title = showTitle ? drawingTitleLine(m, sheet, vp, items, ' · ', parts.paper) : null;
  const titleDy = TITLE_LINE_STEP * titleLineIndex(m, sheet, vp);
  const content = () => {
    // A 3D view as a picture (v129) prints that alone.
    if (pictureViewOf(m, vp)) {
      chunks.push(pictureSvg(m, vp, pageH));
      return;
    }
    // Image references (G30), then the vector underlays (DXF, vector PDF), sit
    // under the drawing's linework, each image in its own crop: a 2D drawing's
    // own, and on a plan the model's (the plan canvas draws them). A PDF fill may be opaque.
    const images = d.item ? (d.item.images ?? []) : view.kind === 'plan' ? planImagePrints(d.model) : [];
    if (origin) for (const img of images) emitImageSvg(img, origin, scale, r, pageH, `${clipId}-${img.id}`, chunks);
    if (d.item && origin) for (const u of d.item.underlays) emitUnderlaySvg(u, origin, scale, r, pageH, chunks);
    emitViewport(d.model, view, into.rect, pageH, chunks, sectionBeyond, into.origin ?? undefined, plan);
  };
  // The drawing's boundary IS its frame: the crop polygon when cropped
  // (clip + frame + label anchor all come from it), else the placed rect.
  const boundary = origin ? viewportBoundaryPaperRings(d.model, view, vp, origin) : null;
  if (boundary) {
    let path = '';
    for (const ring of boundary) {
      if (ring.length < 3) continue;
      ring.forEach((p, i) => {
        path += `${i === 0 ? 'M' : 'L'}${p[0].toFixed(3)} ${(pageH - p[1]).toFixed(3)}`;
      });
      path += 'Z';
    }
    const bb = ringsPaperBounds(boundary);
    chunks.push(`<clipPath id="${clipId}" clip-rule="evenodd"><path d="${path}"/></clipPath>`);
    if (frame) chunks.push(`<path d="${path}" fill="none" stroke="#94a3b8" stroke-width="0.3"/>`);
    chunks.push(`<g clip-path="url(#${clipId})">`);
    content();
    chunks.push(`</g>`);
    marks();
    // Title BELOW the drawing (drafting convention): the frame interior is
    // drawing content — an inside label collides with frame-anchored RL
    // datum text whenever a storey sits near the frame bottom (V15).
    if (title)
      chunks.push(
        `<text x="${(bb.min[0] + 1).toFixed(3)}" y="${(pageH - bb.min[1] + TITLE_LINE_OFFSET + titleDy).toFixed(3)}" font-size="${DRAWING_TITLE_SIZE}" fill="#64748b">${esc(title)}</text>`,
      );
  } else {
    chunks.push(`<clipPath id="${clipId}"><rect x="${r.x}" y="${svgY}" width="${r.w}" height="${r.h}"/></clipPath>`);
    if (frame) chunks.push(`<rect x="${r.x}" y="${svgY}" width="${r.w}" height="${r.h}" fill="none" stroke="#94a3b8" stroke-width="0.3"/>`);
    chunks.push(`<g clip-path="url(#${clipId})">`);
    content();
    chunks.push(`</g>`);
    marks();
    if (title)
      chunks.push(
        `<text x="${r.x + 1}" y="${svgY + r.h + TITLE_LINE_OFFSET + titleDy}" font-size="${DRAWING_TITLE_SIZE}" fill="#64748b">${esc(title)}</text>`,
      );
  }
  return chunks;
};

/**
 * An image reference on paper (G30): the embedded file as an `<image>` under
 * the placement's affine transform (its top-left pixel corner is the local
 * point (0, height)), clipped to the visible region (crop and holes, even-odd).
 */
const emitImageSvg = (
  u: ImageUnderlayPrint,
  origin: Vec2,
  scale: number,
  rect: PaperRect,
  pageH: number,
  clipId: string,
  chunks: string[],
): void => {
  const { width: w, height: h } = u.image;
  if (!(w > 0 && h > 0)) return;
  let d = '';
  for (const ring of imageVisibleRings(u)) {
    ring.forEach((p, i) => {
      const [x, y] = placeModelPointOnPaper(p, origin, scale, rect);
      d += `${i === 0 ? 'M' : 'L'}${x.toFixed(3)} ${(pageH - y).toFixed(3)}`;
    });
    d += 'Z';
  }
  const { o, ex, ey } = imagePaperFrame(u, origin, scale, rect);
  // Image space is y-down from the top-left pixel; paper is y-up, the page y-down.
  const a = ex[0] / w;
  const b = -ex[1] / w;
  const c = -ey[0] / h;
  const dd = ey[1] / h;
  const e = o[0] + ey[0];
  const f = pageH - (o[1] + ey[1]);
  const m = [a, b, c, dd, e, f].map((n) => Number(n.toFixed(6))).join(' ');
  const opacity = u.opacity < 1 ? ` opacity="${u.opacity}"` : '';
  chunks.push(`<clipPath id="${clipId}"><path d="${d}" clip-rule="evenodd"/></clipPath>`);
  chunks.push(
    `<g clip-path="url(#${clipId})"${opacity}><image xmlns:xlink="http://www.w3.org/1999/xlink" href="data:${u.image.mime};base64,${u.image.data}" xlink:href="data:${u.image.mime};base64,${u.image.data}" width="${w}" height="${h}" preserveAspectRatio="none" transform="matrix(${m})"/></g>`,
  );
};

/** Print colour for DXF linework on white paper: near-white pens (DXF colour 7) print dark. */
export const paperInk = (hex: string): string => {
  const h = hex.replace('#', '');
  if (h.length !== 6) return hex;
  const n = parseInt(h, 16);
  const lum = (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
  return lum > 0.85 ? '#1e293b' : hex;
};

/** Paper pen for DXF underlay linework (mm). */
export const UNDERLAY_PEN = 0.13;
/** The thinnest paper pen an underlay line with a width of its own prints at (mm). */
export const UNDERLAY_MIN_PEN = 0.05;

/** Paper pen (mm) of an underlay line: its model-mm weight at the drawing's scale, else the underlay pen. */
export const underlayPaperPen = (weight: number | undefined, scale: number): number =>
  weight == null || !(scale > 0) ? UNDERLAY_PEN : Math.max(UNDERLAY_MIN_PEN, weight / scale);
/** DXF text height is the cap height; a font size is the em (~1/0.71 of it), as on the canvas. */
export const DXF_CAP_RATIO = 0.71;

/**
 * A 2D drawing's vector underlay on paper (A4): its fills in paint order,
 * its polylines (one `<g>` per colour and pen) and its labels, placed through
 * the same scale chain as the plan content of the drawing. `scale` is the
 * drawing's scale denominator: a model-mm pen over it is paper mm.
 */
const emitUnderlaySvg = (
  u: UnderlayPrint,
  origin: Vec2,
  scale: number,
  rect: PaperRect,
  pageH: number,
  chunks: string[],
): void => {
  const pt = (p: Vec2) => {
    const [x, y] = placeModelPointOnPaper(p, origin, scale, rect);
    return [x, pageH - y] as const;
  };
  // Fills first, one even-odd path each, in the file's paint order. A fill
  // keeps its own colour (no paper ink mapping): a white mask prints white.
  for (const fl of u.fills ?? []) {
    let d = '';
    for (const ring of fl.rings) {
      if (ring.length < 3) continue;
      ring.forEach((p, i) => {
        const [x, y] = pt(p);
        d += `${i === 0 ? 'M' : 'L'}${x.toFixed(3)} ${y.toFixed(3)}`;
      });
      d += 'Z';
    }
    const op = fl.opacity != null && fl.opacity < 1 ? ` fill-opacity="${fl.opacity}"` : '';
    if (d) chunks.push(`<path d="${d}" fill="${fl.color}"${op} fill-rule="evenodd" stroke="none"/>`);
  }
  // Lines, one `<g>` per colour and paper pen.
  const byPen = new Map<string, { ink: string; pen: number; ds: string[] }>();
  for (const l of u.lines) {
    if (l.points.length < 2) continue;
    const ink = paperInk(l.color);
    const pen = Number(underlayPaperPen(l.weight, scale).toFixed(3));
    let d = '';
    l.points.forEach((p, i) => {
      const [x, y] = pt(p);
      d += `${i === 0 ? 'M' : 'L'}${x.toFixed(3)} ${y.toFixed(3)}`;
    });
    const key = `${ink}|${pen}`;
    const b = byPen.get(key) ?? { ink, pen, ds: [] };
    b.ds.push(d);
    byPen.set(key, b);
  }
  for (const { ink, pen, ds } of byPen.values())
    chunks.push(`<g stroke="${ink}" stroke-width="${pen}" fill="none"><path d="${ds.join('')}"/></g>`);
  for (const t of u.texts) {
    const [x, y] = pt(t.at);
    const size = t.height / scale / DXF_CAP_RATIO;
    if (!(size > 0.2)) continue; // too small to read on paper
    const anchor = t.anchorX === 'center' ? ' text-anchor="middle"' : t.anchorX === 'right' ? ' text-anchor="end"' : '';
    const base = t.anchorY === 'top' ? ' dominant-baseline="hanging"' : t.anchorY === 'middle' ? ' dominant-baseline="central"' : '';
    const rot = t.rotation ? ` transform="rotate(${((-t.rotation * 180) / Math.PI).toFixed(2)}, ${x.toFixed(3)}, ${y.toFixed(3)})"` : '';
    chunks.push(
      `<text x="${x.toFixed(3)}" y="${y.toFixed(3)}"${anchor}${base}${rot} font-size="${size.toFixed(3)}" fill="${paperInk(t.color)}">${esc(t.text)}</text>`,
    );
  }
};

/** The legacy title-block strip (master-less sheets), closing the document. */
const legacyTitleBlockSvg = (
  m: SceneModel,
  sheet: Sheet,
  page: { width: number; height: number },
  issue: IssueTextContext | undefined,
  chunks: string[],
): string => {
  const strip = titleStripRect(page, sheet);
  const tbX = strip.x;
  const tbY = page.height - strip.y - strip.h;
  chunks.push(`<rect x="${tbX}" y="${tbY}" width="${strip.w}" height="${strip.h}" fill="none" stroke="#1e293b" stroke-width="0.4"/>`);
  for (const l of plainTitleStripLines(m, sheet, issue))
    chunks.push(
      `<text x="${tbX + 4}" y="${tbY + l.y}" font-size="${l.size}" fill="${l.heading ? '#1e293b' : '#64748b'}">${esc(l.text)}</text>`,
    );

  chunks.push(`</svg>`);
  return chunks.join('');
};
