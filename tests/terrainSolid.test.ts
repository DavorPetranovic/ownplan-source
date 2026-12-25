/**
 * Terrain closed into a solid (terrain solid ops, 2026-11-11): closeTinToZ
 * topology + volume, and the preflight reasons that fail a terrain operand
 * visibly instead of a console warning.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import Module from 'manifold-3d';
import {
  emptyModel,
  createSolidOp,
  setBooleanEngine,
  booleanMeshes,
  booleanStatus,
  terrainCutSurfaces,
  terrainBaseMesh,
  closeTinToZ,
  meshIsClosed,
  terrainPreflight,
  openEdgeLoops,
  type MeshData,
  type Terrain,
} from '@core/index';
import { zRange as zRangeOf } from '../src/core/boolean/sweep';
import { squareTerrain, holeRing, addBlock, rect, signedVolume, integralAbove } from './terrainSolid.helpers';

const slope = (x: number, y: number) => 0.1 * x + 0.05 * y;

const fixtures = (): Record<string, Terrain> => ({
  flat: squareTerrain('flat', 10000),
  sloped: squareTerrain('sloped', 10000, slope, {
    points: { s1: { id: 's1', position: [3000, 4000, 2500] }, s2: { id: 's2', position: [7000, 6000, 400] } },
  }),
  twoHoles: squareTerrain('twoHoles', 10000, slope, {
    holes: [holeRing(1000, 1000, 3000, 3000, slope), holeRing(6000, 5000, 8000, 8000, slope)],
  }),
  // A contour ending ON the boundary edges: the boundary is split there (conformed).
  conformed: squareTerrain('conformed', 10000, () => 0, {
    contours: { c: { id: 'c', points: [[0, 5000, 800], [5000, 5200, 800], [10000, 5000, 800]] } },
  }),
});

const tinOf = (t: Terrain): MeshData => {
  const m = terrainBaseMesh(t);
  if (!m) throw new Error(`no TIN for ${t.id}`);
  return m;
};

/** Unit normal of triangle i. */
const normalOf = (m: MeshData, i: number): [number, number, number] => {
  const p = m.positions;
  const a = m.indices[i] * 3, b = m.indices[i + 1] * 3, c = m.indices[i + 2] * 3;
  const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
  const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
  const n: [number, number, number] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
  const len = Math.hypot(...n) || 1;
  return [n[0] / len, n[1] / len, n[2] / len];
};

describe('closeTinToZ: a terrain TIN closed into a solid', () => {
  for (const [name, t] of Object.entries(fixtures())) {
    it(`${name}: down closure is closed (every directed edge has one twin) with volume = integral of (z - capZ)`, () => {
      const tin = tinOf(t);
      const capZ = zRangeOf(tin).min - 100;
      const solid = closeTinToZ(tin, 'down', capZ);
      expect(meshIsClosed(solid)).toBe(true);
      const want = integralAbove(tin, capZ);
      expect(signedVolume(solid) / want).toBeCloseTo(1, 5);
    });

    it(`${name}: up closure is closed with volume = integral of (lidZ - z)`, () => {
      const tin = tinOf(t);
      const lidZ = zRangeOf(tin).max + 100;
      const solid = closeTinToZ(tin, 'up', lidZ);
      expect(meshIsClosed(solid)).toBe(true);
      const want = -integralAbove(tin, lidZ);
      expect(signedVolume(solid) / want).toBeCloseTo(1, 5);
    });
  }

  it('hole walls face into the hole (outward from the soil)', () => {
    const t = fixtures().twoHoles;
    const solid = closeTinToZ(tinOf(t), 'down', -1000);
    const holes = [[2000, 2000], [7000, 6500]];
    let walls = 0;
    for (let i = 0; i < solid.indices.length; i += 3) {
      const n = normalOf(solid, i);
      if (Math.abs(n[2]) > 1e-6) continue; // not a wall
      const p = solid.positions;
      const cx = (p[solid.indices[i] * 3] + p[solid.indices[i + 1] * 3] + p[solid.indices[i + 2] * 3]) / 3;
      const cy = (p[solid.indices[i] * 3 + 1] + p[solid.indices[i + 1] * 3 + 1] + p[solid.indices[i + 2] * 3 + 1]) / 3;
      const hole = holes.find(([hx, hy]) => Math.abs(cx - hx) <= 1001 && Math.abs(cy - hy) <= 1501);
      if (!hole) continue; // an outer boundary wall
      walls++;
      expect(n[0] * (hole[0] - cx) + n[1] * (hole[1] - cy)).toBeGreaterThan(0);
    }
    expect(walls).toBeGreaterThanOrEqual(16); // 2 holes x 4 rim edges x 2 triangles
  });

  it('open-edge loops: one boundary loop plus one per hole', () => {
    const loops = openEdgeLoops(tinOf(fixtures().twoHoles));
    expect(loops.pinched).toBe(false);
    expect(loops.closed).toBe(true);
    expect(loops.loops).toHaveLength(3);
  });
});

describe('terrainPreflight', () => {
  beforeAll(async () => {
    const wasm = await Module();
    wasm.setup();
    setBooleanEngine(wasm);
  });

  it('a clean TIN passes', () => {
    for (const t of Object.values(fixtures())) expect(terrainPreflight(tinOf(t))).toBeNull();
  });

  it("a hole sharing a boundary vertex is 'pinched-rim', and the cut fails visibly", () => {
    const m = emptyModel();
    // The hole's first corner IS the boundary corner (0, 0); it shares no edge with it.
    m.terrains['t'] = squareTerrain('t', 10000, () => 0, { holes: [[[0, 0, 0], [2000, 1000, 0], [1000, 2000, 0]]] });
    expect(terrainPreflight(tinOf(m.terrains['t']))).toBe('pinched-rim');
    const box = addBlock(m, rect(1000, 1000, 5000, 5000), 3000, -2000);
    createSolidOp(m, 'subtract', 't', [box]);
    expect(booleanMeshes(m)['t']).toBeUndefined();
    expect(booleanStatus(m, 't')).toMatchObject({ state: 'failed', reason: 'pinched-rim', operandId: 't' });
    expect(terrainCutSurfaces(m, m.terrains['t'])).toBeNull();
  });

  it("a terrain 2e7 mm from the origin is 'far-from-origin', as a target and as an operator", () => {
    const m = emptyModel();
    m.terrains['far'] = squareTerrain('far', 10000, () => 0, {}, [2e7, 0]);
    expect(terrainPreflight(tinOf(m.terrains['far']))).toBe('far-from-origin');
    const box = addBlock(m, rect(1000, 1000, 2e7 + 5000, 5000), 3000, -2000);
    createSolidOp(m, 'subtract', 'far', [box]);
    expect(booleanStatus(m, 'far')).toMatchObject({ state: 'failed', reason: 'far-from-origin' });
    expect(terrainCutSurfaces(m, m.terrains['far'])).toBeNull();
    const post = addBlock(m, rect(500, 500, 2e7 + 1000, 1000), 3000, -1000);
    createSolidOp(m, 'intersect', post, ['far']);
    expect(booleanStatus(m, post)).toMatchObject({ state: 'failed', reason: 'far-from-origin', operandId: 'far' });
    expect(booleanMeshes(m)[post]).toBeUndefined();
  });

  it('booleanStatus is null for a solid that is not a target', () => {
    const m = emptyModel();
    m.terrains['t'] = squareTerrain('t', 10000);
    expect(booleanStatus(m, 't')).toBeNull();
  });
});
