/**
 * The planar face of a triangle mesh around one of its triangles: what the
 * Free form tool highlights and picks as a drawing plane on any solid in the
 * scene. Plain arrays in, world-space results out; no renderer here.
 *
 * A face is the set of triangles reached from the hit triangle over shared
 * edges (positions welded) that lie in the hit triangle's plane and look the
 * same way.
 */
import { type Vec3 } from '../geometry/vec3';
import { cross, dot, length, normalize, sub } from './math3';
import { type Plane3 } from './types';

/** Triangles of a mesh as a renderer holds them. */
export interface TriangleSource {
  /** x, y, z per vertex, in the mesh's own frame. */
  positions: ArrayLike<number>;
  /** Three vertex indices per triangle; absent = every three vertices are a triangle. */
  indices?: ArrayLike<number> | null;
  /** The mesh's world matrix, column-major (three's `Matrix4.elements`); absent = the positions are world positions. */
  matrix?: ArrayLike<number> | null;
  /** How many triangles are drawn, from the first; absent = all. */
  triangles?: number;
  /** Whether a triangle takes part (a merged mesh hides some of its solids). */
  accept?: (triangle: number) => boolean;
  /**
   * A spatial index of the mesh, if it has one: every triangle that may lie
   * within `tolerance` (mm) of the plane `normal . p + offset = 0`, p in the
   * mesh's own frame (more is fine, fewer is not). Null or absent = every
   * triangle is read, which a large mesh pays on each face it is asked for.
   */
  nearPlane?: (normal: Vec3, offset: number, tolerance: number) => ArrayLike<number> | null;
}

export interface CoplanarFaceOptions {
  /** How far (mm) a vertex may sit off the hit triangle's plane. */
  planeTolerance?: number;
  /** How far (radians) a triangle's normal may turn from the hit triangle's. */
  angleTolerance?: number;
  /** The most triangles a face takes; the flood stops there. */
  maxTriangles?: number;
  /** Positions closer than this (mm) are one vertex. */
  weld?: number;
}

export interface CoplanarFace {
  /** The face's plane: a vertex of the hit triangle and the unit normal its triangles share. */
  plane: Plane3;
  /** The triangles of the face (indices into the source). */
  triangles: number[];
  /** Their corners in world space, nine numbers per triangle. */
  positions: number[];
  /** The boundary loops of the face (outer loop and holes, in no set order), world space. */
  outline: Vec3[][];
  /** Every distinct vertex of the face, world space. */
  vertices: Vec3[];
}

export const PLANE_PICK_PLANE_TOLERANCE = 0.5;
export const PLANE_PICK_ANGLE_TOLERANCE = (0.5 * Math.PI) / 180;
export const PLANE_PICK_MAX_TRIANGLES = 20000;

/** How many triangles the source draws. */
export const sourceTriangleCount = (src: TriangleSource): number => {
  const all = Math.floor((src.indices ? src.indices.length : src.positions.length / 3) / 3);
  return src.triangles === undefined ? all : Math.max(0, Math.min(all, Math.floor(src.triangles)));
};

const vertexAt = (src: TriangleSource, triangle: number, corner: number): number =>
  src.indices ? src.indices[triangle * 3 + corner] : triangle * 3 + corner;

const worldPoint = (src: TriangleSource, vertex: number): Vec3 => {
  const p = src.positions;
  const x = p[vertex * 3];
  const y = p[vertex * 3 + 1];
  const z = p[vertex * 3 + 2];
  const m = src.matrix;
  if (!m) return [x, y, z];
  return [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
};

/** A unit normal with its near-zero components cleared, so a face square to an axis gives that axis exactly. */
const tidyNormal = (n: Vec3): Vec3 => {
  const cleared: Vec3 = [Math.abs(n[0]) < 1e-6 ? 0 : n[0], Math.abs(n[1]) < 1e-6 ? 0 : n[1], Math.abs(n[2]) < 1e-6 ? 0 : n[2]];
  return normalize(cleared);
};

/**
 * The planar face around triangle `triangle` of `src`, or null when that
 * triangle is not drawn or has no area.
 */
export const coplanarFace = (src: TriangleSource, triangle: number, options: CoplanarFaceOptions = {}): CoplanarFace | null => {
  const planeTol = options.planeTolerance ?? PLANE_PICK_PLANE_TOLERANCE;
  const cosTol = Math.cos(options.angleTolerance ?? PLANE_PICK_ANGLE_TOLERANCE);
  const cap = Math.max(1, options.maxTriangles ?? PLANE_PICK_MAX_TRIANGLES);
  const weld = options.weld ?? 0.01;
  const count = sourceTriangleCount(src);
  if (!(triangle >= 0 && triangle < count) || (src.accept && !src.accept(triangle))) return null;

  const a = worldPoint(src, vertexAt(src, triangle, 0));
  const b = worldPoint(src, vertexAt(src, triangle, 1));
  const c = worldPoint(src, vertexAt(src, triangle, 2));
  const raw = cross(sub(b, a), sub(c, a));
  if (length(raw) < 1e-9) return null;
  const n = normalize(raw);

  // The plane in the mesh's own frame: world distance = l . p + offset, so the first pass reads raw positions only.
  const m = src.matrix;
  const l: Vec3 = m
    ? [n[0] * m[0] + n[1] * m[1] + n[2] * m[2], n[0] * m[4] + n[1] * m[5] + n[2] * m[6], n[0] * m[8] + n[1] * m[9] + n[2] * m[10]]
    : n;
  const offset = (m ? n[0] * m[12] + n[1] * m[13] + n[2] * m[14] : 0) - dot(n, a);
  const p = src.positions;
  const near = (vertex: number): boolean =>
    Math.abs(l[0] * p[vertex * 3] + l[1] * p[vertex * 3 + 1] + l[2] * p[vertex * 3 + 2] + offset) <= planeTol;

  // Pass 1: the triangles lying in the plane and looking the same way, with their welded corners.
  const ids = new Map<string, number>();
  const points: Vec3[] = [];
  const idOf = (q: Vec3): number => {
    const key = `${Math.round(q[0] / weld)},${Math.round(q[1] / weld)},${Math.round(q[2] / weld)}`;
    let id = ids.get(key);
    if (id === undefined) {
      id = points.length;
      ids.set(key, id);
      points.push(q);
    }
    return id;
  };
  const corners = new Map<number, [number, number, number]>();
  const byEdge = new Map<number, number[]>();
  const edgeKey = (i: number, j: number): number => (i < j ? i * 0x4000000 + j : j * 0x4000000 + i);
  // A spatial index names the few triangles near the plane; without one every triangle is read.
  const listed = src.nearPlane?.(l, offset, planeTol) ?? null;
  const order = listed ? [...new Set([triangle, ...Array.from(listed)])].filter((t) => t >= 0 && t < count).sort((x, y) => x - y) : null;
  const total = order ? order.length : count;
  for (let at = 0; at < total; at++) {
    const t = order ? order[at] : at;
    const va = vertexAt(src, t, 0);
    const vb = vertexAt(src, t, 1);
    const vc = vertexAt(src, t, 2);
    if (!near(va) || !near(vb) || !near(vc)) continue;
    if (src.accept && !src.accept(t)) continue;
    const pa = worldPoint(src, va);
    const pb = worldPoint(src, vb);
    const pc = worldPoint(src, vc);
    if (t !== triangle) {
      const tn = cross(sub(pb, pa), sub(pc, pa));
      const len = length(tn);
      // A sliver has no normal to compare: lying in the plane is enough.
      if (len > 1e-6 && dot(tn, n) / len < cosTol) continue;
    }
    const tri: [number, number, number] = [idOf(pa), idOf(pb), idOf(pc)];
    corners.set(t, tri);
    for (let k = 0; k < 3; k++) {
      const key = edgeKey(tri[k], tri[(k + 1) % 3]);
      const list = byEdge.get(key);
      if (list) list.push(t);
      else byEdge.set(key, [t]);
    }
  }

  // Pass 2: flood from the hit triangle over shared edges.
  const seen = new Set<number>([triangle]);
  const queue = [triangle];
  for (let head = 0; head < queue.length && queue.length < cap; head++) {
    const tri = corners.get(queue[head])!;
    for (let k = 0; k < 3 && queue.length < cap; k++) {
      for (const other of byEdge.get(edgeKey(tri[k], tri[(k + 1) % 3])) ?? []) {
        if (seen.has(other)) continue;
        seen.add(other);
        queue.push(other);
        if (queue.length >= cap) break;
      }
    }
  }

  // The shared normal, weighted by area; the outline is every edge one triangle of the face uses.
  let sum: Vec3 = [0, 0, 0];
  const positions: number[] = [];
  const used = new Set<number>();
  const directed = new Map<number, [number, number]>();
  const uses = new Map<number, number>();
  for (const t of queue) {
    const tri = corners.get(t)!;
    const [pa, pb, pc] = [points[tri[0]], points[tri[1]], points[tri[2]]];
    const tn = cross(sub(pb, pa), sub(pc, pa));
    if (dot(tn, n) > 0) sum = [sum[0] + tn[0], sum[1] + tn[1], sum[2] + tn[2]];
    positions.push(pa[0], pa[1], pa[2], pb[0], pb[1], pb[2], pc[0], pc[1], pc[2]);
    for (let k = 0; k < 3; k++) {
      const i = tri[k];
      const j = tri[(k + 1) % 3];
      used.add(i);
      if (i === j) continue;
      const key = edgeKey(i, j);
      uses.set(key, (uses.get(key) ?? 0) + 1);
      directed.set(key, [i, j]);
    }
  }
  const boundary: [number, number][] = [];
  for (const [key, times] of uses) if (times === 1) boundary.push(directed.get(key)!);
  const normal = tidyNormal(length(sum) > 1e-9 ? normalize(sum) : n);
  return {
    plane: { origin: a, normal },
    triangles: queue,
    positions,
    outline: chainLoops(boundary).map((loop) => loop.map((i) => points[i])),
    vertices: [...used].map((i) => points[i]),
  };
};

/**
 * Chains directed edges into closed loops (each as its vertex ids in order).
 * An edge that leads nowhere ends its chain; the chain is kept as an open run.
 */
export const chainLoops = (edges: readonly (readonly [number, number])[]): number[][] => {
  const from = new Map<number, number[]>();
  edges.forEach(([a], i) => {
    const list = from.get(a);
    if (list) list.push(i);
    else from.set(a, [i]);
  });
  const taken = new Array<boolean>(edges.length).fill(false);
  const loops: number[][] = [];
  for (let start = 0; start < edges.length; start++) {
    if (taken[start]) continue;
    const loop: number[] = [];
    let e = start;
    for (;;) {
      taken[e] = true;
      loop.push(edges[e][0]);
      const next = (from.get(edges[e][1]) ?? []).find((i) => !taken[i]);
      if (next === undefined) {
        if (edges[e][1] !== loop[0]) loop.push(edges[e][1]);
        break;
      }
      e = next;
    }
    if (loop.length >= 2) loops.push(loop);
  }
  return loops;
};

/** `plane` turned to look at `eye`: its normal is flipped when the eye is behind it. */
export const planeFacing = (plane: Plane3, eye: Vec3): Plane3 =>
  dot(sub(eye, plane.origin), plane.normal) < 0 ? { origin: plane.origin, normal: [0 - plane.normal[0], 0 - plane.normal[1], 0 - plane.normal[2]] } : plane;
