/**
 * Plan poché resolution shared by the canvas (Fills2D, Hatch2D) and the sheet
 * emitters (export/planPrint.ts): which plan regions carry a {@link Fill} or a
 * material hatch, their ring geometry, and what each one paints (background
 * colour, opacity, hatch segments). Pure: no store, no Three.js.
 *
 * Lifted out of `render/scene2d/fillCollect.ts` and the pure half of Fills2D's
 * patch builder so a printed plan paints exactly what the screen paints.
 */
import type { SceneModel, Fill, Group, Id } from '../types';
import type { Vec2 } from '../geometry/vec2';
import type { ClipRegion } from '../geometry/clipPolygon';
import {
  profileRing,
  profileVertices,
  isExtrusionOnLevel,
  isLayerHidden,
  isShownOnLevel,
  buildLevelIndex,
  filledRegionRings,
} from '../model';
import { resolvedWallPolys } from '../wall/junctions';
import { openingBandCutRings } from '../wall/openings';
import { polyBool } from '../blocks/polygon-boolean-2d';
import type { PolyWithHoles } from '../geometry/polyTypes';
import { isRenoHidden, renoStyle, statusOf, type RenoContext, type RenovationAware } from '../renovation';
import { defMemberIds } from '../group';
import { drawsPlanSymbol } from '../objectTypes/planSymbol';
import { extrusionRegion, hasStairwells } from '../slabs';
import { extrusionPlanRegion } from '../derived/planRegion';
import { hatchLinesForFace, customHatchLinesForFace, isBuiltinHatch, blendHexColors, type HatchPatternId } from './hatch';
import { boundsOfPoints } from '../spatial/grid';
import { resolveMaterial } from './resolve';

/**
 * A wall's plan fill pieces: its resolved band less each opening's span. When
 * the difference fails the band prints whole, as before.
 */
const wallFillPieces = (m: SceneModel, wallId: string): PolyWithHoles[] => {
  const pieces = resolvedWallPolys(m, wallId).filter((p) => p.outer.length >= 3);
  const cuts = openingBandCutRings(m, wallId);
  if (cuts.length === 0 || pieces.length === 0) return pieces;
  const r = polyBool('difference', pieces, cuts.map((outer) => ({ outer, holes: [] })));
  return r.ok ? r.value : pieces;
};

/** A resolved fillable region: its outer ring + holes, plus the fill to apply. */
export interface FillRegion {
  id: string;
  region: ClipRegion;
  fill: Fill;
  /** Renovation override tint for the fill (set when the owner's status is overridden). */
  renoTint?: string;
  /** Renovation override background, when the status style sets one apart from the tint. */
  renoBackground?: string;
}

/** The fill-override fields a renovation style puts on a region (none when the status is not overridden). */
const renoPaint = (st: { fillColor?: string; fillBackground?: string } | null | undefined): Pick<FillRegion, 'renoTint' | 'renoBackground'> =>
  st?.fillColor || st?.fillBackground ? { renoTint: st.fillColor, renoBackground: st.fillBackground } : {};

/** Every top-level, active-storey region that carries a `fillId`, resolved to its
 *  ring + fill. Renovation-hidden owners are skipped; overridden ones carry the
 *  status `fillColor` tint. Group members are excluded (drawn in their group frame). */
export const collectFillRegions = (
  m: SceneModel,
  activeLevelId: string,
  reno: RenoContext | null,
  hidden: Record<string, boolean>,
): FillRegion[] => {
  const out: FillRegion[] = [];
  const fillOf = (id?: string): Fill | undefined => (id ? m.fills[id] : undefined);
  const tintOf = (el: RenovationAware) => renoPaint(renoStyle(statusOf(el), reno));
  const levelIndex = buildLevelIndex(m);
  const grouped = new Set<string>();
  for (const g of Object.values(m.groups)) for (const id of defMemberIds(m, g)) grouped.add(id);

  // Extrusion faces (outer profile minus holes).
  for (const ex of Object.values(m.extrusions)) {
    if (grouped.has(ex.id)) continue;
    const fill = fillOf(ex.fillId);
    if (!fill || !isExtrusionOnLevel(m, ex.id, activeLevelId)) continue;
    if (isRenoHidden(ex, reno) || isLayerHidden(ex.layerId, hidden)) continue;
    // The outline minus holes and stairwells (v89); one region per piece.
    // Shared with Faces2D through the 2D derived runtime (stage 8): never written here.
    for (const piece of extrusionPlanRegion(m, ex)) out.push({ id: ex.id, region: piece, fill, ...tintOf(ex) });
  }

  // Closed polylines (closed openPath profiles).
  for (const p of Object.values(m.profiles)) {
    if (p.type !== 'openPath' || !p.closed || grouped.has(p.id)) continue;
    const fill = fillOf(p.fillId);
    if (!fill) continue;
    if (!isShownOnLevel(p, activeLevelId, levelIndex)) continue;
    if (isRenoHidden(p, reno) || isLayerHidden(p.layerId, hidden)) continue;
    const ring = profileRing(m, p.id);
    if (ring.length < 3) continue;
    out.push({ id: p.id, region: { outer: ring, holes: [] }, fill, ...tintOf(p) });
  }

  // Walls (derived band outline).
  for (const w of Object.values(m.walls)) {
    const fill = fillOf(w.fillId);
    if (!fill || !isShownOnLevel(w, activeLevelId, levelIndex)) continue;
    if (isRenoHidden(w, reno) || isLayerHidden(w.layerId, hidden)) continue;
    // One region per resolved piece (a loop keeps its hole, a cut wall has several),
    // open across each opening's span, where the band strokes stop too.
    for (const piece of wallFillPieces(m, w.id)) {
      if (piece.outer.length < 3) continue;
      const copy = (r: readonly (readonly [number, number])[]) => r.map((p) => [p[0], p[1]] as [number, number]);
      out.push({ id: w.id, region: { outer: copy(piece.outer), holes: piece.holes.map(copy) }, fill, ...tintOf(w) });
    }
  }

  // Terrains: the surface (boundary) + each material region's outline. A region
  // follows its terrain's renovation status unless it carries its own (then it
  // filters/tints by that instead — e.g. a "proposed" paving patch on an existing site).
  for (const t of Object.values(m.terrains)) {
    if (!isShownOnLevel(t, activeLevelId, levelIndex)) continue;
    if (isRenoHidden(t, reno) || isLayerHidden(t.layerId, hidden)) continue;
    const tint = tintOf(t);
    const base = fillOf(t.fillId);
    if (base && t.boundary.length >= 3) {
      out.push({ id: t.id, region: { outer: t.boundary.map((p) => [p[0], p[1]]), holes: [] }, fill: base, ...tint });
    }
    for (const r of Object.values(t.regions)) {
      const fill = fillOf(r.fillId);
      if (!fill || r.outline.length < 3) continue;
      const statusEl = r.renovation !== undefined ? r : t;
      if (isRenoHidden(statusEl, reno)) continue;
      const own = renoPaint(renoStyle(statusOf(statusEl), reno));
      const rTint = own.renoTint || own.renoBackground ? own : tint;
      out.push({ id: r.id, region: { outer: r.outline.map((p) => [p[0], p[1]]), holes: [] }, fill, ...rTint });
    }
  }

  // Filled regions: first-class 2D poché areas — outer minus holes.
  for (const fr of Object.values(m.filledRegions)) {
    if (grouped.has(fr.id)) continue; // a grouped region draws in its group frame
    const fill = fillOf(fr.fillId);
    if (!fill || !isShownOnLevel(fr, activeLevelId, levelIndex)) continue;
    if (isRenoHidden(fr, reno) || isLayerHidden(fr.layerId, hidden)) continue;
    const { outer, holes } = filledRegionRings(m, fr.id);
    if (outer.length < 3) continue;
    out.push({ id: fr.id, region: { outer, holes }, fill, ...tintOf(fr) });
  }

  return out;
};

/** A group's fillable **members** (solids / closed polylines / filled regions) with
 *  a `fillId`, resolved to their ring + fill in the group's **local** frame. The
 *  closed unit's renovation `fillColor` (from the group's status) tints them all;
 *  members on a hidden layer are dropped. Walls/terrains can't be group members. */
export const collectGroupFillRegions = (
  m: SceneModel,
  group: Group,
  reno: RenoContext | null,
  hidden: Record<string, boolean>,
): FillRegion[] => {
  const out: FillRegion[] = [];
  // An object with its own plan symbol draws that instead (v90).
  if (drawsPlanSymbol(group)) return out;
  const fillOf = (id?: string): Fill | undefined => (id ? m.fills[id] : undefined);
  const unitTint = renoPaint(renoStyle(statusOf(group), reno)); // the whole unit's override tint
  for (const id of defMemberIds(m, group)) {
    const ex = m.extrusions[id];
    const fr = m.filledRegions[id];
    const p = m.profiles[id];
    if (ex) {
      const fill = fillOf(ex.fillId);
      if (!fill || isLayerHidden(ex.layerId, hidden)) continue;
      const outer = profileRing(m, ex.outerProfileId);
      if (outer.length < 3) continue;
      const holes = ex.holeProfileIds.map((pid) => profileRing(m, pid)).filter((h) => h.length >= 3);
      out.push({ id, region: { outer, holes }, fill, ...unitTint });
    } else if (fr) {
      const fill = fillOf(fr.fillId);
      if (!fill || isLayerHidden(fr.layerId, hidden)) continue;
      const { outer, holes } = filledRegionRings(m, fr.id);
      if (outer.length < 3) continue;
      out.push({ id, region: { outer, holes }, fill, ...unitTint });
    } else if (p?.type === 'openPath' && p.closed) {
      const fill = fillOf(p.fillId);
      if (!fill || isLayerHidden(p.layerId, hidden)) continue;
      const ring = profileRing(m, p.id);
      if (ring.length < 3) continue;
      out.push({ id, region: { outer: ring, holes: [] }, fill, ...unitTint });
    }
  }
  return out;
};

/** Model-mm hatch spacing of a plan fill without its own (matches Hatch2D). */
export const DEFAULT_FILL_SPACING = 250;
/** Opacity of a plan fill without its own. */
export const DEFAULT_FILL_OPACITY = 0.8;

/** What one fill region paints: an optional background and clipped hatch segments. */
export interface FillPaint {
  /** Background colour (null = no background). */
  bgColor: string | null;
  opacity: number;
  hatchColor: string;
  /** Hatch segments in the region's frame (model mm). */
  hatch: [Vec2, Vec2][];
}

/**
 * Resolve one {@link FillRegion} to what it paints: the fill colour for a
 * `solid` pattern, the foreground/background mix for a `percentBlend` one,
 * else the optional backdrop, with a renovation override tinting all of them;
 * plus hatch lines for line patterns (built-in or custom), clipped to the region.
 */
export const fillPaintOf = (model: SceneModel, fr: FillRegion): FillPaint => {
  const { fill } = fr;
  let opacity = fill.opacity ?? DEFAULT_FILL_OPACITY;
  const spacing = fill.spacing && fill.spacing > 0 ? fill.spacing : DEFAULT_FILL_SPACING;
  let baseColor: string | null;
  if (fill.pattern === 'percentBlend') {
    const share = Math.min(100, Math.max(0, fill.blendPercent ?? 50)) / 100;
    if (fill.background != null) baseColor = blendHexColors(fill.background, fill.color, share);
    else {
      // Transparent background: the foreground paints at its share of the opacity.
      baseColor = fill.color;
      opacity *= share;
    }
  } else {
    baseColor = fill.pattern === 'solid' ? fill.color : (fill.background ?? null);
  }
  const bgColor = fr.renoBackground ?? fr.renoTint ?? baseColor;
  const hatch: [Vec2, Vec2][] = [];
  if (fill.pattern !== 'solid' && fill.pattern !== 'percentBlend') {
    const pts = boundsOfPoints(fr.region.outer);
    // A built-in pattern resolves through the procedural library; otherwise the
    // key is a custom `HatchPattern` id (its line families). Unknown id → none.
    const custom = model.hatchPatterns[fill.pattern];
    const lines = isBuiltinHatch(fill.pattern)
      ? hatchLinesForFace(fill.pattern, fr.region, pts, spacing)
      : custom
        ? customHatchLinesForFace(custom.families, fr.region, pts)
        : [];
    for (const [a, b] of lines) hatch.push([[a[0], a[1]], [b[0], b[1]]]);
  }
  return { bgColor, opacity, hatchColor: fr.renoTint ?? fill.color, hatch };
};

/** Model-mm spacing of a material's plan hatch (Hatch2D). */
export const MATERIAL_HATCH_SPACING = 250;
/** Opacity the canvas draws a material hatch at. */
export const MATERIAL_HATCH_OPACITY = 0.7;

/** One solid's material hatch: its segments (the solid's frame, model mm) and colour. */
export interface MaterialHatch {
  id: Id;
  color: string;
  segments: [Vec2, Vec2][];
}

/** The material hatch of one extrusion, or null (no hatch, an explicit fill, a solid pattern). */
export const extrusionMaterialHatch = (model: SceneModel, exId: Id, tint?: string): MaterialHatch | null => {
  const ex = model.extrusions[exId];
  if (!ex || ex.fillId) return null; // an explicit plan fill wins over the material hatch
  const mat = resolveMaterial(model, ex.id);
  const pattern = mat?.hatchId as HatchPatternId | undefined;
  if (!pattern || pattern === 'solid') return null;
  const outer = profileVertices(model, ex.outerProfileId);
  if (outer.length < 3) return null;
  // Stairwells (v89) cut the hatch too; otherwise the stored outline and holes.
  const pieces = hasStairwells(model, ex)
    ? extrusionRegion(model, ex)
    : [{ outer, holes: ex.holeProfileIds.map((id) => profileVertices(model, id)).filter((h) => h.length >= 3) }];
  const lines = pieces.flatMap((piece) =>
    hatchLinesForFace(pattern, piece, boundsOfPoints(piece.outer), MATERIAL_HATCH_SPACING),
  );
  if (lines.length === 0) return null;
  return {
    id: ex.id,
    color: tint ?? mat?.color ?? '#64748b',
    segments: lines.map(([a, b]) => [[a[0], a[1]], [b[0], b[1]]] as [Vec2, Vec2]),
  };
};

/**
 * Material hatches of the top-level solids shown on `levelId` (vector poché,
 * P6-T2). Group members are left out: they hatch in their group's frame
 * ({@link groupMaterialHatches}). A renovation override tints the strokes.
 */
export const materialHatches = (
  model: SceneModel,
  levelId: Id,
  reno: RenoContext | null,
  hidden: Record<string, boolean> = {},
): MaterialHatch[] => {
  const grouped = new Set<Id>();
  for (const g of Object.values(model.groups)) for (const id of defMemberIds(model, g)) grouped.add(id);
  const out: MaterialHatch[] = [];
  for (const ex of Object.values(model.extrusions)) {
    if (grouped.has(ex.id) || !isExtrusionOnLevel(model, ex.id, levelId)) continue;
    if (isRenoHidden(ex, reno) || isLayerHidden(ex.layerId, hidden)) continue;
    const h = extrusionMaterialHatch(model, ex.id, renoStyle(statusOf(ex), reno)?.fillColor);
    if (h) out.push(h);
  }
  return out;
};

/** A group's member solids' material hatches in the group's LOCAL frame (the unit's override tints them). */
export const groupMaterialHatches = (
  model: SceneModel,
  group: Group,
  reno: RenoContext | null,
  hidden: Record<string, boolean> = {},
): MaterialHatch[] => {
  const tint = renoStyle(statusOf(group), reno)?.fillColor;
  const out: MaterialHatch[] = [];
  if (drawsPlanSymbol(group)) return out; // its plan symbol stands in (v90)
  for (const id of defMemberIds(model, group)) {
    const ex = model.extrusions[id];
    if (!ex || isLayerHidden(ex.layerId, hidden)) continue;
    const h = extrusionMaterialHatch(model, id, tint);
    if (h) out.push(h);
  }
  return out;
};
