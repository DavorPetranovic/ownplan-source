/**
 * Circular-arc primitives for arc-annotated edges (`Edge.sweep`).
 *
 * An arc is stored as chord endpoints + a signed included angle (`sweep`,
 * radians, CCW positive, DXF-bulge semantics: `bulge = tan(sweep/4)`). All
 * derived quantities — center, radius, sagitta, midpoint — are computed here
 * in closed form. Zero dependencies beyond vec2; fully unit-testable.
 */

import { type Vec2, sub, add, scale, distance, normalize, normalLeft } from './vec2';

/** Sweeps with |sweep| below this are treated as straight segments. */
export const MIN_SWEEP = 1e-9;

/**
 * Default tessellation tolerance (max sagitta deviation, model-mm) shared by
 * 2D display, meshing, picking and export until zoom-keyed budgets land.
 */
export const ARC_TOL_MM = 1;

/**
 * Tessellation tolerance on paper (paper-mm): the model tolerance as it
 * prints at 1:100. Used where an arc is drawn at page size (a sheet
 * template, a drawing's frame cut), where 1 mm turns a small circle square.
 */
export const PAPER_ARC_TOL_MM = 0.01;

/**
 * Model-mm tolerance for an arc printed at 1:`scale`: the paper tolerance
 * scaled up, never coarser than the model tolerance.
 */
export const printArcTolerance = (scale: number): number => Math.min(ARC_TOL_MM, PAPER_ARC_TOL_MM * scale);

/** The chord + optional arc annotation every edge-like carries. */
export interface ArcEdgeLike {
  start: Vec2;
  end: Vec2;
  sweep?: number;
}

/**
 * Tessellate an edge-like into a point chain: the bare chord for a straight
 * edge, the arc's tolerance-bounded fan otherwise. The single entry point for
 * every consumer that needs polyline geometry from an edge.
 */
export const tessellateEdgePoints = (e: ArcEdgeLike, tolerance = ARC_TOL_MM): Vec2[] =>
  isArc(e.sweep) ? tessellateArc(e.start, e.end, e.sweep, tolerance) : [e.start, e.end];

/** True when the edge-like carries a meaningful arc annotation. */
export const isArc = (sweep: number | undefined): sweep is number =>
  sweep !== undefined && Math.abs(sweep) > MIN_SWEEP;

/** Fully derived arc geometry for a chord + sweep. */
export interface ArcGeometry {
  center: Vec2;
  radius: number;
  /** Angle (radians) of `start` from the center. */
  startAngle: number;
  /** Signed included angle; `endAngle = startAngle + sweep`. */
  sweep: number;
}

/**
 * Derive center/radius/start-angle from chord endpoints + signed sweep.
 * Returns null for a degenerate chord (coincident endpoints) or a
 * straight-segment sweep.
 */
export const arcFromChord = (start: Vec2, end: Vec2, sweep: number): ArcGeometry | null => {
  if (!isArc(sweep)) return null;
  const chord = distance(start, end);
  if (chord < 1e-12) return null;
  const half = Math.abs(sweep) / 2;
  const radius = chord / (2 * Math.sin(Math.min(half, Math.PI)));
  // Center sits on the chord's perpendicular bisector: left of the chord
  // direction for CCW sweeps, right for CW. `h` goes negative for major arcs
  // (|sweep| > π), flipping the center to the bulge side automatically.
  const mid = scale(add(start, end), 0.5);
  const h = radius * Math.cos(half); // signed distance chord midpoint → center
  const n = normalize(normalLeft(sub(end, start))); // left of start→end
  const center = add(mid, scale(n, sweep > 0 ? h : -h));
  const startAngle = Math.atan2(start[1] - center[1], start[0] - center[0]);
  return { center, radius, startAngle, sweep };
};

/** Radius for a chord length + sweep (no center needed). */
export const arcRadius = (chordLength: number, sweep: number): number =>
  chordLength / (2 * Math.sin(Math.min(Math.abs(sweep) / 2, Math.PI)));

/**
 * The signed sweep giving `radius` for a chord of length `chordLength`,
 * preserving the sign and minor/major class of `current` (0 → a CCW minor arc).
 * A radius below `chord/2` clamps to a semicircle. Returns `current` unchanged
 * for a non-positive radius or a degenerate chord. Inverse of {@link arcRadius}.
 */
export const sweepForRadius = (chordLength: number, radius: number, current = 0): number => {
  if (radius <= 0 || chordLength < 1e-9) return current;
  const half = Math.asin(Math.min(1, chordLength / (2 * radius))); // sin(|sweep|/2) = chord/(2r)
  const mag = Math.abs(current) > Math.PI ? 2 * Math.PI - 2 * half : 2 * half;
  return (current < 0 ? -1 : 1) * mag;
};

/** Sagitta (bulge height from chord midpoint to arc midpoint). */
export const arcSagitta = (chordLength: number, sweep: number): number => {
  const r = arcRadius(chordLength, sweep);
  const half = Math.abs(sweep) / 2;
  return half <= Math.PI / 2 ? r * (1 - Math.cos(half)) : r * (1 + Math.abs(Math.cos(half)));
};

/** Signed sweep from a DXF bulge value (`bulge = tan(sweep/4)`). */
export const sweepFromBulge = (bulge: number): number => 4 * Math.atan(bulge);

/** DXF bulge from a signed sweep. */
export const bulgeFromSweep = (sweep: number): number => Math.tan(sweep / 4);

/** Point on the arc at normalized parameter t ∈ [0, 1] (t=0 start, t=1 end). */
export const arcPointAt = (g: ArcGeometry, t: number): Vec2 => {
  const a = g.startAngle + g.sweep * t;
  return [g.center[0] + g.radius * Math.cos(a), g.center[1] + g.radius * Math.sin(a)];
};

/** Unit tangent (direction of travel start→end) at parameter t ∈ [0, 1]. */
export const arcTangentAt = (g: ArcGeometry, t: number): Vec2 => {
  const a = g.startAngle + g.sweep * t;
  const s = Math.sign(g.sweep);
  return [-Math.sin(a) * s, Math.cos(a) * s];
};

/** Arc midpoint (the point the curve bulges through). */
export const arcMidpoint = (start: Vec2, end: Vec2, sweep: number): Vec2 => {
  const g = arcFromChord(start, end, sweep);
  if (!g) return scale(add(start, end), 0.5);
  return arcPointAt(g, 0.5);
};

/** Arc length (`radius · |sweep|`), falling back to chord length when straight. */
export const arcLength = (start: Vec2, end: Vec2, sweep: number | undefined): number => {
  const g = sweep !== undefined ? arcFromChord(start, end, sweep) : null;
  return g ? g.radius * Math.abs(g.sweep) : distance(start, end);
};

/**
 * Signed sweep through three points (start, through, end) — the 3-point arc
 * construction. Returns 0 when collinear (straight segment).
 */
export const sweepThroughPoint = (start: Vec2, through: Vec2, end: Vec2): number => {
  // Circumcenter via perpendicular bisector intersection.
  const ax = start[0], ay = start[1];
  const bx = through[0], by = through[1];
  const cx = end[0], cy = end[1];
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-12) return 0; // collinear
  const aa = ax * ax + ay * ay;
  const bb = bx * bx + by * by;
  const cc = cx * cx + cy * cy;
  const ux = (aa * (by - cy) + bb * (cy - ay) + cc * (ay - by)) / d;
  const uy = (aa * (cx - bx) + bb * (ax - cx) + cc * (bx - ax)) / d;
  const a0 = Math.atan2(ay - uy, ax - ux);
  const a1 = Math.atan2(by - uy, bx - ux);
  const a2 = Math.atan2(cy - uy, cx - ux);
  const TAU = Math.PI * 2;
  // CCW angular distances from start; through must lie between start and end.
  const dThrough = ((a1 - a0) % TAU + TAU) % TAU;
  const dEnd = ((a2 - a0) % TAU + TAU) % TAU;
  return dThrough <= dEnd ? dEnd : dEnd - TAU;
};

/**
 * Signed sweep of the circular arc from `start` to `end` that leaves `start`
 * tangent to `tangent` (a unit direction of travel). By the tangent–chord
 * angle theorem the central angle is twice the angle between the tangent and
 * the chord, so `sweep = 2·∠(tangent → chord)`; 0 when the endpoint lies
 * straight ahead. Used by tangent-continuous ("flowing") arc drawing.
 */
export const tangentArcSweep = (tangent: Vec2, start: Vec2, end: Vec2): number => {
  const chord = sub(end, start);
  const len = Math.hypot(chord[0], chord[1]);
  if (len < 1e-9) return 0;
  const cx = chord[0] / len;
  const cy = chord[1] / len;
  // Signed angle from tangent to the chord direction (CCW positive).
  const alpha = Math.atan2(tangent[0] * cy - tangent[1] * cx, tangent[0] * cx + tangent[1] * cy);
  return 2 * alpha;
};

/**
 * Unit direction of travel leaving the last vertex of a drawn polyline whose
 * segment `i` (vertices `i → i+1`) may carry `sweeps[i]`. For an arc segment
 * this is the arc's end tangent; for a straight one, the chord direction.
 * Returns null when there is no trailing segment (a single point).
 */
export const polylineTrailingTangent = (points: Vec2[], sweeps: readonly number[]): Vec2 | null => {
  const n = points.length;
  if (n < 2) return null;
  const a = points[n - 2];
  const b = points[n - 1];
  const sweep = sweeps[n - 2] ?? 0;
  if (isArc(sweep)) {
    const g = arcFromChord(a, b, sweep);
    if (g) return arcTangentAt(g, 1);
  }
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  return len > 1e-9 ? [dx / len, dy / len] : null;
};

/**
 * Closest point on the arc to `p` (closed form: project onto the center ray,
 * clamp to the angular span by comparing against endpoints).
 */
export const arcClosestPoint = (start: Vec2, end: Vec2, sweep: number, p: Vec2): Vec2 => {
  const g = arcFromChord(start, end, sweep);
  if (!g) return start;
  const a = Math.atan2(p[1] - g.center[1], p[0] - g.center[0]);
  const t = arcParamOfAngle(g, a);
  if (t !== null) return arcPointAt(g, t);
  const dStart = distance(p, start);
  const dEnd = distance(p, end);
  return dStart <= dEnd ? start : end;
};

/**
 * Normalized parameter t ∈ [0, 1] for a center-angle if it lies within the
 * arc's angular span, else null.
 */
export const arcParamOfAngle = (g: ArcGeometry, angle: number): number | null => {
  const TAU = Math.PI * 2;
  const rel = ((angle - g.startAngle) % TAU + TAU) % TAU; // CCW distance from startAngle
  if (g.sweep > 0) return rel <= g.sweep ? rel / g.sweep : null;
  const cw = rel === 0 ? 0 : TAU - rel; // CW distance from startAngle
  return cw <= -g.sweep ? cw / -g.sweep : null;
};

/**
 * Intersection points of an infinite line (through `p`, unit direction `dir`)
 * with a circle (`center`, `radius`). Returns 0, 1 (tangent), or 2 points.
 */
export const lineCircleIntersections = (p: Vec2, dir: Vec2, center: Vec2, radius: number): Vec2[] => {
  const f = sub(p, center);
  const b = f[0] * dir[0] + f[1] * dir[1]; // f·dir (dir is unit)
  const c = f[0] * f[0] + f[1] * f[1] - radius * radius;
  const disc = b * b - c;
  if (disc < -1e-9) return [];
  const root = Math.sqrt(Math.max(0, disc));
  const ts = root < 1e-9 ? [-b] : [-b - root, -b + root];
  return ts.map((t) => [p[0] + dir[0] * t, p[1] + dir[1] * t] as Vec2);
};

/**
 * Intersection points of two circles. Returns 0 (separate / contained /
 * concentric), 1 (tangent), or 2 points.
 */
export const circleCircleIntersections = (c0: Vec2, r0: number, c1: Vec2, r1: number): Vec2[] => {
  const d = distance(c0, c1);
  if (d < 1e-9) return []; // concentric (coincident or nested)
  if (d > r0 + r1 + 1e-9 || d < Math.abs(r0 - r1) - 1e-9) return []; // separate / contained
  const a = (r0 * r0 - r1 * r1 + d * d) / (2 * d);
  const h2 = r0 * r0 - a * a;
  const h = Math.sqrt(Math.max(0, h2));
  const ux = (c1[0] - c0[0]) / d;
  const uy = (c1[1] - c0[1]) / d;
  const mid: Vec2 = [c0[0] + a * ux, c0[1] + a * uy];
  if (h < 1e-9) return [mid]; // tangent
  return [
    [mid[0] - h * uy, mid[1] + h * ux],
    [mid[0] + h * uy, mid[1] - h * ux],
  ];
};

/**
 * Recompute the signed sweep of an arc (chord `start`→`end`) so it stays on the
 * circle of the given `center`, preserving the original rotation direction
 * (`sign`). Used when an arc endpoint is trimmed to a healed corner: both
 * endpoints already lie on the circle, so this keeps the arc's radius/centre
 * exact and only its span changes.
 */
export const sweepOnCircle = (center: Vec2, start: Vec2, end: Vec2, sign: number): number => {
  const TAU = Math.PI * 2;
  const aS = Math.atan2(start[1] - center[1], start[0] - center[0]);
  const aE = Math.atan2(end[1] - center[1], end[0] - center[0]);
  let d = ((aE - aS) % TAU + TAU) % TAU; // CCW delta in [0, 2π)
  if (sign < 0) d -= TAU; // CW representation in (-2π, 0]
  return d;
};

/**
 * Signed area between the chord and the arc (the circular segment). Positive
 * for CCW sweep — add to the shoelace sum of chord vertices for exact areas.
 */
export const arcSegmentArea = (start: Vec2, end: Vec2, sweep: number): number => {
  const g = arcFromChord(start, end, sweep);
  if (!g) return 0;
  const s = g.sweep;
  return 0.5 * g.radius * g.radius * (s - Math.sin(s));
};

/** Axis-aligned bounds of the arc: endpoints + any axis-crossing extrema in span. */
export const arcBounds = (start: Vec2, end: Vec2, sweep: number): { min: Vec2; max: Vec2 } => {
  const g = arcFromChord(start, end, sweep);
  const min: Vec2 = [Math.min(start[0], end[0]), Math.min(start[1], end[1])];
  const max: Vec2 = [Math.max(start[0], end[0]), Math.max(start[1], end[1])];
  if (!g) return { min, max };
  const HALF_PI = Math.PI / 2;
  for (let k = -4; k <= 4; k++) {
    const a = k * HALF_PI; // axis-aligned extremum angles: 0, ±π/2, ±π, …
    if (arcParamOfAngle(g, a) === null) continue;
    const x = g.center[0] + g.radius * Math.cos(a);
    const y = g.center[1] + g.radius * Math.sin(a);
    if (x < min[0]) min[0] = x;
    if (y < min[1]) min[1] = y;
    if (x > max[0]) max[0] = x;
    if (y > max[1]) max[1] = y;
  }
  return { min, max };
};

/**
 * Tessellate the arc into a point chain from start to end (inclusive both
 * ends). Segment count is tolerance-based: max sagitta error ≤ `tolerance`
 * (model units), clamped to [1, maxSegments].
 */
export const tessellateArc = (
  start: Vec2,
  end: Vec2,
  sweep: number,
  tolerance: number,
  maxSegments = 256,
): Vec2[] => {
  const g = arcFromChord(start, end, sweep);
  if (!g) return [start, end];
  // Sagitta error of an n-segment chord fan: r·(1 - cos(|sweep|/2n)) ≤ tol.
  const halfStep = Math.acos(Math.max(-1, Math.min(1, 1 - tolerance / g.radius)));
  const segs = Math.max(
    1,
    Math.min(maxSegments, halfStep > 1e-9 ? Math.ceil(Math.abs(g.sweep) / (2 * halfStep)) : maxSegments),
  );
  const pts: Vec2[] = [start];
  for (let i = 1; i < segs; i++) pts.push(arcPointAt(g, i / segs));
  pts.push(end);
  return pts;
};
