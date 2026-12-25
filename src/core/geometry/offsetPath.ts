/**
 * Offset a plan path (an open polyline, a closed outline or a wall baseline)
 * by a distance to one side, keeping arcs as arcs.
 *
 * A path is its vertices plus one signed sweep per segment (0 = straight, the
 * repo's edge convention: segment i runs points[i] -> points[i+1], wrapping on a
 * closed path). Every segment is moved sideways by `d` along the left normal of
 * its direction of travel (negative `d` = the right side). A straight segment
 * keeps its direction; an arc keeps its centre and changes radius by `d`, so it
 * stays a concentric arc.
 *
 * Neighbouring offset segments meet where their offset primitives cross: two
 * lines at their mitre point; a line and an arc, or two arcs, at the
 * line-circle or circle-circle intersection nearest to the tangent mitre (the
 * same choice `cornerHealing` makes). At a tangent join the offset ends already
 * coincide. Each arc's sweep is then re-spanned on its own centre between its
 * new corners.
 *
 * Returns null when the offset is degenerate: an arc that would collapse
 * through its centre or flip its span, a straight segment that would flip
 * direction, or a kink whose offset primitives no longer meet (the distance is
 * larger than the geometry can take without trimming).
 */
import { type Vec2 } from './vec2';
import {
  arcFromChord,
  arcSegmentArea,
  arcTangentAt,
  circleCircleIntersections,
  isArc,
  lineCircleIntersections,
  sweepOnCircle,
} from './arc';

export interface PlanPath {
  points: Vec2[];
  /** One signed sweep per segment (0 or absent = straight); length = segment count. */
  sweeps: number[];
  closed: boolean;
}

const EPS = 1e-9;

const left = (t: Vec2): Vec2 => [-t[1], t[0]];

const unit = (a: Vec2, b: Vec2): Vec2 | null => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l = Math.hypot(dx, dy);
  return l < EPS ? null : [dx / l, dy / l];
};

/** Intersection of the lines p + s·u and q + t·v, or null when parallel. */
const intersect = (p: Vec2, u: Vec2, q: Vec2, v: Vec2): Vec2 | null => {
  const den = u[0] * v[1] - u[1] * v[0];
  if (Math.abs(den) < 1e-9) return null;
  const s = ((q[0] - p[0]) * v[1] - (q[1] - p[1]) * v[0]) / den;
  return [p[0] + s * u[0], p[1] + s * u[1]];
};

const dist2 = (a: Vec2, b: Vec2): number => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;

interface SegOffset {
  /** Unit tangent at the segment's start and end (direction of travel). */
  t0: Vec2;
  t1: Vec2;
  /** The offset segment's start and end before the corners are resolved. */
  a: Vec2;
  b: Vec2;
  /** The offset arc's circle (absent on a straight segment). */
  circle?: { center: Vec2; radius: number };
}

export const offsetPath = (path: PlanPath, d: number): PlanPath | null => {
  const { points, closed } = path;
  const n = points.length;
  const segCount = closed ? n : n - 1;
  const anyArc = path.sweeps.slice(0, segCount).some((s) => isArc(s));
  // A closed outline needs three vertices, or two when an arc closes it (a circle).
  if (n < 2 || segCount < 1 || (closed && n < (anyArc ? 2 : 3)) || !Number.isFinite(d)) return null;

  const segs: SegOffset[] = [];
  for (let i = 0; i < segCount; i++) {
    const p = points[i];
    const q = points[(i + 1) % n];
    const sw = path.sweeps[i] ?? 0;
    const g = isArc(sw) ? arcFromChord(p, q, sw) : null;
    if (g) {
      const t0 = arcTangentAt(g, 0);
      const t1 = arcTangentAt(g, 1);
      // Left of the travel direction points at the centre on a CCW arc, away on a CW one.
      const r = g.radius - (sw > 0 ? d : -d);
      if (r <= 1e-6) return null;
      const l0 = left(t0);
      const l1 = left(t1);
      segs.push({
        t0,
        t1,
        a: [p[0] + d * l0[0], p[1] + d * l0[1]],
        b: [q[0] + d * l1[0], q[1] + d * l1[1]],
        circle: { center: g.center, radius: r },
      });
    } else {
      const t = unit(p, q);
      if (!t) return null;
      const l = left(t);
      segs.push({ t0: t, t1: t, a: [p[0] + d * l[0], p[1] + d * l[1]], b: [q[0] + d * l[0], q[1] + d * l[1]] });
    }
  }

  // The corner where segment `i` (incoming) meets segment `j` (outgoing), or null when they no longer meet.
  const corner = (i: number, j: number): Vec2 | null => {
    const inc = segs[i];
    const out = segs[j];
    const cross = inc.t1[0] * out.t0[1] - inc.t1[1] * out.t0[0];
    const dot = inc.t1[0] * out.t0[0] + inc.t1[1] * out.t0[1];
    // A tangent (or collinear) join: both offset ends sit on the same normal.
    if (Math.abs(cross) < 1e-9 && dot > 0) return inc.b;
    const mitre = intersect(inc.b, inc.t1, out.a, out.t0) ?? inc.b;
    if (!inc.circle && !out.circle) return mitre;
    let hits: Vec2[];
    if (inc.circle && out.circle)
      hits = circleCircleIntersections(inc.circle.center, inc.circle.radius, out.circle.center, out.circle.radius);
    else if (inc.circle) hits = lineCircleIntersections(out.a, out.t0, inc.circle.center, inc.circle.radius);
    else hits = lineCircleIntersections(inc.b, inc.t1, out.circle!.center, out.circle!.radius);
    if (hits.length === 0) return null;
    return hits.reduce((best, h) => (dist2(h, mitre) < dist2(best, mitre) ? h : best));
  };

  const outPts: Vec2[] = [];
  for (let k = 0; k < n; k++) {
    if (!closed && k === 0) outPts.push(segs[0].a);
    else if (!closed && k === n - 1) outPts.push(segs[segCount - 1].b);
    else {
      const c = corner((k - 1 + segCount) % segCount, k % segCount);
      if (!c) return null;
      outPts.push(c);
    }
  }

  const sweeps: number[] = [];
  for (let i = 0; i < segCount; i++) {
    const a = outPts[i];
    const b = outPts[(i + 1) % n];
    const sw = path.sweeps[i] ?? 0;
    const circle = segs[i].circle;
    if (circle) {
      // Re-span the arc on its own centre; a span that flipped or wrapped means the offset ran past it.
      const ns = sweepOnCircle(circle.center, a, b, sw);
      if (!isArc(ns) || Math.abs(ns - sw) > Math.PI - 1e-6) return null;
      sweeps.push(ns);
    } else {
      // A straight segment that reversed direction: the offset passed through it.
      const t = segs[i].t0;
      if ((b[0] - a[0]) * t[0] + (b[1] - a[1]) * t[1] <= EPS) return null;
      sweeps.push(0);
    }
  }

  return { points: outPts, sweeps, closed };
};

/**
 * Signed area of a closed path (CCW positive). With `sweeps` each arc's
 * circular segment is added, so a two-arc circle has its true area; without
 * them only the vertex polygon counts.
 */
export const pathSignedArea = (points: Vec2[], sweeps?: readonly number[]): number => {
  let a = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const q = points[(i + 1) % points.length];
    a += (p[0] * q[1] - q[0] * p[1]) / 2;
    const sw = sweeps?.[i] ?? 0;
    if (isArc(sw)) a += arcSegmentArea(p, q, sw);
  }
  return a;
};
