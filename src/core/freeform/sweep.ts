/**
 * The swept-volume test of push/pull: does the prism a face sweeps along its
 * normal reach other faces of the same Free form? The footprint and the other
 * faces are triangulated; each footprint triangle swept between two heights is
 * a convex prism, tested against each triangle by separating axes. Geometry
 * that only touches the prism (the side faces it slides along, the host around
 * a face drawn on it) does not count.
 */
import { type Vec3 } from '../geometry/vec3';
import { add, cross, dot, length, normalize, scale, sub } from './math3';
import { freeformTriangulation } from './mesh';
import { type FreeformFace, type FreeformGeometry } from './types';

/**
 * Penetration (mm) below which two pieces only touch. Twice the weld
 * tolerance: a loop welded onto a vertex that close may sit that far off plane.
 */
export const SWEEP_TOUCH = 0.02;
/** The sweep is tested this far (mm) past its end, so stopping on a face, or closer than 0.01 mm, counts as reaching it. */
export const SWEEP_END = 0.03;

type Tri = [Vec3, Vec3, Vec3];

const unitEdges = (t: Tri): Vec3[] => [normalize(sub(t[1], t[0])), normalize(sub(t[2], t[1])), normalize(sub(t[0], t[2]))];

/** True when the triangle enters the prism `base` swept from height h0 to h1 along `normal` by more than a touch. */
const prismMeetsTriangle = (base: Tri, normal: Vec3, h0: number, h1: number, tri: Tri): boolean => {
  const prism: Vec3[] = [
    ...base.map((p) => add(p, scale(normal, h0))),
    ...base.map((p) => add(p, scale(normal, h1))),
  ];
  const baseEdges = unitEdges(base);
  const triEdges = unitEdges(tri);
  const triNormal = cross(triEdges[0], triEdges[1]);
  const prismDirs = [normal, ...baseEdges];
  const axes: Vec3[] = [
    ...prismDirs,
    ...baseEdges.map((e) => cross(e, normal)),
    triNormal,
    ...triEdges,
    ...triEdges.map((e) => cross(triNormal, e)),
  ];
  for (const d of prismDirs) for (const e of triEdges) axes.push(cross(d, e));

  for (const raw of axes) {
    const l = length(raw);
    if (l < 1e-9) continue;
    let minA = Infinity;
    let maxA = -Infinity;
    for (const p of prism) {
      const s = dot(p, raw) / l;
      if (s < minA) minA = s;
      if (s > maxA) maxA = s;
    }
    let minB = Infinity;
    let maxB = -Infinity;
    for (const p of tri) {
      const s = dot(p, raw) / l;
      if (s < minB) minB = s;
      if (s > maxB) maxB = s;
    }
    // How far one would have to move along this axis to come apart.
    if (Math.min(maxA - minB, maxB - minA) <= SWEEP_TOUCH) return false; // apart, or only touching
  }
  return true;
};

/**
 * True when the prism of `footprint` (a face over `geom.vertices`, holes
 * honoured) between heights `h0` and `h1` along the unit `normal` is entered
 * by any of the faces `candidates` (indices into `geom.faces`).
 */
export const sweepReaches = (
  geom: FreeformGeometry,
  footprint: FreeformFace,
  normal: Vec3,
  h0: number,
  h1: number,
  candidates: ReadonlySet<number>,
): boolean => {
  if (candidates.size === 0) return false;
  const lo = Math.min(h0, h1);
  const hi = Math.max(h0, h1);
  const foot = freeformTriangulation({ vertices: geom.vertices, faces: [footprint] });
  const bases: Tri[] = [];
  for (let t = 0; t + 2 < foot.indices.length; t += 3) {
    bases.push([
      geom.vertices[foot.source[foot.indices[t]]],
      geom.vertices[foot.source[foot.indices[t + 1]]],
      geom.vertices[foot.source[foot.indices[t + 2]]],
    ]);
  }
  if (bases.length === 0) return false;

  const all = freeformTriangulation(geom);
  for (let t = 0; t < all.triFace.length; t++) {
    if (!candidates.has(all.triFace[t])) continue;
    const tri: Tri = [
      geom.vertices[all.source[all.indices[t * 3]]],
      geom.vertices[all.source[all.indices[t * 3 + 1]]],
      geom.vertices[all.source[all.indices[t * 3 + 2]]],
    ];
    for (const base of bases) if (prismMeetsTriangle(base, normal, lo, hi, tri)) return true;
  }
  return false;
};
