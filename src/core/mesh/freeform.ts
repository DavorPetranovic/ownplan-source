/**
 * Free forms as the rest of the app reads them: the triangle mesh of a record
 * (built once per record object), whether it encloses a volume, and its plan
 * footprint.
 *
 * The memo is keyed on the record object. A commit gives a changed free form a
 * new object and leaves an unchanged one as it was, so a kept record keeps its
 * mesh (and the section slices and hidden-line results cached per mesh), and
 * an edited one is rebuilt. Ask for committed records only: a record that is
 * still being edited inside a commit would keep the mesh of its first read.
 */
import { type Freeform, type Id, type SceneModel } from '../types';
import { type Vec2 } from '../geometry/vec2';
import { type Vec3 } from '../geometry/vec3';
import { freeformEdges, freeformMesh, freeformTriangulation } from '../freeform/mesh';
import { isClosedSolid } from '../freeform/ops';
import { type MeshData } from './extrude';

/** A free form's triangles, the face each triangle belongs to, and whether the faces close a volume. */
export interface FreeformMeshData extends MeshData {
  /** Per triangle: the index of its face in `Freeform.faces`. */
  triFace: Uint32Array;
  /** Every edge is shared by exactly two faces running opposite ways (a solid, not a sheet). */
  closed: boolean;
}


const memo = new WeakMap<Freeform, FreeformMeshData | null>();

/** The mesh of one free form record (null when it has no triangle), built once per record object. */
export const freeformRecordMesh = (ff: Freeform): FreeformMeshData | null => {
  const hit = memo.get(ff);
  if (hit !== undefined) return hit;
  const built = freeformMesh(ff);
  const mesh: FreeformMeshData | null =
    built.indices.length >= 3
      ? { positions: built.positions, indices: built.indices, triFace: built.triFace, closed: ff.faces.length >= 4 && isClosedSolid(ff) }
      : null;
  memo.set(ff, mesh);
  return mesh;
};

/** Every free form of the model that has a mesh, in table order. */
export const freeformMeshes = (model: SceneModel): { id: Id; freeform: Freeform; mesh: FreeformMeshData }[] => {
  const out: { id: Id; freeform: Freeform; mesh: FreeformMeshData }[] = [];
  for (const ff of Object.values(model.freeforms ?? {})) {
    const mesh = freeformRecordMesh(ff);
    if (mesh) out.push({ id: ff.id, freeform: ff, mesh });
  }
  return out;
};

/** Convex hull (monotone chain), counter-clockwise, first point not repeated. */
const convexHull = (points: Vec2[]): Vec2[] => {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cross = (o: Vec2, a: Vec2, b: Vec2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (seq: Vec2[]): Vec2[] => {
    const out: Vec2[] = [];
    for (const p of seq) {
      while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], p) <= 1e-9) out.pop();
      out.push(p);
    }
    return out;
  };
  const lower = half(pts);
  const upper = half([...pts].reverse());
  return lower.slice(0, -1).concat(upper.slice(0, -1));
};

/**
 * The plan footprint of a free form: the convex hull of its vertices seen from
 * above. Fewer than three points when every vertex sits on one plan line (a
 * single upright face): the caller then treats it as a line.
 */
export const freeformFootprint = (ff: Pick<Freeform, 'vertices'>): Vec2[] =>
  convexHull(ff.vertices.map((v): Vec2 => [v[0], v[1]]));

const planMemo = new WeakMap<Freeform, Float64Array>();

/**
 * What a plan draws and picks as the free form's area: its triangles seen from
 * above, as flat XY triples (six numbers per triangle). A closed solid gives
 * its upward faces only, which cover the outline once; a sheet gives every
 * face that has plan area. Upright faces have none and are left out, so a
 * single upright face gives an empty list (it is a line in plan, see
 * {@link freeformFootprint}). Built once per record object.
 */
export const freeformPlanTriangles = (ff: Freeform): Float64Array => {
  const hit = planMemo.get(ff);
  if (hit) return hit;
  const mesh = freeformRecordMesh(ff);
  const out: number[] = [];
  if (mesh) {
    const p = mesh.positions;
    for (let t = 0; t + 2 < mesh.indices.length; t += 3) {
      const a = mesh.indices[t] * 3;
      const b = mesh.indices[t + 1] * 3;
      const c = mesh.indices[t + 2] * 3;
      // Twice the signed plan area: positive when the triangle faces up.
      const area2 = (p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[b + 1] - p[a + 1]) * (p[c] - p[a]);
      if (mesh.closed ? area2 <= 1e-6 : Math.abs(area2) <= 1e-6) continue;
      out.push(p[a], p[a + 1], p[b], p[b + 1], p[c], p[c + 1]);
    }
  }
  const tris = Float64Array.from(out);
  planMemo.set(ff, tris);
  return tris;
};

const linesMemo = new WeakMap<Freeform, [Vec2, Vec2][]>();

/**
 * The parts of a free form's edges a plan shows: its edges seen from above
 * without what a higher face of the same body covers, each line once. Exact, so
 * a visible corner keeps its own coordinates. Upright edges are points in plan
 * and drop out. A crease too shallow for the plan to ink stays: it is a real
 * corner in plain view. Built once per record object.
 */
export const freeformPlanLines = (ff: Freeform): [Vec2, Vec2][] => {
  const hit = linesMemo.get(ff);
  if (hit) return hit;
  // The covering triangles, anticlockwise in plan, in strips along x so an edge meets only those near it.
  type Tri = { p: Vec3[]; area2: number; y0: number; y1: number };
  const strips: Tri[][] = [];
  let minX = 0;
  let stripW = 1;
  const strip = (x: number) => Math.max(0, Math.min(strips.length - 1, Math.floor((x - minX) / stripW)));
  // The record's own numbers: the mesh rounds them, and a steep face turns that into a height error.
  const { source, indices } = freeformTriangulation(ff);
  if (indices.length >= 3) {
    const xs = ff.vertices.map((v) => v[0]);
    minX = xs.reduce((a, b) => Math.min(a, b), Infinity);
    const maxX = xs.reduce((a, b) => Math.max(a, b), -Infinity);
    const n = Math.ceil(Math.sqrt(indices.length / 3));
    stripW = Math.max((maxX - minX) / n, 1e-6);
    for (let i = 0; i < n; i++) strips.push([]);
    const at = (i: number): Vec3 => ff.vertices[source[i]];
    for (let t = 0; t + 2 < indices.length; t += 3) {
      const [a, b, c] = [at(indices[t]), at(indices[t + 1]), at(indices[t + 2])];
      const area2 = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      if (Math.abs(area2) <= 1e-3) continue; // upright: covers nothing
      const p = area2 > 0 ? [a, b, c] : [a, c, b];
      const tri = { p, area2: Math.abs(area2), y0: Math.min(a[1], b[1], c[1]), y1: Math.max(a[1], b[1], c[1]) };
      for (let s = strip(Math.min(a[0], b[0], c[0])); s <= strip(Math.max(a[0], b[0], c[0])); s++) strips[s].push(tri);
    }
  }
  const NEAR = 1e-2; // mm: a line this close to a face's outline or plane counts as on it
  const out: [Vec2, Vec2][] = [];
  const seen = new Set<string>();
  const emit = (a: Vec2, b: Vec2): void => {
    const ka = `${a[0].toFixed(2)},${a[1].toFixed(2)}`;
    const kb = `${b[0].toFixed(2)},${b[1].toFixed(2)}`;
    const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push([a, b]);
  };
  for (const [i, j] of freeformEdges(ff)) {
    const a = ff.vertices[i];
    const b = ff.vertices[j];
    const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const len = Math.hypot(d[0], d[1]);
    if (len < 1e-6) continue;
    const covered: [number, number][] = [];
    const done = new Set<Tri>();
    for (let s = strip(Math.min(a[0], b[0])); s <= strip(Math.max(a[0], b[0])) && s < strips.length; s++) {
      for (const tri of strips[s]) {
        if (tri.y1 < Math.min(a[1], b[1]) - NEAR || tri.y0 > Math.max(a[1], b[1]) + NEAR || done.has(tri)) continue;
        done.add(tri);
        // The stretch t0..t1 of the edge inside the triangle in plan and below it.
        let t0 = 0;
        let t1 = 1;
        const keep = (f0: number, f1: number): void => {
          // f runs from f0 at a to f1 at b; the stretch where f >= 0 stays.
          if (f0 < 0 && f1 < 0) t1 = -1;
          else if (f0 < 0) t0 = Math.max(t0, f0 / (f0 - f1));
          else if (f1 < 0) t1 = Math.min(t1, f0 / (f0 - f1));
        };
        const side = (q: Vec3, k: number): number => {
          const u = tri.p[k];
          const v = tri.p[(k + 1) % 3];
          return (v[0] - u[0]) * (q[1] - u[1]) - (v[1] - u[1]) * (q[0] - u[0]);
        };
        const sa = [side(a, 0), side(a, 1), side(a, 2)];
        const sb = [side(b, 0), side(b, 1), side(b, 2)];
        for (let k = 0; k < 3 && t1 > t0; k++) {
          const u = tri.p[k];
          const v = tri.p[(k + 1) % 3];
          const tol = NEAR * Math.hypot(v[0] - u[0], v[1] - u[1]);
          keep(sa[k] + tol, sb[k] + tol);
        }
        const above = (w: number[], q: Vec3) => (w[1] * tri.p[0][2] + w[2] * tri.p[1][2] + w[0] * tri.p[2][2]) / tri.area2 - q[2];
        if (t1 > t0) keep(above(sa, a) - NEAR, above(sb, b) - NEAR);
        // A touch at a point or along a hair covers nothing.
        if ((t1 - t0) * len > NEAR * 10) covered.push([t0, t1]);
      }
    }
    covered.sort((p, q) => p[0] - q[0]);
    const point = (t: number): Vec2 => (t <= 0 ? [a[0], a[1]] : t >= 1 ? [b[0], b[1]] : [a[0] + d[0] * t, a[1] + d[1] * t]);
    const gap = (NEAR * 10) / len;
    let from = 0;
    for (const [t0, t1] of [...covered, [1, 1] as [number, number]]) {
      if (t0 - from > gap || (t0 >= 1 && from === 0)) emit(point(from), point(t0));
      from = Math.max(from, t1);
    }
  }
  linesMemo.set(ff, out);
  return out;
};

/** Distance from `p` to the segment a-b. */
const distToSeg = (p: Vec2, a: Vec2, b: Vec2): number => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
};

/**
 * Whether a plan point is on the free form as the plan draws it: inside one of
 * its plan triangles ({@link freeformPlanTriangles}), or, for one with no plan
 * area (a single upright face), within `radius` of its plan line.
 */
export const freeformPlanHit = (ff: Freeform, point: Vec2, radius = 0): boolean => {
  const tris = freeformPlanTriangles(ff);
  if (tris.length === 0) {
    const line = freeformFootprint(ff);
    for (let i = 0; i + 1 < line.length; i++) if (distToSeg(point, line[i], line[i + 1]) <= radius) return true;
    return false;
  }
  const [x, y] = point;
  for (let i = 0; i < tris.length; i += 6) {
    const d1 = (tris[i + 2] - tris[i]) * (y - tris[i + 1]) - (tris[i + 3] - tris[i + 1]) * (x - tris[i]);
    const d2 = (tris[i + 4] - tris[i + 2]) * (y - tris[i + 3]) - (tris[i + 5] - tris[i + 3]) * (x - tris[i + 2]);
    const d3 = (tris[i] - tris[i + 4]) * (y - tris[i + 5]) - (tris[i + 1] - tris[i + 5]) * (x - tris[i + 4]);
    const neg = d1 < 0 || d2 < 0 || d3 < 0;
    const pos = d1 > 0 || d2 > 0 || d3 > 0;
    if (!(neg && pos)) return true;
  }
  return false;
};
