/**
 * Derived render and snap data of a Free form: triangles (flat shaded, one
 * contiguous run per face), unique edges and bounds. Nothing here is stored.
 */
import { triangulateFlat } from '../blocks/polygon-triangulation-2d';
import { type Vec3 } from '../geometry/vec3';
import { facePlane, length, loopPoints, planeBasis, signedArea2, toPlane2d } from './math3';
import { type FreeformGeometry } from './types';

/** Structurally a `MeshData` (src/core/mesh/extrude.ts) plus the face of each triangle. */
export interface FreeformMesh {
  /** Flat XYZ triples. Vertices are not shared between faces, so normals stay flat. */
  positions: Float32Array;
  /** Triangle indices into `positions`, counter-clockwise seen from outside. */
  indices: Uint32Array;
  /** `triFace[t]` is the face index of triangle t; a face's triangles are contiguous. */
  triFace: Uint32Array;
}

/**
 * The shared triangulation: `source[i]` is the geometry vertex behind mesh
 * vertex i. Each face is triangulated in its own plane (holes honoured); a
 * face with no area, or one the triangulator rejects, contributes nothing.
 */
export const freeformTriangulation = (
  geom: FreeformGeometry,
): { source: number[]; indices: number[]; triFace: number[] } => {
  const source: number[] = [];
  const indices: number[] = [];
  const triFace: number[] = [];

  for (let f = 0; f < geom.faces.length; f++) {
    const face = geom.faces[f];
    if (face.loop.length < 3) continue;
    const plane = facePlane(geom, f);
    if (length(plane.normal) === 0) continue;
    const basis = planeBasis(plane);

    const ring: number[] = [...face.loop];
    const holeStarts: number[] = [];
    for (const hole of face.holes ?? []) {
      if (hole.length < 3) continue;
      holeStarts.push(ring.length);
      ring.push(...hole);
    }
    const flat = new Array<number>(ring.length * 2);
    for (let i = 0; i < ring.length; i++) {
      const p = toPlane2d(plane, geom.vertices[ring[i]], basis);
      flat[i * 2] = p[0];
      flat[i * 2 + 1] = p[1];
    }

    let tris: ArrayLike<number>;
    try {
      tris = triangulateFlat(flat, holeStarts);
    } catch {
      continue;
    }

    const base = source.length;
    source.push(...ring);
    for (let t = 0; t + 2 < tris.length; t += 3) {
      const a = tris[t];
      let b = tris[t + 1];
      let c = tris[t + 2];
      // Counter-clockwise in (u, v) is counter-clockwise about the face normal.
      const area =
        (flat[b * 2] - flat[a * 2]) * (flat[c * 2 + 1] - flat[a * 2 + 1]) -
        (flat[b * 2 + 1] - flat[a * 2 + 1]) * (flat[c * 2] - flat[a * 2]);
      if (area < 0) [b, c] = [c, b];
      indices.push(base + a, base + b, base + c);
      triFace.push(f);
    }
  }
  return { source, indices, triFace };
};

/** Triangles of every face, wound to look outward along the face normal. */
export const freeformMesh = (geom: FreeformGeometry): FreeformMesh => {
  const { source, indices, triFace } = freeformTriangulation(geom);
  const positions = new Float32Array(source.length * 3);
  for (let i = 0; i < source.length; i++) positions.set(geom.vertices[source[i]], i * 3);
  return { positions, indices: new Uint32Array(indices), triFace: new Uint32Array(triFace) };
};

/** Unique undirected edges `[a, b]` (a < b) of every outer loop and hole, in first-seen order. */
export const freeformEdges = (geom: FreeformGeometry): [number, number][] => {
  const seen = new Set<string>();
  const edges: [number, number][] = [];
  const addLoop = (loop: readonly number[]): void => {
    for (let i = 0; i < loop.length; i++) {
      const p = loop[i];
      const q = loop[(i + 1) % loop.length];
      if (p === q) continue;
      const a = Math.min(p, q);
      const b = Math.max(p, q);
      const key = `${a}:${b}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push([a, b]);
    }
  };
  for (const face of geom.faces) {
    addLoop(face.loop);
    for (const hole of face.holes ?? []) addLoop(hole);
  }
  return edges;
};

/** Area of one face (mm2): its outline less its holes, measured in the face's own plane. 0 for a missing face. */
export const freeformFaceArea = (geom: FreeformGeometry, faceIndex: number): number => {
  const face = geom.faces[faceIndex];
  if (!face) return 0;
  const plane = facePlane(geom, faceIndex);
  const basis = planeBasis(plane);
  const ring = (loop: readonly number[]): number =>
    Math.abs(signedArea2(loopPoints(geom, loop).map((p) => toPlane2d(plane, p, basis)))) / 2;
  return Math.max(0, ring(face.loop) - (face.holes ?? []).reduce((sum, hole) => sum + ring(hole), 0));
};

/** Axis-aligned bounds of all vertices; null for a geometry with none. */
export const freeformBounds = (geom: FreeformGeometry): { min: Vec3; max: Vec3 } | null => {
  if (geom.vertices.length === 0) return null;
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const v of geom.vertices) {
    for (let k = 0; k < 3; k++) {
      if (v[k] < min[k]) min[k] = v[k];
      if (v[k] > max[k]) max[k] = v[k];
    }
  }
  return { min, max };
};

/**
 * Signed volume enclosed by the faces (mm3), from the vertices in full
 * precision. Positive for a closed solid whose faces look outward; only
 * meaningful when the geometry is a closed solid.
 */
export const freeformVolume = (geom: FreeformGeometry): number => {
  const { source, indices } = freeformTriangulation(geom);
  let six = 0;
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = geom.vertices[source[indices[t]]];
    const b = geom.vertices[source[indices[t + 1]]];
    const c = geom.vertices[source[indices[t + 2]]];
    six +=
      a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  return six / 6;
};
