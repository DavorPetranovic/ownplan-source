/**
 * Section profile outlines for the profile editor: a profile as editable
 * rings (corner points plus one arc sweep per edge), and a tolerant compare of
 * two profiles' rings.
 *
 * A parametric profile's fillets and round sections seed as real arc edges
 * (one edge per fillet, four quarter arcs per circle), so the editor shows the
 * few nodes the shape is made of instead of the 0.25 mm tessellation the
 * member bodies use. A custom profile seeds as its stored polygon.
 */
import type { Vec2 } from '../geometry/vec2';
import type { SectionProfile } from '../types';
import { SECTION_SHAPE_DIMS, sectionDimsProblem, sectionProfileRings, type SectionRings } from './shapes';

/** One closed ring as editor edges: edge i runs from points[i] to points[i+1] (wrapping), arc when sweeps[i] != 0. */
export interface ArcRing {
  points: Vec2[];
  /** Signed included angle per edge (radians, CCW positive; 0 = straight). */
  sweeps: number[];
}

/** A profile's outline as editor rings: outer CCW, holes CW. */
export interface ProfileOutline {
  outer: ArcRing;
  holes: ArcRing[];
}

const SAME_PT = 1e-9;

const chordArea = (pts: readonly Vec2[]): number => {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
};

/** The same ring traversed the other way: edge i becomes the reverse of edge n-1-i. */
const reversed = (r: ArcRing): ArcRing => {
  const n = r.points.length;
  const points: Vec2[] = [];
  const sweeps: number[] = [];
  for (let i = 0; i < n; i++) {
    // New edge i runs from old point (n - i) % n back to old point n - 1 - i.
    points.push(r.points[(n - i) % n]);
    const s = r.sweeps[n - 1 - i] ?? 0;
    sweeps.push(s === 0 ? 0 : -s);
  }
  return { points, sweeps };
};

const woundArc = (r: ArcRing, ccw: boolean): ArcRing => ((chordArea(r.points) > 0) === ccw ? r : reversed(r));

/**
 * {@link filletPolygon}'s corners and radii as editor edges: a rounded corner
 * becomes one arc edge between its two tangent points. The tangent geometry is
 * the same as filletPolygon's, so the two describe the same outline.
 */
export const filletPolygonArcs = (corners: readonly Vec2[], radii: readonly number[]): ArcRing => {
  const n = corners.length;
  const points: Vec2[] = [];
  const sweeps: number[] = [];
  const push = (p: Vec2, sweep: number) => {
    const last = points[points.length - 1];
    if (last && Math.hypot(last[0] - p[0], last[1] - p[1]) < SAME_PT) {
      // A fillet that uses its whole edge meets the next one: one point, the later edge.
      sweeps[sweeps.length - 1] = sweep;
      return;
    }
    points.push([p[0], p[1]]);
    sweeps.push(sweep);
  };
  for (let i = 0; i < n; i++) {
    const p = corners[i];
    const r0 = radii[i] ?? 0;
    const a = corners[(i + n - 1) % n];
    const b = corners[(i + 1) % n];
    const la = Math.hypot(a[0] - p[0], a[1] - p[1]);
    const lb = Math.hypot(b[0] - p[0], b[1] - p[1]);
    if (!(r0 > 0) || la < 1e-9 || lb < 1e-9) {
      push(p, 0);
      continue;
    }
    const ua: Vec2 = [(a[0] - p[0]) / la, (a[1] - p[1]) / la];
    const ub: Vec2 = [(b[0] - p[0]) / lb, (b[1] - p[1]) / lb];
    const theta = Math.acos(Math.max(-1, Math.min(1, ua[0] * ub[0] + ua[1] * ub[1])));
    if (theta < 1e-6 || Math.PI - theta < 1e-6) {
      push(p, 0);
      continue;
    }
    const tanHalf = Math.tan(theta / 2);
    const r = Math.min(r0, (Math.min(la, lb) / 2) * tanHalf);
    const dist = r / tanHalf;
    const t0: Vec2 = [p[0] + ua[0] * dist, p[1] + ua[1] * dist];
    const t1: Vec2 = [p[0] + ub[0] * dist, p[1] + ub[1] * dist];
    const bis: Vec2 = [ua[0] + ub[0], ua[1] + ub[1]];
    const bl = Math.hypot(bis[0], bis[1]);
    const cd = r / Math.sin(theta / 2);
    const c: Vec2 = [p[0] + (bis[0] / bl) * cd, p[1] + (bis[1] / bl) * cd];
    let sweep = Math.atan2(t1[1] - c[1], t1[0] - c[0]) - Math.atan2(t0[1] - c[1], t0[0] - c[0]);
    while (sweep > Math.PI) sweep -= 2 * Math.PI;
    while (sweep < -Math.PI) sweep += 2 * Math.PI;
    push(t0, sweep);
    push(t1, 0);
  }
  // The ring closes on its first point: a last point on top of it goes.
  if (points.length > 1) {
    const f = points[0];
    const l = points[points.length - 1];
    if (Math.hypot(f[0] - l[0], f[1] - l[1]) < SAME_PT) {
      points.pop();
      sweeps.pop();
    }
  }
  return { points, sweeps };
};

/** A circle as four quarter arcs (CCW), nodes at the quadrant points. */
const circleArcs = (r: number): ArcRing => ({
  points: [[r, 0], [0, r], [-r, 0], [0, -r]],
  sweeps: [Math.PI / 2, Math.PI / 2, Math.PI / 2, Math.PI / 2],
});

const roundedRectArcs = (hx: number, hy: number, r: number): ArcRing =>
  filletPolygonArcs([[-hx, -hy], [hx, -hy], [hx, hy], [-hx, hy]], [r, r, r, r]);

const nonNeg = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

const straight = (pts: Vec2[]): ArcRing => ({ points: pts.map((p): Vec2 => [p[0], p[1]]), sweeps: pts.map(() => 0) });

/**
 * A profile's outline as editor rings, in the profile frame (the frame its
 * members use). Parametric shapes keep their fillets and circles as arcs; a
 * custom profile is its stored polygon. Null when the profile cannot be drawn.
 */
export const sectionProfileOutline = (p: Pick<SectionProfile, 'shape' | 'dims' | 'outer' | 'holes'> | null | undefined): ProfileOutline | null => {
  if (!p) return null;
  if (p.shape === 'custom' || !SECTION_SHAPE_DIMS[p.shape]) {
    const rings = sectionProfileRings(p);
    if (!rings) return null;
    return { outer: straight(rings.outer), holes: rings.holes.map(straight) };
  }
  if (sectionDimsProblem(p.shape, p.dims)) return null;
  const d = p.dims!;
  const D = d.d!;
  const H = D / 2;
  const B = (d.b ?? D) / 2;
  const outer = (corners: Vec2[], radii: number[]): ProfileOutline => ({ outer: woundArc(filletPolygonArcs(corners, radii), true), holes: [] });
  switch (p.shape) {
    case 'rectangle': {
      const r = Math.min(nonNeg(d.r), Math.min(B, H));
      return { outer: woundArc(roundedRectArcs(B, H, r), true), holes: [] };
    }
    case 'circle':
      return { outer: circleArcs(H), holes: [] };
    case 'ishape': {
      const tf = d.tf!;
      const w = d.tw! / 2;
      const r1 = nonNeg(d.r1);
      return outer(
        [
          [-B, -H], [B, -H], [B, -H + tf], [w, -H + tf], [w, H - tf], [B, H - tf],
          [B, H], [-B, H], [-B, H - tf], [-w, H - tf], [-w, -H + tf], [-B, -H + tf],
        ],
        [0, 0, 0, r1, r1, 0, 0, 0, 0, r1, r1, 0],
      );
    }
    case 'channel': {
      const tf = d.tf!;
      const tw = d.tw!;
      const r1 = nonNeg(d.r1);
      return outer(
        [[-B, -H], [B, -H], [B, -H + tf], [-B + tw, -H + tf], [-B + tw, H - tf], [B, H - tf], [B, H], [-B, H]],
        [0, 0, 0, r1, r1, 0, 0, 0],
      );
    }
    case 'angle': {
      const t = d.t!;
      const r1 = nonNeg(d.r1);
      return outer([[-B, -H], [B, -H], [B, -H + t], [-B + t, -H + t], [-B + t, H], [-B, H]], [0, 0, 0, r1, 0, 0]);
    }
    case 'tee': {
      const tf = d.tf!;
      const w = d.tw! / 2;
      const r1 = nonNeg(d.r1);
      return outer(
        [[-w, -H], [w, -H], [w, H - tf], [B, H - tf], [B, H], [-B, H], [-B, H - tf], [-w, H - tf]],
        [0, 0, r1, 0, 0, 0, 0, r1],
      );
    }
    case 'rhs': {
      const t = d.t!;
      const ro = Math.min(nonNeg(d.ro), Math.min(B, H));
      // The same inner radius rule as parametricRings.
      const ri = Math.min(Math.max(d.ri !== undefined ? nonNeg(d.ri) : 0, ro - t, 0), Math.min(B, H) - t);
      return { outer: woundArc(roundedRectArcs(B, H, ro), true), holes: [woundArc(roundedRectArcs(B - t, H - t, ri), false)] };
    }
    case 'chs':
      return { outer: circleArcs(H), holes: [woundArc(circleArcs(H - d.t!), false)] };
    default:
      return null;
  }
};

/** Distance from `p` to the closed polyline `ring`. */
const distToRing = (p: Vec2, ring: readonly Vec2[]): number => {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
    const d = Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
    if (d < best) best = d;
  }
  return best;
};

/** Every vertex of each ring lies within `tol` of the other ring. */
const sameRing = (a: readonly Vec2[], b: readonly Vec2[], tol: number): boolean =>
  a.every((p) => distToRing(p, b) <= tol) && b.every((p) => distToRing(p, a) <= tol);

/**
 * Whether two sets of profile rings draw the same outline within `tol` mm
 * (vertex to polyline, both ways; each hole matched to one hole). Built for
 * rings tessellated differently from the same arcs, so the editor's round trip
 * of an unchanged parametric profile reads as no change.
 */
export const sectionRingsMatch = (a: SectionRings, b: SectionRings, tol = 0.5): boolean => {
  if (a.holes.length !== b.holes.length) return false;
  if (!sameRing(a.outer, b.outer, tol)) return false;
  const free = b.holes.map((_, i) => i);
  for (const h of a.holes) {
    const at = free.findIndex((j) => sameRing(h, b.holes[j], tol));
    if (at < 0) return false;
    free.splice(at, 1);
  }
  return true;
};
