/**
 * Creasing of one element's mesh as plain arrays (incremental scale stage 16,
 * design section 5 "Worker pool"): the creased, non-indexed faces (positions
 * and normals, `toCreasedNormals`) and the crease-edge segments
 * (`EdgesGeometry`) at one smooth angle. No React, no store, no DOM: the same
 * function runs on the main thread and in the crease workers
 * (`creaseWorker.ts`), so a body built from a worker's arrays is the body the
 * main thread would have built, value for value.
 *
 * `primeCrease` hands arrays a worker made to the body builders
 * (`solidBody.ts`, `bodyStore.ts`): a builder asked for that mesh data and
 * angle takes them instead of creasing again. Priming is keyed on the mesh
 * data object, so an edited element (new mesh data) never meets stale arrays.
 */
import * as THREE from 'three';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { fastCreasedFaces, fastEdgeSegments } from './creaseFast';

/** The mesh data a body is built from (core's MeshData, structurally; this module must stay importable in a worker). */
export interface CreaseInput {
  positions: Float32Array;
  indices: Uint32Array | Uint16Array;
}

/** One creased body as arrays. */
export interface CreasedArrays {
  /** Non-indexed triangle positions, x, y, z per vertex. */
  position: Float32Array;
  /** Creased normals per vertex. */
  normal: Float32Array;
  /** Crease-edge segment endpoints, x, y, z each, pairs in order. */
  edges: Float32Array;
}

const indexed = (data: CreaseInput): THREE.BufferGeometry => {
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  geom.setIndex(new THREE.BufferAttribute(data.indices, 1));
  return geom;
};

/**
 * The creased faces of `data` (what buildSolidGeometry draws), as arrays.
 * Stage 17: computed by `fastCreasedFaces` (creaseFast.ts), the same values as
 * three's `toCreasedNormals` ({@link threeCreaseFaces}) without string keys.
 */
export const creaseFaces = (data: CreaseInput, smoothAngleDeg: number): { position: Float32Array; normal: Float32Array } =>
  fastCreasedFaces(data, smoothAngleDeg);

/** {@link creaseFaces} through three's `toCreasedNormals` (the code before stage 17; the oracle). */
export const threeCreaseFaces = (data: CreaseInput, smoothAngleDeg: number): { position: Float32Array; normal: Float32Array } => {
  const g = indexed(data);
  const creased = toCreasedNormals(g, THREE.MathUtils.degToRad(smoothAngleDeg));
  g.dispose();
  const position = creased.getAttribute('position').array as Float32Array;
  const normal = creased.getAttribute('normal').array as Float32Array;
  creased.dispose();
  return { position, normal };
};

/**
 * The crease-edge segments of `data` (what buildEdgePoints lists), flat.
 * Stage 17: `fastEdgeSegments` (creaseFast.ts), the same values as three's
 * `EdgesGeometry` ({@link threeCreaseEdges}), which still runs for a mesh with
 * a non-finite coordinate.
 */
export const creaseEdges = (data: CreaseInput, smoothAngleDeg: number): Float32Array =>
  fastEdgeSegments(data, smoothAngleDeg) ?? threeCreaseEdges(data, smoothAngleDeg);

/** {@link creaseEdges} through three's `EdgesGeometry` (the code before stage 17; the oracle). */
export const threeCreaseEdges = (data: CreaseInput, smoothAngleDeg: number): Float32Array => {
  const g = indexed(data);
  const eg = new THREE.EdgesGeometry(g, smoothAngleDeg);
  g.dispose();
  const attr = eg.getAttribute('position');
  const edges = Float32Array.from(attr.array as ArrayLike<number>).subarray(0, attr.count * 3);
  eg.dispose();
  return edges;
};

/** Faces and edges of one element's mesh. */
export const creaseArrays = (data: CreaseInput, smoothAngleDeg: number): CreasedArrays => ({
  ...creaseFaces(data, smoothAngleDeg),
  edges: creaseEdges(data, smoothAngleDeg),
});

/** A face geometry over creased arrays (the arrays are taken, not copied). */
export const geometryOfCrease = (a: { position: Float32Array; normal: Float32Array }): THREE.BufferGeometry => {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(a.position, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(a.normal, 3));
  return g;
};

// ------------------------------------------------------------------ priming

const primed = new WeakMap<object, Map<number, CreasedArrays>>();

/** Counters, for the driver and tests: bodies built from primed arrays, and creased on the main thread. */
export const creaseStats = { primed: 0, primedUsed: 0, mainCreases: 0 };
// The stress driver reads them in dev builds (never inside a worker).
if (import.meta.env?.DEV && typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__caddCrease = creaseStats;

/** Hands a worker's arrays for `data` at `angle` to the body builders. */
export const primeCrease = (data: CreaseInput, smoothAngleDeg: number, arrays: CreasedArrays): void => {
  let byAngle = primed.get(data);
  if (!byAngle) primed.set(data, (byAngle = new Map()));
  byAngle.set(smoothAngleDeg, arrays);
  creaseStats.primed++;
};

/** The primed arrays of `data` at `angle`, if a worker made them. */
export const primedCrease = (data: CreaseInput, smoothAngleDeg: number): CreasedArrays | undefined => primed.get(data)?.get(smoothAngleDeg);

/** Whether `data` at `angle` is primed. */
export const isPrimed = (data: CreaseInput, smoothAngleDeg: number): boolean => !!primed.get(data)?.has(smoothAngleDeg);

/** Drops the primed arrays of `data` (the bodies built from them keep their own references). */
export const unprime = (data: CreaseInput): void => {
  primed.delete(data);
};
