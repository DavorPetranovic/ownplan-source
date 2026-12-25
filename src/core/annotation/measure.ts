/**
 * Annotation measurement (P5) — the pure functions that make annotations
 * **associative**: a dimension's value, an area label's m², and a tag's text are
 * all *derived* from the live model, so they update when geometry moves. Stored
 * annotations hold references (anchors / entity ids), never baked values.
 */
import {
  type SceneModel,
  type AnchorRef,
  type DimensionAnno,
  type TextAnno,
  type TextStyle,
  type DimStyle,
  type Id,
  DEFAULT_TEXT_STYLE_ID,
  DEFAULT_DIM_STYLE_ID,
} from '../types';
import { type Vec2, distance } from '../geometry/vec2';
import { profileRing, profileSignedArea } from '../model';
import { levelOfExtrusion } from '../model';
import { extrusionRegion, stairwellRings } from '../slabs';
import { resolveHeight } from '../mesh/height';
import { signedPolygonArea, formatLength } from '../geometry/polygon';
import { isArc, arcRadius, arcFromChord, arcMidpoint, arcClosestPoint } from '../geometry/arc';

/** A text style used when none resolves (no styles table / dangling styleId). */
const FALLBACK_TEXT_STYLE: TextStyle = { id: DEFAULT_TEXT_STYLE_ID, name: 'Default', height: 250, color: '#1e293b' };

/**
 * Default perpendicular clearance (mm) of a dimension line from the geometry it
 * measures, used when a dimension has no explicit `offset`. Shared by the plan
 * renderer and the picker so a dimension is hit exactly where it is drawn.
 */
export const DIMENSION_DEFAULT_OFFSET = 400;

/** The resolved plan geometry of a dimension (anchors, offset line, axes). */
export interface DimensionGeometry {
  a: Vec2; // first anchor (live)
  b: Vec2; // second anchor (live)
  a2: Vec2; // dimension-line end under `a`
  b2: Vec2; // dimension-line end under `b`
  u: Vec2; // unit direction of the dimension line
  n: Vec2; // unit normal (the offset / witness-line direction)
}

/**
 * The full dimension geometry, in one place so the renderer and the picker
 * agree. Aligned (default): the line runs along a→b, both ends offset by the
 * same amount. **Rotated** (`dim.direction` set): the line runs along that
 * direction through `a + n·offset`, and each anchor projects onto it along `n`
 * — the classic rotated dimension, measuring the a→b span along `u`.
 * `offsetOverride` substitutes the stored offset (live drag preview).
 */
export const dimensionGeometry = (
  m: SceneModel,
  dim: DimensionAnno,
  offsetOverride?: number,
): DimensionGeometry | null => {
  // Radius dimension: leader line from arc center to arc midpoint.
  if (dim.dimType === 'radius') {
    const e = dim.a.edgeId ? m.edges[dim.a.edgeId] : undefined;
    if (!e || !isArc(e.sweep)) return null;
    const arc = arcFromChord(e.start, e.end, e.sweep);
    if (!arc) return null;
    const mid = arcMidpoint(e.start, e.end, e.sweep);
    const dx = mid[0] - arc.center[0];
    const dy = mid[1] - arc.center[1];
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len, uy = dy / len;
    const nx = -uy, ny = ux;
    const o = offsetOverride ?? dim.offset ?? DIMENSION_DEFAULT_OFFSET;
    return {
      a: [arc.center[0], arc.center[1]],
      b: [mid[0], mid[1]],
      a2: [arc.center[0], arc.center[1]],
      b2: [mid[0] + nx * o, mid[1] + ny * o],
      u: [ux, uy],
      n: [nx, ny],
    };
  }
  const ends = dimensionEndpoints(m, dim);
  if (!ends) return null;
  const { a, b } = ends;
  let ux: number;
  let uy: number;
  if (dim.direction !== undefined) {
    ux = Math.cos(dim.direction);
    uy = Math.sin(dim.direction);
  } else {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    ux = dx / len;
    uy = dy / len;
  }
  const nx = -uy;
  const ny = ux;
  const o = offsetOverride ?? dim.offset ?? DIMENSION_DEFAULT_OFFSET;
  const a2: Vec2 = [a[0] + nx * o, a[1] + ny * o];
  // Along-line span of b relative to a (signed); b2 = a2 + u·along. For an
  // aligned dimension this is exactly b + n·o (the old behaviour).
  const along = (b[0] - a[0]) * ux + (b[1] - a[1]) * uy;
  const b2: Vec2 = [a2[0] + ux * along, a2[1] + uy * along];
  return { a, b, a2, b2, u: [ux, uy], n: [nx, ny] };
};

/**
 * The offset dimension **line** endpoints (a2→b2): the segment the number sits
 * on and that a click picks. Thin wrapper over {@link dimensionGeometry}.
 */
export const dimensionLineSegment = (m: SceneModel, dim: DimensionAnno): { a2: Vec2; b2: Vec2 } | null => {
  const geo = dimensionGeometry(m, dim);
  return geo ? { a2: geo.a2, b2: geo.b2 } : null;
};

/**
 * The effective {@link TextStyle} for a text annotation: its `styleId` if set,
 * else the seeded default, else a hard fallback. A per-instance `height` on the
 * annotation overrides the style's height.
 */
export const resolveTextStyle = (m: SceneModel, anno: TextAnno): TextStyle => {
  const base = (anno.styleId && m.textStyles[anno.styleId]) || m.textStyles[DEFAULT_TEXT_STYLE_ID] || FALLBACK_TEXT_STYLE;
  return anno.height !== undefined ? { ...base, height: anno.height } : base;
};

/** A dim style used when none resolves — the pre-styles built-in constants. */
const FALLBACK_DIM_STYLE: DimStyle = {
  id: DEFAULT_DIM_STYLE_ID,
  name: 'Default',
  lineWidth: 1.2,
  witnessWidth: 0.8,
  tickWidth: 1.4,
  tickAngle: 45,
  tickLength: 7,
};

/**
 * The effective {@link DimStyle} for a dimension: its `styleId` if set, else the
 * seeded default, else a hard fallback (`dimStyles` may be absent on models
 * deserialized before schema v28 and not re-normalised).
 */
export const resolveDimStyle = (m: SceneModel, dim: DimensionAnno): DimStyle =>
  (dim.styleId && m.dimStyles?.[dim.styleId]) || m.dimStyles?.[DEFAULT_DIM_STYLE_ID] || FALLBACK_DIM_STYLE;

/**
 * The {@link TextStyle} a dimension's **number** draws with: the dimension's own
 * `textStyleId` if set, else its dim style's, else `null` — meaning the built-in
 * constant-screen-size number (the pre-styles look).
 */
export const resolveDimTextStyle = (m: SceneModel, dim: DimensionAnno): TextStyle | null => {
  const id = dim.textStyleId ?? resolveDimStyle(m, dim).textStyleId;
  return (id && m.textStyles[id]) || null;
};

/**
 * The associative anchor (edge endpoint) nearest a point, within `tol`. Used by
 * the dimension command to bind a click to live geometry. `edgeIds` restricts
 * the search to the active editing context; omit it to search all edges.
 */
export const nearestAnchor = (
  m: SceneModel,
  p: Vec2,
  tol: number,
  edgeIds?: readonly Id[],
): AnchorRef | null => {
  const ids = edgeIds ?? Object.keys(m.edges);
  let best: AnchorRef | null = null;
  let bestD = tol;
  for (const id of ids) {
    const e = m.edges[id];
    if (!e) continue;
    for (const end of ['start', 'end'] as const) {
      const v = end === 'start' ? e.start : e.end;
      const d = Math.hypot(p[0] - v[0], p[1] - v[1]);
      if (d <= bestD) {
        bestD = d;
        best = { edgeId: id, end };
      }
    }
  }
  return best;
};

/**
 * The current world point of a dimension anchor: an edge endpoint (associative,
 * tracks the live vertex) or a free `point`. Returns null only for a dangling
 * edge reference.
 */
export const anchorPoint = (m: SceneModel, ref: AnchorRef): Vec2 | null => {
  if (ref.edgeId) {
    const e = m.edges[ref.edgeId];
    if (!e) return ref.point ? [ref.point[0], ref.point[1]] : null;
    const p = ref.end === 'start' ? e.start : e.end;
    return [p[0], p[1]];
  }
  return ref.point ? [ref.point[0], ref.point[1]] : null;
};

/** The two live endpoints of a dimension, or null if an anchor is missing. */
export const dimensionEndpoints = (m: SceneModel, dim: DimensionAnno): { a: Vec2; b: Vec2 } | null => {
  const a = anchorPoint(m, dim.a);
  const b = anchorPoint(m, dim.b);
  return a && b ? { a, b } : null;
};

/**
 * The measured value of a dimension (mm), derived live. `aligned` is the true
 * distance along the line; `linear` is the axis-projected span (the larger of
 * the |dx|/|dy| components — a horizontal or vertical dimension). A **rotated**
 * dimension (`direction` set) measures the a→b span projected onto that
 * direction. A **radius** dimension measures the arc edge's live radius via
 * `arcRadius` (never stored).
 */
export const dimensionValue = (m: SceneModel, dim: DimensionAnno): number => {
  if (dim.dimType === 'radius') {
    const e = dim.a.edgeId ? m.edges[dim.a.edgeId] : undefined;
    if (!e || !isArc(e.sweep)) return 0;
    return arcRadius(distance(e.start, e.end), e.sweep);
  }
  const ends = dimensionEndpoints(m, dim);
  if (!ends) return 0;
  const dx = ends.b[0] - ends.a[0];
  const dy = ends.b[1] - ends.a[1];
  if (dim.direction !== undefined)
    return Math.abs(dx * Math.cos(dim.direction) + dy * Math.sin(dim.direction));
  if (dim.dimType === 'linear') return Math.max(Math.abs(dx), Math.abs(dy));
  return Math.hypot(dx, dy);
};

/** A dimension's number as it reads on screen and in print: its value in its style's format (v110). */
export const dimensionText = (m: SceneModel, dim: DimensionAnno): string =>
  formatLength(dimensionValue(m, dim), resolveDimStyle(m, dim).numberFormat);

/**
 * The nearest arc edge to a point, within `tol` — for placing a radius
 * dimension by clicking on the arc itself (not just its endpoints). Searches
 * the arc curve interior, so a click near a vertex falls through to
 * `nearestAnchor` instead. `edgeIds` restricts the search scope.
 */
export const nearestArcEdge = (
  m: SceneModel,
  p: Vec2,
  tol: number,
  edgeIds?: readonly Id[],
): Id | null => {
  const ids = edgeIds ?? Object.keys(m.edges);
  let best: Id | null = null;
  let bestD = tol;
  for (const id of ids) {
    const e = m.edges[id];
    if (!e || !isArc(e.sweep)) continue;
    const cp = arcClosestPoint(e.start, e.end, e.sweep, p);
    const d = Math.hypot(p[0] - cp[0], p[1] - cp[1]);
    if (d <= bestD) {
      bestD = d;
      best = id;
    }
  }
  return best;
};

/** Net enclosed area of a solid (outer profile minus holes), in mm². */
export const extrusionAreaMm2 = (m: SceneModel, extrusionId: Id): number => {
  const ex = m.extrusions[extrusionId];
  if (!ex) return 0;
  // A slab with stairwells: the area of the region the plan fill, 3D and
  // section draw (outline minus holes minus stairwells, per piece).
  const h = resolveHeight(m, ex);
  if (stairwellRings(m, ex, h).length > 0) {
    let a = 0;
    for (const piece of extrusionRegion(m, ex, h)) {
      a += Math.abs(signedPolygonArea(piece.outer));
      for (const hole of piece.holes) a -= Math.abs(signedPolygonArea(hole));
    }
    return Math.max(0, a);
  }
  // Exact even with arc edges: shoelace + circular-segment corrections
  // (profileSignedArea), no tessellation error in schedules/labels.
  const area = Math.abs(profileSignedArea(m, ex.outerProfileId));
  if (area === 0) return 0;
  let net = area;
  for (const hid of ex.holeProfileIds) {
    net -= Math.abs(profileSignedArea(m, hid));
  }
  return Math.max(0, net);
};

/** Centroid of a solid's outer profile (label anchor default). */
export const extrusionCentroid = (m: SceneModel, extrusionId: Id): Vec2 | null => {
  const ex = m.extrusions[extrusionId];
  if (!ex) return null;
  const pts = profileRing(m, ex.outerProfileId);
  if (pts.length === 0) return null;
  let x = 0;
  let y = 0;
  for (const p of pts) {
    x += p[0];
    y += p[1];
  }
  return [x / pts.length, y / pts.length];
};

/** The text a tag shows, auto-filled from the tagged solid (level / height / area). */
export const tagText = (m: SceneModel, extrusionId: Id, field: 'level' | 'height' | 'area'): string => {
  const ex = m.extrusions[extrusionId];
  if (!ex) return '';
  if (field === 'level') return levelOfExtrusion(m, extrusionId)?.name ?? 'Level 0';
  if (field === 'height') return `${Math.round(ex.height)} mm`;
  // area: m² to 1 decimal.
  return `${(extrusionAreaMm2(m, extrusionId) / 1e6).toFixed(1)} m²`;
};
