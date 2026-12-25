/**
 * Display slices of a cut terrain (terrain solid ops, v76): a 2-region site
 * with a pit. The top keeps crisp region edges, the exposed earth is one cut
 * slice, and the closure's base cap and skirts never reach the display.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import Module from 'manifold-3d';
import {
  emptyModel,
  createSolidOp,
  setBooleanEngine,
  terrainCutSurfaces,
  terrainCapZ,
  clearBooleanCache,
  booleanMesh,
  booleanStatus,
  type SceneModel,
  type Terrain,
  type MeshData,
} from '@core/index';
import { squareTerrain, addBlock, rect } from './terrainSolid.helpers';

const SIZE = 20000;
const HALF = SIZE / 2;

/** Plan area of a surface slice. */
const planArea = (m: MeshData): number => {
  const p = m.positions;
  const idx = m.indices;
  let s = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    s += Math.abs((p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[c] - p[a]) * (p[b + 1] - p[a + 1])) / 2;
  }
  return s;
};

/** True 3D area of a surface slice. */
const area3d = (m: MeshData): number => {
  const p = m.positions;
  const idx = m.indices;
  let s = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    s += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
  }
  return s;
};

/** A flat 20 x 20 m site at z = 0 split into a west and an east region. */
const site = (extra: Partial<Terrain> = {}): SceneModel => {
  const m = emptyModel();
  m.materials['mat-grass'] = { id: 'mat-grass', name: 'Grass', color: '#4a7c3a', roughness: 0.9, metalness: 0 };
  m.materials['mat-pave'] = { id: 'mat-pave', name: 'Paving', color: '#999999', roughness: 0.8, metalness: 0 };
  m.terrains['t'] = squareTerrain('t', SIZE, () => 0, {
    regions: {
      west: { id: 'west', outline: [[0, 0], [HALF, 0], [HALF, SIZE], [0, SIZE]], materialId: 'mat-grass' },
      east: { id: 'east', outline: [[HALF, 0], [SIZE, 0], [SIZE, SIZE], [HALF, SIZE]], materialId: 'mat-pave', renovation: 'demolition' },
    },
    ...extra,
  });
  return m;
};

describe('terrainCutSurfaces (2-region terrain with a pit)', () => {
  beforeAll(async () => {
    const wasm = await Module();
    wasm.setup();
    setBooleanEngine(wasm);
  });

  // A 4 x 4 m pit straddling the region seam, 2 m deep (the box runs z -2000..1000).
  const PIT = 4000;
  const DEPTH = 2000;
  const pitSite = (): SceneModel => {
    const m = site();
    const box = addBlock(m, rect(PIT, PIT, HALF - PIT / 2, HALF - PIT / 2), DEPTH + 1000, -DEPTH);
    createSolidOp(m, 'subtract', 't', [box]);
    return m;
  };

  it('top slice areas per region are the region areas minus the pit footprint', () => {
    clearBooleanCache();
    const m = pitSite();
    const slices = terrainCutSurfaces(m, m.terrains['t'])!;
    expect(slices.length).toBeGreaterThan(0);
    const west = slices.filter((s) => s.kind === 'top' && s.regionId === 'west');
    const east = slices.filter((s) => s.kind === 'top' && s.regionId === 'east');
    expect(west).toHaveLength(1);
    expect(east).toHaveLength(1);
    const regionArea = HALF * SIZE;
    const pitHalf = (PIT / 2) * PIT;
    // Crisp edges: the area matches to well under a square millimetre per metre of edge.
    expect(Math.abs(planArea(west[0]) - (regionArea - pitHalf))).toBeLessThan(10);
    expect(Math.abs(planArea(east[0]) - (regionArea - pitHalf))).toBeLessThan(10);
    // Every top triangle sits on the ground plane.
    for (const s of [...west, ...east]) {
      for (let i = 2; i < s.positions.length; i += 3) expect(Math.abs(s.positions[i])).toBeLessThan(0.5);
    }
    // Nothing falls outside both regions.
    expect(slices.some((s) => s.kind === 'top' && s.regionId === null)).toBe(false);
  });

  it('the cut slice is the pit walls plus floor', () => {
    clearBooleanCache();
    const m = pitSite();
    const cut = terrainCutSurfaces(m, m.terrains['t'])!.filter((s) => s.kind === 'cut');
    expect(cut).toHaveLength(1);
    expect(cut[0].regionId).toBeNull();
    expect(cut[0].materialId).toBeNull();
    const expected = 4 * PIT * DEPTH + PIT * PIT;
    expect(area3d(cut[0]) / expected).toBeCloseTo(1, 4);
  });

  it('no base cap or skirt triangle survives', () => {
    clearBooleanCache();
    const m = pitSite();
    const capZ = terrainCapZ(m, 't');
    expect(capZ).toBe(-DEPTH - 100);
    const slices = terrainCutSurfaces(m, m.terrains['t'])!;
    let minZ = Infinity;
    let total = 0;
    for (const s of slices) {
      for (let i = 2; i < s.positions.length; i += 3) minZ = Math.min(minZ, s.positions[i]);
      total += area3d(s);
    }
    // The pit floor is the lowest thing drawn; the cap at capZ is gone.
    expect(minZ).toBeCloseTo(-DEPTH, 3);
    // Top (site minus pit) + pit walls + floor: any skirt or cap would add area.
    expect(total / (SIZE * SIZE - PIT * PIT + 4 * PIT * DEPTH + PIT * PIT)).toBeCloseTo(1, 4);
  });

  it('region identity, material and renovation carry through', () => {
    clearBooleanCache();
    const m = pitSite();
    const t = m.terrains['t'];
    const slices = terrainCutSurfaces(m, t)!;
    const east = slices.find((s) => s.kind === 'top' && s.regionId === 'east');
    const west = slices.find((s) => s.kind === 'top' && s.regionId === 'west');
    expect(east?.materialId).toBe('mat-pave');
    expect(west?.materialId).toBe('mat-grass');
    // The renderer reads the region's renovation through regionId.
    expect(t.regions[east!.regionId!].renovation).toBe('demolition');
  });

  it('returns null when the terrain is not a target', () => {
    const m = site();
    expect(terrainCutSurfaces(m, m.terrains['t'])).toBeNull();
  });

  it('is stable across calls with an unchanged model (cached)', () => {
    clearBooleanCache();
    const m = pitSite();
    const a = terrainCutSurfaces(m, m.terrains['t']);
    const b = terrainCutSurfaces(structuredClone(m), structuredClone(m.terrains['t']));
    expect(b).toBe(a);
  });

  it('a trench across the whole site keeps both walls (they touch the boundary only at their ends)', () => {
    clearBooleanCache();
    for (const z of [() => 0, (x: number, y: number) => 0.05 * x + 0.03 * y]) {
      const m = emptyModel();
      m.terrains['t'] = squareTerrain('t', SIZE, z);
      // A 4 m trench running past both the west and east boundary, floor at z -2000.
      const box = addBlock(m, rect(SIZE + 10000, 4000, -5000, 8000), 5000, -2000);
      createSolidOp(m, 'subtract', 't', [box]);
      const cut = terrainCutSurfaces(m, m.terrains['t'])!.filter((sl) => sl.kind === 'cut');
      expect(cut).toHaveLength(1);
      // Floor (20 x 4 m) plus two 20 m walls of the ground's depth over the floor.
      const floor = SIZE * 4000;
      const wall = (y: number) => {
        // Mean ground height along the wall line y, minus the floor.
        const zMid = z(HALF, y);
        return SIZE * (zMid + 2000);
      };
      const expected = floor + wall(8000) + wall(12000);
      expect(area3d(cut[0]) / expected).toBeCloseTo(1, 3);
    }
  });

  it('an intersect that leaves nothing draws nothing (not the uncut terrain)', () => {
    clearBooleanCache();
    const m = site();
    const box = addBlock(m, rect(1000, 1000, 50000, 50000), 1000);
    createSolidOp(m, 'intersect', 't', [box]);
    expect(booleanStatus(m, 't')).toEqual({ state: 'ok' });
    expect(booleanMesh(m, 't')?.indices.length).toBe(0);
    expect(terrainCutSurfaces(m, m.terrains['t'])).toEqual([]);
  });
});
