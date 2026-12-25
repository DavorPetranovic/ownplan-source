/**
 * Content-keyed caches for terrain solid ops (2026-11-11): the per-target
 * boolean result cache, the shared TIN cache, and the time budget of a large
 * terrain cut.
 */
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import Module from 'manifold-3d';
import {
  emptyModel,
  createWall,
  createSolidOp,
  setBooleanEngine,
  booleanMeshes,
  booleanCombineCount,
  clearBooleanCache,
  clearTerrainTinCache,
  terrainMesh,
  terrainSurfaces,
  terrainTinCdt,
  type SceneModel,
  type Terrain,
} from '@core/index';
import { cdt2dAdapter } from '../src/core/blocks/terrain-tin-cdt/cdt2d';
import { squareTerrain, addBlock, rect, signedVolume } from './terrainSolid.helpers';

beforeAll(async () => {
  const wasm = await Module();
  wasm.setup();
  setBooleanEngine(wasm);
});

afterEach(() => terrainTinCdt.install(cdt2dAdapter));

/** A terrain with one spot point, cut by a box, plus an unrelated wall. */
const scene = (): { m: SceneModel; wall: string } => {
  const m = emptyModel();
  m.terrains['t'] = squareTerrain('t', 20000, () => 0, { points: { p: { id: 'p', position: [15000, 15000, 300] } } });
  const box = addBlock(m, rect(4000, 4000, 4000, 4000), 3000, -2000);
  createSolidOp(m, 'subtract', 't', [box]);
  const wall = createWall(m, [[0, 25000], [5000, 25000]], 'Unrelated');
  return { m, wall };
};

describe('boolean result cache', () => {
  it('two passes differing only in an unrelated wall name make one combine call', () => {
    clearBooleanCache();
    const { m, wall } = scene();
    const before = booleanCombineCount();
    const first = booleanMeshes(m)['t'];
    const next = structuredClone(m); // commit clones the model
    next.walls[wall].name = 'Renamed';
    const second = booleanMeshes(next)['t'];
    expect(booleanCombineCount() - before).toBe(1);
    expect(second).toBe(first);
  });

  it('moving a terrain point misses', () => {
    clearBooleanCache();
    const { m } = scene();
    const before = booleanCombineCount();
    const first = booleanMeshes(m)['t'];
    const next = structuredClone(m);
    next.terrains['t'].points['p'].position = [15000, 15000, 900];
    const second = booleanMeshes(next)['t'];
    expect(booleanCombineCount() - before).toBe(2);
    expect(signedVolume(second)).toBeGreaterThan(signedVolume(first));
  });

  it('cdt2d runs once for terrainMesh + terrainSurfaces + the CSG of one terrain', () => {
    let calls = 0;
    terrainTinCdt.install({
      ...cdt2dAdapter,
      triangulate: (input) => {
        calls++;
        return cdt2dAdapter.triangulate(input);
      },
    });
    clearTerrainTinCache();
    clearBooleanCache();
    const { m } = scene();
    terrainMesh(m.terrains['t']);
    terrainSurfaces(m.terrains['t']);
    expect(booleanMeshes(m)['t']).toBeTruthy();
    expect(calls).toBe(1);
  });
});

/** A ~20k-triangle synthetic TIN: a 100 x 100 grid of spot heights inside a 101 m square. */
const bigTerrain = (): Terrain => {
  const step = 1000;
  const z = (x: number, y: number) => 500 * Math.sin(x / 7000) + 300 * Math.cos(y / 5000);
  const t = squareTerrain('big', 101 * step, z);
  for (let i = 1; i <= 100; i++) {
    for (let j = 1; j <= 100; j++) {
      const id = `s${i}_${j}`;
      const x = i * step + ((i * 7 + j * 13) % 10) * 10; // small deterministic jitter
      const y = j * step + ((i * 11 + j * 3) % 10) * 10;
      t.points[id] = { id, position: [x, y, z(x, y)] };
    }
  }
  return t;
};

describe('budget: a 20k-triangle terrain minus one box', () => {
  // Measured 2026-11-11 on the dev machine (Windows, Node 20k triangles): first
  // pass about 670 ms (cdt2d + closure + CSG), unchanged repeat about 1 ms.
  // The cache hit is asserted structurally (no combine, same mesh object); the
  // timing bounds are generous so a contended 2-vCPU CI runner does not flake.
  const FIRST_PASS_MS = 8000;
  const REPEAT_MS = 50;

  it('cuts within budget, and an unchanged repeat is a cache hit', () => {
    clearTerrainTinCache();
    clearBooleanCache();
    const m = emptyModel();
    m.terrains['big'] = bigTerrain();
    const box = addBlock(m, rect(8000, 8000, 40000, 40000), 6000, -4000);
    createSolidOp(m, 'subtract', 'big', [box]);

    const tris = (terrainMesh(m.terrains['big'])?.indices.length ?? 0) / 3;
    expect(tris).toBeGreaterThan(19000);
    clearTerrainTinCache();

    const t0 = performance.now();
    const cut = booleanMeshes(m)['big'];
    const first = performance.now() - t0;
    expect(cut).toBeTruthy();

    const combines = booleanCombineCount();
    let repeat = Infinity;
    for (let k = 0; k < 5; k++) {
      const copy = structuredClone(m); // a commit's clone: identity caches would miss
      const t1 = performance.now();
      const again = booleanMeshes(copy)['big'];
      repeat = Math.min(repeat, performance.now() - t1);
      expect(again).toBe(cut);
    }
    expect(booleanCombineCount()).toBe(combines);
    // eslint-disable-next-line no-console
    console.log(`terrain budget: ${tris} triangles, first pass ${first.toFixed(0)} ms, repeat ${repeat.toFixed(2)} ms`);
    expect(first).toBeLessThan(FIRST_PASS_MS);
    expect(repeat).toBeLessThan(REPEAT_MS);
  });
});
