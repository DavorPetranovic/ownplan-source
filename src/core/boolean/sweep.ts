/**
 * Cutters for "subtract with upward / downward extrusion" (v75, Dev Note
 * 2026-11-10; Archicad's Solid Element Operations of the same names).
 *
 * The operator is extended vertically: upward, it removes everything of the
 * target above the operator's LOWER surface (a sloped roof slab trims a wall to
 * the roof line, not to the roof's lowest point); downward, everything below its
 * UPPER surface. The swept volume is the union of the vertical rays from every
 * point of the operator, which for a closed solid is the region between its
 * trailing surface (the faces looking away from the sweep) and a cap plane past
 * the target.
 *
 * Built as ordinary meshes so the CSG port (`mesh-boolean-3d@1`) is unchanged.
 * The trailing faces are split into LAYERS whose faces never overlap in plan;
 * each layer sweeps to one closed mesh (its faces, vertical walls on its
 * outline, a flat cap at `limitZ`), and the caller subtracts every layer, which
 * subtracts their union. A plain slab, roof or tilted solid is one layer; an
 * overhang (a vase's bulge over its foot) takes a few.
 */
import type { MeshData } from '../mesh/extrude';

export type SweepDirection = 'up' | 'down';

/** Past this many layers (a pathological overhang) the sweep gives up and the caller cuts plain. */
export const MAX_SWEEP_LAYERS = 64;

type V3 = [number, number, number];

const EPS_NZ = 1e-9; // |normal.z| below this (relative) = a vertical face, not trailing
const KEY = 1e-3; // mm: vertices this close weld for the outline walk

/** Triangles of a mesh as vertex triples (positions copied out). */
const triangles = (m: MeshData): [V3, V3, V3][] => {
  const p = m.positions;
  const out: [V3, V3, V3][] = [];
  for (let i = 0; i + 2 < m.indices.length; i += 3) {
    const v = (k: number): V3 => [p[k * 3], p[k * 3 + 1], p[k * 3 + 2]];
    out.push([v(m.indices[i]), v(m.indices[i + 1]), v(m.indices[i + 2])]);
  }
  return out;
};

/** Z of the triangle's normal (unnormalised) and its magnitude. */
const normalZ = ([a, b, c]: [V3, V3, V3]): { z: number; len: number } => {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
  const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  return { z: nz, len: Math.hypot(nx, ny, nz) };
};

/** Faces looking down (the trailing surface of an upward sweep). */
const downFaces = (tris: [V3, V3, V3][]): [V3, V3, V3][] =>
  tris.filter((t) => {
    const n = normalZ(t);
    return n.len > 0 && n.z < -EPS_NZ * n.len;
  });

const keyOf = (v: V3): string => `${Math.round(v[0] / KEY)},${Math.round(v[1] / KEY)},${Math.round(v[2] / KEY)}`;

/** Do two triangles' plan projections overlap in their interiors (a shared edge or vertex is not overlap)? */
const planOverlap = (s: [V3, V3, V3], t: [V3, V3, V3]): boolean => {
  // Separating axis test on the 2D triangles, with a small tolerance so
  // neighbours that only touch along an edge count as separated.
  const tol = 1e-6;
  const sep = (p: [V3, V3, V3], q: [V3, V3, V3]): boolean => {
    for (let i = 0; i < 3; i++) {
      const a = p[i];
      const b = p[(i + 1) % 3];
      const nx = a[1] - b[1];
      const ny = b[0] - a[0];
      const len = Math.hypot(nx, ny) || 1;
      const proj = (v: V3) => (v[0] * nx + v[1] * ny) / len;
      const pMin = Math.min(proj(p[0]), proj(p[1]), proj(p[2]));
      const pMax = Math.max(proj(p[0]), proj(p[1]), proj(p[2]));
      const qMin = Math.min(proj(q[0]), proj(q[1]), proj(q[2]));
      const qMax = Math.max(proj(q[0]), proj(q[1]), proj(q[2]));
      if (pMax <= qMin + tol || qMax <= pMin + tol) return true;
    }
    return false;
  };
  return !sep(s, t) && !sep(t, s);
};

/**
 * Split faces into layers with no plan overlap inside a layer (greedy: each face
 * joins the first layer it fits, lowest faces first so a layer stays a coherent
 * surface). Null past `maxLayers`.
 */
const planLayers = (faces: [V3, V3, V3][], maxLayers: number): [V3, V3, V3][][] | null => {
  const box = faces.map(([a, b, c]) => ({
    x0: Math.min(a[0], b[0], c[0]),
    x1: Math.max(a[0], b[0], c[0]),
    y0: Math.min(a[1], b[1], c[1]),
    y1: Math.max(a[1], b[1], c[1]),
    z: Math.min(a[2], b[2], c[2]),
  }));
  const order = faces.map((_, i) => i).sort((i, j) => box[i].z - box[j].z);
  const layers: number[][] = [];
  for (const i of order) {
    const fits = (layer: number[]) =>
      layer.every((j) => {
        if (box[j].x0 >= box[i].x1 || box[i].x0 >= box[j].x1) return true;
        if (box[j].y0 >= box[i].y1 || box[i].y0 >= box[j].y1) return true;
        return !planOverlap(faces[i], faces[j]);
      });
    const home = layers.find(fits);
    if (home) home.push(i);
    else {
      if (layers.length >= maxLayers) return null;
      layers.push([i]);
    }
  }
  return layers.map((l) => l.map((i) => faces[i]));
};

/** Pack triangles (vertex triples) into MeshData. */
const toMesh = (tris: V3[][]): MeshData => {
  const positions = new Float32Array(tris.length * 9);
  const indices = new Uint32Array(tris.length * 3);
  tris.forEach((t, i) => {
    for (let k = 0; k < 3; k++) {
      positions.set(t[k], (i * 3 + k) * 3);
      indices[i * 3 + k] = i * 3 + k;
    }
  });
  return { positions, indices };
};

/** One closed solid from height-field trailing faces up to `topZ`. */
const sweepHeightField = (faces: [V3, V3, V3][], topZ: number): MeshData => {
  const out: V3[][] = [];
  const up = (v: V3): V3 => [v[0], v[1], topZ];
  // Directed edges; an outline edge has no reverse twin among the faces.
  const edges = new Map<string, number>();
  const ek = (a: V3, b: V3) => `${keyOf(a)}>${keyOf(b)}`;
  for (const [a, b, c] of faces) for (const [p, q] of [[a, b], [b, c], [c, a]] as [V3, V3][]) edges.set(ek(p, q), (edges.get(ek(p, q)) ?? 0) + 1);
  for (const [a, b, c] of faces) {
    out.push([a, b, c]); // the trailing face itself: outward normal down
    out.push([up(a), up(c), up(b)]); // cap: same footprint, reversed so it faces up
    for (const [p, q] of [[a, b], [b, c], [c, a]] as [V3, V3][]) {
      if (edges.has(ek(q, p))) continue; // interior edge
      out.push([p, up(p), up(q)], [p, up(q), q]); // vertical wall, facing out
    }
  }
  return toMesh(out);
};

/** Mirror z (and flip winding, so outward normals stay outward). */
const mirrorZ = (m: MeshData): MeshData => {
  const positions = Float32Array.from(m.positions);
  for (let i = 2; i < positions.length; i += 3) positions[i] = -positions[i];
  const indices = Uint32Array.from(m.indices);
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const t = indices[i + 1];
    indices[i + 1] = indices[i + 2];
    indices[i + 2] = t;
  }
  return { positions, indices };
};

/** Reverse every triangle's winding (flips an open surface's normals). */
const flipWinding = (m: MeshData): MeshData => {
  const indices = Uint32Array.from(m.indices);
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const t = indices[i + 1];
    indices[i + 1] = indices[i + 2];
    indices[i + 2] = t;
  }
  return { positions: m.positions, indices };
};

/**
 * Close an open terrain TIN (a height field wound CCW in plan, normals up) into
 * a solid by sweeping it vertically to the plane `limitZ` (terrain solid ops,
 * 2026-11-11):
 * - 'down': the soil volume between the surface and a base at `limitZ` (below
 *   the TIN).
 * - 'up': the air volume between the surface and a lid at `limitZ` (above it).
 * The same edge walk as {@link sweptCutters}' layers: the surface itself, a
 * reversed copy at `limitZ`, and vertical walls under every directed edge with
 * no twin, so a conformed boundary and hole rims close too. 'down' runs the
 * 'up' walk in the z-mirror (where the soil lies above a down-facing surface)
 * and mirrors back.
 */
export const closeTinToZ = (tin: MeshData, dir: SweepDirection, limitZ: number): MeshData => {
  // sweepHeightField wants the volume's bottom faces, outward normals down.
  if (dir === 'down') return mirrorZ(sweepHeightField(triangles(mirrorZ(tin)), -limitZ));
  return sweepHeightField(triangles(flipWinding(tin)), limitZ);
};

/**
 * The cutter meshes for an operator swept `dir` to `limitZ` (past the target's
 * top for up, below its bottom for down): one per plan layer. Subtract every
 * returned mesh. Empty when the operator has no trailing faces or needs more
 * than {@link MAX_SWEEP_LAYERS} layers; the caller then cuts plain and says so.
 *
 * Terrain operands never go through here: a terrain is closed with
 * {@link closeTinToZ} instead (the trailing faces of a closed terrain body
 * would be its flat base cap, not its surface).
 */
export const sweptCutters = (operator: MeshData, dir: SweepDirection, limitZ: number): MeshData[] => {
  if (dir === 'down') return sweptCutters(mirrorZ(operator), 'up', -limitZ).map(mirrorZ);
  const faces = downFaces(triangles(operator));
  if (faces.length === 0) return [];
  const layers = planLayers(faces, MAX_SWEEP_LAYERS);
  return layers ? layers.map((l) => sweepHeightField(l, limitZ)) : [];
};

/** Lowest and highest z of a mesh (Infinity / -Infinity when empty). */
export const zRange = (m: MeshData): { min: number; max: number } => {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 2; i < m.positions.length; i += 3) {
    const z = m.positions[i];
    if (z < min) min = z;
    if (z > max) max = z;
  }
  return { min, max };
};
