/**
 * Subtraction with upward / downward extrusion (v75, Dev Note 2026-11-10):
 * the operator is swept vertically before it cuts. Pinned by enclosed volume
 * through the real manifold-3d engine, like booleanGeometry.test.ts.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import Module from 'manifold-3d';
import {
  emptyModel,
  createPolygonProfile,
  createSolidOp,
  setBooleanEngine,
  booleanMeshes,
  createWall,
  solidOperandMesh,
  type SceneModel,
  type MeshData,
  type Id,
} from '@core/index';
import { sweptCutters, zRange } from '../src/core/boolean/sweep';
import { meshBoolean3D } from '../src/core/blocks/mesh-boolean-3d';
import { squareTerrain } from './terrainSolid.helpers';

type Pt = [number, number];
type V3 = [number, number, number];

let idn = 0;
const addBlock = (m: SceneModel, footprint: Pt[], height: number, base = 0): Id => {
  const pid = createPolygonProfile(m, footprint, `p${idn}`);
  const id = `ex_${idn++}`;
  m.extrusions[id] = { id, name: id, type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height, ...(base ? { baseOffset: base } : {}) };
  return id;
};
const rect = (w: number, d: number, x = 0, y = 0): Pt[] => [[x, y], [x + w, y], [x + w, y + d], [x, y + d]];

const meshVolume = (md: MeshData): number => {
  const p = md.positions;
  const idx = md.indices;
  let v = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    v +=
      p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) -
      p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
      p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return v / 6; // signed: positive for an outward-oriented closed mesh
};

/** A hexahedron from 8 corners c[x][y][z] (each 0/1), outward CCW faces. */
const hexa = (c: (i: number, j: number, k: number) => V3): V3[][] => {
  const q = (a: V3, b: V3, cc: V3, d: V3): V3[][] => [[a, b, cc], [a, cc, d]];
  const p = c;
  return [
    ...q(p(0, 0, 0), p(0, 1, 0), p(1, 1, 0), p(1, 0, 0)), // bottom
    ...q(p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1)), // top
    ...q(p(0, 0, 0), p(0, 0, 1), p(0, 1, 1), p(0, 1, 0)), // x = 0
    ...q(p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), p(1, 0, 1)), // x = 1
    ...q(p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1)), // y = 0
    ...q(p(0, 1, 0), p(0, 1, 1), p(1, 1, 1), p(1, 1, 0)), // y = 1
  ];
};
const toMesh = (tris: V3[][]): MeshData => {
  const positions = new Float32Array(tris.length * 9);
  const indices = new Uint32Array(tris.length * 3);
  tris.forEach((t, i) => t.forEach((v, k) => { positions.set(v, (i * 3 + k) * 3); indices[i * 3 + k] = i * 3 + k; }));
  return { positions, indices };
};

describe('subtract with upward / downward extrusion (v75)', () => {
  beforeAll(async () => {
    const wasm = await Module();
    wasm.setup();
    setBooleanEngine(wasm);
  });

  const W = 4000, D = 2000, H = 3000;

  it('a slab across the whole block, swept up, keeps only what lies below it', () => {
    const m = emptyModel();
    const target = addBlock(m, rect(W, D), H);
    const slab = addBlock(m, rect(W + 400, D + 400, -200, -200), 200, 1000); // z 1000..1200
    createSolidOp(m, 'subtract', target, [slab], { extrude: 'up' });
    expect(meshVolume(booleanMeshes(m)[target])).toBeCloseTo(W * D * 1000, -7);
  });

  it('swept down, it keeps only what lies above it', () => {
    const m = emptyModel();
    const target = addBlock(m, rect(W, D), H);
    const slab = addBlock(m, rect(W + 400, D + 400, -200, -200), 200, 1000);
    createSolidOp(m, 'subtract', target, [slab], { extrude: 'down' });
    expect(meshVolume(booleanMeshes(m)[target])).toBeCloseTo(W * D * (H - 1200), -7);
  });

  it('a partial cutter removes only the column over its own footprint', () => {
    const m = emptyModel();
    const target = addBlock(m, rect(W, D), H);
    const cutter = addBlock(m, rect(1000, 1000, 1000, 500), 200, 1000); // z 1000..1200
    createSolidOp(m, 'subtract', target, [cutter], { extrude: 'up' });
    expect(meshVolume(booleanMeshes(m)[target])).toBeCloseTo(W * D * H - 1000 * 1000 * (H - 1000), -7);
  });

  it('plain subtract is unchanged', () => {
    const m = emptyModel();
    const target = addBlock(m, rect(W, D), H);
    const cutter = addBlock(m, rect(1000, 1000, 1000, 500), 200, 1000);
    createSolidOp(m, 'subtract', target, [cutter]);
    expect(meshVolume(booleanMeshes(m)[target])).toBeCloseTo(W * D * H - 1000 * 1000 * 200, -7);
  });

  it('a sloped cutter trims to its lower surface, not to its lowest point (the roof case)', () => {
    // A 1000 x 1000 roof slab whose underside rises from z = 1000 at x = 0 to z = 1500 at x = 1000.
    const roof = toMesh(hexa((i, j, k) => [i * 1000, j * 1000, 1000 + i * 500 + k * 200]));
    const [cutter, ...rest] = sweptCutters(roof, 'up', 4000);
    expect(rest).toHaveLength(0); // one closed solid (a height field)
    // Swept volume: under the cap at 4000, above the sloped underside.
    expect(meshVolume(cutter)).toBeCloseTo(1000 * 1000 * (4000 - 1250), -6);
    // And through the engine: a 1000 x 1000 x 3000 column trimmed by it.
    const csg = meshBoolean3D.current()!;
    const column = toMesh(hexa((i, j, k) => [i * 1000, j * 1000, k * 3000]));
    const r = csg.combine({ target: column, ops: [{ op: 'subtract', mesh: cutter }] });
    expect(r.ok).toBe(true);
    if (r.ok) expect(meshVolume(r.value.mesh)).toBeCloseTo(1000 * 1000 * 1250, -6);
  });

  it('an overhang (trailing faces overlapping in plan) sweeps one layer per level', () => {
    // Two boxes stacked with a gap, in one mesh: both bottoms face down over the same plan.
    const lower = hexa((i, j, k) => [i * 1000, j * 1000, 500 + k * 100]);
    const upper = hexa((i, j, k) => [i * 1000, j * 1000, 1500 + k * 100]);
    const cutters = sweptCutters(toMesh([...lower, ...upper]), 'up', 4000);
    expect(cutters.length).toBe(2); // one layer per bottom
    const csg = meshBoolean3D.current()!;
    const column = toMesh(hexa((i, j, k) => [i * 1000, j * 1000, k * 3000]));
    const r = csg.combine({ target: column, ops: cutters.map((mesh) => ({ op: 'subtract' as const, mesh })) });
    expect(r.ok).toBe(true);
    if (r.ok) expect(meshVolume(r.value.mesh)).toBeCloseTo(1000 * 1000 * 500, -6); // everything above z = 500 gone
  });

  it('a detailed overhanging lathe (a vase, over 600 trailing faces) sweeps in a few layers and cuts its column', () => {
    // Profile: radius 150 + 120 sin over z 500..1500, 40 rings x 96 segments.
    const S = 96, K = 40, z0 = 500, z1 = 1500;
    const zk = (k: number) => z0 + ((z1 - z0) * k) / K;
    const rk = (k: number) => 150 + 120 * Math.sin((k / K) * Math.PI * 2);
    const p = (k: number, j: number): V3 => {
      const a = (2 * Math.PI * j) / S;
      return [rk(k) * Math.cos(a), rk(k) * Math.sin(a), zk(k)];
    };
    const tris: V3[][] = [];
    for (let k = 0; k < K; k++)
      for (let j = 0; j < S; j++) {
        const a = p(k, j), b = p(k, j + 1), c = p(k + 1, j + 1), d = p(k + 1, j);
        tris.push([a, b, c], [a, c, d]);
      }
    for (let j = 0; j < S; j++) {
      tris.push([[0, 0, z0], p(0, j + 1), p(0, j)]);
      tris.push([[0, 0, z1], p(K, j), p(K, j + 1)]);
    }
    const vase = toMesh(tris);
    expect(meshVolume(vase)).toBeGreaterThan(0); // outward-oriented
    const cutters = sweptCutters(vase, 'up', 4100);
    expect(cutters.length).toBeGreaterThan(1);
    expect(cutters.length).toBeLessThanOrEqual(6);

    // Expected removal from a column reaching z = 4000: over each plan radius rho,
    // everything above the lowest profile height where the vase reaches rho.
    const zLow = (rho: number): number => {
      if (rho <= rk(0)) return z0;
      for (let k = 0; k < K; k++) {
        const ra = rk(k), rb = rk(k + 1);
        if (ra < rho && rb >= rho) return zk(k) + ((rho - ra) / (rb - ra)) * (zk(k + 1) - zk(k));
      }
      return Infinity;
    };
    const rMax = Math.max(...Array.from({ length: K + 1 }, (_, k) => rk(k)));
    let removed = 0;
    const N = 4000;
    for (let i = 0; i < N; i++) {
      const rho = ((i + 0.5) / N) * rMax;
      const z = zLow(rho);
      if (Number.isFinite(z)) removed += (4000 - z) * 2 * Math.PI * rho * (rMax / N);
    }
    const csg = meshBoolean3D.current()!;
    const column = toMesh(hexa((i, j, k) => [-1000 + i * 2000, -1000 + j * 2000, k * 4000]));
    const r = csg.combine({ target: column, ops: cutters.map((mesh) => ({ op: 'subtract' as const, mesh })) });
    expect(r.ok).toBe(true);
    if (r.ok) {
      const got = 2000 * 2000 * 4000 - meshVolume(r.value.mesh);
      expect(Math.abs(got - removed) / removed).toBeLessThan(0.02);
    }
  });

  it('the cap runs past a union on the same target (a chimney above the roof line goes too)', () => {
    const m = emptyModel();
    const wall = addBlock(m, rect(4000, 200), 3000);
    const chimney = addBlock(m, rect(400, 200, 1800, 0), 6000); // reaches z = 6000
    const roof = addBlock(m, rect(4400, 600, -200, -200), 200, 2500); // underside at 2500
    createSolidOp(m, 'union', wall, [chimney]);
    createSolidOp(m, 'subtract', wall, [roof], { extrude: 'up' });
    const body = booleanMeshes(m)[wall];
    expect(zRange(body).max).toBeCloseTo(2500, 0);
    expect(meshVolume(body)).toBeCloseTo(4000 * 200 * 2500, -6);
  });

  it('sweeping down mirrors sweeping up', () => {
    const roof = toMesh(hexa((i, j, k) => [i * 1000, j * 1000, 1000 + i * 500 + k * 200]));
    const [down] = sweptCutters(roof, 'down', -1000);
    // Above the cap at -1000, below the sloped top surface (1200 .. 1700, mean 1450).
    expect(meshVolume(down)).toBeCloseTo(1000 * 1000 * (1450 + 1000), -6);
    expect(zRange(down)).toEqual({ min: -1000, max: 1700 });
  });

  it('createSolidOp keeps extrude for a subtraction only', () => {
    const m = emptyModel();
    const a = addBlock(m, rect(1000, 1000), 1000);
    const b = addBlock(m, rect(1000, 1000), 1000, 500);
    const sub = createSolidOp(m, 'subtract', a, [b], { extrude: 'up' })!;
    expect(m.solidOps[sub].extrude).toBe('up');
    const c = addBlock(m, rect(1000, 1000), 1000);
    const uni = createSolidOp(m, 'union', c, [b], { extrude: 'up' })!;
    expect(m.solidOps[uni]).not.toHaveProperty('extrude');
  });
});

describe('terrain operators (v76): soil below, air above', () => {
  beforeAll(async () => {
    const wasm = await Module();
    wasm.setup();
    setBooleanEngine(wasm);
  });

  /** A wall with flat ground at z = 1000 across it; returns the wall's plain volume and z range. */
  const wallOnSite = () => {
    const m = emptyModel();
    m.terrains['g'] = squareTerrain('g', 10000, () => 1000);
    const wall = createWall(m, [[2000, 5000], [8000, 5000]], 'W');
    const plain = solidOperandMesh(m, wall);
    if (!plain) throw new Error('no wall mesh');
    const r = zRange(plain);
    const vol = meshVolume(plain);
    const below = (vol * (1000 - r.min)) / (r.max - r.min);
    return { m, wall, vol, below };
  };

  it('a wall intersected with the terrain keeps its below-grade part', () => {
    const { m, wall, below } = wallOnSite();
    createSolidOp(m, 'intersect', wall, ['g']);
    expect(meshVolume(booleanMeshes(m)[wall]) / below).toBeCloseTo(1, 4);
  });

  it('a wall minus the terrain (plain, or Subtract down) keeps its above-grade part', () => {
    for (const extrude of [undefined, 'down'] as const) {
      const { m, wall, vol, below } = wallOnSite();
      createSolidOp(m, 'subtract', wall, ['g'], extrude ? { extrude } : {});
      expect(meshVolume(booleanMeshes(m)[wall]) / (vol - below)).toBeCloseTo(1, 4);
    }
  });

  it('Subtract up by a sloped terrain equals intersect with it', () => {
    const slope = (x: number, y: number) => 0.1 * x + 0.05 * y;
    const vols: number[] = [];
    for (const how of ['up', 'intersect'] as const) {
      const m = emptyModel();
      m.terrains['g'] = squareTerrain('g', 10000, slope);
      const post = addBlock(m, rect(1000, 1000, 5000, 5000), 5000, -2000); // z -2000..3000
      if (how === 'up') createSolidOp(m, 'subtract', post, ['g'], { extrude: 'up' });
      else createSolidOp(m, 'intersect', post, ['g']);
      vols.push(meshVolume(booleanMeshes(m)[post]));
    }
    // Ground under the post averages 0.1 * 5500 + 0.05 * 5500 = 825 mm.
    expect(vols[0] / (1000 * 1000 * 2825)).toBeCloseTo(1, 5);
    expect(vols[1] / vols[0]).toBeCloseTo(1, 6);
  });
});
