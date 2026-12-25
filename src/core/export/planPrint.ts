/**
 * Plan print primitives (G13, print parity): everything a plan drawing shows
 * beyond its edges, walls, stairs, terrain outline and annotations, flattened
 * into neutral FILLS, STROKES and TEXTS that both sheet emitters (svg.ts,
 * pdf.ts) draw verbatim, the way annoPrint.ts does for annotations.
 *
 * - **Edges** with group instances placed: a group's member edges are stored
 *   in its local frame and drawn once per instance through its transform.
 * - **Underlay** (drawn before the linework): plan fills and filled regions
 *   (background and hatch), material hatches of solids, hidden-line
 *   projections of revolves, sweeps, lofts, tilted extrusions and imported
 *   models (computed by the caller, which owns the HLR engine), and, when
 *   the caller prints the plan cut, the cut poché over the fills, the dashed
 *   outlines of solids above the cut and the heavy cut outline.
 *
 * Terrain contours and spot levels do not print: the canvas shows them only
 * inside an entered terrain, as editing handles.
 *
 * Region selection and paint come from the same core helpers the canvas uses
 * (fillRegions.ts, planCutJobs.ts, planProjection.ts), so print and screen
 * cannot disagree. Geometry is model mm (the emitters place it like all other
 * plan content); weights and text heights are paper mm. Colours are opaque:
 * a translucent canvas fill is pre-blended onto white paper, which prints the
 * same and keeps SVG and PDF identical (PDF has no simple alpha).
 */
import type { SceneModel, Id, View, Edge, Group, Lamp, Plant, PlantingArea } from '../types';
import type { Vec2 } from '../geometry/vec2';
import type { LineChain } from '../geometry/chains';
import { applyTransform, type Transform } from '../geometry/transform';
import { edgeIdsOnLevel, hiddenLayerEdgeIds, isShownOnLevel, isTextOnLevel, buildLevelIndex } from '../model';
import { groupEdgeIds, groupEdgeIdsOnLevel, isGroupHidden } from '../group';
import { resolveAppearance, resolveStairStroke, type ResolvedAppearance } from '../appearance/resolve';
import { isLayerHidden } from '../model';
import { railingOnStorey, railingPlan, railingsOf } from '../railings';
import { isRoofPlanView } from '../roofs/roofPlan2d';
import { paperDashArray } from '../appearance/lineType';
import { blendHexColors } from '../appearance/hatch';
import { isRenoHidden, renoStyle, statusOf, type RenoContext } from '../renovation';
import { hiddenLayerMap, resolveViewSettings, viewScaleOf } from '../doc/viewSettings';
import { showsWallSkins } from '../wall/wallTypes';
import { planCutWallSkins, SKIN_LINE_WEIGHT, SKIN_CORE_LINE_WEIGHT } from '../wall/skins';
import {
  collectFillRegions,
  collectGroupFillRegions,
  fillPaintOf,
  materialHatches,
  groupMaterialHatches,
  MATERIAL_HATCH_OPACITY,
  type FillRegion,
} from '../appearance/fillRegions';
import { planRangeAreas, cutAndBelowMeshes, seamSpansAtCut, meshZRange, OVERHEAD_EPS } from '../view/planCut';
import type { MeshData } from '../mesh/extrude';
import type { CutRegion } from '../geometry/meshSection';
import { CUT_JOINT_WEIGHT, cutLineWeight, cutPenLines } from '../view/cutPen';
import { tessellateEdgePoints } from '../geometry/arc';
import { planCutJobs, planCutPieces, planCutPieceCut } from '../view/planCutJobs';
import { planProjectionJobs, type ProjectionRenoLook } from '../view/planProjection';
import { dimensionPrintSet, textNotePrintSet, type AnnoPrintSet, type AnnoPrintText } from './annoPrint';
import { hiddenTextBoxEdgeIds, textBoxOutlineEdgeIds } from '../text/textBox';
import { annoStack, annoStackOn, stackedElements, type StackRef } from '../view/annoStack';
import { annoShownInView, hostOf } from '../annotation/viewHost';
import { filledRegionRings, profileRing } from '../model';
import { shadowPlanPrint } from './shadowPrint';
import { setbackLines, SETBACK_INK, SETBACK_WEIGHT, SETBACK_DASH, SETBACK_TEXT_HEIGHT } from '../site/envelope';
import type { SectionEnvelope } from '../view/sectionEnvelope';
import { edgesUnderStairs, hatchesUnderStairs, projectionUnderStairs, stairCovers, type StairCover } from '../view/stairCover';
import { drawsPlanSymbol, groupPlanSymbolPaths, type SymbolPaths } from '../objectTypes/planSymbol';
import { plantSymbol } from '../planting/plantBody';
import { lampSymbol } from '../lamp/plan';
import { plantingAreaPlan, PLANTING_PLAN_FILL, PLANTING_PLAN_INK, PLANTING_PLAN_OPACITY } from '../planting/areaPlan';
import { plantingAreaM2 } from '../planting/scatter';
import type { IssueTextContext } from '../layout/sheetText';

/** A filled area: outer ring and holes (even-odd), one opaque colour. */
export interface PrintFill {
  rings: Vec2[][];
  color: string;
  /** The element the fill belongs to (a fill region's owner), when known: the DXF writer names its layer from it. */
  id?: Id;
  /** A text background (v106): paper white, which the DXF writer keeps white (ACI 255). */
  paper?: boolean;
}

/** A set of segments at one pen: colour, paper-mm weight and paper-mm dash (null = solid). */
export interface PrintStroke {
  segments: [Vec2, Vec2][];
  /** The same segments joined where they meet: drawn instead of them, so a dash runs on over the joints. */
  chains?: LineChain[];
  color: string;
  weight: number;
  dash: number[] | null;
  /** The element the strokes belong to (a fill region's hatch), when known. */
  id?: Id;
}

export interface PlanPrintLayer {
  fills: PrintFill[];
  strokes: PrintStroke[];
  texts: AnnoPrintText[];
}

/**
 * What a plan prints under its linework ({@link planUnderlayPrint}).
 * `belowAt` is the index in `fills` where the stack units behind the model
 * go (v106): after the fills, before the cut poché.
 */
export interface PlanUnderlay extends PlanPrintLayer {
  belowAt: number;
}

/** One stacked element's print (v106): fills, then strokes, then texts, in that order. */
export interface PrintUnit extends PlanPrintLayer {
  ref: StackRef;
}

/** What a printing caller adds to plan drawings (SheetRenderOptions carries it). */
export interface PlanPrintOptions {
  /** Print plans as the plan cut draws them (View ▸ Plan Cut): cut poché under a heavy outline. */
  planCut?: boolean;
  /**
   * Hidden-line plan projections by job id (`projectionJobMeshes`), each in
   * its job's own frame: flat `[x0,y0,x1,y1, ...]`. Absent = not printed.
   */
  planProjections?: Record<Id, Float32Array>;
  /** The view is a roof plan (v87): no cut, and the walls print dashed with no poché. */
  roofPlan?: boolean;
  /**
   * The 3D views' visible edges by view id: the hidden-line block's stride-4
   * segments over `view3dHlrMeshes`. Absent = a 3D view prints an empty frame.
   */
  view3d?: Record<Id, Float32Array>;
  /** Each issued sheet's current revision, for the drawing index schedule (v103). */
  issueBySheet?: Record<Id, IssueTextContext>;
}

/**
 * Whether a plan draws the fill region of element `id` (the canvas's Fills2D
 * and the sheet print share this rule). Under the plan cut a solid's footprint
 * fill (extrusion face, wall band) stands down. A roof plan has no cut and
 * draws its walls dashed, so only the wall fills stand down there.
 */
/**
 * Whether a fill region belongs to the building model (a wall or a solid):
 * with a display order on (v106), the elements sent behind the model draw
 * under these fills, on the canvas and in print.
 */
export const isModelFillOwner = (m: Pick<SceneModel, 'walls' | 'extrusions'>, id: Id): boolean => !!m.walls[id] || !!m.extrusions[id];

export const planFillKept = (m: Pick<SceneModel, 'walls' | 'extrusions'>, id: Id, opts: PlanPrintOptions): boolean =>
  opts.roofPlan ? !m.walls[id] : !opts.planCut || (!m.extrusions[id] && !m.walls[id]);

/** Whether a plan draws material hatches: not under the plan cut, always on a roof plan (it has no cut). */
export const planHatchesShown = (opts: PlanPrintOptions): boolean => !!opts.roofPlan || !opts.planCut;

/** One plan edge ready to print: a world-frame copy of the edge and its resolved pen. */
export interface PlanPrintEdge {
  edge: Edge;
  a: ResolvedAppearance;
}

const PAPER = '#ffffff';
/** A translucent canvas colour as it prints on white paper. */
const onPaper = (color: string, opacity: number): string => (opacity >= 1 ? color : blendHexColors(PAPER, color, opacity));

/** Paper-mm weight of hatch lines (the canvas draws them 0.8 px). */
export const HATCH_PRINT_WEIGHT = 0.13;
/** Paper-mm weight of projected (hidden-line) linework, as a section's beyond lines. */
export const PROJECTION_PRINT_WEIGHT = 0.18;
export const PROJECTION_INK = '#475569';
/** Plan cut: poché without a material colour, and the heavy cut line. */
export const PLAN_CUT_POCHE = '#aab6c4';
export const PLAN_CUT_LINE = '#0f172a';
export { CUT_JOINT_WEIGHT, cutLineWeight };

const place = (t: Transform | undefined) => (p: Vec2): Vec2 => (t ? applyTransform(t, p) : p);
const isIdentity = (t: Transform): boolean => t.position[0] === 0 && t.position[1] === 0 && t.rotation === 0;

/** A group's transform, or undefined when it is the identity. */
const groupPlace = (g: Group): Transform | undefined => (isIdentity(g.transform) ? undefined : g.transform);

/** Where a solid stands against the plan cut: crossing it, wholly above it, or past the view range top. */
export type PlanCutRole = 'cut' | 'above' | 'beyond';

/**
 * Each extrusion's place against storey `levelId`'s cut (the level's own view
 * range): `cut` when it crosses the cut height, `above` when it lies wholly
 * between the cut and the top, `beyond` when it starts at or over the top.
 * A solid wholly below the cut has no entry.
 */
export const planCutSolidRoles = (m: SceneModel, view: View, levelId: Id): Map<Id, PlanCutRole> => {
  const hidden = hiddenLayerMap(resolveViewSettings(view, m));
  const range = planRangeAreas(m, levelId, view.cutHeight)[0].range;
  const z = new Map<Id, { min: number; max: number }>();
  for (const job of planCutJobs(m, hidden, levelId)) {
    const exId = job.id.split('#')[0].split('/').pop()!;
    if (!m.extrusions[exId]) continue;
    for (const mesh of job.meshes) {
      const r = meshZRange(mesh);
      if (!r) continue;
      const cur = z.get(exId);
      z.set(exId, cur ? { min: Math.min(cur.min, r.min), max: Math.max(cur.max, r.max) } : r);
    }
  }
  const out = new Map<Id, PlanCutRole>();
  for (const [id, r] of z) {
    if (r.min >= range.topZ - OVERHEAD_EPS) out.set(id, 'beyond');
    else if (r.min >= range.cutZ - OVERHEAD_EPS) out.set(id, 'above');
    else if (r.max > range.cutZ + OVERHEAD_EPS) out.set(id, 'cut');
  }
  return out;
};

/** What a plan prints of its edges, with the plan cut on or off. */
export interface PlanPrintEdgeOptions {
  /**
   * The plan cut rule of the canvas (Edges2D): a solid's outline stands down
   * when the solid crosses the cut (its poché and heavy outline draw it) or
   * lies above it. A solid wholly below the cut keeps its outline, standing in
   * for the below-cut projection print does not compute. A renovation
   * override keeps the outline, as on screen.
   */
  planCut?: boolean;
}

/** A plan edge with the extrusion whose outline it is (if any). */
interface OwnedPrintEdge extends PlanPrintEdge {
  solidId?: Id;
  /** Whether a renovation override keeps this edge's outline under the plan cut. */
  keep: boolean;
}

/** The stairs of a printed plan as covers: they hide what lies under them, as on the canvas (stairCover.ts). */
export const printStairCovers = (m: SceneModel, view: View, levelId: Id, reno: RenoContext | null): StairCover[] =>
  stairCovers(m, levelId, { hidden: hiddenLayerMap(resolveViewSettings(view, m)), reno, cutHeight: view.cutHeight });

/** Every plan edge of the storey with its owning extrusion, before the plan cut rule. */
const ownedPlanEdges = (m: SceneModel, view: View, levelId: Id, reno: RenoContext | null): OwnedPrintEdge[] => {
  const hidden = hiddenLayerMap(resolveViewSettings(view, m));
  const hiddenEdges = hiddenLayerEdgeIds(m, hidden);
  const owner = new Map<Id, Id>();
  for (const ex of Object.values(m.extrusions))
    for (const pid of [ex.outerProfileId, ...(ex.holeProfileIds ?? [])])
      for (const e of m.profiles[pid]?.edgeIds ?? []) owner.set(e, ex.id);
  const keepSolid = (id: Id | undefined): boolean => !!id && !!renoStyle(statusOf(m.extrusions[id]), reno);
  const groups = Object.values(m.groups);
  const grouped = new Set<Id>();
  for (const g of groups) for (const id of groupEdgeIds(m, g.id)) grouped.add(id);
  // With a display order (v106) polyline and region outlines print in their stack units.
  const stacked = annoStackOn(m) ? stackedElements(m).edges : null;
  // A text box outline (v112) prints with its note, over the note's background
  // ({@link textBoxFramePrint}, or its stack unit), or not at all with the frame off.
  const boxes = textBoxOutlineEdgeIds(m);
  const covers = printStairCovers(m, view, levelId, reno);
  const out: OwnedPrintEdge[] = [];
  for (const id of edgeIdsOnLevel(m, levelId)) {
    const e = m.edges[id];
    if (!e || grouped.has(id) || hiddenEdges.has(id) || stacked?.has(id) || boxes.has(id)) continue;
    const a = resolveAppearance(m, e.id, view, reno);
    const solidId = owner.get(id);
    if (!a.hidden) for (const edge of edgesUnderStairs(m, [e], covers, undefined, owner)) out.push({ edge, a, solidId, keep: keepSolid(solidId) });
  }
  for (const g of groups) {
    if (isGroupHidden(g, hidden) || isRenoHidden(g, reno)) continue;
    // An object with its own plan symbol prints that instead ({@link planSymbolPrint}).
    if (drawsPlanSymbol(g)) continue;
    const renoColor = renoStyle(statusOf(g), reno)?.color;
    const t = g.transform;
    for (const id of groupEdgeIdsOnLevel(m, g.id, levelId)) {
      const e = m.edges[id];
      if (!e || hiddenEdges.has(id)) continue;
      const a = resolveAppearance(m, e.id, view);
      if (a.hidden) continue;
      const solidId = owner.get(id);
      for (const part of edgesUnderStairs(m, [e], covers, t, owner))
        out.push({
          edge: { ...part, start: applyTransform(t, part.start), end: applyTransform(t, part.end) },
          a: renoColor ? { ...a, color: renoColor } : a,
          solidId,
          keep: !!renoColor || keepSolid(solidId),
        });
    }
  }
  return out;
};

/**
 * The plan edges a view prints on `levelId`, each with its resolved pen.
 * Top-level edges print as stored; each group instance prints its members'
 * edges (shown on this storey) through its transform, in its renovation
 * override colour when the filter overrides its status. A hidden-layer or
 * renovation-hidden group prints nothing. With `opts.planCut`, solids that
 * cross or lie above the cut drop their outline ({@link PlanPrintEdgeOptions}).
 */
export const planPrintEdges = (
  m: SceneModel,
  view: View,
  levelId: Id,
  reno: RenoContext | null,
  opts: PlanPrintEdgeOptions = {},
): PlanPrintEdge[] => {
  const all = ownedPlanEdges(m, view, levelId, reno);
  if (!opts.planCut) return all.map(({ edge, a }) => ({ edge, a }));
  const roles = planCutSolidRoles(m, view, levelId);
  return all.filter((e) => e.keep || !e.solidId || !roles.has(e.solidId)).map(({ edge, a }) => ({ edge, a }));
};

/** Overhead dash (paper mm), the canvas's overhead pattern. */
export const OVERHEAD_PRINT_DASH = [1.5, 1];

/**
 * Under the plan cut, the outlines of solids lying wholly above the cut (and
 * below the view range top) as dashed overhead lines, placed like the edges.
 * The canvas draws these solids as a dashed overhead projection.
 */
const overheadOutlines = (m: SceneModel, view: View, levelId: Id, reno: RenoContext | null): PrintStroke | null => {
  const roles = planCutSolidRoles(m, view, levelId);
  const segments: [Vec2, Vec2][] = [];
  for (const e of ownedPlanEdges(m, view, levelId, reno)) {
    if (e.keep || !e.solidId || roles.get(e.solidId) !== 'above') continue;
    const pts = tessellateEdgePoints(e.edge);
    for (let i = 0; i + 1 < pts.length; i++) segments.push([pts[i], pts[i + 1]]);
  }
  return segments.length ? { segments, color: PROJECTION_INK, weight: PROJECTION_PRINT_WEIGHT, dash: OVERHEAD_PRINT_DASH } : null;
};

/** Paint one fill region (bg + hatch) into the layer, placed by `t`. */
const pushFillRegion = (m: SceneModel, fr: FillRegion, t: Transform | undefined, out: PlanPrintLayer): void => {
  const paint = fillPaintOf(m, fr);
  const at = place(t);
  if (paint.bgColor) {
    out.fills.push({ rings: [fr.region.outer, ...fr.region.holes].map((r) => r.map(at)), color: onPaper(paint.bgColor, paint.opacity), id: fr.id });
  }
  if (paint.hatch.length) {
    out.strokes.push({
      segments: paint.hatch.map(([a, b]) => [at(a), at(b)]),
      color: onPaper(paint.hatchColor, Math.min(1, paint.opacity + 0.1)),
      weight: HATCH_PRINT_WEIGHT,
      dash: null,
      id: fr.id,
    });
  }
};

/** Dash (paper mm) of a renovation override look's line type, or null. */
const lookDash = (m: SceneModel, look: ProjectionRenoLook | undefined, scale: number): number[] | null => {
  const lt = look?.lineTypeId ? m.lineTypes[look.lineTypeId] : undefined;
  return lt ? paperDashArray(lt, scale) : null;
};

/** Flat `[x0,y0,x1,y1,...]` as placed segments. */
const flatSegments = (flat: ArrayLike<number>, at: (p: Vec2) => Vec2): [Vec2, Vec2][] => {
  const out: [Vec2, Vec2][] = [];
  for (let i = 0; i + 3 < flat.length; i += 4) out.push([at([flat[i], flat[i + 1]]), at([flat[i + 2], flat[i + 3]])]);
  return out;
};

/** A closed ring as segments. */
const ringSegments = (ring: Vec2[], at: (p: Vec2) => Vec2): [Vec2, Vec2][] =>
  ring.map((p, i) => [at(p), at(ring[(i + 1) % ring.length])] as [Vec2, Vec2]);

/**
 * The plan cut of storey `levelId` for print: per solid and view-range area,
 * the cut poché (material colour) and its heavy outline, the same cut the
 * canvas draws (planCutPieceCut). Stairs draw no poché (their plan symbol
 * prints). The below-cut and overhead projections are not in it.
 */
export const planCutPrint = (m: SceneModel, view: View, levelId: Id, scale = viewScaleOf(view, m)): PlanPrintLayer => {
  const hidden = hiddenLayerMap(resolveViewSettings(view, m));
  const out: PlanPrintLayer = { fills: [], strokes: [], texts: [] };
  const areas = planRangeAreas(m, levelId, view.cutHeight);
  const jobs = planCutJobs(m, hidden, levelId).filter((j) => !j.stairId);
  const outline: [Vec2, Vec2][] = [];
  const regions: CutRegion[] = [];
  /** Regions drawn by an outline of their own: a wall that runs on into the next one leaves its seams out. */
  const seamed = new Set<CutRegion>();
  const skinLines: [Vec2, Vec2][] = [];
  const coreLines: [Vec2, Vec2][] = [];
  const skinHatch: PrintStroke[] = [];
  // A typed wall (v96) fills skin by skin at 1:100 and larger.
  const skins = showsWallSkins(scale);
  for (const { job, area, clip } of planCutPieces(jobs, areas)) {
    const lower = cutAndBelowMeshes(job.meshes, area.range);
    if (lower.length === 0) continue;
    const atCut = job.hidden ? seamSpansAtCut(job.hidden, area.range.cutZ) : [];
    const cut = planCutPieceCut(lower, area, clip, atCut);
    const at = place(job.place ? { position: job.place.position, rotation: job.place.rotation } : undefined);
    const paint = skins && m.walls[job.id] ? planCutWallSkins(m, job.id, cut.regions, scale) : null;
    if (paint) {
      for (const f of paint.fills)
        for (const r of f.polys) out.fills.push({ rings: [r.outer, ...r.holes].map((ring) => ring.map(at)), color: f.color });
      for (const h of paint.hatch)
        skinHatch.push({ segments: h.segments.map(([a, b]) => [at(a), at(b)]), color: h.color, weight: HATCH_PRINT_WEIGHT, dash: null });
      skinLines.push(...paint.lines.map(([a, b]): [Vec2, Vec2] => [at(a), at(b)]));
      coreLines.push(...paint.coreLines.map(([a, b]): [Vec2, Vec2] => [at(a), at(b)]));
    } else {
      for (const r of cut.regions) out.fills.push({ rings: [r.outer, ...r.holes].map((ring) => ring.map(at)), color: job.color ?? PLAN_CUT_POCHE });
    }
    const placed = cut.regions.map((r): CutRegion => ({ outer: r.outer.map(at), holes: r.holes.map((h) => h.map(at)) }));
    regions.push(...placed);
    if (cut.outline) {
      outline.push(...flatSegments(cut.outline, at));
      for (const r of placed) seamed.add(r);
    }
    outline.push(...flatSegments(cut.chains, at));
  }
  // Where two cut bodies touch, the line they share is thin (cutPen.ts).
  const joints: [Vec2, Vec2][] = [];
  cutPenLines(regions, scale).forEach((lines, i) => {
    if (seamed.has(regions[i])) return;
    for (const { points, closed } of lines.outer) outline.push(...ringSegments(points, (p) => p).slice(0, closed ? undefined : -1));
    joints.push(...lines.joints);
  });
  out.strokes.push(...skinHatch);
  if (joints.length) out.strokes.push({ segments: joints, color: PLAN_CUT_LINE, weight: CUT_JOINT_WEIGHT, dash: null });
  if (skinLines.length) out.strokes.push({ segments: skinLines, color: PLAN_CUT_LINE, weight: SKIN_LINE_WEIGHT, dash: null });
  if (coreLines.length) out.strokes.push({ segments: coreLines, color: PLAN_CUT_LINE, weight: SKIN_CORE_LINE_WEIGHT, dash: null });
  if (outline.length) out.strokes.push({ segments: outline, color: PLAN_CUT_LINE, weight: cutLineWeight(scale), dash: null });
  return out;
};

/** Ink and paper-mm weight of the show-below underlay (a plan view's `showBelow`). */
export const SHOW_BELOW_INK = '#cbd5e1';
export const SHOW_BELOW_PRINT_WEIGHT = 0.2;

/** The storey directly below `levelId` by elevation, or null for the lowest. */
export const levelBelowId = (m: SceneModel, levelId: Id): Id | null => {
  const here = m.levels[levelId];
  if (!here) return null;
  const below = Object.values(m.levels)
    .filter((l) => l.elevation < here.elevation)
    .sort((a, b) => b.elevation - a.elevation)[0];
  return below?.id ?? null;
};

/** The edges of the storey below `levelId` as one faint stroke (null when there is none). */
export const showBelowPrint = (m: SceneModel, levelId: Id): PrintStroke | null => {
  const belowId = levelBelowId(m, levelId);
  if (!belowId) return null;
  const segments: [Vec2, Vec2][] = [];
  const unframed = hiddenTextBoxEdgeIds(m);
  for (const id of edgeIdsOnLevel(m, belowId)) {
    const e = m.edges[id];
    if (!e || unframed.has(id)) continue;
    const pts = tessellateEdgePoints(e);
    for (let i = 1; i < pts.length; i++) segments.push([pts[i - 1], pts[i]]);
  }
  return segments.length ? { segments, color: SHOW_BELOW_INK, weight: SHOW_BELOW_PRINT_WEIGHT, dash: null } : null;
};

/**
 * Everything a plan prints UNDER its linework: fills and filled regions,
 * material hatches, hidden-line projections (when supplied) and the plan cut
 * poché (when asked). With the plan cut on, a solid's footprint fill and
 * material hatch stand down, as on the canvas.
 */
export const planUnderlayPrint = (
  m: SceneModel,
  view: View,
  levelId: Id,
  reno: RenoContext | null,
  scale: number,
  opts: PlanPrintOptions = {},
): PlanUnderlay => {
  const hidden = hiddenLayerMap(resolveViewSettings(view, m));
  const out: PlanUnderlay = { fills: [], strokes: [], texts: [], belowAt: 0 };
  // With a display order (v106) polylines and filled regions print as stack units instead.
  const stacked = annoStackOn(m) ? stackedElements(m).owners : null;
  // A shadow diagram (v100, G21): the ground shadows go under everything else.
  const shadows = shadowPlanPrint(m, view, scale);
  out.fills.push(...shadows.fills);
  out.strokes.push(...shadows.strokes);
  // Planting areas (v124) lie on the ground, under everything built.
  const planting = plantingAreaPrint(m, levelId, reno, hidden);
  out.fills.push(...planting.fills);
  out.strokes.push(...planting.strokes);
  const cut = opts.planCut && !opts.roofPlan ? planCutPrint(m, view, levelId, scale) : null;
  const keep = (fr: FillRegion): boolean => planFillKept(m, fr.id, opts);

  // Show below (P7-T1): the storey below as a faint underlay, first in the stroke list.
  const below = view.showBelow && !opts.roofPlan ? showBelowPrint(m, levelId) : null;
  if (below) out.strokes.push(below);

  // Fills: top level, then each group instance in its frame.
  // With a display order the walls' and solids' fills are the model (v106):
  // they print after the units behind it, as the canvas draws them.
  const modelFills: FillRegion[] = [];
  for (const fr of collectFillRegions(m, levelId, reno, hidden)) {
    if (!keep(fr) || stacked?.has(fr.id)) continue;
    if (stacked && isModelFillOwner(m, fr.id)) modelFills.push(fr);
    else pushFillRegion(m, fr, undefined, out);
  }
  // A group's poché shows where the group does (Fills2D's rule).
  const levelIndex = buildLevelIndex(m);
  const shownGroups = Object.values(m.groups).filter(
    (g) => !isGroupHidden(g, hidden) && !isRenoHidden(g, reno) && isShownOnLevel(g, levelId, levelIndex),
  );
  for (const g of shownGroups)
    for (const fr of collectGroupFillRegions(m, g, reno, hidden)) if (keep(fr)) pushFillRegion(m, fr, groupPlace(g), out);
  // The stack units behind the model (v106) go here: over the fills, under the cut.
  out.belowAt = out.fills.length;
  for (const fr of modelFills) pushFillRegion(m, fr, undefined, out);
  // The cut poché after the fills: the canvas draws its band over them
  // (PlanCut2D's poché at renderOrder -1.8, the fills at -2).
  if (cut) out.fills.push(...cut.fills);

  const covers = printStairCovers(m, view, levelId, reno);
  // Material hatches (the canvas drops them under the plan cut).
  if (planHatchesShown(opts)) {
    const hatch = (segments: [Vec2, Vec2][], color: string) =>
      out.strokes.push({ segments, color: onPaper(color, MATERIAL_HATCH_OPACITY), weight: HATCH_PRINT_WEIGHT, dash: null });
    for (const h of hatchesUnderStairs(m, materialHatches(m, levelId, reno, hidden), covers)) hatch(h.segments, h.color);
    for (const g of shownGroups) {
      const at = place(groupPlace(g));
      for (const h of hatchesUnderStairs(m, groupMaterialHatches(m, g, reno, hidden), covers, groupPlace(g))) hatch(h.segments.map(([a, b]) => [at(a), at(b)]), h.color);
    }
  }

  // Hidden-line projections, from the caller's precomputed segments.
  const segs = opts.planProjections;
  if (segs) {
    // With the plan cut on, a placed object drawn as a projection (v108) prints every member's projection.
    const jobs = planProjectionJobs(m, { levelId, reno, hidden, cutOn: !!cut, cutHeight: view.cutHeight });
    const stroke = (all: Float32Array | undefined, meshes: MeshData[], t: (Transform & { baseZ?: number }) | undefined, look: ProjectionRenoLook | undefined) => {
      const flat = all && projectionUnderStairs(all, meshes, covers, t);
      if (!flat || flat.length < 4) return;
      out.strokes.push({
        segments: flatSegments(flat, place(t)),
        color: look?.color ?? PROJECTION_INK,
        weight: PROJECTION_PRINT_WEIGHT,
        dash: lookDash(m, look, scale),
      });
    };
    for (const j of jobs.top) stroke(segs[j.id], j.meshes, undefined, j.renoLook);
    for (const j of jobs.imported) stroke(segs[j.id], j.meshes, { position: j.position, rotation: j.rotation, baseZ: j.baseZ }, j.renoLook);
    for (const g of jobs.grouped) {
      const grp = m.groups[g.groupId];
      if (!grp) continue;
      for (const mbr of g.members) stroke(segs[mbr.id], mbr.meshes, groupPlace(grp), g.renoLook);
    }
  }

  if (cut) {
    const overhead = overheadOutlines(m, view, levelId, reno);
    if (overhead) out.strokes.push(overhead);
    out.strokes.push(...cut.strokes);
  }

  // Object plan symbols (v90) over the poché, as the canvas draws them.
  const sym = planSymbolPrint(m, view, levelId, reno);
  out.fills.push(...sym.fills);
  out.strokes.push(...sym.strokes);
  return out;
};

/** An annotation print set as a plan print layer: fills, then lines (chained per pen), then texts. */
const annoSetLayer = (set: AnnoPrintSet, ref: StackRef): PrintUnit => {
  const strokes: PrintStroke[] = [];
  for (const l of set.lines) {
    const last = strokes[strokes.length - 1];
    if (last && last.color === l.color && last.weight === l.weight) last.segments.push([l.a, l.b]);
    else strokes.push({ segments: [[l.a, l.b]], color: l.color, weight: l.weight, dash: null, id: ref.id });
  }
  return {
    ref,
    fills: set.fills.map((f) => ({ rings: [f.ring], color: f.color, id: ref.id, ...(f.paper ? { paper: true } : {}) })),
    strokes,
    texts: set.texts.map((t) => ({ ...t, id: ref.id })),
  };
};

/** The outline strokes of profiles `profileIds` at their resolved pens, one run per pen. */
const outlineStrokes = (m: SceneModel, view: View, profileIds: Id[], reno: RenoContext | null, scale: number, id: Id): PrintStroke[] => {
  const runs = new Map<string, PrintStroke>();
  for (const pid of profileIds)
    for (const eid of m.profiles[pid]?.edgeIds ?? []) {
      const e = m.edges[eid];
      if (!e) continue;
      const a = resolveAppearance(m, e.id, view, reno);
      if (a.hidden) continue;
      const key = `${a.color}|${a.weight}|${a.lineType.id}`;
      let run = runs.get(key);
      if (!run) runs.set(key, (run = { segments: [], color: a.color, weight: a.weight, dash: paperDashArray(a.lineType, scale), id }));
      const pts = tessellateEdgePoints(e);
      for (let i = 0; i + 1 < pts.length; i++) run.segments.push([pts[i], pts[i + 1]]);
    }
  return [...runs.values()];
};

/**
 * The framed text box outlines (v112) of the notes a plan prints, at their
 * pens. They print with the notes, not the plan linework: every emitter puts
 * them after the annotation fills (a note's background) and before the
 * annotation lines and texts, the order of a stacked note's unit. Each stroke
 * carries the outline's profile id, which the DXF writer names the note's
 * layer from. Empty with a display order on: the outlines print in their
 * notes' units ({@link annoStackPrint}).
 */
export const textBoxFramePrint = (m: SceneModel, view: View, levelId: Id, reno: RenoContext | null, scale: number): PlanPrintLayer => {
  const out: PlanPrintLayer = { fills: [], strokes: [], texts: [] };
  if (annoStackOn(m)) return out;
  const hidden = hiddenLayerMap(resolveViewSettings(view, m));
  const levelIndex = buildLevelIndex(m);
  // The notes `annotationPrintSet` prints: plan notes of this storey and view, on a shown layer.
  for (const a of Object.values(m.annotations)) {
    if (a.kind !== 'text' || !a.frame || !a.boxProfileId || hostOf(a)) continue;
    if (!annoShownInView(a, view.id) || !isTextOnLevel(a, levelId, levelIndex) || isLayerHidden(a.layerId, hidden)) continue;
    out.strokes.push(...outlineStrokes(m, view, [a.boxProfileId], reno, scale, a.boxProfileId));
  }
  return out;
};

/**
 * The stacked annotation elements of a plan in print (v106): one unit per
 * element, back to front, split at the model plane. `below` prints after the
 * plan's fills and before the cut poché; `above` after the annotations. Each
 * unit prints its fills (a fill's background, a text background), then its
 * strokes (hatch, outline, leaders, dimension lines), then its texts, so a
 * unit in front hides the one behind, as on the canvas. Empty unless the plan
 * has a display order ({@link annoStackOn}).
 */
export const annoStackPrint = (
  m: SceneModel,
  view: View,
  levelId: Id,
  reno: RenoContext | null,
  scale: number,
): { below: PrintUnit[]; above: PrintUnit[] } => {
  const out = { below: [] as PrintUnit[], above: [] as PrintUnit[] };
  if (!annoStackOn(m)) return out;
  const hidden = hiddenLayerMap(resolveViewSettings(view, m));
  for (const item of annoStack(m, levelId, reno, hidden, scale)) {
    const { ref } = item;
    let unit: PrintUnit | null = null;
    if (ref.kind === 'polyline' || ref.kind === 'region') {
      unit = { ref, fills: [], strokes: [], texts: [] };
      const p = ref.kind === 'polyline' ? m.profiles[ref.id] : null;
      const r = ref.kind === 'region' ? m.filledRegions[ref.id] : null;
      const el = p ?? r!;
      const fill = el.fillId && (!p || p.closed) ? m.fills[el.fillId] : undefined;
      if (fill) {
        const region = p ? { outer: profileRing(m, p.id), holes: [] } : filledRegionRings(m, ref.id);
        if (region.outer.length >= 3) pushFillRegion(m, { id: ref.id, region, fill, renoTint: renoStyle(statusOf(el), reno)?.fillColor }, undefined, unit);
      }
      unit.strokes.push(...outlineStrokes(m, view, p ? [p.id] : [r!.outerProfileId, ...r!.holeProfileIds], reno, scale, ref.id));
    } else {
      const a = m.annotations[ref.id];
      if (a && !annoShownInView(a, view.id)) continue; // bound to another plan view (A5)
      if (a?.kind === 'text') {
        unit = annoSetLayer(textNotePrintSet(m, a, scale), ref);
        // A framed text box (v112) prints its outline edges at their pens, under its leaders.
        // They carry the outline's profile id: the DXF writer puts them on the note's layer.
        if (a.frame && a.boxProfileId) unit.strokes.unshift(...outlineStrokes(m, view, [a.boxProfileId], reno, scale, a.boxProfileId));
      }
      else if (a?.kind === 'dimension') unit = annoSetLayer(dimensionPrintSet(m, a, scale), ref);
    }
    if (unit) (item.tier < 0 ? out.below : out.above).push(unit);
  }
  return out;
};

/** Plotted weight of a railing's rail outline and posts (paper mm). */
export const RAILING_PRINT_WEIGHT = 0.18;

/**
 * The railings a plan view prints on `levelId` (v95), as neutral strokes both
 * emitters draw: each railing's rail (or solid wall) outline and its posts, the
 * canvas symbol (Railings2D), at the pen-table default with the renovation look
 * applied. Railings on a layer the view hides, or hidden by its renovation
 * filter, are left out.
 */
export const railingsPrint = (m: SceneModel, view: View, levelId: Id, reno: RenoContext | null): PlanPrintLayer => {
  const out: PlanPrintLayer = { fills: [], strokes: [], texts: [] };
  // A roof plan draws the roofs and the storey's walls only.
  if (isRoofPlanView(view)) return out;
  const railings = railingsOf(m);
  if (railings.length === 0) return out;
  const hidden = hiddenLayerMap(resolveViewSettings(view, m));
  for (const r of railings) {
    if (isLayerHidden(r.layerId, hidden) || isRenoHidden(r, reno) || !railingOnStorey(m, r, levelId)) continue;
    const plan = railingPlan(m, r);
    if (!plan) continue;
    const pen = resolveStairStroke(m, {}, statusOf(r), reno);
    if (pen.hidden) continue;
    const segments: [Vec2, Vec2][] = [...plan.lines];
    for (const ring of plan.posts) for (let i = 0; i < ring.length; i++) segments.push([ring[i], ring[(i + 1) % ring.length]]);
    out.strokes.push({ segments, color: pen.color, weight: RAILING_PRINT_WEIGHT, dash: null });
  }
  return out;
};

/** Ink and paper-mm weight of object plan symbols (v90); the canvas draws them in the same ink. */
export const SYMBOL_INK = '#1f2937';
export const SYMBOL_PRINT_WEIGHT = 0.18;
/** Dash (paper mm) of a dashed symbol item, the overhead pattern. */
export const SYMBOL_PRINT_DASH = OVERHEAD_PRINT_DASH;

/** The plants a plan of storey `levelId` draws, largest crown first so a small plant shows over the tree above it. */
export const plantsOnPlan = (m: SceneModel, levelId: Id | null, hidden: Record<Id, boolean>, reno: RenoContext | null): Plant[] => {
  const index = buildLevelIndex(m);
  return Object.values(m.plants ?? {})
    .filter((p) => !isLayerHidden(p.layerId, hidden) && !isRenoHidden(p, reno) && (levelId === null || isShownOnLevel(p, levelId, index)))
    .sort((a, b) => b.spread - a.spread);
};

/** The lamps a plan of storey `levelId` draws. */
export const lampsOnPlan = (m: SceneModel, levelId: Id | null, hidden: Record<Id, boolean>, reno: RenoContext | null): Lamp[] => {
  const index = buildLevelIndex(m);
  return Object.values(m.lamps ?? {}).filter((l) => !isLayerHidden(l.layerId, hidden) && !isRenoHidden(l, reno) && (levelId === null || isShownOnLevel(l, levelId, index)));
};

/** The planting areas a plan of storey `levelId` draws, the largest first so a smaller one shows over it. */
export const plantingAreasOnPlan = (m: SceneModel, levelId: Id | null, hidden: Record<Id, boolean>, reno: RenoContext | null): PlantingArea[] => {
  const index = buildLevelIndex(m);
  return Object.values(m.plantingAreas ?? {})
    .filter((a) => !isLayerHidden(a.layerId, hidden) && !isRenoHidden(a, reno) && (levelId === null || isShownOnLevel(a, levelId, index)))
    .sort((a, b) => plantingAreaM2(b) - plantingAreaM2(a));
};

/** Paper-mm weight of the marks inside a planting area; its outline takes {@link SYMBOL_PRINT_WEIGHT}. */
export const PLANTING_MARK_WEIGHT = 0.1;

/** The planting areas of storey `levelId`: pale fill, marks, outline (`plantingAreaPlan`, which the canvas draws too). */
const plantingAreaPrint = (m: SceneModel, levelId: Id, reno: RenoContext | null, hidden: Record<Id, boolean>): PlanPrintLayer => {
  const out: PlanPrintLayer = { fills: [], strokes: [], texts: [] };
  for (const a of plantingAreasOnPlan(m, levelId, hidden, reno)) {
    const plan = plantingAreaPlan(a);
    const style = renoStyle(statusOf(a), reno);
    const color = style?.color ?? PLANTING_PLAN_INK;
    out.fills.push({ rings: plan.rings, color: onPaper(style?.fillColor ?? PLANTING_PLAN_FILL[a.kind], PLANTING_PLAN_OPACITY), id: a.id });
    if (plan.marks.length) out.strokes.push({ segments: plan.marks, color, weight: PLANTING_MARK_WEIGHT, dash: null, id: a.id });
    out.strokes.push({ segments: plan.outline, color, weight: SYMBOL_PRINT_WEIGHT, dash: null, id: a.id });
  }
  return out;
};

/**
 * The plan symbols of the placed objects (v90), the plants (v124) and the lamps (v126) shown on
 * storey `levelId`: each object's {@link ObjectPlanSymbol} through its transform, fills under
 * one solid and one dashed stroke run. A renovation override recolours the
 * object's linework; hidden-layer and renovation-hidden objects print nothing.
 */
export const planSymbolPrint = (m: SceneModel, view: View, levelId: Id, reno: RenoContext | null): PlanPrintLayer => {
  const hidden = hiddenLayerMap(resolveViewSettings(view, m));
  const levelIndex = buildLevelIndex(m);
  const out: PlanPrintLayer = { fills: [], strokes: [], texts: [] };
  const runs = new Map<string, PrintStroke>();
  const draw = (g: Group | Plant | Lamp, paths: SymbolPaths): void => {
    const color = renoStyle(statusOf(g), reno)?.color ?? SYMBOL_INK;
    for (const f of paths.fills) out.fills.push({ rings: [f.ring], color: f.color, id: g.id });
    for (const s of paths.strokes) {
      const key = `${g.id}|${color}|${s.dashed ? 'd' : 's'}`; // per object, so its strokes carry its id
      let run = runs.get(key);
      if (!run) {
        run = { segments: [], color, weight: SYMBOL_PRINT_WEIGHT, dash: s.dashed ? SYMBOL_PRINT_DASH : null, id: g.id };
        runs.set(key, run);
      }
      for (let i = 0; i + 1 < s.points.length; i++) run.segments.push([s.points[i], s.points[i + 1]]);
    }
  };
  for (const g of Object.values(m.groups))
    if (drawsPlanSymbol(g) && !isGroupHidden(g, hidden) && !isRenoHidden(g, reno) && isShownOnLevel(g, levelId, levelIndex)) draw(g, groupPlanSymbolPaths(g));
  for (const p of plantsOnPlan(m, levelId, hidden, reno)) draw(p, plantSymbol(p));
  for (const l of lampsOnPlan(m, levelId, hidden, reno)) draw(l, lampSymbol(l));
  out.strokes.push(...runs.values());
  return out;
};

/**
 * A site's setback lines in plan (v93, gap G27): each terrain shown on this
 * storey that carries setbacks prints its lines dashed, each captioned with
 * its distance along the line. Geometry from `setbackLines`, which the canvas
 * draws too.
 */
export const siteSetbackPrint = (m: SceneModel, view: View, levelId: Id, reno: RenoContext | null): PlanPrintLayer => {
  const out: PlanPrintLayer = { fills: [], strokes: [], texts: [] };
  const hidden = hiddenLayerMap(resolveViewSettings(view, m));
  const levelIndex = buildLevelIndex(m);
  for (const t of Object.values(m.terrains)) {
    if (!t.envelope?.edges || !isShownOnLevel(t, levelId, levelIndex) || isRenoHidden(t, reno)) continue;
    if (t.layerId && hidden[t.layerId]) continue;
    for (const line of setbackLines(t)) {
      out.strokes.push({ segments: line.segments, color: SETBACK_INK, weight: SETBACK_WEIGHT, dash: SETBACK_DASH });
      out.texts.push({ at: line.labelAt, text: line.label, height: SETBACK_TEXT_HEIGHT, color: SETBACK_INK, anchor: 'middle', rotation: line.angle });
    }
  }
  return out;
};

/**
 * A section's envelope overlay (v93) as print primitives in its drawing frame
 * (h, v): the breach fills, the height plane, breach outline and finished
 * ground lines, and their captions lifted 1.2 paper mm off their lines.
 */
export const sectionEnvelopePrint = (env: SectionEnvelope, scale: number): PlanPrintLayer => ({
  fills: env.fills.map((f) => ({ rings: f.rings, color: f.color })),
  strokes: env.lines.map((l) => ({ segments: l.segments, color: l.color, weight: l.weight, dash: l.dash })),
  texts: env.texts.map((t) => ({ at: [t.at[0], t.at[1] + 1.2 * scale] as Vec2, text: t.text, height: t.height, color: t.color, anchor: t.anchor })),
});
