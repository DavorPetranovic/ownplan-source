/**
 * Stage 17 guard: levels of detail for imported models (src/render/scene3d/importedLod.ts).
 * - planLod: under the full budget every placement is full (the drawing of
 *   before this stage); over it, nearest first full, then simplified, then
 *   box, the selected one always full, never past a budget; equal to a
 *   brute-force plan on random scenes.
 * - simplifyPart: keeps at most about the target share, only original
 *   vertices (UVs follow them), and an open mesh's border.
 * - boxOfParts: every vertex inside, every face outward.
 * - ImportedLodStore: one simplification per part list, shared; listeners hear
 *   when it is ready; a worker gives the same arrays as the main thread, and a
 *   failing worker falls back to the main thread.
 */
import { describe, expect, it } from 'vitest';
import { MeshoptSimplifier } from 'meshoptimizer';
import type { OrientedPart } from '@core/index';
import { boxOfParts, DEFAULT_LOD_BUDGET, ImportedLodStore, LOD_RATIO, planLod, simplifyPart, type LodCandidate, type LodWorkerLike } from '../src/render/scene3d/importedLod';

const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** A bumpy open grid (n x n quads) with UVs: a border and plenty to simplify. */
const grid = (n: number): { positions: Float32Array; indices: Uint32Array; uvs: Float32Array } => {
  const positions = new Float32Array((n + 1) * (n + 1) * 3);
  const uvs = new Float32Array((n + 1) * (n + 1) * 2);
  for (let j = 0; j <= n; j++)
    for (let i = 0; i <= n; i++) {
      const v = j * (n + 1) + i;
      positions.set([i * 10, j * 10, 3 * Math.sin(i / 4) * Math.cos(j / 5)], v * 3);
      uvs.set([i / n, j / n], v * 2);
    }
  const idx: number[] = [];
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i;
      idx.push(a, a + 1, a + n + 2, a, a + n + 2, a + n + 1);
    }
  return { positions, indices: new Uint32Array(idx), uvs };
};

const key = (p: Float32Array, i: number) => `${p[i * 3]},${p[i * 3 + 1]},${p[i * 3 + 2]}`;

describe('imported model LOD (stage 17)', () => {
  it('plans all full under budget, nearest first over it', () => {
    const under: LodCandidate[] = [0, 1, 2].map((i) => ({ id: `p${i}`, tris: 1000, simpleTris: 100, dist: i }));
    const p0 = planLod(under, { full: 3000, simplified: 0 });
    expect([...p0.levels.values()]).toEqual(['full', 'full', 'full']);
    const cands: LodCandidate[] = [
      { id: 'far', tris: 1000, simpleTris: 100, dist: 900 },
      { id: 'near', tris: 1000, simpleTris: 100, dist: 10 },
      { id: 'mid', tris: 1000, simpleTris: 100, dist: 100 },
      { id: 'sel', tris: 1000, simpleTris: 100, dist: 5000, forceFull: true },
      { id: 'pending', tris: 1000, simpleTris: null, dist: 50 },
    ];
    const p = planLod(cands, { full: 2500, simplified: 150 });
    expect(Object.fromEntries(p.levels)).toEqual({ sel: 'full', near: 'full', pending: 'box', mid: 'simplified', far: 'box' });
    expect([p.full, p.simplified, p.box]).toEqual([2, 1, 2]);
    expect(DEFAULT_LOD_BUDGET.full).toBeLessThan(DEFAULT_LOD_BUDGET.simplified);
  });

  it('equals a brute-force plan on random scenes', () => {
    const rnd = rng(3);
    for (let run = 0; run < 300; run++) {
      const n = Math.floor(rnd() * 30);
      const cands: LodCandidate[] = Array.from({ length: n }, (_, i) => ({
        id: `p${i}`,
        tris: 1 + Math.floor(rnd() * 5000),
        simpleTris: rnd() < 0.2 ? null : 1 + Math.floor(rnd() * 500),
        dist: Math.floor(rnd() * 100),
        forceFull: rnd() < 0.05,
      }));
      const budget = { full: Math.floor(rnd() * 40_000), simplified: Math.floor(rnd() * 4000) };
      const p = planLod(cands, budget);
      const total = cands.reduce((a, c) => a + c.tris, 0);
      const order = [...cands].sort((a, b) => Number(!!b.forceFull) - Number(!!a.forceFull) || a.dist - b.dist || (a.id < b.id ? -1 : 1));
      let f = 0;
      let s = 0;
      for (const c of order) {
        let want: string;
        if (total <= budget.full || c.forceFull || f + c.tris <= budget.full) (want = 'full'), (f += c.tris);
        else if (c.simpleTris !== null && s + c.simpleTris <= budget.simplified) (want = 'simplified'), (s += c.simpleTris);
        else want = 'box';
        expect(p.levels.get(c.id), `run ${run} ${c.id}`).toBe(want);
      }
      const forced = cands.filter((c) => c.forceFull).reduce((a, c) => a + c.tris, 0);
      if (total > budget.full) {
        const full = cands.filter((c) => p.levels.get(c.id) === 'full').reduce((a, c) => a + c.tris, 0);
        expect(full).toBeLessThanOrEqual(budget.full + forced);
      }
    }
  });

  it('simplifies to about the target, from original vertices, border kept', async () => {
    await MeshoptSimplifier.ready;
    const g = grid(60);
    const s = simplifyPart(g.positions, g.indices, g.uvs);
    expect(s.indices.length / 3).toBeLessThanOrEqual(Math.ceil((g.indices.length / 3) * LOD_RATIO) + 2);
    expect(s.indices.length).toBeGreaterThan(0);
    const orig = new Map<string, number>();
    for (let v = 0; v < g.positions.length / 3; v++) orig.set(key(g.positions, v), v);
    for (let v = 0; v < s.positions.length / 3; v++) {
      const o = orig.get(key(s.positions, v));
      expect(o, `vertex ${v}`).toBeDefined();
      expect([s.uvs![v * 2], s.uvs![v * 2 + 1]]).toEqual([g.uvs[o! * 2], g.uvs[o! * 2 + 1]]);
    }
    // The grid's four corners and every border vertex stay (LockBorder).
    const kept = new Set(Array.from({ length: s.positions.length / 3 }, (_, v) => key(s.positions, v)));
    for (let v = 0; v < g.positions.length / 3; v++) {
      const [x, y] = [g.positions[v * 3], g.positions[v * 3 + 1]];
      if (x === 0 || y === 0 || x === 600 || y === 600) expect(kept.has(key(g.positions, v)), `border ${x},${y}`).toBe(true);
    }
    for (const i of s.indices) expect(i).toBeLessThan(s.positions.length / 3);
  });

  it('boxes every vertex with outward faces', () => {
    const g = grid(8);
    const box = boxOfParts([{ mesh: { positions: g.positions, indices: g.indices } }])!;
    expect(box.indices.length).toBe(36);
    const c = [0, 1, 2].map((k) => (box.positions[k] + box.positions[18 + k]) / 2);
    for (let t = 0; t < 12; t++) {
      const [a, b, d] = [0, 1, 2].map((k) => box.indices[t * 3 + k]);
      const P = (i: number) => [box.positions[i * 3], box.positions[i * 3 + 1], box.positions[i * 3 + 2]];
      const [pa, pb, pd] = [P(a), P(b), P(d)];
      const u = pb.map((x, k) => x - pa[k]);
      const v = pd.map((x, k) => x - pa[k]);
      const nrm = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const out = pa.map((x, k) => x - c[k]);
      expect(nrm[0] * out[0] + nrm[1] * out[1] + nrm[2] * out[2], `face ${t}`).toBeGreaterThan(0);
    }
    for (let v = 0; v < g.positions.length / 3; v++)
      for (let k = 0; k < 3; k++) {
        expect(g.positions[v * 3 + k]).toBeGreaterThanOrEqual(box.positions[k]);
        expect(g.positions[v * 3 + k]).toBeLessThanOrEqual(box.positions[18 + k]);
      }
  });

  it('simplifies a part list once, tells listeners, and a worker matches the main thread', async () => {
    const g = grid(40);
    const parts: OrientedPart[] = [
      { mesh: { positions: g.positions, indices: g.indices }, uvs: g.uvs, texture: 0 },
      { mesh: { positions: g.positions.map((x) => x + 1000), indices: g.indices }, uvs: null },
    ];
    const main = new ImportedLodStore(null);
    let heard = 0;
    main.subscribe(() => heard++);
    expect(main.simplified(parts)).toBeNull();
    expect(main.simplified(parts)).toBeNull();
    await main.idle();
    const a = main.simplified(parts)!;
    expect(a).toHaveLength(2);
    expect(heard).toBe(1);
    expect(main.simplified(parts)).toBe(a);
    expect(a[0].texture).toBe(0);
    expect(main.simplifiedTris(parts)).toBe((a[0].mesh.indices.length + a[1].mesh.indices.length) / 3);
    expect(main.stats.parts).toBe(2);

    // A stand-in worker running the same function answers the same arrays.
    await MeshoptSimplifier.ready;
    const fake = (): LodWorkerLike => {
      const w: LodWorkerLike = {
        onmessage: null,
        postMessage: (msg) => {
          const m = msg as { id: number; positions: Float32Array; indices: Uint32Array; uvs: Float32Array | null };
          setTimeout(() => w.onmessage?.({ data: { id: m.id, part: simplifyPart(m.positions, m.indices, m.uvs), ms: 0 } }), 0);
        },
        terminate: () => undefined,
      };
      return w;
    };
    const viaWorker = new ImportedLodStore(fake);
    viaWorker.simplified(parts);
    await viaWorker.idle();
    const b = viaWorker.simplified(parts)!;
    expect(viaWorker.stats.inWorker).toBe(2);
    for (let i = 0; i < 2; i++) {
      expect(Array.from(b[i].mesh.positions)).toEqual(Array.from(a[i].mesh.positions));
      expect(Array.from(b[i].mesh.indices)).toEqual(Array.from(a[i].mesh.indices));
    }

    // A worker that fails hands its parts back to the main thread.
    const broken = (): LodWorkerLike => {
      const w: LodWorkerLike = { onmessage: null, onerror: null, postMessage: () => setTimeout(() => w.onerror?.(new Error('boom')), 0), terminate: () => undefined };
      return w;
    };
    const fallback = new ImportedLodStore(broken);
    fallback.simplified(parts);
    await new Promise((r) => setTimeout(r, 20));
    await fallback.idle();
    const c = fallback.simplified(parts)!;
    expect(c).toHaveLength(2);
    expect(Array.from(c[1].mesh.indices)).toEqual(Array.from(a[1].mesh.indices));
  });
});
