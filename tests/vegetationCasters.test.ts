import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { CasterPlan, KEEP_MESH, commonStep, grantMeshes, shadowBudget, shadowCellLimit, shadowWeight, type CasterAim, type ShadowBudget } from '../src/render/vegetation/engine/lod/casters';
import { PlantGrid, type PlanView } from '../src/render/vegetation/engine/lod/cells';
import { LevelMemory } from '../src/render/vegetation/engine/lod/levelMemory';
import { LEVEL_NONE, pixelFactor, type SpeciesLod } from '../src/render/vegetation/engine/lod/planLod';
import { INSTANCE_STRIDE, LEVEL_MESH1, QUALITY } from '../src/render/vegetation/engine/types';

const CELLS = Float64Array.from([128, 64, 32, 16, 8, 4, 2], (r) => 19_200 / r);
const POINTS = [25_000, 5_600, 1_250, 270, 55, 11, 3];
const tree = (triangles: number): SpeciesLod => ({ heightMm: 15_000, sizeMm: 15_000, radiusMm: 6_000, cellMm: CELLS, triangles: [triangles * 2, triangles], fine: false });
const herb: SpeciesLod = { heightMm: 800, sizeMm: 800, radiusMm: 400, cellMm: CELLS.map((c) => c * 0.05), triangles: [5_000, 2_500], fine: true };

interface Stand {
  x: number;
  y: number;
  species?: number;
  scale?: number;
}
const gridOf = (species: SpeciesLod[], list: Stand[]): PlantGrid => {
  const d = new Float32Array(list.length * INSTANCE_STRIDE);
  list.forEach((p, i) => d.set([p.x, p.y, 0, p.scale ?? 1, 0, 0, 0, p.species ?? 0, 1], i * INSTANCE_STRIDE));
  return new PlantGrid(species, d, list.length);
};
const planOf = (g: PlantGrid): CasterPlan =>
  new CasterPlan(
    g,
    g.species.map(() => POINTS),
  );

const eyeAt = (x: number, y: number, toX: number, toY: number): PlanView => {
  const c = new THREE.PerspectiveCamera(50, 1.5, 100, 1e6);
  c.up.set(0, 0, 1);
  c.position.set(x, y, 1_600);
  c.lookAt(toX, toY, 1_600);
  c.updateMatrixWorld();
  const f = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse));
  return { x, y, z: 1_600, factor: pixelFactor(c.projectionMatrix.elements[5], 1_000), planes: Float64Array.from(f.planes.flatMap((p) => [p.normal.x, p.normal.y, p.normal.z, p.constant])) };
};

/** A map under a sun straight above: a square of `half` about (x, y). */
const mapAt = (x: number, y: number, half: number, eye: PlanView | null): CasterAim => ({
  sides: Float64Array.from([1, 0, 0, half - x, -1, 0, 0, half + x, 0, 1, 0, half - y, 0, -1, 0, half + y]),
  texelMm: (2 * half) / 4096,
  toSun: { x: 0, y: 0, z: 1 },
  softness: 0.0094,
  eye,
});
const high: ShadowBudget = shadowBudget(QUALITY.high);

/** Level code of the plant that stands at (x, y). */
const at = (g: PlantGrid, c: CasterPlan, x: number, y: number): number => {
  for (let p = 0; p < g.count; p++) if (g.data[p * INSTANCE_STRIDE] === x && g.data[p * INSTANCE_STRIDE + 1] === y) return c.levelAt(p);
  throw new Error('no such plant');
};

/** A wood of one species that costs far more than the budget as a whole. */
const wood = (): Stand[] => Array.from({ length: 90 }, (_, i) => ({ x: ((i * 7_919) % 97) * 400 - 19_000, y: 9_000 + ((i * 104_729) % 89) * 250 }));

describe('who gets a leaf mesh in the near shadow map', () => {
  it('is the plant whose shadow lies before the eye, whatever its species costs as a whole and wherever it stands in the list', () => {
    const near = { x: 1_000, y: 5_000, species: 1 };
    const others = wood().map((p) => ({ ...p, species: 1 }));
    for (const first of [tree(50_000), tree(280_000)]) {
      const g = gridOf([first, tree(280_000)], [...others, ...wood().map((p) => ({ x: p.x + 100, y: p.y + 100 })), near]);
      const c = planOf(g);
      c.plan(mapAt(0, 10_000, 25_000, eyeAt(0, 0, 0, 10_000)), high);
      expect(at(g, c, 1_000, 5_000)).toBe(LEVEL_MESH1);
      expect(c.triangles).toBeLessThanOrEqual(high.triangles);
      expect(c.triangles).toBeGreaterThan(0.8 * high.triangles);
      expect(c.points).toBeLessThanOrEqual(high.points);
    }
  });

  it('casts the rest of the same species with voxels no larger than their shadows can show', () => {
    const g = gridOf([tree(280_000)], [{ x: 1_000, y: 5_000 }, ...wood()]);
    const c = planOf(g);
    const aim = mapAt(0, 10_000, 25_000, eyeAt(0, 0, 0, 10_000));
    c.plan(aim, high);
    let voxels = 0;
    for (let p = 0; p < g.count; p++) {
      const level = c.levelAt(p);
      if (level === LEVEL_MESH1 || level === LEVEL_NONE) continue;
      voxels++;
      const far = Math.hypot(g.data[p * INSTANCE_STRIDE], g.data[p * INSTANCE_STRIDE + 1]);
      // The finest there is, or three times (outside the picture) the size that shows at the far side of the crown.
      expect(level === 2 || CELLS[level - 2] <= 3 * Math.max(aim.softness * 8_250, (high.voxelPx * (far + 9_000)) / aim.eye!.factor)).toBe(true);
    }
    expect(voxels).toBeGreaterThan(60);
  });

  it('keeps to one budget per quality, the smaller one on a laptop', () => {
    const laptop = shadowBudget(QUALITY.laptop);
    expect(laptop.triangles).toBeLessThan(high.triangles);
    expect(laptop.points).toBeLessThan(high.points);
    const g = gridOf([tree(100_000), herb], [...wood(), ...Array.from({ length: 6_000 }, (_, i) => ({ x: ((i * 37) % 400) * 100 - 20_000, y: ((i * 53) % 331) * 120 - 10_000, species: 1 }))]);
    for (const budget of [high, laptop, { ...laptop, triangles: 0, points: 60_000 }]) {
      const c = planOf(g);
      c.plan(mapAt(0, 10_000, 25_000, eyeAt(0, 0, 0, 10_000)), budget);
      expect(c.triangles).toBeLessThanOrEqual(budget.triangles);
      expect(c.points).toBeLessThanOrEqual(budget.points);
    }
  });

  it('leaves out who cannot reach the map, and asks nobody who looks when one map covers everything', () => {
    const g = gridOf([tree(50_000)], [{ x: 0, y: 0 }, { x: 60_000, y: 0 }]);
    const c = planOf(g);
    c.plan(mapAt(0, 0, 20_000, null), high);
    expect([at(g, c, 0, 0), at(g, c, 60_000, 0)]).toEqual([LEVEL_MESH1, LEVEL_NONE]);
    c.plan({ ...mapAt(0, 0, 20_000, null), sides: null, texelMm: 0 }, high);
    expect([at(g, c, 0, 0), at(g, c, 60_000, 0)]).toEqual([4, 4]);
  });
});

describe('a map that covers the whole model', () => {
  const stands = [{ x: -8_000, y: 4_000 }, { x: 7_000, y: 9_000 }, { x: 0, y: -6_000 }, { x: 3_000, y: 12_000 }];
  const g = gridOf([tree(100_000)], stands);
  const aims = [eyeAt(0, -250_000, 0, 0), eyeAt(0, -27_000, 0, 0), eyeAt(-12_000, 4_000, -50_000, 4_000)].map((eye) => ({ ...mapAt(0, 0, 25_000, eye), whole: true }));
  const levels = (c: CasterPlan): number[] => stands.map((p) => at(g, c, p.x, p.y));

  it('gives everyone its mesh from wherever one looks, where the budget holds them all', () => {
    const c = planOf(g);
    for (const aim of aims) {
      c.plan(aim, high);
      expect(levels(c)).toEqual([LEVEL_MESH1, LEVEL_MESH1, LEVEL_MESH1, LEVEL_MESH1]);
      expect(c.eyeDistance).toBeNull();
    }
  });

  it('asks who looks where the budget does not hold them, and says how near the eye is', () => {
    const c = planOf(g);
    const tight = { ...high, triangles: 200_000 };
    c.plan(aims[0], tight);
    expect(c.eyeDistance).toBeGreaterThan(200_000);
    c.plan(aims[2], tight);
    expect(levels(c)[0]).toBe(LEVEL_MESH1);
    expect(c.triangles).toBeLessThanOrEqual(200_000);
    expect(c.eyeDistance).toBeLessThan(10_000);
  });
});

describe('a long shadow', () => {
  it('counts in full when it crosses the picture between its two ends', () => {
    const e = (10 * Math.PI) / 180;
    const toSun = { x: Math.cos(e), y: 0, z: Math.sin(e) };
    // The tree stands outside to the right, its shadow ends outside to the left.
    const aside = { x: 23_400, y: 12_000 };
    const g = gridOf([tree(280_000)], [aside, ...wood().map((p) => ({ x: p.x, y: p.y + 10_000 }))]);
    const c = planOf(g);
    c.plan({ ...mapAt(0, 14_000, 40_000, eyeAt(0, 0, 0, 10_000)), toSun }, high);
    expect(at(g, c, aside.x, aside.y)).toBe(LEVEL_MESH1);
  });
});

describe('inertia of the choice', () => {
  const stands = [{ x: -6_000, y: 12_000 }, { x: 6_000, y: 12_000 }];
  const one: ShadowBudget = { ...high, triangles: 300_000 };
  const g = gridOf([tree(280_000)], stands);
  const look = (c: CasterPlan, x: number): number[] => {
    c.plan(mapAt(0, 10_000, 25_000, eyeAt(x, 0, 0, 12_000)), one);
    return stands.map((p) => at(g, c, p.x, p.y));
  };

  it('keeps a mesh while the view wavers about the middle of two trees, and hands it over when the other is clearly nearer', () => {
    const c = planOf(g);
    const left = look(c, -600);
    expect(left[0]).toBe(LEVEL_MESH1);
    expect(left[1]).not.toBe(LEVEL_MESH1);
    for (const x of [300, -300, 500, 0]) expect(look(c, x)).toEqual(left);
    expect(look(c, 6_000)[1]).toBe(LEVEL_MESH1);
    expect(look(c, 500)[1]).toBe(LEVEL_MESH1);
  });

  it('comes to the same choice again for the same view', () => {
    const c = planOf(g);
    const first = look(c, -2_000);
    expect(look(c, -2_000)).toEqual(first);
  });

  it('outlives an edit: whoever still stands there keeps what it cast with', () => {
    const c = planOf(g);
    look(c, -600);
    const edited = gridOf([tree(280_000)], [{ x: 20_000, y: 30_000 }, ...stands]);
    const after = planOf(edited);
    const memory = new LevelMemory();
    c.tell(memory, [7]);
    after.adopt(c, memory, [7]);
    after.plan(mapAt(0, 10_000, 25_000, eyeAt(300, 0, 0, 12_000)), one);
    expect(stands.map((p) => at(edited, after, p.x, p.y) === LEVEL_MESH1)).toEqual([true, false]);
  });
});

describe('the parts of the choice', () => {
  it('weighs a shadow by its size before the eye, by its share in the map and by what its voxels would show', () => {
    const w = shadowWeight(1, 5_000, 10_000, 150, 50);
    expect(shadowWeight(1, 5_000, 20_000, 150, 50)).toBeCloseTo(w / 4);
    expect(shadowWeight(0.5, 5_000, 10_000, 150, 50)).toBeCloseTo(w / 2);
    expect(shadowWeight(1, 5_000, 10_000, 150, 100)).toBeLessThan(w);
    expect(shadowWeight(1, 5_000, 10_000, 150, 150)).toBe(0);
    expect(shadowCellLimit(10, 94, 20)).toBe(94);
    expect(shadowCellLimit(100, 94, 20)).toBe(150);
  });

  it('grants meshes by weight, passes over what does not fit and favours who has one', () => {
    const grant = (weight: number[], cost: number[], held: number[], budget: number): number[] => {
      const out = new Uint8Array(weight.length);
      const spent = grantMeshes(weight.length, weight, cost, held, budget, out);
      expect(spent).toBe(cost.reduce((s, c, i) => s + out[i] * c, 0));
      return [...out];
    };
    expect(grant([1, 3, 2], [100, 100, 100], [0, 0, 0], 200)).toEqual([0, 1, 1]);
    expect(grant([3, 2, 1], [100, 500, 100], [0, 0, 0], 250)).toEqual([1, 0, 1]);
    expect(grant([1, 0.95 * KEEP_MESH], [100, 100], [1, 0], 100)).toEqual([1, 0]);
    expect(grant([1, 1.1 * KEEP_MESH], [100, 100], [1, 0], 100)).toEqual([0, 1]);
    expect(grant([0, 0], [1, 1], [0, 0], 100)).toEqual([0, 0]);
  });

  it('coarsens all by as little as needed, and goes back only with room to spare', () => {
    const points = (step: number): number => 1_000 / 2 ** step;
    expect(commonStep(points, 2_000, 0)).toBe(0);
    expect(commonStep(points, 300, 0)).toBe(2);
    expect(commonStep(points, 510, 2)).toBe(2);
    expect(commonStep(points, 600, 2)).toBe(1);
  });
});
