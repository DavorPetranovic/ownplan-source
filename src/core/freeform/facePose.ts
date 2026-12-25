/**
 * The orbit camera pose that looks square at a plane and fits a set of points
 * on it, and the blend between two poses. Pure: an eye and a target in, an eye
 * and a target out; the 3D view applies them (Z is up there).
 */
import { type Vec3 } from '../geometry/vec3';
import { add, cross, distance, dot, length, lerp, normalize, scale, sub } from './math3';
import { type Plane3 } from './types';

/** An orbit camera: the eye and the point it looks at and turns about. */
export interface OrbitPose {
  position: Vec3;
  target: Vec3;
}

/** A perspective lens (vertical field of view), or an orthographic one. */
export type PoseLens = { kind: 'perspective'; fovDeg: number; aspect: number } | { kind: 'orthographic'; aspect: number };

export interface SquarePoseOptions {
  /** How much wider than a tight fit the frame is. */
  margin?: number;
  /** The least half extent (mm) the frame shows, so a tiny face is not filled to the edges. */
  minHalf?: number;
  /** Keep the eye this far (mm) from the target instead of fitting the points (a pick on empty floor). */
  distance?: number;
}

export interface SquarePose extends OrbitPose {
  /** Half the world height (mm) the frame shows at the plane (an orthographic camera sets its zoom from it); null when the distance was given. */
  halfHeight: number | null;
}

/**
 * How far off the pole (radians) the eye stays over a horizontal plane. An
 * orbit camera with Z up has no heading exactly at the pole, so the eye sits
 * this much back along the heading it had: 0.006 degrees off square.
 */
export const POLE_TILT = 1e-4;

const UP: Vec3 = [0, 0, 1];

/**
 * The pose that looks along minus `plane.normal` (the normal points at the
 * viewer) with `fit` centred and inside the frame. Up on screen is world Z laid
 * into the plane; over a horizontal plane the camera keeps the heading of
 * `current`, so the view does not spin.
 */
export const squarePose = (plane: Plane3, fit: readonly Vec3[], lens: PoseLens, current: OrbitPose, options: SquarePoseOptions = {}): SquarePose => {
  const margin = options.margin ?? 1.25;
  const minHalf = options.minHalf ?? 250;
  const n = normalize(plane.normal);
  const flat = Math.hypot(n[0], n[1]);
  let back = n;
  if (flat < 1e-6) {
    // The heading the camera has now: the eye stays on its side of the target.
    const off = sub(current.position, current.target);
    const h = Math.hypot(off[0], off[1]);
    const heading: Vec3 = h > 1e-6 ? [off[0] / h, off[1] / h, 0] : [0, -1, 0];
    back = normalize(add(scale([0, 0, n[2] < 0 ? -1 : 1], Math.cos(POLE_TILT)), scale(heading, Math.sin(POLE_TILT))));
  }
  const right = normalize(cross(UP, back));
  // Up on screen, laid into the plane (the pole tilt aside, it is the screen's own up).
  const up = cross(n, right);

  const points = fit.length ? fit : [plane.origin];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    const d = sub(p, plane.origin);
    const x = dot(d, right);
    const y = dot(d, up);
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  // The centre of the frame, on the plane itself.
  const target = add(plane.origin, add(scale(right, (minX + maxX) / 2), scale(up, (minY + maxY) / 2)));
  const halfW = Math.max((maxX - minX) / 2, minHalf);
  const halfH = Math.max((maxY - minY) / 2, minHalf);
  const aspect = lens.aspect > 0 ? lens.aspect : 1;

  if (lens.kind === 'orthographic') {
    const here = Math.max(options.distance ?? distance(current.position, current.target), 1);
    return { position: add(target, scale(back, here)), target, halfHeight: options.distance !== undefined ? null : Math.max(halfH, halfW / aspect) * margin };
  }
  const tan = Math.tan((Math.min(Math.max(lens.fovDeg, 1), 170) * Math.PI) / 360);
  if (options.distance !== undefined) return { position: add(target, scale(back, Math.max(options.distance, 1))), target, halfHeight: null };
  const dist = Math.max(halfH / tan, halfW / (tan * aspect)) * margin;
  return { position: add(target, scale(back, dist)), target, halfHeight: dist * tan };
};

/** A unit vector square to `a`. */
const anyPerpendicular = (a: Vec3): Vec3 => normalize(cross(a, Math.abs(a[2]) < 0.9 ? UP : [1, 0, 0]));

/**
 * The pose a share `t` (0 to 1) of the way from `a` to `b`: the target moves
 * in a line, the eye swings about it (its direction turns evenly, its distance
 * changes evenly), so the view never passes through its own target.
 */
export const blendPose = (a: OrbitPose, b: OrbitPose, t: number): OrbitPose => {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const target = lerp(a.target, b.target, t);
  const oa = sub(a.position, a.target);
  const ob = sub(b.position, b.target);
  const la = length(oa);
  const lb = length(ob);
  if (la < 1e-9 || lb < 1e-9) return { position: lerp(a.position, b.position, t), target };
  const da = scale(oa, 1 / la);
  const db = scale(ob, 1 / lb);
  const cos = Math.min(1, Math.max(-1, dot(da, db)));
  const angle = Math.acos(cos);
  let dir = da;
  if (angle >= 1e-6) {
    // Opposite directions have no shortest way round: go over the side.
    const side = Math.PI - angle < 1e-6 ? anyPerpendicular(da) : normalize(sub(db, scale(da, cos)));
    dir = add(scale(da, Math.cos(angle * t)), scale(side, Math.sin(angle * t)));
  }
  return { position: add(target, scale(dir, la + (lb - la) * t)), target };
};
