/**
 * Moving an edge of a Free form. Both end vertices travel by one vector, and
 * every face that uses either of them has to stay planar (its plane may tilt).
 * Each such face gives at most one linear condition on the vector, so the
 * moves an edge allows form a linear subspace of dimension 0 to 3:
 *
 *  - a face that uses ONE of the two vertices is free when its other vertices
 *    lie on one line (a triangle), otherwise the vector stays in its plane;
 *  - a face that uses BOTH is free when its other vertices lie on one line
 *    parallel to the edge (a rectangle or parallelogram side) or are a single
 *    point (a triangle), otherwise the vector stays in its plane;
 *  - the vertices of a face's holes count as its vertices.
 *
 * Like the other operations, nothing here mutates its input.
 */
import { type Vec2 } from '../geometry/vec2';
import { type Vec3 } from '../geometry/vec3';
import {
  add,
  cross,
  distance,
  distancePointSegment2,
  distanceToPlane,
  dot,
  faceNormal,
  facePlane,
  faceVertexIndices,
  length,
  lerp,
  loopPoints,
  normalize,
  planeBasis,
  pointInPolygon2d,
  scale,
  segmentsTouch2d,
  signedArea2,
  sub,
  toPlane2d,
} from './math3';
import { freeformVolume } from './mesh';
import {
  FREEFORM_MIN_DISTANCE,
  FREEFORM_WELD_TOLERANCE,
  type FreeformRefusal,
  isClosedSolid,
  validateGeometry,
} from './ops';
import { SWEEP_TOUCH } from './sweep';
import { type FreeformFace, type FreeformGeometry, type Plane3 } from './types';

/** Two unit directions count as one within this (rad): the floor under the tolerance-based tests. */
const DIRECTION_EPS = 1e-6;

export const EDGE_MOVE_REASON_GONE = 'That edge no longer exists.';
export const EDGE_MOVE_REASON_PINNED = 'That edge cannot move: its faces would bend';
export const EDGE_MOVE_REASON_BENDS = 'That edge cannot move that way: its faces would bend';
export const EDGE_MOVE_REASON_FLATTENS = 'That move would flatten a face';
export const EDGE_MOVE_REASON_PASSES = 'That move would pass through the free form';
export const EDGE_MOVE_REASON_CROSSES = 'That move would make a face cross itself';

/** One condition on the move vector d: `normal . d = 0`, so that `face` stays planar. */
export interface EdgeMoveConstraint {
  /** Index into `geometry.faces`. */
  face: number;
  /** Unit normal of that face. */
  normal: Vec3;
}

export interface EdgeMoveFreedom {
  /** False when (a, b) is not an edge of any face; the rest is then empty. */
  isEdge: boolean;
  /** How many independent directions the edge may move in. */
  dimension: 0 | 1 | 2 | 3;
  /** Orthonormal directions spanning the allowed moves (`dimension` of them). */
  basis: Vec3[];
  /** Every face that restricts the move, in face order. */
  constraints: EdgeMoveConstraint[];
  /** For dimension 0: three faces whose planes together leave no direction. Empty otherwise. */
  pinnedBy: number[];
}

export interface FreeformEdgeMove {
  ok: true;
  /** The input geometry itself for a zero move. */
  geometry: FreeformGeometry;
  /** The moved edge's vertex indices in `geometry` (unchanged by the move). */
  edge: [number, number];
  /** The vector the vertices moved by: `d` with its sub-tolerance part outside the allowed moves removed. */
  delta: Vec3;
}
export type FreeformEdgeMoveResult = FreeformEdgeMove | FreeformRefusal;

const refuse = (reason: string): FreeformRefusal => ({ ok: false, reason });

const faceLoops = (face: FreeformFace): number[][] => (face.holes?.length ? [face.loop, ...face.holes] : [face.loop]);

/** True when a and b follow each other in a loop (outline or hole) of some face. */
export const isFreeformEdge = (geom: FreeformGeometry, a: number, b: number): boolean => {
  if (a === b || !geom.vertices[a] || !geom.vertices[b]) return false;
  for (const face of geom.faces) {
    for (const loop of faceLoops(face)) {
      for (let i = 0; i < loop.length; i++) {
        const p = loop[i];
        const q = loop[(i + 1) % loop.length];
        if ((p === a && q === b) || (p === b && q === a)) return true;
      }
    }
  }
  return false;
};

/**
 * The line a set of points lies on: `dir` is null when they are one point (or
 * none); the result is null when they are not on one line.
 */
const lineThrough = (points: readonly Vec3[]): { dir: Vec3 | null } | null => {
  if (points.length < 2) return { dir: null };
  let far = points[0];
  let reach = 0;
  for (const p of points) {
    const d = distance(points[0], p);
    if (d > reach) {
      reach = d;
      far = p;
    }
  }
  if (reach <= FREEFORM_WELD_TOLERANCE) return { dir: null };
  const dir = normalize(sub(far, points[0]));
  for (const p of points) {
    if (length(cross(sub(p, points[0]), dir)) > FREEFORM_WELD_TOLERANCE) return null;
  }
  return { dir };
};

/** The normal the move must stay perpendicular to for face `f` to stay planar; null when the face allows any move. */
const faceConstraint = (geom: FreeformGeometry, f: number, a: number, b: number): Vec3 | null => {
  const used = [...new Set(faceVertexIndices(geom.faces[f]))];
  const hasA = used.includes(a);
  const hasB = used.includes(b);
  if (!hasA && !hasB) return null;
  const fixed = used.filter((v) => v !== a && v !== b).map((v) => geom.vertices[v]);
  const line = lineThrough(fixed);
  if (line) {
    // One moving point and a line are always in one plane.
    if (!(hasA && hasB) || !line.dir) return null;
    // Two parallel lines are always in one plane. Parallel is judged like the line itself: no fixed
    // vertex further than the weld tolerance from the line along the edge through the first of them.
    const edgeDir = normalize(sub(geom.vertices[b], geom.vertices[a]));
    if (fixed.every((p) => length(cross(sub(p, fixed[0]), edgeDir)) <= FREEFORM_WELD_TOLERANCE)) return null;
  }
  const normal = faceNormal(geom, f);
  return length(normal) === 0 ? null : normal;
};

/** The largest distance (mm) between the first vertex of a face and its others. */
const faceReach = (geom: FreeformGeometry, f: number): number => {
  const used = faceVertexIndices(geom.faces[f]);
  let reach = 0;
  for (const v of used) reach = Math.max(reach, distance(geom.vertices[used[0]], geom.vertices[v]));
  return reach;
};

/** The faces that use vertex a or b. */
const touchedFaces = (geom: FreeformGeometry, a: number, b: number): number[] => {
  const out: number[] = [];
  geom.faces.forEach((face, f) => {
    if (faceVertexIndices(face).some((v) => v === a || v === b)) out.push(f);
  });
  return out;
};

/**
 * The moves edge (a, b) allows: an orthonormal basis of the vectors that keep
 * every face at its two vertices planar. A single restricting plane gives a
 * horizontal direction first, then the one up its slope; no restriction gives
 * the world axes.
 */
export const edgeMoveFreedom = (geometry: FreeformGeometry, a: number, b: number): EdgeMoveFreedom => {
  if (!isFreeformEdge(geometry, a, b)) return { isEdge: false, dimension: 0, basis: [], constraints: [], pinnedBy: [] };

  const constraints: EdgeMoveConstraint[] = [];
  for (const f of touchedFaces(geometry, a, b)) {
    const normal = faceConstraint(geometry, f, a, b);
    if (normal) constraints.push({ face: f, normal });
  }

  // Orthonormal span of the normals (Gram-Schmidt); `independent` are the faces that widened it.
  const span: Vec3[] = [];
  const independent: number[] = [];
  for (const c of constraints) {
    if (span.length === 3) break;
    let rest = c.normal;
    for (const e of span) rest = sub(rest, scale(e, dot(rest, e)));
    // A plane that leaves the planes before it by less than the weld tolerance across its own face is one of them.
    const off = length(rest);
    if (off <= DIRECTION_EPS || off * faceReach(geometry, c.face) <= FREEFORM_WELD_TOLERANCE) continue;
    span.push(normalize(rest));
    independent.push(c.face);
  }

  let basis: Vec3[];
  if (span.length === 0) {
    basis = [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ];
  } else if (span.length === 1) {
    const { u, v } = planeBasis({ origin: [0, 0, 0], normal: span[0] });
    basis = [u, v];
  } else if (span.length === 2) {
    basis = [normalize(cross(span[0], span[1]))];
  } else {
    basis = [];
  }
  // No negative zeros in the directions handed out.
  basis = basis.map((e): Vec3 => [e[0] + 0, e[1] + 0, e[2] + 0]);
  return {
    isEdge: true,
    dimension: basis.length as 0 | 1 | 2 | 3,
    basis,
    constraints,
    pinnedBy: basis.length === 0 ? independent : [],
  };
};

const projectOnto = (basis: readonly Vec3[], d: Vec3): Vec3 => {
  let out: Vec3 = [0, 0, 0];
  for (const e of basis) out = add(out, scale(e, dot(d, e)));
  return out;
};

/** `d` projected onto the moves edge (a, b) allows: [0, 0, 0] for a pinned edge or for no edge. */
export const constrainEdgeMove = (geometry: FreeformGeometry, a: number, b: number, d: Vec3): Vec3 =>
  projectOnto(edgeMoveFreedom(geometry, a, b).basis, d);

// --- checks on the moved geometry ---

/** Area vector of a loop (Newell, not normalised): its length is the enclosed area. */
const areaVector = (points: readonly Vec3[]): Vec3 => {
  let out: Vec3 = [0, 0, 0];
  for (let i = 0; i < points.length; i++) out = add(out, cross(points[i], points[(i + 1) % points.length]));
  return scale(out, 0.5);
};

/** How far (mm) the vertices of a face stray from its plane. */
const planarDeviation = (geom: FreeformGeometry, f: number): number => {
  const plane = facePlane(geom, f);
  if (length(plane.normal) === 0) return 0;
  let worst = 0;
  for (const v of faceVertexIndices(geom.faces[f])) {
    worst = Math.max(worst, Math.abs(distanceToPlane(plane, geom.vertices[v])));
  }
  return worst;
};

/** True when the face has an edge of no length or an outline of no width. */
const faceFlat = (geom: FreeformGeometry, f: number): boolean => {
  let longest = 0;
  for (const loop of faceLoops(geom.faces[f])) {
    for (let i = 0; i < loop.length; i++) {
      const l = distance(geom.vertices[loop[i]], geom.vertices[loop[(i + 1) % loop.length]]);
      if (l <= FREEFORM_WELD_TOLERANCE) return true;
      if (loop === geom.faces[f].loop && l > longest) longest = l;
    }
  }
  return length(areaVector(loopPoints(geom, geom.faces[f].loop))) <= FREEFORM_WELD_TOLERANCE * longest;
};

const ringSelfCrosses = (flat: readonly Vec2[]): boolean => {
  const n = flat.length;
  const tol = 1e-6;
  for (let i = 0; i < n; i++) {
    const p = flat[i];
    const q = flat[(i + 1) % n];
    // The next edge may only meet this one at their shared point.
    const r = flat[(i + 2) % n];
    if (distancePointSegment2(r, p, q) <= tol || distancePointSegment2(p, q, r) <= tol) return true;
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue; // adjacent across the closing point
      if (segmentsTouch2d(p, q, flat[j], flat[(j + 1) % n], tol)) return true;
    }
  }
  return false;
};

interface FlatFace {
  plane: Plane3;
  basis: { u: Vec3; v: Vec3 };
  /** Outline first, then the holes, in the plane's coordinates. */
  rings: Vec2[][];
}

const flatFace = (geom: FreeformGeometry, f: number): FlatFace | null => {
  const plane = facePlane(geom, f);
  if (length(plane.normal) === 0) return null;
  const basis = planeBasis(plane);
  const rings = faceLoops(geom.faces[f]).map((loop) => loop.map((i) => toPlane2d(plane, geom.vertices[i], basis)));
  return { plane, basis, rings };
};

/**
 * True when the loops of a face are a valid outline about its own normal: no
 * loop crossing itself or touching another, holes wound against the outline,
 * inside it and outside each other.
 */
const outlineValid = (geom: FreeformGeometry, f: number): boolean => {
  const flat = flatFace(geom, f);
  if (!flat) return false;
  const { rings } = flat;
  const tol = FREEFORM_WELD_TOLERANCE;
  for (let i = 0; i < rings.length; i++) {
    const ring = rings[i];
    if (signedArea2(ring) > 0 !== (i === 0) || ringSelfCrosses(ring)) return false;
    for (let j = i + 1; j < rings.length; j++) {
      const other = rings[j];
      const touch = ring.some((p, k) =>
        other.some((r, m) => segmentsTouch2d(p, ring[(k + 1) % ring.length], r, other[(m + 1) % other.length], tol)),
      );
      if (touch) return false;
      if (i > 0 && (pointInPolygon2d(ring[0], other) || pointInPolygon2d(other[0], ring))) return false;
    }
    if (i > 0 && !pointInPolygon2d(ring[0], rings[0])) return false;
  }
  return true;
};

/** True when the outer loop of a face crosses itself. */
const outlineSelfCrosses = (geom: FreeformGeometry, f: number): boolean => {
  const flat = flatFace(geom, f);
  return !!flat && ringSelfCrosses(flat.rings[0]);
};

const ringDistance = (p: Vec2, ring: readonly Vec2[]): number => {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    best = Math.min(best, distancePointSegment2(p, ring[i], ring[(i + 1) % ring.length]));
  }
  return best;
};

/** True when a point of the face's plane is on the face, its outline and the rims of its holes included (within `tol`). */
const onFlatFace = (flat: FlatFace, point: Vec3, tol: number): boolean => {
  const p = toPlane2d(flat.plane, point, flat.basis);
  const [outer, ...holes] = flat.rings;
  if (!pointInPolygon2d(p, outer) && ringDistance(p, outer) > tol) return false;
  for (const hole of holes) if (pointInPolygon2d(p, hole) && ringDistance(p, hole) > tol) return false;
  return true;
};

/** True when a loop edge of face `f` runs through face `g`: its ends clear of g's plane on opposite sides, meeting g on the face. */
const edgesPierce = (geom: FreeformGeometry, f: number, g: FlatFace): boolean => {
  for (const loop of faceLoops(geom.faces[f])) {
    for (let i = 0; i < loop.length; i++) {
      const p = geom.vertices[loop[i]];
      const q = geom.vertices[loop[(i + 1) % loop.length]];
      const sp = distanceToPlane(g.plane, p);
      const sq = distanceToPlane(g.plane, q);
      if (!((sp > SWEEP_TOUCH && sq < -SWEEP_TOUCH) || (sp < -SWEEP_TOUCH && sq > SWEEP_TOUCH))) continue;
      if (onFlatFace(g, lerp(p, q, sp / (sp - sq)), SWEEP_TOUCH)) return true;
    }
  }
  return false;
};

/** True when faces f and g pass through each other (sharing an edge or a vertex, or lying in one plane, is not that). */
const facesCross = (geom: FreeformGeometry, f: number, g: number): boolean => {
  const flatF = flatFace(geom, f);
  const flatG = flatFace(geom, g);
  if (!flatF || !flatG) return false;
  return edgesPierce(geom, f, flatG) || edgesPierce(geom, g, flatF);
};

/** Signed distance of r from the line p-q (positive on its left). */
const sideOf = (p: Vec2, q: Vec2, r: Vec2): number => {
  const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
  return l === 0 ? 0 : ((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])) / l;
};

/** True when two segments cross at a point inside both (an end on the other segment is not that). */
const segmentsCross2d = (p: Vec2, q: Vec2, r: Vec2, s: Vec2, tol: number): boolean => {
  const apart = (x: number, y: number): boolean => (x > tol && y < -tol) || (x < -tol && y > tol);
  return apart(sideOf(p, q, r), sideOf(p, q, s)) && apart(sideOf(r, s, p), sideOf(r, s, q));
};

/** True when a point is inside the rings of a face (outline first, then holes), clear of every ring by more than `tol`. */
const insideRings = (rings: readonly Vec2[][], p: Vec2, tol: number): boolean => {
  if (!pointInPolygon2d(p, rings[0]) || ringDistance(p, rings[0]) <= tol) return false;
  for (let i = 1; i < rings.length; i++) {
    if (pointInPolygon2d(p, rings[i]) || ringDistance(p, rings[i]) <= tol) return false;
  }
  return true;
};

/**
 * Points of a face given by its rings: its vertices, the middle of its edges,
 * and the middle of every piece a horizontal line between two vertex heights
 * cuts out of it (one point in each trapezoid of the face).
 */
const ringSamples = (rings: readonly Vec2[][], tol: number): Vec2[] => {
  const out: Vec2[] = [];
  const edges: [Vec2, Vec2][] = [];
  for (const ring of rings) {
    ring.forEach((p, i) => {
      const q = ring[(i + 1) % ring.length];
      edges.push([p, q]);
      out.push(p, [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]);
    });
  }
  const heights = rings.flatMap((ring) => ring.map((p) => p[1])).sort((m, n) => m - n);
  for (let i = 0; i + 1 < heights.length; i++) {
    if (heights[i + 1] - heights[i] <= 2 * tol) continue;
    const y = (heights[i] + heights[i + 1]) / 2;
    const xs: number[] = [];
    for (const [p, q] of edges) {
      if (p[1] > y !== q[1] > y) xs.push(p[0] + ((q[0] - p[0]) * (y - p[1])) / (q[1] - p[1]));
    }
    xs.sort((m, n) => m - n);
    for (let k = 0; k + 1 < xs.length; k += 2) out.push([(xs[k] + xs[k + 1]) / 2, y]);
  }
  return out;
};

/**
 * True when faces f and g lie in one plane and cover a common area there
 * (whichever way each looks). Sharing an edge or a vertex, or one lying in a
 * hole of the other, is not that.
 */
const facesOverlap = (geom: FreeformGeometry, f: number, g: number): boolean => {
  const flatG = flatFace(geom, g);
  if (!flatG || length(faceNormal(geom, f)) === 0) return false;
  const used = faceVertexIndices(geom.faces[f]);
  if (used.some((v) => Math.abs(distanceToPlane(flatG.plane, geom.vertices[v])) > SWEEP_TOUCH)) return false;
  const ringsG = flatG.rings;
  const ringsF = faceLoops(geom.faces[f]).map((loop) =>
    loop.map((i) => toPlane2d(flatG.plane, geom.vertices[i], flatG.basis)),
  );
  for (const ring of ringsF) {
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i];
      const q = ring[(i + 1) % ring.length];
      for (const other of ringsG) {
        for (let j = 0; j < other.length; j++) {
          if (segmentsCross2d(p, q, other[j], other[(j + 1) % other.length], SWEEP_TOUCH)) return true;
        }
      }
    }
  }
  // No outline crosses the other: a common area then holds a point of one face clear inside the other.
  return (
    ringSamples(ringsF, SWEEP_TOUCH).some((p) => insideRings(ringsG, p, SWEEP_TOUCH)) ||
    ringSamples(ringsG, SWEEP_TOUCH).some((p) => insideRings(ringsF, p, SWEEP_TOUCH))
  );
};

/** True when vertex `v` rests on a face that does not use it. */
const vertexOnFace = (geom: FreeformGeometry, v: number, g: number): boolean => {
  const flat = flatFace(geom, g);
  if (!flat) return false;
  const point = geom.vertices[v];
  return Math.abs(distanceToPlane(flat.plane, point)) <= SWEEP_TOUCH && onFlatFace(flat, point, SWEEP_TOUCH);
};

/**
 * Move edge (a, b) by `d`: both vertices travel by it and the faces at them
 * stretch or tilt. Refused when (a, b) is not an edge, when `d` leaves the
 * moves the edge allows (see `edgeMoveFreedom`; use `constrainEdgeMove` to
 * bring a cursor vector into them first), and when the result would have a
 * flattened or turned-over face, a face crossing itself, or faces passing
 * through each other. A zero move returns the input geometry.
 */
export const moveEdge = (geometry: FreeformGeometry, a: number, b: number, d: Vec3): FreeformEdgeMoveResult => {
  const freedom = edgeMoveFreedom(geometry, a, b);
  if (!freedom.isEdge) return refuse(EDGE_MOVE_REASON_GONE);
  if (!d || d.length !== 3 || !d.every(Number.isFinite)) return refuse('Enter a valid distance.');
  if (length(d) < FREEFORM_MIN_DISTANCE) return { ok: true, geometry, edge: [a, b], delta: [0, 0, 0] };

  const delta = projectOnto(freedom.basis, d);
  if (distance(delta, d) > FREEFORM_WELD_TOLERANCE) {
    return refuse(freedom.dimension === 0 ? EDGE_MOVE_REASON_PINNED : EDGE_MOVE_REASON_BENDS);
  }
  if (length(delta) < FREEFORM_MIN_DISTANCE) return { ok: true, geometry, edge: [a, b], delta: [0, 0, 0] };

  const moved: FreeformGeometry = {
    vertices: geometry.vertices.map((v, i) => (i === a || i === b ? add(v, delta) : v)),
    faces: [...geometry.faces],
  };
  const touched = touchedFaces(geometry, a, b);

  for (const f of touched) {
    // Flat now, or turned over on the way (the area vector changes linearly with the move).
    if (faceFlat(moved, f)) return refuse(EDGE_MOVE_REASON_FLATTENS);
    const was = areaVector(loopPoints(geometry, geometry.faces[f].loop));
    const now = areaVector(loopPoints(moved, moved.faces[f].loop));
    const turned = dot(was, now) < 0 && length(cross(was, now)) <= DIRECTION_EPS * length(was) * length(now);
    // An outline that crosses itself can show a reversed area too: that one is left to the checks below.
    if (turned && !outlineSelfCrosses(moved, f)) return refuse(EDGE_MOVE_REASON_FLATTENS);
    if (planarDeviation(moved, f) > planarDeviation(geometry, f) + FREEFORM_WELD_TOLERANCE) {
      return refuse(EDGE_MOVE_REASON_BENDS);
    }
  }

  // A moved vertex may not land on another vertex or on a face it is no part of.
  for (const v of [a, b]) {
    for (let w = 0; w < moved.vertices.length; w++) {
      if (w === a || w === b) continue;
      if (distance(moved.vertices[v], moved.vertices[w]) <= FREEFORM_WELD_TOLERANCE) return refuse(EDGE_MOVE_REASON_PASSES);
    }
    for (let g = 0; g < moved.faces.length; g++) {
      if (faceVertexIndices(moved.faces[g]).includes(v)) continue;
      if (vertexOnFace(moved, v, g) && !vertexOnFace(geometry, v, g)) return refuse(EDGE_MOVE_REASON_PASSES);
    }
  }

  // Nor may a vertex that stayed end up on a face that moved.
  for (const f of touched) {
    const used = new Set(faceVertexIndices(moved.faces[f]));
    for (let w = 0; w < moved.vertices.length; w++) {
      if (w === a || w === b || used.has(w)) continue;
      if (vertexOnFace(moved, w, f) && !vertexOnFace(geometry, w, f)) return refuse(EDGE_MOVE_REASON_PASSES);
    }
  }

  // The faces that changed against every other face: none through another, none laid over another in one plane.
  const isTouched = new Set(touched);
  for (const f of touched) {
    for (let g = 0; g < moved.faces.length; g++) {
      if (g === f || (isTouched.has(g) && g < f)) continue;
      if (facesCross(moved, f, g) && !facesCross(geometry, f, g)) return refuse(EDGE_MOVE_REASON_PASSES);
      if (facesOverlap(moved, f, g) && !facesOverlap(geometry, f, g)) return refuse(EDGE_MOVE_REASON_PASSES);
    }
  }
  if (isClosedSolid(geometry) && freeformVolume(geometry) > 0 && freeformVolume(moved) <= 0) {
    return refuse(EDGE_MOVE_REASON_PASSES);
  }

  for (const f of touched) {
    if (outlineValid(geometry, f) && !outlineValid(moved, f)) return refuse(EDGE_MOVE_REASON_CROSSES);
  }

  // Nothing may have been lost; a geometry that was unclean before the move is not held against it.
  if (validateGeometry(moved) !== moved && validateGeometry(geometry) === geometry) {
    return refuse(EDGE_MOVE_REASON_FLATTENS);
  }
  return { ok: true, geometry: moved, edge: [a, b], delta };
};
