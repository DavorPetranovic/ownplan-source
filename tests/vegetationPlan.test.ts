import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { CasterPlan, shadowBudget } from '../src/render/vegetation/engine/lod/casters';
import { PlantGrid, type PlanView } from '../src/render/vegetation/engine/lod/cells';
import { LevelMemory } from '../src/render/vegetation/engine/lod/levelMemory';
import {
  LEVEL_NONE,
  MAX_LEVELS,
  availableLevel,
  costFactor,
  meshCandidate,
  pixelFactor,
  projectedPx,
  rankDistance,
  shadowLevels,
  fullCandidate,
  spendTriangles,
  voxelLevel,
  type SpeciesLod,
} from '../src/render/vegetation/engine/lod/planLod';
import { PrefixSorter } from '../src/render/vegetation/engine/lod/prefixSorter';
import { INSTANCE_STRIDE, QUALITY, STILL_QUALITY, type Quality } from '../src/render/vegetation/engine/types';

const CELLS = Float64Array.from([128, 64, 32, 16, 8, 4, 2], (r) => 12_800 / r);
const tree: SpeciesLod = { heightMm: 10_000, sizeMm: 10_000, radiusMm: 4_000, cellMm: CELLS, triangles: [200_000, 50_000], fine: false };
const shrub: SpeciesLod = {
  heightMm: 1_500,
  sizeMm: 1_500,
  radiusMm: 800,
  cellMm: CELLS.map((c) => c * 0.15),
  triangles: [10_000, 5_000],
  fine: false,
};
const flax: SpeciesLod = { heightMm: 1_900, sizeMm: 1_900, radiusMm: 900, cellMm: CELLS.map((c) => c * 0.2), triangles: [24_000, 10_000], fine: true };
const VIEWPORT = 1080;

function look(eye: [number, number, number], target: [number, number, number], aspect = 16 / 9, fov = 45): PlanView {
  const c = new THREE.PerspectiveCamera(fov, aspect, 100, 1e7);
  c.up.set(0, 0, 1);
  c.position.set(...eye);
  c.lookAt(...target);
  c.updateMatrixWorld();
  const f = new THREE.Frustum().setFromProjectionMatrix(
    new THREE.Matrix4().multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse),
  );
  return {
    x: eye[0],
    y: eye[1],
    z: eye[2],
    factor: pixelFactor(c.projectionMatrix.elements[5], VIEWPORT),
    planes: Float64Array.from(f.planes.flatMap((p) => [p.normal.x, p.normal.y, p.normal.z, p.constant])),
  };
}

function instances(list: { x: number; y: number; scale?: number; species?: number }[]): Float32Array {
  const d = new Float32Array(list.length * INSTANCE_STRIDE);
  list.forEach((p, i) => d.set([p.x, p.y, 0, p.scale ?? 1, 0.3, i / list.length, 0, p.species ?? 0], i * INSTANCE_STRIDE));
  return d;
}

/** Even scatter that needs no random numbers. */
const scatter = (n: number, side: number, species = 1) =>
  instances(
    Array.from({ length: n }, (_, i) => ({
      x: (((i + 1) * 0.7548776662) % 1) * side - side / 2,
      y: (((i + 1) * 0.5698402909) % 1) * side - side / 2,
      scale: 0.7 + ((i * 0.37) % 0.6),
      species: i % species,
    })),
  );

const levelsOf = (g: PlantGrid) => Array.from({ length: g.count }, (_, i) => g.levelAt(i));

describe('a mirror', () => {
  it('shows the same plants at the same detail, without planning those outside its picture', () => {
    const list = scatter(3000, 400_000, 2);
    const v = look([0, -40_000, 1700], [0, 0, 1700]);
    const q: Quality = { ...QUALITY.high, triangleBudget: 1e12 };
    const drawn = (quality: Quality) => {
      const g = new PlantGrid([tree, shrub], list, 3000);
      g.plan(v, quality, null);
      return { counts: [...g.counts], visible: g.visible };
    };
    const all = drawn({ ...q, outOfView: 0.01 });
    expect(all.visible).toBeGreaterThan(100);
    expect(drawn({ ...q, outOfView: 0 })).toEqual(all);
  });
});

describe('voxel level', () => {
  it('is the coarsest whose cell fits the limit', () => {
    for (const pxPerMm of [0.0001, 0.001, 0.004, 0.02, 0.3]) {
      const i = voxelLevel(CELLS, pxPerMm, 1.5, -1);
      if (i > 0) expect(CELLS[i] * pxPerMm).toBeLessThanOrEqual(1.5);
      if (i < CELLS.length - 1) expect(CELLS[i + 1] * pxPerMm).toBeGreaterThan(1.5);
    }
  });

  it('waits 10% before going coarser and never exceeds the limit', () => {
    // Level 2 (400 mm) sits just under the limit.
    const at = (px: number) => px / CELLS[2];
    expect(voxelLevel(CELLS, at(1.45), 1.5, 1)).toBe(1);
    expect(voxelLevel(CELLS, at(1.3), 1.5, 1)).toBe(2);
    expect(voxelLevel(CELLS, at(1.45), 1.5, 2)).toBe(2);
    expect(voxelLevel(CELLS, at(1.51), 1.5, 2)).toBe(1);
  });
});

describe('mesh rules', () => {
  it('keeps a mesh 10% below the size that makes one', () => {
    expect(meshCandidate(159, 160, 2)).toBe(false);
    expect(meshCandidate(159, 160, LEVEL_NONE)).toBe(false);
    expect(meshCandidate(145, 160, 1)).toBe(true);
    expect(meshCandidate(143, 160, 1)).toBe(false);
  });

  it('judges a low wide bush by its spread, not its height', () => {
    const v = look([0, 0, 1_000], [0, 10_000, 1_000]);
    const at = (s: SpeciesLod): number => {
      const g = new PlantGrid([s], instances([{ x: 0, y: (1_200 * v.factor) / 150 }]), 1);
      g.plan(v, QUALITY.high, null);
      return g.levelAt(0);
    };
    const low: SpeciesLod = { ...shrub, heightMm: 430, cellMm: CELLS.map((c) => c * 0.12) };
    expect(at({ ...low, sizeMm: 1_200 })).toBeLessThan(2);
    expect(at({ ...low, sizeMm: 430 })).toBeGreaterThanOrEqual(2);
  });

  it('gives the full mesh only to plants 2.5 times the mesh size, and keeps it 10% longer', () => {
    expect(fullCandidate(399, 160, 1)).toBe(false);
    expect(fullCandidate(401, 160, 1)).toBe(true);
    expect(fullCandidate(361, 160, 0)).toBe(true);
    expect(fullCandidate(359, 160, 0)).toBe(false);
  });

  it('ranks plants that are already meshes a little nearer', () => {
    expect(rankDistance(1000, 5)).toBe(1000);
    expect(rankDistance(1000, 1)).toBe(900);
    expect(rankDistance(1000, 0)).toBeCloseTo(810);
  });

  const spend = (tri0: number[], tri1: number[], budget: number) => {
    const out = new Uint8Array(tri0.length);
    const spent = spendTriangles(tri0.length, tri0, tri1, budget, out);
    return { spent, out: Array.from(out) };
  };

  it('gives everyone the full mesh when the budget allows it', () => {
    expect(spend([100, 100, 100], [30, 30, 30], 300)).toEqual({ spent: 300, out: [0, 0, 0] });
  });

  it('spends on the nearest first and never over the budget', () => {
    const n = 40;
    const r = spend(Array(n).fill(100), Array(n).fill(30), 1000);
    expect(r.spent).toBeLessThanOrEqual(1000);
    expect(r.spent).toBeGreaterThan(900);
    const order = r.out.map((l) => (l === LEVEL_NONE ? 9 : l));
    expect(order).toEqual(order.slice().sort((a, b) => a - b));
    expect(order[0]).toBe(0);
    expect(order).toContain(1);
    expect(order).toContain(9);
  });

  it('works with one mesh only', () => {
    expect(spend([100, 100], [0, 0], 150).out).toEqual([0, LEVEL_NONE]);
    expect(spend([0, 0], [40, 40], 80).out).toEqual([1, 1]);
    expect(spend([500], [400], 100)).toEqual({ spent: 0, out: [LEVEL_NONE] });
  });

  it('falls back to a level the pack has', () => {
    expect(availableLevel(tree, 1)).toBe(1);
    expect(availableLevel({ ...tree, triangles: [10, 0] }, 1)).toBe(0);
    expect(availableLevel({ ...tree, triangles: [0, 0] }, 0)).toBe(2);
    expect(availableLevel(tree, 20)).toBe(8);
  });
});

describe('cost of a mesh', () => {
  it('lets a bush go before a tree twice as near, within limits', () => {
    expect(costFactor(20_000)).toBe(1);
    expect(costFactor(2_000) * 2).toBeLessThanOrEqual(costFactor(40_000));
    expect(costFactor(1)).toBe(0.6);
    expect(costFactor(10_000_000)).toBe(1.5);
  });

  it('gives more plants the light mesh when it has the larger share', () => {
    const full = new Array<number>(10).fill(100);
    const light = new Array<number>(10).fill(50);
    const meshes = (share: number): number => {
      const out = new Uint8Array(10);
      expect(spendTriangles(10, full, light, 400, out, share)).toBeLessThanOrEqual(400);
      return out.filter((l) => l !== LEVEL_NONE).length;
    };
    expect(meshes(0.9)).toBeGreaterThan(meshes(0.5));
  });
});

describe('plant grid', () => {
  const q = QUALITY.high;

  it('gives the plants in a picture from kilometres off their meshes before all others', () => {
    // 3000 trees, a few of them in a frame 20 m high seen through a very long lens.
    const g = new PlantGrid([tree], scatter(3000, 400_000), 3000);
    const v = look([0, -2_865_000, 1_000_000], [0, 0, 0], 1.5, 0.4);
    const inPicture = (view: PlanView) => {
      g.plan(view, q, null);
      let lent = 0;
      for (let i = 0; i < g.count; i++) if (g.lentAt(i)) lent++;
      return { meshes: g.perLevel[0] + g.perLevel[1] - lent, all: g.visible };
    };
    const before = inPicture(v);
    expect(before.all).toBeGreaterThan(3);
    expect(before.meshes).toBeLessThan(before.all);
    expect(inPicture({ ...v, farLens: true }).meshes).toBe(before.all);
  });

  it('draws a near plant with the light mesh while the full one is still on its way', () => {
    const early: SpeciesLod = { ...tree, triangles: [0, tree.triangles[1]] };
    const g = new PlantGrid([early], instances([{ x: 0, y: 0 }]), 1);
    g.plan(look([0, -9_000, 1700], [0, 0, 5000]), QUALITY.high, null);
    expect(levelsOf(g)).toEqual([1]);
  });

  it('does not change a level when the camera turns in place, but for a mesh that is lent to who is in the picture', () => {
    const g = new PlantGrid([tree, shrub], scatter(3000, 400_000, 2), 3000);
    const lentOf = (): boolean[] => Array.from({ length: g.count }, (_, i) => g.lentAt(i));
    const eye: [number, number, number] = [0, 0, 1700];
    g.plan(look(eye, [0, 1e5, 1700]), q, null);
    g.plan(look(eye, [0, 1e5, 1700]), q, null);
    const before = levelsOf(g);
    const lent = lentOf();
    const perLevel = Array.from(g.perLevel);
    // Compared while the camera is turned, for every plant near enough to have its own level.
    for (const target of [[1e5, -2e4, 1700], [0, -1e5, 1700], [-1e5, 0, 4000]] as [number, number, number][]) {
      g.plan(look(eye, target), q, null);
      expect(Array.from(g.perLevel)).not.toEqual(perLevel);
      let compared = 0;
      let meshes = 0;
      for (let i = 0; i < g.count; i++) {
        if (Math.hypot(g.data[i * INSTANCE_STRIDE], g.data[i * INSTANCE_STRIDE + 1]) > 200_000) continue;
        if (lent[i] || g.lentAt(i)) {
          expect([before[i], g.levelAt(i)].sort()).toEqual([1, lent[i] && g.lentAt(i) ? 1 : 2]);
          continue;
        }
        compared++;
        if (before[i] <= 1) meshes++;
        if (g.levelAt(i) !== before[i]) expect.fail(`plant ${i} went from level ${before[i]} to ${g.levelAt(i)}`);
      }
      expect(compared).toBeGreaterThan(1000);
      expect(meshes).toBeGreaterThan(20);
    }
    g.plan(look(eye, [0, 1e5, 1700]), q, null);
    expect(levelsOf(g)).toEqual(before);
    expect(lentOf()).toEqual(lent);
    expect(Array.from(g.perLevel)).toEqual(perLevel);
  });

  it('starts from the levels plants had when the grid is built anew, also for plants that were gone', () => {
    const data = scatter(3000, 400_000, 2);
    const first = new PlantGrid([tree, shrub], data, 3000);
    const eye: [number, number, number] = [0, 0, 1700];
    const here = look(eye, [0, 1e5, 1700]);
    // Walked here from afar, so many stand just past a limit that they have not left yet.
    for (let d = 30_000; d >= 0; d -= 3_000) first.plan(look([0, -d, 1700], [0, 1e5, 1700]), q, null);
    const held = levelsOf(first);
    const seen = (g: PlantGrid): Map<string, number> => new Map(levelsOf(g).map((l, i) => [`${g.data[i * INSTANCE_STRIDE]},${g.data[i * INSTANCE_STRIDE + 1]}`, l]));
    const memory = new LevelMemory();
    first.tell(memory, [4, 9]);
    // A layer goes: every other plant. Then it is back, its pictures in another order.
    const half = new Float32Array(1500 * INSTANCE_STRIDE);
    for (let i = 0; i < 1500; i++) half.set(data.subarray(2 * i * INSTANCE_STRIDE, (2 * i + 1) * INSTANCE_STRIDE), i * INSTANCE_STRIDE);
    const fewer = new PlantGrid([tree, shrub], half, 1500);
    fewer.recall(memory, [4, 9]);
    fewer.tell(memory, [4, 9]);
    const turned = data.slice();
    for (let i = 0; i < 3000; i++) turned[i * INSTANCE_STRIDE + 7] = 1 - turned[i * INSTANCE_STRIDE + 7];
    const again = new PlantGrid([shrub, tree], turned, 3000);
    again.recall(memory, [9, 4]);
    again.plan(here, q, null);
    expect(seen(again)).toEqual(seen(first));
    const fresh = new PlantGrid([tree, shrub], data, 3000);
    fresh.plan(here, q, null);
    expect(levelsOf(fresh)).not.toEqual(held);
  });

  it('keeps strap-leaf plants as meshes down to about 40 pixels, where a shrub of that size is voxels', () => {
    const at = (s: SpeciesLod, px: number) => {
      const v = look([0, 0, 1700], [0, 1e5, 1700]);
      const g = new PlantGrid([s], instances([{ x: 0, y: (s.heightMm * v.factor) / px }]), 1);
      g.plan(v, q, null);
      return g.levelAt(0);
    };
    expect(at(flax, 60)).toBe(1);
    expect(at(flax, 30)).toBeGreaterThanOrEqual(2);
    expect(at({ ...flax, fine: false }, 60)).toBeGreaterThanOrEqual(2);
    expect(at(flax, 130)).toBe(0);
  });

  it('gives a strap-leaf plant its mesh when heavy trees as near take the laptop budget', () => {
    const heavy: SpeciesLod = { ...tree, triangles: [420_000, 130_000] };
    const around = Array.from({ length: 12 }, (_, i) => ({ x: (i - 6) * 1_500, y: 9_000 }));
    const g = new PlantGrid([heavy, flax], instances([...around, { x: 0, y: 10_000, species: 1 }]), 13);
    g.plan(look([0, 0, 1700], [0, 1e5, 1700]), QUALITY.laptop, null);
    let spent = 0;
    for (let i = 0; i < 13; i++) {
      const s = g.data[i * INSTANCE_STRIDE + 7] ? flax : heavy;
      if (s === flax) expect(g.levelAt(i)).toBeLessThanOrEqual(1);
      if (g.levelAt(i) <= 1) spent += s.triangles[g.levelAt(i)];
    }
    expect(spent).toBeLessThanOrEqual(QUALITY.laptop.triangleBudget);
  });

  it('keeps the budget when thousands of strap-leaf plants ask for meshes', () => {
    const g = new PlantGrid([tree, flax], scatter(20_000, 200_000, 2), 20_000);
    g.plan(look([0, 0, 1700], [0, 1e5, 1700]), q, null);
    let spent = 0;
    let trees = 0;
    for (let i = 0; i < g.count; i++) {
      const l = g.levelAt(i);
      if (l > 1 || g.lentAt(i)) continue;
      spent += (g.data[i * INSTANCE_STRIDE + 7] ? flax : tree).triangles[l];
      if (!g.data[i * INSTANCE_STRIDE + 7]) trees++;
    }
    expect(spent).toBeLessThanOrEqual(q.triangleBudget);
    expect(trees).toBeGreaterThan(10);
    const drawn = [tree, flax].reduce((n, s, k) => n + g.counts[k * 16] * s.triangles[0] + g.counts[k * 16 + 1] * s.triangles[1], 0);
    expect(drawn).toBeLessThanOrEqual(q.triangleBudget);
  });

  it('leaves no tree in voxels in a picture for a sheet where a view runs out of budget', () => {
    const heavy: SpeciesLod = { ...tree, triangles: [420_000, 130_000] };
    const trees = Array.from({ length: 80 }, (_, i) => ({ x: ((i % 10) - 5) * 4_000, y: 15_000 + i * 400 }));
    // The same frame on paper has over twice the pixels of the view.
    const v = look([0, 0, 1700], [0, 1e5, 1700]);
    const voxels = (quality: Quality, factor: number): number => {
      const g = new PlantGrid([heavy], instances(trees), trees.length);
      g.plan({ ...v, factor }, quality, null);
      return g.visible - g.perLevel[0] - g.perLevel[1];
    };
    expect(voxels(q, v.factor * 2.2)).toBeGreaterThan(0);
    expect(voxels(STILL_QUALITY, v.factor * 2.2)).toBe(0);
  });

  it('keeps plants behind the camera as meshes and in the budget', () => {
    const g = new PlantGrid([tree], instances([{ x: 0, y: -20_000 }, { x: 0, y: 30_000 }]), 2);
    const tight: Quality = { ...q, triangleBudget: 90_000 };
    const at = (view: PlanView, quality = tight): Record<number, [number, boolean]> => {
      g.plan(view, quality, null);
      return Object.fromEntries([0, 1].map((i) => [g.data[i * INSTANCE_STRIDE + 1], [g.levelAt(i), g.lentAt(i)]]));
    };
    const ahead = look([0, 0, 1700], [0, 1e5, 1700]);
    const seen = at(ahead);
    expect(g.visible).toBe(1);
    // The one behind is nearer and holds the light mesh; the one in the picture would show as squares and has one lent.
    expect(seen).toEqual({ [-20_000]: [1, false], 30_000: [1, true] });
    expect(at(look([0, 0, 1700], [0, -1e5, 1700]))).toEqual({ [-20_000]: [1, false], 30_000: [2, false] });
    // Voxels too small to show need none, and what is drawn stays in the budget.
    expect(at(ahead, { ...tight, voxelPx: 40 })[30_000][0]).toBeGreaterThanOrEqual(2);
    expect(at(ahead, { ...tight, triangleBudget: tree.triangles[1] - 1 })[30_000]).toEqual([2, false]);
  });

  it('stays inside the triangle budget, with mesh plants nearer than voxel plants of the same size', () => {
    const list = Array.from({ length: 300 }, (_, i) => ({ x: ((i * 7919) % 100) * 100, y: 8_000 + i * 300 }));
    const g = new PlantGrid([tree], instances(list), list.length);
    g.plan(look([0, 0, 1700], [0, 1e5, 1700]), q, null);
    let spent = 0;
    let farthestMesh = 0;
    let nearestVoxel = Infinity;
    for (let i = 0; i < g.count; i++) {
      const l = g.levelAt(i);
      const d = Math.hypot(g.data[i * INSTANCE_STRIDE], g.data[i * INSTANCE_STRIDE + 1]);
      if (l < 2) {
        spent += tree.triangles[l];
        farthestMesh = Math.max(farthestMesh, d);
      } else nearestVoxel = Math.min(nearestVoxel, d);
    }
    expect(spent).toBeGreaterThan(q.triangleBudget * 0.9);
    expect(spent).toBeLessThanOrEqual(q.triangleBudget);
    expect(farthestMesh).toBeLessThan(nearestVoxel + 100);
  });

  it('holds its levels while the camera trembles at a limit', () => {
    const g = new PlantGrid([tree], scatter(2000, 600_000), 2000);
    const at = (y: number) => g.plan(look([0, y, 1700], [0, 1e6, 1700]), q, null);
    at(0);
    at(400);
    at(0);
    const a = levelsOf(g);
    at(400);
    const b = levelsOf(g);
    at(0);
    expect(levelsOf(g)).toEqual(a);
    expect(b).toEqual(a);
  });

  it('draws far plants with voxels within the limit', () => {
    const g = new PlantGrid([tree], scatter(5000, 2_000_000), 5000);
    const v = look([0, -1.2e6, 400_000], [0, 0, 0]);
    g.plan(v, q, null);
    expect(g.perLevel[0] + g.perLevel[1]).toBe(0);
    const seen: Float32Array[] = [];
    g.fill((_s, level, count) => (seen[level] = new Float32Array(count * INSTANCE_STRIDE)));
    let total = 0;
    seen.forEach((d, level) => {
      for (let o = 0; o < d.length; o += INSTANCE_STRIDE) {
        total++;
        expect(d[o + 7]).toBe(level);
        const dist = Math.hypot(d[o] - v.x, d[o + 1] - v.y, 5000 - v.z);
        // Far cells share one level, so a near edge may be a few percent over.
        expect(projectedPx(CELLS[level - 2] * d[o + 3], dist, v.factor)).toBeLessThan(q.voxelPx * 1.05);
      }
    });
    expect(total).toBe(g.visible);
  });

  it('shows every plant whose crown can reach the picture', () => {
    const data = scatter(2000, 300_000, 2);
    const g = new PlantGrid([tree, shrub], data, 2000);
    const v = look([0, 0, 1700], [1e5, 2e4, 3000]);
    g.plan(v, q, null);
    const drawn = new Set<string>();
    const arrays: Float32Array[] = [];
    g.fill((_s, _l, count) => {
      const a = new Float32Array(count * INSTANCE_STRIDE);
      arrays.push(a);
      return a;
    });
    for (const a of arrays) for (let o = 0; o < a.length; o += INSTANCE_STRIDE) drawn.add(`${a[o]},${a[o + 1]}`);
    for (let i = 0; i < 2000; i++) {
      const p = [data[i * INSTANCE_STRIDE], data[i * INSTANCE_STRIDE + 1], 1000];
      let inside = true;
      for (let k = 0; k < 24; k += 4) {
        if (v.planes[k] * p[0] + v.planes[k + 1] * p[1] + v.planes[k + 2] * p[2] + v.planes[k + 3] < 0) inside = false;
      }
      if (inside) expect(drawn.has(`${p[0]},${p[1]}`)).toBe(true);
    }
    expect(drawn.size).toBe(g.visible);
    expect(drawn.size).toBeLessThan(1200);
  });

  it('forces a level on near and far plants alike', () => {
    const g = new PlantGrid([tree], scatter(1000, 1_500_000), 1000);
    const v = look([0, 0, 900_000], [1, 0, 0]);
    g.plan(v, q, 4);
    expect(g.visible).toBeGreaterThan(0);
    expect(g.perLevel[4]).toBe(g.visible);
    g.plan(v, q, 0);
    expect(g.perLevel[0]).toBe(g.visible);
  });

  it('leaves out instances of unknown species and copes with none at all', () => {
    const g = new PlantGrid([tree], instances([{ x: 0, y: 0, species: 3 }, { x: 0, y: 5000 }]), 2);
    expect(g.count).toBe(1);
    const none = new PlantGrid([tree], new Float32Array(0), 0);
    none.plan(look([0, 0, 0], [0, 1, 0]), q, null);
    expect(none.visible).toBe(0);
    expect(none.min).toEqual([0, 0, 0]);
  });

  it('casts from plants outside the picture, and only from those that can reach the light frustum', () => {
    const g = new PlantGrid([tree], scatter(4000, 1_000_000), 4000);
    const out = [new Float32Array(4000 * INSTANCE_STRIDE)];
    const casting = new CasterPlan(g, [[14_000, 3_200, 750, 165, 34, 8, 2]]);
    const cast = (sides: Float64Array | null): number => {
      casting.plan({ sides, texelMm: 100, toSun: { x: 0, y: 0, z: 1 }, softness: 0, eye: null }, shadowBudget(QUALITY.high));
      casting.fill((s) => out[s]);
      return casting.startOf(0, MAX_LEVELS);
    };
    expect(cast(null)).toBe(4000);
    // One side: x >= 0. The other three let everything in.
    const n = cast(Float64Array.from([1, 0, 0, 0, 1, 0, 0, 1e9, 1, 0, 0, 1e9, 1, 0, 0, 1e9]));
    expect(n).toBeGreaterThan(1900);
    expect(n).toBeLessThan(2400);
    const xs = new Set<number>();
    for (let i = 0; i < n; i++) xs.add(out[0][i * INSTANCE_STRIDE]);
    for (let i = 0; i < g.count; i++) if (g.data[i * INSTANCE_STRIDE] > 0) expect(xs.has(g.data[i * INSTANCE_STRIDE])).toBe(true);
  });

  it('plans 80,000 plants quickly', () => {
    const g = new PlantGrid([tree, shrub], scatter(80_000, 2_000_000, 2), 80_000);
    const sink = new Map<number, Float32Array>();
    const times: number[] = [];
    for (let i = 0; i < 40; i++) {
      const v = look([i * 1500, -1.4e6, 600_000], [0, 0, 0]);
      const t = performance.now();
      g.plan(v, q, null);
      g.fill((s, l) => {
        const k = s * 16 + l;
        if (!sink.has(k)) sink.set(k, new Float32Array(80_000 * INSTANCE_STRIDE));
        return sink.get(k)!;
      });
      times.push(performance.now() - t);
    }
    times.sort((a, b) => a - b);
    console.log(`80,000 plants, ${g.visible} visible: median ${times[20].toFixed(2)} ms`);
    // Far above the measured 1 to 2 ms, so a busy machine does not fail the run.
    expect(times[20]).toBeLessThan(20);
  });
});

describe('prefix sorter', () => {
  it('sorts the first n keys, reuses its views and leaves the order of any n right', () => {
    const s = new PrefixSorter(1000);
    const views = s.keys.buffer;
    for (const n of [0, 1, 2, 3, 64, 65, 700, 1000]) {
      const want = Array.from({ length: n }, (_, i) => (i * 7919) % 1009);
      want.forEach((k, i) => (s.keys[i] = k));
      s.sort(n);
      expect(Array.from(s.keys.subarray(0, n))).toEqual(want.sort((a, b) => a - b));
    }
    expect(s.keys.buffer).toBe(views);
  });
});

describe('shadow levels', () => {
  const counts = [14_000, 3_200, 750, 165, 34, 8, 2];
  const of = (plants: number) => [{ cellMm: CELLS, counts, meanScale: 1, plants }];

  it('follows the shadow texel', () => {
    expect(shadowLevels(of(40), 20, 4e6)).toEqual([0]);
    expect(shadowLevels(of(40), 300, 4e6)).toEqual([2]);
    expect(shadowLevels(of(40), 5000, 4e6)).toEqual([6]);
  });

  it('is a fixed medium level when the texel is unknown', () => {
    expect(shadowLevels(of(1000), 0, 4e6)).toEqual([2]);
  });

  it('coarsens until the points fit', () => {
    const [l] = shadowLevels(of(80_000), 50, 4e6);
    expect(counts[l] * 80_000).toBeLessThanOrEqual(4e6);
    expect(counts[l - 1] * 80_000).toBeGreaterThan(4e6);
  });
});
