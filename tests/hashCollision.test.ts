/**
 * Content-hash collisions (found 2026-12-03): word-level FNV (`imul(h ^ w, p)`)
 * never moves a changed high bit down, so two sign flips cancelled and a
 * terrain with two z values negated hashed like the original, and the TIN
 * cache handed back the wrong ground.
 */
import { describe, it, expect } from 'vitest';
import { clearTerrainTinCache, fnv1a, meshKey, terrainKey, terrainMesh, type Terrain } from '@core/index';

type V3 = [number, number, number];
const terrain = (boundary: V3[], extra: Partial<Terrain> = {}): Terrain => ({
  id: 't',
  name: 't',
  boundary,
  points: {},
  contours: {},
  regions: {},
  ...extra,
});

const A: V3[] = [[0, 0, 0], [10000, 0, 1000], [10000, 10000, 1000], [0, 10000, 0]];
const B: V3[] = [[0, 0, 0], [10000, 0, -1000], [10000, 10000, -1000], [0, 10000, 0]];

describe('terrainKey collisions', () => {
  it('two negated z values give a different key', () => {
    expect(terrainKey(terrain(B))).not.toBe(terrainKey(terrain(A)));
  });

  it('the TIN cache does not hand A’s mesh to B', () => {
    clearTerrainTinCache();
    const a = terrainMesh(terrain(A))!;
    const b = terrainMesh(terrain(B))!;
    const zs = (m: typeof a): number[] => Array.from(m.positions).filter((_, i) => i % 3 === 2);
    expect(Math.max(...zs(a))).toBeGreaterThan(0);
    // terrain meshes are Y-up or Z-up depending on the builder: check the value set
    const all = (m: typeof a): Set<number> => new Set(Array.from(m.positions).map((v) => Math.round(v)));
    expect(all(b).has(-1000)).toBe(true);
    expect(all(a).has(-1000)).toBe(false);
  });

  const pairs: [string, V3[], V3[]][] = [
    ['mirrored z', [[0, 0, 500], [10000, 0, -500], [10000, 10000, 500], [0, 10000, -500]], [[0, 0, -500], [10000, 0, 500], [10000, 10000, -500], [0, 10000, 500]]],
    ['swapped x/y', [[0, 0, 0], [20000, 0, 0], [20000, 10000, 0], [0, 10000, 0]], [[0, 0, 0], [0, 20000, 0], [10000, 20000, 0], [10000, 0, 0]]],
    ['negated x pair', [[1000, 0, 0], [10000, 0, 0], [10000, 10000, 0], [1000, 10000, 0]], [[-1000, 0, 0], [10000, 0, 0], [10000, 10000, 0], [-1000, 10000, 0]]],
    ['four sign flips', [[0, 0, 1], [10000, 0, 2], [10000, 10000, 3], [0, 10000, 4]], [[0, 0, -1], [10000, 0, -2], [10000, 10000, -3], [0, 10000, -4]]],
  ];
  for (const [name, p, q] of pairs) {
    it(`${name} gives a different key`, () => {
      expect(terrainKey(terrain(q))).not.toBe(terrainKey(terrain(p)));
    });
  }

  it('spot points with negated z pairs differ', () => {
    const pts = (z: number) => ({
      a: { id: 'a', position: [100, 100, z] as V3 },
      b: { id: 'b', position: [200, 200, z] as V3 },
    });
    expect(terrainKey(terrain(A, { points: pts(-50) }))).not.toBe(terrainKey(terrain(A, { points: pts(50) })));
  });

  it('equal content still gives an equal key', () => {
    expect(terrainKey(terrain(A.map((p) => [...p] as V3)))).toBe(terrainKey(terrain(A)));
  });
});

describe('fnv1a / meshKey high-bit differences', () => {
  it('two sign-flipped floats do not cancel', () => {
    const h = (xs: number[]): string => {
      const f = fnv1a();
      for (const x of xs) f.num(x);
      return f.digest();
    };
    expect(h([1, 2, 3, 4])).not.toBe(h([-1, 2, -3, 4]));
    expect(h([1000, 1000])).not.toBe(h([-1000, -1000]));
  });

  it('meshKey sees two negated coordinates', () => {
    const mesh = (z: number) => ({
      positions: new Float32Array([0, 0, z, 1, 0, z, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
    });
    expect(meshKey([mesh(-5) as never])).not.toBe(meshKey([mesh(5) as never]));
  });
});
