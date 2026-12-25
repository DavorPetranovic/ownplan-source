/**
 * Add vertex and Divide on an edge of a free form: new vertices on the
 * segment between two vertices, put into every loop (outline or hole) where
 * those two follow each other, in either winding. The points are collinear
 * with the edge, so every face stays planar, and both directions of a shared
 * edge get them, so a closed solid stays closed.
 */
import * as vec3 from './math3';
import { EDGE_MOVE_REASON_GONE, isFreeformEdge } from './edgeMove';
import { FREEFORM_WELD_TOLERANCE, type FreeformRefusal } from './ops';
import type { FreeformFace, FreeformGeometry } from './types';
import type { Vec3 } from '../geometry/vec3';

/** The refusal of a point at an end of the edge, off it, or on another new point. */
export const EDGE_SPLIT_REASON_INSIDE = 'Place the new vertex inside the edge.';

export interface FreeformEdgeSplit {
  ok: true;
  geometry: FreeformGeometry;
  /** Indices of the new vertices, from `a` to `b`. */
  vertices: number[];
}
export type FreeformEdgeSplitResult = FreeformEdgeSplit | FreeformRefusal;

const refuse = (reason: string): FreeformRefusal => ({ ok: false, reason });

/** The loop with `forward` put between every a-b step and the reverse of it between every b-a step. */
const spliceLoop = (loop: readonly number[], a: number, b: number, forward: readonly number[]): number[] | null => {
  let hit = false;
  const out: number[] = [];
  const backward = [...forward].reverse();
  for (let i = 0; i < loop.length; i++) {
    const p = loop[i];
    const q = loop[(i + 1) % loop.length];
    out.push(p);
    if (p === a && q === b) {
      out.push(...forward);
      hit = true;
    } else if (p === b && q === a) {
      out.push(...backward);
      hit = true;
    }
  }
  return hit ? out : null;
};

/**
 * Puts `points` on the edge `a`-`b` as new vertices. Each point is laid onto
 * the segment exactly; the points are taken in order from `a` to `b`. They
 * are appended to `vertices`, so every existing index stays valid.
 * Refused when the edge is gone, or a point lies off the edge, at an end, or
 * on another new point (within the weld tolerance).
 */
export const insertEdgeVertices = (geom: FreeformGeometry, a: number, b: number, points: readonly Vec3[]): FreeformEdgeSplitResult => {
  if (!isFreeformEdge(geom, a, b)) return refuse(EDGE_MOVE_REASON_GONE);
  if (points.length === 0) return refuse(EDGE_SPLIT_REASON_INSIDE);
  const p = geom.vertices[a];
  const q = geom.vertices[b];
  const length = vec3.distance(p, q);
  const dir = vec3.normalize(vec3.sub(q, p));
  const along: number[] = [];
  for (const point of points) {
    const t = vec3.dot(vec3.sub(point, p), dir);
    const off = vec3.distance(point, vec3.add(p, vec3.scale(dir, t)));
    if (!Number.isFinite(t) || off > FREEFORM_WELD_TOLERANCE) return refuse(EDGE_SPLIT_REASON_INSIDE);
    along.push(t);
  }
  along.sort((x, y) => x - y);
  let last = 0;
  for (const t of along) {
    if (t - last <= FREEFORM_WELD_TOLERANCE) return refuse(EDGE_SPLIT_REASON_INSIDE);
    last = t;
  }
  if (length - last <= FREEFORM_WELD_TOLERANCE) return refuse(EDGE_SPLIT_REASON_INSIDE);

  const vertices = [...geom.vertices];
  const added: number[] = [];
  for (const t of along) {
    added.push(vertices.length);
    vertices.push(vec3.add(p, vec3.scale(dir, t)));
  }
  const faces = geom.faces.map((face): FreeformFace => {
    const loop = spliceLoop(face.loop, a, b, added);
    let holesChanged = false;
    const holes = face.holes?.map((h) => {
      const next = spliceLoop(h, a, b, added);
      if (next) holesChanged = true;
      return next ?? h;
    });
    if (!loop && !holesChanged) return face;
    return { ...face, loop: loop ?? face.loop, ...(holesChanged ? { holes } : {}) };
  });
  return { ok: true, geometry: { vertices, faces }, vertices: added };
};

/** The N - 1 points that divide the segment `p`-`q` into `parts` equal parts, from `p` to `q`. */
export const freeformDividePoints = (p: Vec3, q: Vec3, parts: number): Vec3[] => {
  const out: Vec3[] = [];
  for (let k = 1; k < parts; k++) out.push(vec3.lerp(p, q, k / parts));
  return out;
};
