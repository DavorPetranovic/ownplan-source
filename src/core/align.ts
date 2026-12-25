/**
 * Alignment-inference snapping for a dragged point (the Move command). Beyond the
 * plain "land on a nearby vertex/edge" snap (`snapAmong`), this lets a moved point
 * lock onto geometry that is **off to the side** — it snaps when the point lines
 * up with another vertex along an axis, or lands on the infinite line extending an
 * existing edge:
 *
 *  - **axis guides** — a vertical (shared X) or horizontal (shared Y) line through
 *    any candidate vertex, so the point aligns with a far-away corner;
 *  - **edge extensions** — the infinite line through any candidate edge, so the
 *    point lands collinear with an existing run (even past its end);
 *  - **intersections** — when two such lines both qualify, their crossing is a full
 *    2-D lock (e.g. the column of one vertex × the row of another).
 *
 * A real **vertex** under the cursor always wins (strongest). Otherwise the snap
 * with the smallest "cost" wins, where a single line's cost is its perpendicular
 * distance and an intersection's cost is the larger of its two line distances — so
 * being right on an edge beats a loose far-off intersection, but a tight
 * intersection beats a lone guide. Returns the corrected point plus the guide
 * segments to draw (dashed lines back to what it aligned with), or null.
 *
 * Frame-agnostic: `candidates`, `m`, and the result all share one coordinate frame.
 */

import { type Vec2 } from './geometry/vec2';
import { type SnapEdge, snapAmong } from './model';

const EPS = 1e-9;
const COINCIDENT = 1e-6;

/** A dashed guide line to draw from the snapped point back to its reference. */
export interface AlignGuide {
  from: Vec2; // the snapped point
  to: Vec2; // the reference vertex / edge endpoint it aligned with
}

export interface AlignSnap {
  point: Vec2; // the corrected (snapped) position
  kind: 'vertex' | 'edge' | 'align'; // landed on a vertex, on an edge, or an alignment line
  guides: AlignGuide[]; // alignment guides to render (empty for a plain point snap)
}

/** An infinite line: a point on it, a unit direction, and what to draw a guide to. */
interface Line {
  p: Vec2;
  dir: Vec2;
  axisRef: Vec2 | null; // axis guide: the vertex it passes through (guide target)
  segA: Vec2 | null; // edge extension: segment endpoints (guide drawn only past them)
  segB: Vec2 | null;
}

const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const dot = (a: Vec2, b: Vec2): number => a[0] * b[0] + a[1] * b[1];
const cross = (a: Vec2, b: Vec2): number => a[0] * b[1] - a[1] * b[0];
const dist = (a: Vec2, b: Vec2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
const eq = (a: Vec2, b: Vec2): boolean => Math.abs(a[0] - b[0]) < COINCIDENT && Math.abs(a[1] - b[1]) < COINCIDENT;

/** Perpendicular distance from point `m` to line `L`. */
const lineDist = (L: Line, m: Vec2): number => Math.abs(cross(sub(m, L.p), L.dir));

/** Foot of the perpendicular from `m` onto line `L`. */
const footOf = (L: Line, m: Vec2): Vec2 => {
  const t = dot(sub(m, L.p), L.dir);
  return [L.p[0] + L.dir[0] * t, L.p[1] + L.dir[1] * t];
};

/** Intersection of two lines, or null when (near) parallel. */
const intersect = (a: Line, b: Line): Vec2 | null => {
  const denom = cross(a.dir, b.dir);
  if (Math.abs(denom) < EPS) return null;
  const t = cross(sub(b.p, a.p), b.dir) / denom;
  return [a.p[0] + a.dir[0] * t, a.p[1] + a.dir[1] * t];
};

/**
 * The guide for a line at the snapped point, or null when none is warranted
 * (an edge snap whose foot lands within the segment is "on the edge", not an
 * off-to-the-side alignment, so it needs no guide).
 */
const guideFor = (L: Line, snapped: Vec2): AlignGuide | null => {
  if (L.axisRef) return { from: snapped, to: L.axisRef };
  if (L.segA && L.segB) {
    const len = dist(L.segA, L.segB);
    const t = dot(sub(snapped, L.segA), L.dir);
    if (t >= -COINCIDENT && t <= len + COINCIDENT) return null; // on the segment itself
    return { from: snapped, to: t < 0 ? L.segA : L.segB }; // extension: draw to the near end
  }
  return null;
};

export const snapPointWithAlignment = (
  candidates: SnapEdge[],
  m: Vec2,
  tolerance: number,
  exclude: Vec2[] = [],
): AlignSnap | null => {
  if (tolerance <= 0) return null;
  const isExcluded = (q: Vec2): boolean => exclude.some((e) => eq(e, q));

  // A real vertex under the cursor is the strongest snap — take it outright.
  const direct = snapAmong(candidates, m, tolerance, exclude);
  if (direct && direct.kind === 'vertex') return { point: direct.point, kind: 'vertex', guides: [] };

  // Build alignment lines: an extension line per edge + axis guides per vertex.
  const lines: Line[] = [];
  const seen: Vec2[] = [];
  for (const e of candidates) {
    const d = sub(e.end, e.start);
    const len = Math.hypot(d[0], d[1]);
    if (len > EPS) {
      lines.push({ p: [e.start[0], e.start[1]], dir: [d[0] / len, d[1] / len], axisRef: null, segA: e.start, segB: e.end });
    }
    for (const v of [e.start, e.end]) {
      if (isExcluded(v) || seen.some((q) => eq(q, v))) continue;
      seen.push(v);
      lines.push({ p: [v[0], v[1]], dir: [0, 1], axisRef: v, segA: null, segB: null }); // vertical (shared X)
      lines.push({ p: [v[0], v[1]], dir: [1, 0], axisRef: v, segA: null, segB: null }); // horizontal (shared Y)
    }
  }

  // Lines the point is within tolerance of (perpendicular).
  const near = lines.filter((L) => lineDist(L, m) <= tolerance);
  if (near.length === 0) return null;

  // Best single-line snap: project onto the nearest line (cost = its distance).
  let best: { point: Vec2; cost: number; guides: AlignGuide[] } | null = null;
  for (const L of near) {
    const cost = lineDist(L, m);
    if (!best || cost < best.cost) {
      const point = footOf(L, m);
      const g = guideFor(L, point);
      best = { point, cost, guides: g ? [g] : [] };
    }
  }

  // Better still: an intersection of two lines (a full 2-D lock). Its cost is the
  // larger of the two line distances, and it must land within tolerance of `m`;
  // ties favour the intersection (richer lock).
  for (let i = 0; i < near.length; i++) {
    for (let j = i + 1; j < near.length; j++) {
      const x = intersect(near[i], near[j]);
      if (!x || dist(x, m) > tolerance) continue;
      const cost = Math.max(lineDist(near[i], m), lineDist(near[j], m));
      if (!best || cost <= best.cost) {
        const guides = [guideFor(near[i], x), guideFor(near[j], x)].filter((g): g is AlignGuide => g !== null);
        best = { point: x, cost, guides };
      }
    }
  }

  // `align` when guides were drawn (axis/extension/intersection); otherwise the
  // point landed on an edge's own span — a plain on-edge snap.
  return best ? { point: best.point, kind: best.guides.length ? 'align' : 'edge', guides: best.guides } : null;
};

// --- Unified snap resolver ------------------------------------------------

/** A 1-DOF motion constraint for the resolver (push-pull offsets along the normal). */
export type SnapConstraint = { kind: 'normal'; a: Vec2; b: Vec2 };

/** Options selecting how {@link resolveSnap} interprets a snap. */
export interface SnapOptions {
  /** Anchor positions never to snap to (the moving geometry itself). */
  exclude?: Vec2[];
  /** Enable alignment inference (axis guides + edge extensions + intersections). */
  align?: boolean;
  /** Constrain the result to a 1-DOF motion (push-pull normal / split edge). */
  constrainTo?: SnapConstraint;
}

/** The single snap result every tool consumes. */
export interface SnapHit {
  point: Vec2; // the snapped point (drives the on-screen marker)
  kind: 'vertex' | 'edge' | 'align'; // for the marker glyph
  guides: AlignGuide[]; // alignment guides (off-to-the-side feedback), else empty
  distance: number | null; // the 1-DOF scalar when `constrainTo` is set, else null
}

/**
 * **The one snap method every tool references.** Given a candidate set (in the
 * same frame as `raw`) and a tolerance, it resolves a snap according to `opts`:
 *
 *  - default — snap `raw` to the nearest vertex/edge (the free-point snap, exactly
 *    like the measure/draw tools — so hovering geometry feels the same everywhere);
 *  - `align` — also align with things off to the side (`snapPointWithAlignment`);
 *  - `constrainTo:'normal'` — push-pull: snap to geometry around the cursor and
 *    return the perpendicular **offset** (`distance`) that puts the face level with it.
 *
 * The split/add-vertex tool uses the **free** mode and then projects the snapped
 * point onto its edge, so its glyph lands on the hovered geometry too.
 *
 * Returns a uniform {@link SnapHit} (point for the marker, optional guides, optional
 * 1-DOF scalar), or null when nothing is in range.
 */
export const resolveSnap = (
  candidates: SnapEdge[],
  raw: Vec2,
  tolerance: number,
  opts: SnapOptions = {},
): SnapHit | null => {
  if (tolerance <= 0) return null;
  const { exclude = [], align = false, constrainTo } = opts;

  if (constrainTo) {
    // Push-pull: search around the cursor, lock the perpendicular offset to its depth.
    const { a, b } = constrainTo;
    const s = snapAmong(candidates, raw, tolerance, exclude);
    if (!s) return null;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (len === 0) return null;
    const nx = -dy / len;
    const ny = dx / len;
    const mx = (a[0] + b[0]) / 2;
    const my = (a[1] + b[1]) / 2;
    const distance = (s.point[0] - mx) * nx + (s.point[1] - my) * ny;
    return { point: s.point, kind: s.kind, guides: [], distance };
  }

  if (align) {
    const s = snapPointWithAlignment(candidates, raw, tolerance, exclude);
    return s ? { point: s.point, kind: s.kind, guides: s.guides, distance: null } : null;
  }

  const s = snapAmong(candidates, raw, tolerance, exclude);
  return s ? { point: s.point, kind: s.kind, guides: [], distance: null } : null;
};
