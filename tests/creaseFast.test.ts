/**
 * Incremental scale stage 17: creasing without string keys (creaseFast.ts).
 *
 * Oracle: three's own `EdgesGeometry` and `toCreasedNormals` (0.169), the code
 * every body was built with before. Both fast functions must give the same
 * Float32 values, bit for bit and in the same order, on every wall, extrusion
 * and opening part mesh of the medium and large stress models at three smooth
 * angles, and on hand-made meshes that reach the corners of three's code:
 * degenerate triangles, coincident but separately indexed vertices, -0,
 * an edge shared by three triangles, opposite-facing twins, rounding at the
 * quantisation step, open boundaries, and random welded soups.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { projectOpeningLines, type MeshData, type SceneModel } from '@core/index';
import { generateStressProject } from '@state/stress/catalog';
import { fastCreasedFaces, fastEdgeSegments, type CreaseMesh } from '../src/render/scene3d/creaseFast';
import { sharedElementMeshes } from '../src/render/scene3d/sharedMeshes';
import { openingItems3d } from '../src/render/scene3d/openingParts3d';

const indexed = (m: CreaseMesh) => {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
  g.setIndex(new THREE.BufferAttribute(m.indices, 1));
  return g;
};
const threeEdges = (m: CreaseMesh, angle: number): Float32Array => {
  const eg = new THREE.EdgesGeometry(indexed(m), angle);
  const a = eg.getAttribute('position');
  return Float32Array.from(a.array as ArrayLike<number>).subarray(0, a.count * 3);
};
const threeFaces = (m: CreaseMesh, angle: number) => {
  const g = toCreasedNormals(indexed(m), THREE.MathUtils.degToRad(angle));
  return { position: g.getAttribute('position').array as Float32Array, normal: g.getAttribute('normal').array as Float32Array };
};
const sameBits = (a: Float32Array, b: Float32Array) =>
  a.length === b.length &&
  Buffer.compare(Buffer.from(a.buffer, a.byteOffset, a.byteLength), Buffer.from(b.buffer, b.byteOffset, b.byteLength)) === 0;

/** Every mismatch of the fast functions against three on `meshes`, as short labels. */
const mismatches = (meshes: readonly CreaseMesh[], angles: readonly number[]): string[] => {
  const bad: string[] = [];
  meshes.forEach((m, i) => {
    for (const a of angles) {
      const e = fastEdgeSegments(m, a);
      if (!e || !sameBits(e, threeEdges(m, a))) bad.push(`edges ${i} @${a}`);
      const f = fastCreasedFaces(m, a);
      const o = threeFaces(m, a);
      if (!sameBits(f.position, o.position)) bad.push(`position ${i} @${a}`);
      if (!sameBits(f.normal, o.normal)) bad.push(`normal ${i} @${a}`);
    }
  });
  return bad;
};

const modelMeshes = (model: SceneModel): MeshData[] => {
  const out: MeshData[] = [
    ...Object.values(sharedElementMeshes.wallMeshes(model)),
    ...Object.values(sharedElementMeshes.extrusionMeshes(model)),
  ].filter((d): d is MeshData => !!d);
  const parts = new Set<MeshData>();
  for (const it of openingItems3d(model, null, {}, projectOpeningLines(model))) for (const p of it.parts) parts.add(p.mesh as MeshData);
  return [...out, ...parts];
};

const mesh = (pts: number[], idx: number[]): CreaseMesh => ({ positions: new Float32Array(pts), indices: new Uint32Array(idx) });

/** A random soup on a coarse grid (many coincident corners), some faces flipped, some degenerate. */
const soup = (seed: number, tris: number): CreaseMesh => {
  let s = seed >>> 0;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  const grid = [-1, -0.5, -0.00004, 0, 0.00004, 0.00005, 0.5, 1, 1234.56789, -98765.4321];
  const pts: number[] = [];
  for (let i = 0; i < 40; i++) pts.push(grid[(rnd() * grid.length) | 0], grid[(rnd() * grid.length) | 0], grid[(rnd() * grid.length) | 0]);
  const idx: number[] = [];
  for (let t = 0; t < tris; t++) idx.push((rnd() * 40) | 0, (rnd() * 40) | 0, (rnd() * 40) | 0);
  return mesh(pts, idx);
};

describe('creaseFast: the same arrays as three', () => {
  it('hand-made corners: degenerate, duplicated vertices, -0, three faces on one edge, open boundary', () => {
    const cube = new THREE.BoxGeometry(1, 2, 3, 2, 1, 1);
    const box = mesh(Array.from(cube.getAttribute('position').array as Float32Array), Array.from(cube.getIndex()!.array as ArrayLike<number>));
    const cyl = new THREE.CylinderGeometry(1, 0.5, 2, 24, 3);
    const cylinder = mesh(Array.from(cyl.getAttribute('position').array as Float32Array), Array.from(cyl.getIndex()!.array as ArrayLike<number>));
    const cases: CreaseMesh[] = [
      box,
      cylinder,
      // A degenerate triangle (two equal corners after rounding) between two good ones.
      mesh([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0.00001, 0, 1, 1, 0], [0, 1, 2, 1, 3, 2, 1, 4, 2]),
      // -0 and 0 at one vertex, separately indexed.
      mesh([-0, 0, 0, 1, 0, 0, 0, 1, 0, 0, -0, -0, 1, 1, 1], [0, 1, 2, 3, 2, 4]),
      // Three triangles on one edge, and the same face twice with opposite winding.
      mesh([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1], [0, 1, 2, 1, 0, 3, 0, 1, 4, 2, 1, 0]),
      // Quantisation step: values half a step apart either side of a rounding boundary.
      mesh([0.00005, 0, 0, 0.000049, 0, 0, 1, 1, 0, 0, 1, 0.000051], [0, 2, 3, 1, 3, 2]),
      // An open strip (boundary edges only).
      mesh([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 2, 0, 0.3, 2, 1, 0.3], [0, 1, 2, 0, 2, 3, 1, 4, 5, 1, 5, 2]),
      // Uint16 indices.
      { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]), indices: new Uint16Array([0, 1, 2, 0, 3, 1, 0, 2, 3, 1, 3, 2]) },
    ];
    for (let k = 0; k < 12; k++) cases.push(soup(k + 1, 60 + k * 17));
    expect(mismatches(cases, [0, 1, 15, 30, 89.9, 180])).toEqual([]);
  });

  it('a non-finite coordinate leaves the edges to three (null)', () => {
    expect(fastEdgeSegments(mesh([0, 0, 0, NaN, 0, 0, 0, 1, 0], [0, 1, 2]), 30)).toBeNull();
  });

  it('every wall, extrusion and opening part mesh of medium', () => {
    const meshes = modelMeshes(generateStressProject('medium', 1));
    expect(meshes.length).toBeGreaterThan(500);
    expect(mismatches(meshes, [1, 30, 60])).toEqual([]);
  });

  it('every wall, extrusion and opening part mesh of large', () => {
    const meshes = modelMeshes(generateStressProject('large', 1));
    expect(meshes.length).toBeGreaterThan(3000);
    expect(mismatches(meshes, [30])).toEqual([]);
  }, 120_000);
});
