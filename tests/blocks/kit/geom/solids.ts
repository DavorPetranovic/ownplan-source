/**
 * Hand-made MeshData for kit self-tests and the mesh-boolean-3d robustness
 * generator: axis-aligned boxes (indexed or as the extruder's per-face
 * triangle soup), and the transforms the corpus applies to a mesh (move,
 * rotate about Z, scale, mirror with re-orientation, reverse, merge, drop
 * triangles). Positions are Float32 (MeshData), indices CCW outward.
 */
import type { MeshData } from '@core/mesh/extrude';

export type P3 = [number, number, number];

// Box corners: bit 0 = x, bit 1 = y, bit 2 = z (0 = min, 1 = max).
// Faces as CCW-outward quads of corner ids.
const FACES: readonly [number, number, number, number][] = [
  [0, 2, 3, 1], // z min (normal -z)
  [4, 5, 7, 6], // z max
  [0, 1, 5, 4], // y min
  [2, 6, 7, 3], // y max
  [0, 4, 6, 2], // x min
  [1, 3, 7, 5], // x max
];

const corner = (min: P3, max: P3, c: number): P3 => [c & 1 ? max[0] : min[0], c & 2 ? max[1] : min[1], c & 4 ? max[2] : min[2]];

/** Axis-aligned box; `soup` gives each face its own 4 vertices (the extruder's layout), else 8 shared vertices. */
export const box = (min: P3, max: P3, opts: { soup?: boolean } = {}): MeshData => {
  if (!opts.soup) {
    const pos: number[] = [];
    for (let c = 0; c < 8; c++) pos.push(...corner(min, max, c));
    const idx: number[] = [];
    for (const [a, b, c, d] of FACES) idx.push(a, b, c, a, c, d);
    return { positions: new Float32Array(pos), indices: new Uint32Array(idx) };
  }
  const pos: number[] = [];
  const idx: number[] = [];
  for (const f of FACES) {
    const base = pos.length / 3;
    for (const c of f) pos.push(...corner(min, max, c));
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { positions: new Float32Array(pos), indices: new Uint32Array(idx) };
};

export const emptyMesh = (): MeshData => ({ positions: new Float32Array(0), indices: new Uint32Array(0) });

/** Map every vertex (in float64, then rounded to float32). */
export const mapMesh = (m: MeshData, f: (p: P3) => P3): MeshData => {
  const out = new Float32Array(m.positions.length);
  for (let i = 0; i + 2 < m.positions.length; i += 3) {
    const q = f([m.positions[i], m.positions[i + 1], m.positions[i + 2]]);
    out[i] = q[0];
    out[i + 1] = q[1];
    out[i + 2] = q[2];
  }
  return { positions: out, indices: new Uint32Array(m.indices) };
};

export const translateMesh = (m: MeshData, d: P3): MeshData => mapMesh(m, (p) => [p[0] + d[0], p[1] + d[1], p[2] + d[2]]);

/** Rotate about the vertical axis through (cx, cy). */
export const rotateZMesh = (m: MeshData, angle: number, c: [number, number] = [0, 0]): MeshData => {
  const cs = Math.cos(angle);
  const sn = Math.sin(angle);
  return mapMesh(m, (p) => [c[0] + (p[0] - c[0]) * cs - (p[1] - c[1]) * sn, c[1] + (p[0] - c[0]) * sn + (p[1] - c[1]) * cs, p[2]]);
};

/** Exact quarter turns about Z: (x, y) -> (-y, x), k times. */
export const rot90Mesh = (m: MeshData, k: 1 | 2 | 3): MeshData =>
  mapMesh(m, (p) => {
    let q: P3 = [p[0], p[1], p[2]];
    for (let i = 0; i < k; i++) q = [-q[1], q[0], q[2]];
    return q;
  });

export const scaleMesh = (m: MeshData, s: number): MeshData => mapMesh(m, (p) => [p[0] * s, p[1] * s, p[2] * s]);

/** Flip every triangle's orientation (inside-out). */
export const reverseMesh = (m: MeshData): MeshData => {
  const idx = new Uint32Array(m.indices.length);
  for (let t = 0; t + 2 < m.indices.length; t += 3) {
    idx[t] = m.indices[t];
    idx[t + 1] = m.indices[t + 2];
    idx[t + 2] = m.indices[t + 1];
  }
  return { positions: new Float32Array(m.positions), indices: idx };
};

/** Mirror x -> -x, re-oriented so the mesh stays CCW outward. */
export const mirrorXMesh = (m: MeshData): MeshData => reverseMesh(mapMesh(m, (p) => [-p[0], p[1], p[2]]));

/** Several meshes as one MeshData (a soup of their triangles; touching or overlapping pieces stay as they are). */
export const mergeMeshes = (...ms: MeshData[]): MeshData => {
  const n = ms.reduce((s, m) => s + m.positions.length, 0);
  const k = ms.reduce((s, m) => s + m.indices.length, 0);
  const positions = new Float32Array(n);
  const indices = new Uint32Array(k);
  let pv = 0;
  let pi = 0;
  for (const m of ms) {
    positions.set(m.positions, pv);
    for (let i = 0; i < m.indices.length; i++) indices[pi + i] = m.indices[i] + pv / 3;
    pv += m.positions.length;
    pi += m.indices.length;
  }
  return { positions, indices };
};

/** Keep the triangles for which `keep(triangle index)` holds (opens a closed mesh when a face goes). */
export const filterTriangles = (m: MeshData, keep: (t: number) => boolean): MeshData => {
  const idx: number[] = [];
  for (let t = 0; t * 3 + 2 < m.indices.length; t++) if (keep(t)) idx.push(m.indices[t * 3], m.indices[t * 3 + 1], m.indices[t * 3 + 2]);
  return { positions: new Float32Array(m.positions), indices: new Uint32Array(idx) };
};

/** Every triangle with its own three vertices (an unwelded soup of any mesh). */
export const soupOf = (m: MeshData): MeshData => {
  const pos = new Float32Array(m.indices.length * 3);
  const idx = new Uint32Array(m.indices.length);
  for (let i = 0; i < m.indices.length; i++) {
    const v = m.indices[i] * 3;
    pos[i * 3] = m.positions[v];
    pos[i * 3 + 1] = m.positions[v + 1];
    pos[i * 3 + 2] = m.positions[v + 2];
    idx[i] = i;
  }
  return { positions: pos, indices: idx };
};

export const boxVolume = (min: P3, max: P3): number => (max[0] - min[0]) * (max[1] - min[1]) * (max[2] - min[2]);
