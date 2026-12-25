/**
 * Dev-note feature: terrain Add/Subtract area + holes in the mesh.
 * - Subtract fully inside the boundary punches a hole (a mesh void): the
 *   triangulation drops triangles in it, elevation sampling returns null
 *   there, and top-level picking misses it (rims stay grabbable).
 * - Subtract overlapping the edge reshapes the boundary (no hole).
 * - Add overlapping the edge grows the boundary; new rim vertices take the
 *   pre-edit surface elevation (flat terrain -> 0).
 * - A gesture that would split the terrain, or a disjoint add, is rejected
 *   with the model untouched.
 */

import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  applyRegionBoolean,
  terrainMesh,
  sampleTerrainElevation,
  pickCandidatesAt,
  type SceneModel,
} from '../src/core/index';
import { type Vec2 } from '../src/core/geometry/vec2';

const ringArea = (pts: readonly (readonly number[])[]): number => {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(a / 2);
};

/** Flat 10 m square site at Z = 0. */
const site = (): SceneModel => {
  const m = emptyModel();
  m.terrains['t'] = {
    id: 't',
    name: 'Site',
    boundary: [
      [0, 0, 0],
      [10000, 0, 0],
      [10000, 10000, 0],
      [0, 10000, 0],
    ],
    points: {},
    contours: {},
    regions: {},
  };
  return m;
};

const target = { kind: 'terrain', id: 't' } as const;

describe('terrain subtract: interior hole', () => {
  const hole: Vec2[] = [
    [3000, 3000],
    [5000, 3000],
    [5000, 5000],
    [3000, 5000],
  ];

  it('punches a mesh void; boundary untouched; rim Z from the old surface', () => {
    const m = site();
    const res = applyRegionBoolean(m, target, 'subtract', hole);
    expect(res.ok).toBe(true);
    const t = m.terrains['t'];
    expect(ringArea(t.boundary)).toBeCloseTo(1e8, 0); // 10000^2 unchanged
    expect(t.holes).toHaveLength(1);
    expect(ringArea(t.holes![0])).toBeCloseTo(4e6, 0); // 2000^2
    for (const v of t.holes![0]) expect(v[2]).toBe(0); // sampled off the flat surface
  });

  it('the triangulation and elevation sampling skip the hole', () => {
    const m = site();
    applyRegionBoolean(m, target, 'subtract', hole);
    const t = m.terrains['t'];
    const mesh = terrainMesh(t)!;
    // No triangle centroid inside the hole.
    for (let i = 0; i < mesh.indices.length; i += 3) {
      const cx =
        (mesh.positions[mesh.indices[i] * 3] +
          mesh.positions[mesh.indices[i + 1] * 3] +
          mesh.positions[mesh.indices[i + 2] * 3]) /
        3;
      const cy =
        (mesh.positions[mesh.indices[i] * 3 + 1] +
          mesh.positions[mesh.indices[i + 1] * 3 + 1] +
          mesh.positions[mesh.indices[i + 2] * 3 + 1]) /
        3;
      const inHole = cx > 3000 && cx < 5000 && cy > 3000 && cy < 5000;
      expect(inHole).toBe(false);
    }
    expect(sampleTerrainElevation(t, [4000, 4000])).toBeNull();
    expect(sampleTerrainElevation(t, [1000, 1000])).toBe(0);
  });

  it('top-level picking misses the hole but still grabs its rim', () => {
    const m = site();
    applyRegionBoolean(m, target, 'subtract', hole);
    // Dead centre of the hole: not on the terrain any more.
    expect(pickCandidatesAt(m, [4000, 4000], 60, null, null).some((r) => r.candidate.kind === 'terrain')).toBe(false);
    // Near the hole rim: the terrain is pickable again.
    expect(pickCandidatesAt(m, [3010, 4000], 60, null, null).some((r) => r.candidate.kind === 'terrain')).toBe(true);
    // Inside the terrain context the rim is a hole-tagged boundaryEdge.
    const ctx = pickCandidatesAt(m, [3010, 4000], 60, null, 't');
    const rim = ctx.find((r) => r.candidate.kind === 'boundaryEdge');
    expect(rim && 'hole' in rim.candidate && rim.candidate.hole).toBe(0);
  });
});

describe('terrain edge reshape + rejections', () => {
  it('an edge-overlapping subtract bites the boundary (no hole)', () => {
    const m = site();
    const res = applyRegionBoolean(m, target, 'subtract', [
      [-1000, 4000],
      [2000, 4000],
      [2000, 6000],
      [-1000, 6000],
    ]);
    expect(res.ok).toBe(true);
    const t = m.terrains['t'];
    expect(t.holes).toBeUndefined();
    expect(ringArea(t.boundary)).toBeCloseTo(1e8 - 2000 * 2000, 0);
  });

  it('an edge-overlapping add grows the boundary; new rim extends flat', () => {
    const m = site();
    const res = applyRegionBoolean(m, target, 'add', [
      [9000, 4000],
      [12000, 4000],
      [12000, 6000],
      [9000, 6000],
    ]);
    expect(res.ok).toBe(true);
    const t = m.terrains['t'];
    expect(ringArea(t.boundary)).toBeCloseTo(1e8 + 2000 * 2000, 0);
    for (const v of t.boundary) expect(v[2]).toBe(0);
  });

  it('a full cut-through (would split the site) is rejected, model untouched', () => {
    const m = site();
    const before = structuredClone(m.terrains['t']);
    const res = applyRegionBoolean(m, target, 'subtract', [
      [-1000, 4000],
      [11000, 4000],
      [11000, 6000],
      [-1000, 6000],
    ]);
    expect(res.ok).toBe(false);
    expect(m.terrains['t']).toEqual(before);
  });

  it('a disjoint add is rejected', () => {
    const m = site();
    const res = applyRegionBoolean(m, target, 'add', [
      [20000, 0],
      [22000, 0],
      [22000, 2000],
      [20000, 2000],
    ]);
    expect(res.ok).toBe(false);
    expect(res.reason).toBe('disjoint');
  });
});
