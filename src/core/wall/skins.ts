/**
 * Wall skin geometry (v96, gap G09): the bands a typed wall's skins occupy in
 * plan, the skin lines between them, and the same split applied to a cut
 * (the plan cut's slice, a section's cut regions).
 *
 * Plan bands: each skin is the strip between its two offsets from the
 * baseline (`orderedWallSkins` + justification), run long past both ends and
 * then intersected with the wall's junction-resolved body (`resolveWallBands`).
 * So a skin follows every miter, butt and clip the junction resolver made:
 * at an L corner of two walls of one type the skins meet skin to skin along
 * the miter line, at a T the visitor's skins stop at the host's face. Any
 * piece of the body no strip covers (a hub triangle off to one side) joins
 * the first core skin. Skin lines are the interior skin boundaries clipped
 * to the body; they never draw on the wall outline.
 *
 * Sections: the section line crosses each plan band in an interval along the
 * drawing's horizontal axis; each skin fills its interval's vertical strip of
 * the wall's section cut, and the skin lines are the strip edges inside it.
 *
 * Every 2D boolean goes through the polygon-boolean-2d slot (polyBool).
 * Drawings at scales smaller than 1:100 draw the outline only
 * (`showsWallSkins`); the callers decide.
 */
import type { Id, SceneModel, WallSkin } from '../types';
import type { Vec2 } from '../geometry/vec2';
import type { MultiPoly, PolyWithHoles } from '../geometry/polyTypes';
import type { SectionPlane } from '../geometry/meshSection';
import { polyBool } from '../blocks/polygon-boolean-2d';
import { clipSegmentToRegion } from '../geometry/clipPolygon';
import { hatchLinesForFace, hatchModelSpacing, isBuiltinHatch, type HatchPatternId } from '../appearance/hatch';
import { boundsOfPoints } from '../spatial/grid';
import { wallThickness } from '../model';
import { resolveWallBands } from './junctions';
import { offsetPolyline, wallBaselinePolyline, wallOffsets } from './outline';
import { orderedWallSkins, wallSkinColor, wallTypeOf } from './wallTypes';
import { subtractOpeningsFromStrokes } from './openings';
import { isSealedTable } from '../deps/depsIndex';
import { sameSignature, sameValue } from '../sameValue';
import { freezeShared, registerPrune } from '../derived/cacheCare';

/** One skin's share of a wall. */
export interface WallSkinBand {
  /** Index in the type's skin list. */
  index: number;
  skin: WallSkin;
  /** Whether the skin is in the type's core. */
  core: boolean;
  /** Fill colour (material, else function). */
  color: string;
  /** The skin material's built-in hatch, if any (drawn over the fill). */
  hatch: HatchPatternId | null;
  /** Hatch ink (the material colour darkened toward the line colour). */
  hatchColor: string;
  /** Plan pieces (model mm). */
  polys: PolyWithHoles[];
}

/** A wall's skins in plan. */
export interface WallSkinGeometry {
  wallId: Id;
  typeId: Id;
  bands: WallSkinBand[];
  /** Skin lines between skins, inside the body (model mm). */
  lines: [Vec2, Vec2][];
  /** The skin lines that bound the core (a subset drawn a little heavier). */
  coreLines: [Vec2, Vec2][];
}

/** A cut split into skins: what an emitter or the canvas paints. */
export interface SkinPaint {
  fills: { polys: PolyWithHoles[]; color: string }[];
  hatch: { segments: [Vec2, Vec2][]; color: string }[];
  lines: [Vec2, Vec2][];
  coreLines: [Vec2, Vec2][];
}

/** Paper mm between hatch lines in a skin. */
const SKIN_HATCH_PAPER = 1.2;
/** Ink of a skin hatch whose material has no colour of its own. */
const HATCH_INK = '#475569';
/** Below this area (mm2) a boolean piece is float noise. */
const AREA_EPS = 0.5;

const cache = new WeakMap<SceneModel, Map<Id, WallSkinGeometry | null>>();

const ringArea = (ring: Vec2[]): number => {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % ring.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(a / 2);
};

const polysArea = (ps: MultiPoly): number =>
  ps.reduce((s, p) => s + ringArea(p.outer) - p.holes.reduce((h, r) => h + ringArea(r), 0), 0);

const solid = (ps: MultiPoly): MultiPoly => ps.filter((p) => p.outer.length >= 3 && ringArea(p.outer) > AREA_EPS);

/** The baseline polyline run `ext` mm past both ends (tangent to the end segments). */
const extended = (pts: Vec2[], ext: number): Vec2[] => {
  const n = pts.length;
  const out = pts.map((p) => [p[0], p[1]] as Vec2);
  const push = (from: Vec2, to: Vec2): Vec2 => {
    const dx = to[0] - from[0];
    const dy = to[1] - from[1];
    const l = Math.hypot(dx, dy) || 1;
    return [to[0] + (dx / l) * ext, to[1] + (dy / l) * ext];
  };
  out[0] = push(pts[1], pts[0]);
  out[n - 1] = push(pts[n - 2], pts[n - 1]);
  return out;
};

/** The strip between two signed offsets of a polyline, as one ring. */
const strip = (pts: Vec2[], lo: number, hi: number): Vec2[] => [...offsetPolyline(pts, hi), ...offsetPolyline(pts, lo).reverse()];

/** Segments of a polyline clipped to a set of pieces. */
const clipPolylineToPolys = (pl: Vec2[], polys: readonly PolyWithHoles[]): [Vec2, Vec2][] => {
  const out: [Vec2, Vec2][] = [];
  for (let i = 0; i + 1 < pl.length; i++)
    for (const piece of polys) out.push(...clipSegmentToRegion(pl[i], pl[i + 1], piece));
  return out.filter(([a, b]) => Math.hypot(b[0] - a[0], b[1] - a[1]) > 0.01);
};

/** Segments clipped to a set of pieces. */
export const clipSegmentsToPolys = (segs: readonly [Vec2, Vec2][], polys: readonly PolyWithHoles[]): [Vec2, Vec2][] => {
  const out: [Vec2, Vec2][] = [];
  for (const [a, b] of segs) for (const piece of polys) out.push(...clipSegmentToRegion(a, b, piece));
  return out.filter(([a, b]) => Math.hypot(b[0] - a[0], b[1] - a[1]) > 0.01);
};

const hatchColorOf = (color: string): string => (color.toLowerCase() === '#ffffff' ? HATCH_INK : color);

/**
 * A typed wall's skins in plan, or null for a plain wall (no type, or a type
 * that resolves to nothing). Memoized per model (a fresh model per commit).
 */
export const wallSkinGeometry = (m: SceneModel, wallId: Id): WallSkinGeometry | null => {
  let c = cache.get(m);
  if (!c) {
    c = new Map();
    cache.set(m, c);
  }
  if (c.has(wallId)) return c.get(wallId)!;
  const g = skinsAcrossModels(m, wallId);
  c.set(wallId, g);
  return g;
};

/**
 * Across models (incremental scale, stage 8): a wall's skins are kept with the
 * inputs they were split from, so a commit that leaves a wall's band, record,
 * type, thickness and skin materials alone keeps its skins (the same object).
 * A recomputed result equal to the old one keeps the old object. Only for
 * sealed tables (records compare by identity first); otherwise computed as before.
 */
const skinCache = new Map<Id, { sig: unknown[]; out: WallSkinGeometry | null }>();

// Drop the walls a new walls table no longer has (derived/cacheCare.ts).
registerPrune({
  name: 'wall skins',
  table: (m) => m.walls,
  sweep: (m) => {
    for (const id of [...skinCache.keys()]) if (!m.walls || !Object.prototype.hasOwnProperty.call(m.walls, id)) skinCache.delete(id);
  },
});

/** Skin splits computed and reused across models (tests, probes). */
export const skinStats = { computed: 0, reused: 0 };

/** Walls held by the skin cache (tests). */
export const skinCacheKeys = (): Id[] => [...skinCache.keys()];

/** Forget the cross-model skin cache (tests; a cold derive). */
export const clearSkinCache = (): void => {
  skinCache.clear();
  skinStats.computed = skinStats.reused = 0;
};

/** What {@link computeSkins} reads for one wall; null when the wall is gone. */
export const wallSkinSignature = (m: SceneModel, wallId: Id): unknown[] | null => {
  const wall = m.walls[wallId];
  if (!wall) return null;
  const type = wallTypeOf(m, wall);
  const sig: unknown[] = [wall, type];
  if (!type) return sig;
  sig.push(resolveWallBands(m).get(wallId)?.polys, wallThickness(m, wall));
  for (const skin of type.skins) sig.push(skin.materialId ? m.materials[skin.materialId] : undefined);
  return sig;
};

const skinsAcrossModels = (m: SceneModel, wallId: Id): WallSkinGeometry | null => {
  const sealed = isSealedTable(m.walls) && (m.wallTypes === undefined || isSealedTable(m.wallTypes)) && isSealedTable(m.materials);
  if (!sealed) return computeSkins(m, wallId);
  const sig = wallSkinSignature(m, wallId);
  if (!sig) {
    skinCache.delete(wallId);
    return null;
  }
  const hit = skinCache.get(wallId);
  if (hit && sameSignature(hit.sig, sig)) {
    hit.sig = sig;
    skinStats.reused++;
    return hit.out;
  }
  let out = computeSkins(m, wallId);
  if (hit && sameValue(hit.out, out)) out = hit.out;
  else freezeShared(out);
  skinCache.set(wallId, { sig, out });
  skinStats.computed++;
  return out;
};

/** The skins of one wall computed afresh (the oracle). */
export const wallSkinGeometryFresh = (m: SceneModel, wallId: Id): WallSkinGeometry | null => computeSkins(m, wallId);

const computeSkins = (m: SceneModel, wallId: Id): WallSkinGeometry | null => {
  const wall = m.walls[wallId];
  if (!wall) return null;
  const type = wallTypeOf(m, wall);
  if (!type) return null;
  const body = resolveWallBands(m).get(wallId)?.polys ?? [];
  if (body.length === 0) return null;
  const pts = wallBaselinePolyline(wall);
  if (pts.length < 2) return null;
  const t = wallThickness(m, wall);
  const { left } = wallOffsets(wall.justification, t);
  // Past any miter corner the junction resolver keeps (8 face offsets), with room to spare.
  const ext = extended(pts, t * 12 + 1000);
  const ordered = orderedWallSkins(type, wall.typeFlipped);

  // Offsets from the left face down: skin k spans [hi - thickness, hi].
  const bands: WallSkinBand[] = [];
  const boundaries: { at: number; core: boolean }[] = [];
  let hi = left;
  ordered.forEach((o, k) => {
    const lo = hi - o.skin.thickness;
    // The outermost skins reach far out sideways, so a corner piece the
    // resolver added outside the nominal band still finds a skin.
    const top = k === 0 ? hi + t * 12 : hi;
    const bottom = k === ordered.length - 1 ? lo - t * 12 : lo;
    const r = polyBool('intersection', body, [{ outer: strip(ext, bottom, top), holes: [] }]);
    const polys = r.ok ? solid(r.value) : [];
    const mat = o.skin.materialId ? m.materials[o.skin.materialId] : undefined;
    const pattern = mat?.hatchId && isBuiltinHatch(mat.hatchId) && mat.hatchId !== 'solid' && mat.hatchId !== 'percentBlend' ? mat.hatchId : null;
    const color = wallSkinColor(m, o.skin);
    bands.push({ index: o.index, skin: o.skin, core: o.core, color, hatch: pattern, hatchColor: hatchColorOf(color), polys });
    if (k + 1 < ordered.length) boundaries.push({ at: lo, core: o.core !== ordered[k + 1].core });
    hi = lo;
  });

  // Whatever no strip covered joins the first core skin.
  const covered = bands.reduce((s, b) => s + polysArea(b.polys), 0);
  if (polysArea(body) - covered > AREA_EPS * 4) {
    const all = bands.flatMap((b) => b.polys);
    const rest = all.length ? polyBool('difference', body, all) : { ok: true as const, value: body };
    const spare = rest.ok ? solid(rest.value) : [];
    const home = bands.find((b) => b.core) ?? bands[0];
    if (spare.length) home.polys = [...home.polys, ...spare];
  }

  const lines: [Vec2, Vec2][] = [];
  const coreLines: [Vec2, Vec2][] = [];
  for (const b of boundaries) {
    const segs = clipPolylineToPolys(offsetPolyline(ext, b.at), body);
    (b.core ? coreLines : lines).push(...segs);
  }
  return { wallId, typeId: type.id, bands, lines, coreLines };
};

/** A skin's hatch over `polys` at scale 1:`scale`, or null. */
const bandHatch = (band: Pick<WallSkinBand, 'hatch' | 'hatchColor'>, polys: readonly PolyWithHoles[], scale: number): { segments: [Vec2, Vec2][]; color: string } | null => {
  if (!band.hatch) return null;
  const spacing = hatchModelSpacing(SKIN_HATCH_PAPER, scale);
  const segments: [Vec2, Vec2][] = [];
  for (const p of polys) {
    if (p.outer.length < 3) continue;
    for (const [a, b] of hatchLinesForFace(band.hatch, { outer: p.outer, holes: p.holes }, boundsOfPoints(p.outer), spacing))
      segments.push([a, b]);
  }
  return segments.length ? { segments, color: band.hatchColor } : null;
};

/**
 * The plan skin lines of a wall for the symbolic plan (no cut): interior
 * skin boundaries with the opening spans taken out. Empty for a plain wall.
 */
export const wallSkinPlanLines = (m: SceneModel, wallId: Id): { lines: [Vec2, Vec2][]; coreLines: [Vec2, Vec2][] } => {
  const g = wallSkinGeometry(m, wallId);
  if (!g) return { lines: [], coreLines: [] };
  return {
    lines: subtractOpeningsFromStrokes(m, wallId, g.lines),
    coreLines: subtractOpeningsFromStrokes(m, wallId, g.coreLines),
  };
};

/**
 * A plan cut of a typed wall split into skins: each skin's band intersected
 * with the cut `regions` (the wall's slice at the cut height, openings
 * already out of it), the skin lines clipped to them, and the material
 * hatches at scale 1:`scale`. Null for a plain wall, or when the split
 * failed (the caller draws the plain poché).
 */
export const planCutWallSkins = (m: SceneModel, wallId: Id, regions: readonly PolyWithHoles[], scale: number): SkinPaint | null => {
  const g = wallSkinGeometry(m, wallId);
  if (!g || regions.length === 0) return null;
  const out: SkinPaint = { fills: [], hatch: [], lines: [], coreLines: [] };
  for (const band of g.bands) {
    if (band.polys.length === 0) continue;
    const r = polyBool('intersection', [...regions], band.polys);
    if (!r.ok) return null;
    const polys = solid(r.value);
    if (polys.length === 0) continue;
    out.fills.push({ polys, color: band.color });
    const h = bandHatch(band, polys, scale);
    if (h) out.hatch.push(h);
  }
  if (out.fills.length === 0) return null;
  out.lines = clipSegmentsToPolys(g.lines, regions);
  out.coreLines = clipSegmentsToPolys(g.coreLines, regions);
  return out;
};

/** A section cut's split into skins, stored on the cut (scale-free; hatches are added on paint). */
export interface SectionSkins {
  bands: { polys: PolyWithHoles[]; color: string; hatch: HatchPatternId | null; hatchColor: string }[];
  lines: [Vec2, Vec2][];
  coreLines: [Vec2, Vec2][];
}

/** Far reach (mm) of the section line probe in plan. */
const PROBE = 1e7;

/**
 * Split a wall's section cut `regions` (drawing frame h, v) into its skins:
 * each skin takes the vertical strip of the h interval where the section
 * line crosses its plan band. Null for a plain wall or when nothing splits.
 */
export const sectionWallSkins = (
  m: SceneModel,
  wallId: Id,
  plane: SectionPlane,
  regions: readonly PolyWithHoles[],
): SectionSkins | null => {
  const g = wallSkinGeometry(m, wallId);
  if (!g || regions.length === 0) return null;
  // The section line in plan, and h of a plan point on it.
  const a: Vec2 = [plane.origin[0] - plane.h[0] * PROBE, plane.origin[1] - plane.h[1] * PROBE];
  const b: Vec2 = [plane.origin[0] + plane.h[0] * PROBE, plane.origin[1] + plane.h[1] * PROBE];
  const hOf = (p: Vec2): number => (p[0] - plane.origin[0]) * plane.h[0] + (p[1] - plane.origin[1]) * plane.h[1];
  let vMin = Infinity;
  let vMax = -Infinity;
  for (const r of regions) for (const p of r.outer) {
    if (p[1] < vMin) vMin = p[1];
    if (p[1] > vMax) vMax = p[1];
  }
  if (!Number.isFinite(vMin)) return null;
  const v0 = vMin - 10;
  const v1 = vMax + 10;

  const out: SectionSkins = { bands: [], lines: [], coreLines: [] };
  // Each interval's skin, for the boundaries between skins.
  const spans: { h0: number; h1: number; band: number; core: boolean }[] = [];
  g.bands.forEach((band, bi) => {
    const rects: PolyWithHoles[] = [];
    for (const piece of band.polys)
      for (const [p, q] of clipSegmentToRegion(a, b, piece)) {
        const h0 = Math.min(hOf(p), hOf(q));
        const h1 = Math.max(hOf(p), hOf(q));
        if (h1 - h0 < 0.01) continue;
        spans.push({ h0, h1, band: bi, core: band.core });
        rects.push({ outer: [[h0, v0], [h1, v0], [h1, v1], [h0, v1]], holes: [] });
      }
    if (rects.length === 0) return;
    const r = polyBool('intersection', [...regions], rects);
    const polys = r.ok ? solid(r.value) : [];
    if (polys.length) out.bands.push({ polys, color: band.color, hatch: band.hatch, hatchColor: band.hatchColor });
  });
  if (out.bands.length < 2) return out.bands.length === 1 ? out : null;

  // Skin lines: where one skin's interval meets another's, a vertical line clipped to the cut.
  spans.sort((p, q) => p.h0 - q.h0);
  for (let i = 0; i + 1 < spans.length; i++) {
    const s = spans[i];
    const n = spans[i + 1];
    if (s.band === n.band || Math.abs(s.h1 - n.h0) > 0.5) continue;
    const h = (s.h1 + n.h0) / 2;
    const segs = clipSegmentsToPolys([[[h, v0], [h, v1]]], regions);
    (s.core !== n.core ? out.coreLines : out.lines).push(...segs);
  }
  return out;
};

/** A section's skins painted at scale 1:`scale`: the bands, their hatches and the skin lines. */
export const sectionSkinPaint = (skins: SectionSkins, scale: number): SkinPaint => ({
  fills: skins.bands.map((b) => ({ polys: b.polys, color: b.color })),
  hatch: skins.bands.map((b) => bandHatch(b, b.polys, scale)).filter((h): h is { segments: [Vec2, Vec2][]; color: string } => !!h),
  lines: skins.lines,
  coreLines: skins.coreLines,
});

/** Paper weights (mm) of skin lines: between skins, and on the core boundary. */
export const SKIN_LINE_WEIGHT = 0.13;
export const SKIN_CORE_LINE_WEIGHT = 0.25;
