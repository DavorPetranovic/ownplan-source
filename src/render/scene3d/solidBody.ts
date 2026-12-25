/**
 * Body builders for styled 3D solids (no React/JSX — unit-testable headless).
 *
 * One **smooth angle** governs both outputs: dihedral edges sharper than the
 * threshold get a hard shading crease (`toCreasedNormals`) and an outline
 * segment (`EdgesGeometry`), while smoother ones — a curved wall's tessellation
 * seams — stay smooth and unlined. `EdgesGeometry` welds coincident vertex
 * positions internally, so the duplicated cap/wall rings from `extrude.ts` and
 * manifold/earcut output need no pre-merge.
 *
 * Stage 17: both are computed by creaseFast.ts (through crease.ts), the same
 * values three's two functions give, without their per-corner string keys.
 */
import type * as THREE from 'three';
import { type MeshData } from '@core/index';
import { creaseEdges, creaseFaces, creaseStats, geometryOfCrease, primedCrease } from './crease';

/**
 * Display body: creased normals split by the smooth angle, so box corners shade
 * crisp while curved tessellations keep smooth averaged normals. (Non-indexed
 * output — render-only geometry, rebuilt when the model or angle changes.)
 */
export const buildSolidGeometry = (data: MeshData, smoothAngleDeg: number): THREE.BufferGeometry => {
  // Arrays a crease worker made for this mesh data (stage 16): the same values, no creasing here.
  const primed = primedCrease(data, smoothAngleDeg);
  if (primed) {
    creaseStats.primedUsed++;
    return geometryOfCrease(primed);
  }
  creaseStats.mainCreases++;
  // Stage 17: the arrays toCreasedNormals made, without its string keys (creaseFast.ts).
  return geometryOfCrease(creaseFaces(data, smoothAngleDeg));
};

/**
 * Crease-edge outline: segment endpoints (drei `<Line segments>` format) for
 * every edge whose dihedral angle exceeds the smooth angle.
 */
export const buildEdgePoints = (data: MeshData, smoothAngleDeg: number): [number, number, number][] => {
  const primed = primedCrease(data, smoothAngleDeg);
  if (primed) {
    const e = primed.edges;
    const out: [number, number, number][] = [];
    for (let i = 0; i + 2 < e.length; i += 3) out.push([e[i], e[i + 1], e[i + 2]]);
    return out;
  }
  const e = creaseEdges(data, smoothAngleDeg);
  const points: [number, number, number][] = [];
  for (let i = 0; i + 2 < e.length; i += 3) points.push([e[i], e[i + 1], e[i + 2]]);
  return points;
};

/** Bodies built once per element, shared by every instance that places one. */
export interface SolidBody {
  geom: THREE.BufferGeometry;
  edgePoints: [number, number, number][];
}

/**
 * The crease-edge endpoints as one flat array (x, y, z per endpoint, pairs in
 * order): the values `buildEdgePoints` lists as tuples.
 */
export const buildEdgeArray = (data: MeshData, smoothAngleDeg: number): Float32Array => {
  const primed = primedCrease(data, smoothAngleDeg);
  if (primed) return primed.edges;
  return creaseEdges(data, smoothAngleDeg);
};

/**
 * Stage 17: the body keeps its crease edges as one flat array (`edges`, which
 * the batcher reads, solidPlan.ts `bodyEdges`) and builds the tuple list only
 * when a reader asks for `edgePoints` (a solid drawing its own outline). The
 * tuple lists were the largest per-tile array of railing, stair, opening and
 * structural bodies, which each 3D tile builds for itself.
 */
export const buildSolidBody = (data: MeshData, smoothAngleDeg: number): SolidBody => {
  const edges = buildEdgeArray(data, smoothAngleDeg);
  let points: [number, number, number][] | null = null;
  return {
    geom: buildSolidGeometry(data, smoothAngleDeg),
    edges,
    get edgePoints(): [number, number, number][] {
      if (!points) {
        points = [];
        for (let i = 0; i + 2 < edges.length; i += 3) points.push([edges[i], edges[i + 1], edges[i + 2]]);
      }
      return points;
    },
  } as SolidBody;
};

