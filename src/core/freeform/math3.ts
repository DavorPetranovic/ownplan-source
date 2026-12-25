/**
 * 3D vector, plane and ray helpers for Free form geometry. Pure functions on
 * [x, y, z] tuples (mm, +Z up); nothing here mutates its arguments.
 */
import { type Vec2 } from '../geometry/vec2';
import { type Vec3 } from '../geometry/vec3';
import { type FreeformFace, type FreeformGeometry, type Plane3, type Ray3 } from './types';

/** Below this a length or a determinant counts as zero. */
const EPS = 1e-9;

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
/** Unit vector along `a`; [0, 0, 0] when `a` has no length. */
export const normalize = (a: Vec3): Vec3 => {
  const l = length(a);
  return l < EPS ? [0, 0, 0] : [a[0] / l, a[1] / l, a[2] / l];
};
export const lerp = (a: Vec3, b: Vec3, t: number): Vec3 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
export const distance = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * Unit normal of a closed loop of points by Newell's method (robust for
 * concave and slightly non-planar loops). A counter-clockwise loop seen from
 * a side has its normal towards that side. [0, 0, 0] for a loop with no area.
 */
export const newellNormal = (points: readonly Vec3[]): Vec3 => {
  let x = 0;
  let y = 0;
  let z = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const q = points[(i + 1) % points.length];
    x += (p[1] - q[1]) * (p[2] + q[2]);
    y += (p[2] - q[2]) * (p[0] + q[0]);
    z += (p[0] - q[0]) * (p[1] + q[1]);
  }
  return normalize([x, y, z]);
};

/** The points of an index loop. */
export const loopPoints = (geom: FreeformGeometry, loop: readonly number[]): Vec3[] =>
  loop.map((i) => geom.vertices[i]);

/** Every vertex index a face uses: its outer loop, then its holes. */
export const faceVertexIndices = (face: FreeformFace): number[] =>
  face.holes && face.holes.length ? [...face.loop, ...face.holes.flat()] : [...face.loop];

/** Outward unit normal of a face (from its outer loop). */
export const faceNormal = (geom: FreeformGeometry, faceIndex: number): Vec3 =>
  newellNormal(loopPoints(geom, geom.faces[faceIndex].loop));

/** The plane of a face: its first loop vertex and its outward unit normal. */
export const facePlane = (geom: FreeformGeometry, faceIndex: number): Plane3 => {
  const face = geom.faces[faceIndex];
  return { origin: geom.vertices[face.loop[0]], normal: faceNormal(geom, faceIndex) };
};

/**
 * In-plane axes of a plane, stable for a given normal, with (u, v, normal)
 * right-handed (u x v = normal). `u` is always horizontal: +X on a horizontal
 * plane (so v is +Y under an up normal, -Y under a down normal), otherwise the
 * horizontal direction Z x normal, which makes v point up the slope.
 */
export const planeBasis = (plane: Plane3): { u: Vec3; v: Vec3 } => {
  const n = plane.normal;
  const horizontal = Math.hypot(n[0], n[1]);
  const u: Vec3 = horizontal < 1e-9 ? [1, 0, 0] : [-n[1] / horizontal, n[0] / horizontal, 0];
  return { u, v: normalize(cross(n, u)) };
};

/** Signed distance of a point from a plane, positive on the normal's side. */
export const distanceToPlane = (plane: Plane3, point: Vec3): number => dot(sub(point, plane.origin), plane.normal);

/** The point of the plane nearest to `point`. */
export const projectToPlane = (plane: Plane3, point: Vec3): Vec3 =>
  sub(point, scale(plane.normal, distanceToPlane(plane, point)));

/** A world point in the plane's (u, v) coordinates measured from its origin (the offset along the normal is dropped). */
export const toPlane2d = (plane: Plane3, point: Vec3, basis = planeBasis(plane)): Vec2 => {
  const d = sub(point, plane.origin);
  return [dot(d, basis.u), dot(d, basis.v)];
};

/** The world point of plane coordinates (u, v). */
export const fromPlane2d = (plane: Plane3, point: Vec2, basis = planeBasis(plane)): Vec3 => [
  plane.origin[0] + basis.u[0] * point[0] + basis.v[0] * point[1],
  plane.origin[1] + basis.u[1] * point[0] + basis.v[1] * point[1],
  plane.origin[2] + basis.u[2] * point[0] + basis.v[2] * point[1],
];

/** Where a ray meets a plane; null when the ray is parallel to it or the plane lies behind the ray's origin. */
export const rayPlane = (ray: Ray3, plane: Plane3): Vec3 | null => {
  const denom = dot(ray.dir, plane.normal);
  if (Math.abs(denom) < EPS) return null;
  const t = dot(sub(plane.origin, ray.origin), plane.normal) / denom;
  if (t < 0) return null;
  return add(ray.origin, scale(ray.dir, t));
};

/**
 * The signed parameter t of the point `linePoint + lineDir * t` nearest to a
 * ray (the ray is clamped at its origin). With a unit `lineDir` t is a
 * distance in mm: this turns a cursor ray into a push/pull distance along a
 * face normal. Null when the ray runs parallel to the line.
 */
export const closestOnLineToRay = (linePoint: Vec3, lineDir: Vec3, ray: Ray3): number | null => {
  const a = dot(lineDir, lineDir);
  const b = dot(lineDir, ray.dir);
  const c = dot(ray.dir, ray.dir);
  if (a < EPS || c < EPS) return null;
  const w = sub(linePoint, ray.origin);
  const d = dot(lineDir, w);
  const e = dot(ray.dir, w);
  const denom = a * c - b * b;
  if (denom < 1e-12 * a * c) return null;
  const s = (a * e - b * d) / denom; // parameter along the ray
  if (s < 0) return -d / a; // behind the eye: nearest to the ray's origin
  return (b * e - c * d) / denom;
};

/** Distance from a point to the segment a-b. */
export const distancePointSegment3 = (point: Vec3, a: Vec3, b: Vec3): number => {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  if (l2 < EPS * EPS) return distance(point, a);
  const t = Math.max(0, Math.min(1, dot(sub(point, a), ab) / l2));
  return distance(point, add(a, scale(ab, t)));
};

// --- 2D helpers in a plane's (u, v) coordinates ---

/** Twice the signed area of a 2D loop (counter-clockwise positive). */
export const signedArea2 = (poly: readonly Vec2[]): number => {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    s += p[0] * q[1] - q[0] * p[1];
  }
  return s;
};

/** Even-odd point in polygon; a point exactly on the boundary may land on either side. */
export const pointInPolygon2d = (point: Vec2, poly: readonly Vec2[]): boolean => {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a[1] > point[1] !== b[1] > point[1] && point[0] < ((b[0] - a[0]) * (point[1] - a[1])) / (b[1] - a[1]) + a[0]) {
      inside = !inside;
    }
  }
  return inside;
};

/** Distance from a 2D point to the segment a-b. */
export const distancePointSegment2 = (point: Vec2, a: Vec2, b: Vec2): number => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 < EPS * EPS ? 0 : Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / l2));
  return Math.hypot(point[0] - (a[0] + dx * t), point[1] - (a[1] + dy * t));
};

const orient2 = (a: Vec2, b: Vec2, c: Vec2): number => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

/** True when segments a-b and c-d cross, or come within `tol` of each other. */
export const segmentsTouch2d = (a: Vec2, b: Vec2, c: Vec2, d: Vec2, tol: number): boolean => {
  const o1 = orient2(a, b, c);
  const o2 = orient2(a, b, d);
  const o3 = orient2(c, d, a);
  const o4 = orient2(c, d, b);
  if (o1 > 0 !== o2 > 0 && o3 > 0 !== o4 > 0 && o1 !== 0 && o2 !== 0 && o3 !== 0 && o4 !== 0) return true;
  return (
    distancePointSegment2(a, c, d) <= tol ||
    distancePointSegment2(b, c, d) <= tol ||
    distancePointSegment2(c, a, b) <= tol ||
    distancePointSegment2(d, a, b) <= tol
  );
};

/**
 * True when `point` lies on the face: within `planeTolerance` of its plane,
 * inside its outer loop and outside every hole.
 */
export const pointInFace = (geom: FreeformGeometry, faceIndex: number, point: Vec3, planeTolerance = 0.5): boolean => {
  const face = geom.faces[faceIndex];
  if (!face) return false;
  const plane = facePlane(geom, faceIndex);
  if (length(plane.normal) === 0) return false;
  if (Math.abs(distanceToPlane(plane, point)) > planeTolerance) return false;
  const basis = planeBasis(plane);
  const p = toPlane2d(plane, point, basis);
  const flat = (loop: readonly number[]): Vec2[] => loop.map((i) => toPlane2d(plane, geom.vertices[i], basis));
  if (!pointInPolygon2d(p, flat(face.loop))) return false;
  for (const hole of face.holes ?? []) if (pointInPolygon2d(p, flat(hole))) return false;
  return true;
};
