/**
 * Roof stage 7: the `roof-skeleton-2d@1` block (in-house weighted wavefront)
 * and the skeleton roof solver behind `solveRoof`.
 */
import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../src/core/geometry/vec2';
import { weightedWavefront } from '../src/core/blocks/roof-skeleton-2d/wavefront';
import { roofSkeleton2D, straightSkeleton } from '../src/core/blocks/roof-skeleton-2d';
import { coreSlots } from '../src/core/blocks/registry';
import { solveRoof, type RoofSolveInput, type SolvedRoof } from '../src/core/roofs/solve';
import { solveRoofSkeleton, ROOF_SKELETON_SOLVER_ID } from '../src/core/roofs/skeleton';
import { createRoof, roofEdgesWithPitch } from '../src/core/roofs/element';
import { insertRoofSkeletonDemo } from '../src/core/roofs/demo';
import { resolveRoof } from '../src/core/roofs/resolve';
import { roofEdgesWithGableToggled } from '../src/core/roofs/tool';
import { roofPlanSymbol } from '../src/core/roofs/roofPlan2d';
import { deserializeModel, emptyModel, serializeModel, SCHEMA_VERSION } from '../src/core/index';
import type { RoofEdge } from '../src/core/types';
import { fail } from '../src/core/blocks/port';

const deg = (d: number) => (d * Math.PI) / 180;
const area = (r: readonly Vec2[]) => {
  let s = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += r[j][0] * r[i][1] - r[i][0] * r[j][1];
  return s / 2;
};
const base = (footprint: Vec2[], over: Partial<RoofSolveInput> = {}): RoofSolveInput => ({
  footprint,
  pitch: deg(30),
  plateZ: 0,
  overhang: 0,
  thickness: 200,
  ...over,
});
const solved = (input: RoofSolveInput): SolvedRoof => {
  const r = solveRoof(input);
  if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
  return r.value;
};

/** Seeded PRNG (mulberry32). */
const rng = (seed: number) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

describe('roof-skeleton-2d@1 block', () => {
  it('sits in the core registry with the wavefront as production default', () => {
    expect(coreSlots['roof-skeleton-2d']).toBe(roofSkeleton2D);
    expect(roofSkeleton2D.get()).toBe(weightedWavefront);
    expect(weightedWavefront.port).toBe('roof-skeleton-2d@1');
  });

  it('refuses bad input without throwing', () => {
    expect(straightSkeleton({ ring: [[0, 0], [1, 0]], speeds: [1, 1] })).toMatchObject({ ok: false, reason: 'invalid-input' });
    // Clockwise.
    expect(straightSkeleton({ ring: [[0, 0], [0, 10], [10, 10], [10, 0]], speeds: [1, 1, 1, 1] })).toMatchObject({ ok: false, reason: 'invalid-input' });
    // Bow tie.
    expect(straightSkeleton({ ring: [[0, 0], [10, 10], [10, 0], [0, 10]], speeds: [1, 1, 1, 1] }).ok).toBe(false);
    // All static.
    expect(straightSkeleton({ ring: [[0, 0], [10, 0], [10, 10], [0, 10]], speeds: [0, 0, 0, 0] })).toMatchObject({ ok: false, reason: 'invalid-input' });
  });

  it('gives a square four triangles meeting at the centre', () => {
    const r = straightSkeleton({ ring: [[0, 0], [10, 0], [10, 10], [0, 10]], speeds: [1, 1, 1, 1] });
    if (!r.ok) throw new Error(r.detail);
    expect(r.value.faces).toHaveLength(4);
    expect(r.value.height).toBeCloseTo(5, 6);
    for (const f of r.value.faces) {
      expect(f.outer).toHaveLength(3);
      expect(area(f.outer)).toBeCloseTo(25, 4);
    }
  });

  it('sweeps nothing from a static edge', () => {
    const r = straightSkeleton({ ring: [[0, 0], [10, 0], [10, 4], [0, 4]], speeds: [1, 0, 1, 0] });
    if (!r.ok) throw new Error(r.detail);
    expect(r.value.faces.map((f) => f.edge).sort()).toEqual([0, 2]);
    expect(r.value.faces.reduce((s, f) => s + area(f.outer), 0)).toBeCloseTo(40, 4);
  });

  it('handles a split event (a T shape) and covers the area', () => {
    const ring: Vec2[] = [[0, 0], [30, 0], [30, 10], [20, 10], [20, 30], [10, 30], [10, 10], [0, 10]];
    const r = straightSkeleton({ ring, speeds: ring.map(() => 1) });
    if (!r.ok) throw new Error(r.detail);
    expect(r.value.faces.reduce((s, f) => s + area(f.outer), 0)).toBeCloseTo(area(ring), 3);
    expect(new Set(r.value.faces.map((f) => f.edge)).size).toBe(8);
  });
});

describe('skeleton roof solver', () => {
  it('a rectangle agrees with rect-envelope', () => {
    const fp: Vec2[] = [[0, 0], [12000, 0], [12000, 7000], [0, 7000]];
    for (const over of [{}, { overhang: 450 }, { gable: [false, true, false, true], vergeOverhang: 300, overhang: 450 }]) {
      const rect = solved(base(fp, over));
      const sk = solveRoofSkeleton(base(fp, over));
      if (!sk.ok) throw new Error(sk.detail);
      expect(rect.solver).toBe('rect-envelope@1');
      expect(sk.value.solver).toBe(ROOF_SKELETON_SOLVER_ID);
      expect(sk.value.ridgeZ).toBeCloseTo(rect.ridgeZ, 4);
      expect(sk.value.eaveZ).toBeCloseTo(rect.eaveZ, 6);
      expect(sk.value.faces.length).toBe(rect.faces.length);
      for (const p of [[3000, 2000], [6000, 3500], [11000, 6500], [100, 100]] as Vec2[])
        expect(sk.value.heightAt(p)!).toBeCloseTo(rect.heightAt(p)!, 4);
      const kinds = (s: SolvedRoof) => s.lines.map((l) => l.kind).sort().join(',');
      expect(kinds(sk.value)).toBe(kinds(rect));
    }
  });

  it('an L footprint agrees with rect-envelope', () => {
    const fp: Vec2[] = [[0, 0], [12000, 0], [12000, 6000], [6000, 6000], [6000, 10000], [0, 10000]];
    const rect = solved(base(fp, { overhang: 450 }));
    const sk = solveRoofSkeleton(base(fp, { overhang: 450 }));
    if (!sk.ok) throw new Error(sk.detail);
    expect(sk.value.ridgeZ).toBeCloseTo(rect.ridgeZ, 4);
    for (let x = 500; x < 12000; x += 1500)
      for (let y = 500; y < 10000; y += 1500) {
        const a = rect.heightAt([x, y]);
        if (a === null) continue;
        expect(sk.value.heightAt([x, y])!).toBeCloseTo(a, 3);
      }
    const count = (s: SolvedRoof, k: string) => s.lines.filter((l) => l.kind === k).length;
    for (const k of ['ridge', 'hip', 'valley', 'eave']) expect(count(sk.value, k), k).toBe(count(rect, k));
  });

  it('solveRoof falls back to the skeleton for a splayed footprint; an explicit rect-envelope refuses', () => {
    const fp: Vec2[] = [[0, 0], [10000, 0], [9000, 6000], [0, 6000]];
    expect(solved(base(fp)).solver).toBe(ROOF_SKELETON_SOLVER_ID);
    expect(solveRoof(base(fp, { solver: 'rect-envelope@1' }))).toMatchObject({ ok: false, reason: 'not-orthogonal' });
    expect(solveRoof(base(fp, { solver: 'nope@1' }))).toMatchObject({ ok: false, reason: 'invalid-input' });
  });

  it('a skeleton refusal names footprint edges, also on a clockwise outline', () => {
    // A stub stands in for the wavefront so the refusal path runs; it numbers edges along the eave ring.
    let said = '';
    roofSkeleton2D.install({
      ...weightedWavefront,
      id: 'refuse-stub@1',
      skeleton: () => fail('degenerate', said),
    });
    try {
      // Clockwise: the solver reverses it, so eave-ring edge 0 is footprint edge 3 and ring edge 1 is edge 2.
      const cw = base([[0, 0], [0, 6000], [10000, 6000], [10000, 0]]);
      said = 'edges 0 and 1 cross';
      expect(solveRoofSkeleton(cw)).toMatchObject({ ok: false, detail: 'straight skeleton: edges 3 and 2 cross' });
      said = 'edge 1 left its line by 1e-3 mm';
      expect(solveRoofSkeleton(cw)).toMatchObject({ ok: false, detail: 'straight skeleton: edge 2 left its line by 1e-3 mm' });
      // A collinear run merges: footprint edges 1 and 2 become one ring edge numbered 1.
      const merged = base([[0, 0], [10000, 0], [10000, 3000], [10000, 6000], [0, 6000]]);
      said = 'edge 2 left its line';
      expect(solveRoofSkeleton(merged)).toMatchObject({ ok: false, detail: 'straight skeleton: edge 3 left its line' });
    } finally {
      roofSkeleton2D.install(weightedWavefront);
    }
    expect(roofSkeleton2D.get()).toBe(weightedWavefront);
  });

  it('a 30 degree splayed bay solves with correct hip heights', () => {
    // A 16 m x 6 m house with a 4 m bay on the south wall: the bay's sides splay out at 30 degrees off square.
    const s = Math.tan(deg(30)) * 1200; // 1.2 m deep bay
    const fp: Vec2[] = [
      [0, 0],
      [6000, 0],
      [6000 + s, -1200],
      [10000 - s, -1200],
      [10000, 0],
      [16000, 0],
      [16000, 6000],
      [0, 6000],
    ];
    const pitch = deg(25);
    const r = solved(base(fp, { pitch }));
    expect(r.solver).toBe(ROOF_SKELETON_SOLVER_ID);
    const t = Math.tan(pitch);
    // Away from the bay the main ridge sits at half the 6 m depth; over the bay the roof rises higher.
    expect(r.heightAt([4000, 3000])!).toBeCloseTo(3000 * t, 3);
    expect(r.heightAt([4000, 1000])!).toBeCloseTo(1000 * t, 3);
    expect(r.lines.some((l) => l.kind === 'ridge' && Math.abs(l.a[2] - 3000 * t) < 1e-3)).toBe(true);
    expect(r.ridgeZ).toBeGreaterThanOrEqual(3000 * t - 1e-6);
    // The bay front's hips: at the bay's corner the roof is at eave height, and along each hip the
    // height equals tan(pitch) x the distance to the bay front (the plane that owns the hip's one side).
    const hips = r.lines.filter((l) => l.kind === 'hip');
    expect(hips.length).toBeGreaterThanOrEqual(4);
    for (const corner of [fp[2], fp[3]]) {
      const hip = hips.find((l) => Math.hypot(l.a[0] - corner[0], l.a[1] - corner[1]) < 1e-3 || Math.hypot(l.b[0] - corner[0], l.b[1] - corner[1]) < 1e-3);
      expect(hip, `hip at ${corner}`).toBeTruthy();
      const top = Math.hypot(hip!.a[0] - corner[0], hip!.a[1] - corner[1]) < 1e-3 ? hip!.b : hip!.a;
      expect(top[2]).toBeCloseTo((top[1] + 1200) * t, 3);
      // The bay's side plane gives the same height: distance to its line x tan(pitch).
      const side = corner === fp[2] ? [fp[1], fp[2]] : [fp[3], fp[4]];
      const [a, b] = side;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const d = Math.abs((b[0] - a[0]) * (top[1] - a[1]) - (b[1] - a[1]) * (top[0] - a[0])) / len;
      expect(top[2]).toBeCloseTo(d * t, 3);
    }
    // A valley where the bay meets the main wall on each side.
    expect(r.lines.filter((l) => l.kind === 'valley').length).toBe(2);
  });

  it('a regular hexagon gives a pyramid', () => {
    const R = 5000;
    const fp: Vec2[] = Array.from({ length: 6 }, (_, i) => [R * Math.cos((i * Math.PI) / 3), R * Math.sin((i * Math.PI) / 3)] as Vec2);
    const pitch = deg(35);
    const r = solved(base(fp, { pitch }));
    expect(r.faces).toHaveLength(6);
    const apothem = R * Math.cos(Math.PI / 6);
    expect(r.ridgeZ).toBeCloseTo(apothem * Math.tan(pitch), 3);
    expect(r.heightAt([0, 0])!).toBeCloseTo(apothem * Math.tan(pitch), 3);
    expect(r.lines.filter((l) => l.kind === 'hip')).toHaveLength(6);
    expect(r.lines.filter((l) => l.kind === 'ridge')).toHaveLength(0);
    for (const f of r.faces) expect(f.outer).toHaveLength(3);
  });

  it('per-edge pitch on a rectangle moves the ridge', () => {
    const W = 12000;
    const D = 8000;
    const fp: Vec2[] = [[0, 0], [W, 0], [W, D], [0, D]];
    const p1 = deg(40); // south slope
    const p2 = deg(20); // north slope
    const r = solved(base(fp, { pitch: deg(30), pitches: [p1, undefined, p2], gable: [false, true, false, true] }));
    expect(r.solver).toBe(ROOF_SKELETON_SOLVER_ID);
    const yRidge = (D * Math.tan(p2)) / (Math.tan(p1) + Math.tan(p2));
    const ridge = r.lines.find((l) => l.kind === 'ridge');
    expect(ridge).toBeTruthy();
    expect(ridge!.a[1]).toBeCloseTo(yRidge, 3);
    expect(ridge!.b[1]).toBeCloseTo(yRidge, 3);
    expect(r.ridgeZ).toBeCloseTo(yRidge * Math.tan(p1), 3);
    expect(r.faces.find((f) => f.edge === 0)!.pitch).toBeCloseTo(p1, 9);
    expect(r.faces.find((f) => f.edge === 2)!.pitch).toBeCloseTo(p2, 9);
    // An explicit rect-envelope refuses a per-edge pitch.
    expect(solveRoof(base(fp, { pitches: [p1], solver: 'rect-envelope@1' }))).toMatchObject({ ok: false, reason: 'unsupported' });
  });

  it('per-edge pitch keeps one eave height: the steeper edge overhangs less', () => {
    const fp: Vec2[] = [[0, 0], [10000, 0], [10000, 6000], [0, 6000]];
    const r = solved(base(fp, { pitch: deg(30), overhang: 600, pitches: [deg(45)] }));
    expect(r.eaveZ).toBeCloseTo(-600 * Math.tan(deg(30)), 6);
    const ys = r.eaveOutline.map((p) => p[1]);
    expect(Math.min(...ys)).toBeCloseTo(-(600 * Math.tan(deg(30))) / Math.tan(deg(45)), 6);
    expect(Math.max(...ys)).toBeCloseTo(6600, 6);
    expect(r.heightAt([5000, 0])!).toBeCloseTo(0, 6); // the plate line sits at plate height
    expect(r.heightAt([5000, 6000])!).toBeCloseTo(0, 6);
  });

  it('random convex polygons pass the post-checks', () => {
    const rand = rng(7);
    let n = 0;
    for (let trial = 0; trial < 200; trial++) {
      const k = 3 + Math.floor(rand() * 8);
      const angles = Array.from({ length: k }, () => rand() * Math.PI * 2).sort((a, b) => a - b);
      // Skip near-duplicate angles (collinear or tiny edges).
      if (angles.some((a, i) => i > 0 && a - angles[i - 1] < 0.15) || angles[0] + Math.PI * 2 - angles[k - 1] < 0.15) continue;
      const R = 3000 + rand() * 6000;
      const fp = angles.map((a) => [R * Math.cos(a) * (1 + rand() * 0.6), R * Math.sin(a)] as Vec2);
      // Keep only convex rings.
      const convex = fp.every((p, i) => {
        const q = fp[(i + 1) % k];
        const r2 = fp[(i + 2) % k];
        return (q[0] - p[0]) * (r2[1] - q[1]) - (q[1] - p[1]) * (r2[0] - q[0]) > 1e3;
      });
      if (!convex) continue;
      const pitches = fp.map(() => deg(15 + rand() * 40));
      const res = solveRoof(base(fp, { pitch: deg(30), overhang: rand() * 600, pitches }));
      if (!res.ok && /swallows/.test(res.detail ?? '')) continue; // a short edge lost to the overhang: refused by design
      expect(res.ok, `trial ${trial}: ${!res.ok && res.detail}`).toBe(true);
      if (!res.ok) continue;
      // Convex: the roof is the lowest of the edge planes everywhere.
      const r = res.value;
      for (const f of r.faces) for (const v of f.outer3) expect(v[2]).toBeGreaterThanOrEqual(r.eaveZ - 1e-6);
      expect(r.faces.reduce((s, f) => s + f.area, 0)).toBeCloseTo(area(r.eaveOutline), -1);
      n++;
    }
    expect(n).toBeGreaterThan(20);
  });

  it('random right-angled and splayed plans with equal pitch pass the post-checks', () => {
    const rand = rng(11);
    let n = 0;
    for (let trial = 0; trial < 40; trial++) {
      // A rectangle with a random bay on each side: splayed when the flag says so.
      const W = 8000 + rand() * 8000;
      const D = 6000 + rand() * 4000;
      const bay = (x0: number, w: number, depth: number, splay: number): Vec2[] => [
        [x0, 0],
        [x0 + splay, -depth],
        [x0 + w - splay, -depth],
        [x0 + w, 0],
      ];
      const w = 2000 + rand() * 2000;
      const x0 = 1000 + rand() * (W - w - 2000);
      const depth = 600 + rand() * 1200;
      const splay = rand() < 0.5 ? 0 : depth * Math.tan(deg(15 + rand() * 30));
      const fp: Vec2[] = [[0, 0], ...bay(x0, w, depth, splay), [W, 0], [W, D], [0, D]];
      const res = solveRoof(base(fp, { overhang: 450 }));
      expect(res.ok, `trial ${trial}: ${!res.ok && res.detail}`).toBe(true);
      n++;
    }
    expect(n).toBe(40);
  });
});

describe('random simple footprints (non-convex stars)', () => {
  it('solve with equal and with random per-edge pitches, and pass the post-checks', () => {
    const rand = rng(3);
    let ok = 0;
    for (let trial = 0; trial < 120; trial++) {
      const k = 5 + Math.floor(rand() * 14);
      const fp: Vec2[] = Array.from({ length: k }, (_, i) => {
        const a = (i / k) * Math.PI * 2;
        const R = 3000 + rand() * 5000;
        return [R * Math.cos(a), R * Math.sin(a)] as Vec2;
      });
      const pitches = trial % 2 === 0 ? fp.map(() => 0.3 + rand() * 0.8) : undefined;
      const res = solveRoof(base(fp, { pitch: 0.5, pitches }));
      expect(res.ok, `trial ${trial}: ${!res.ok && res.detail}`).toBe(true);
      if (res.ok) ok++;
    }
    expect(ok).toBe(120);
  });
});

describe('edge pitch in the record (v98)', () => {
  const RECT: Vec2[] = [[0, 0], [10_000, 0], [10_000, 6_000], [0, 6_000]];
  const withRoof = (edges?: RoofEdge[]) => {
    const m = emptyModel();
    const id = createRoof(m, { footprint: RECT, pitch: deg(30), overhang: 0, edges });
    return { m, id };
  };

  it('createRoof keeps a valid edge pitch and drops a bad one', () => {
    const { m, id } = withRoof([{ pitch: deg(45) }, { pitch: deg(85) }, { gable: true, pitch: deg(20) }]);
    expect(m.roofs![id].edges).toEqual([{ pitch: deg(45) }, {}, { gable: true, pitch: deg(20) }]);
  });

  it('round-trips through save and load; the load drops a pitch out of range', () => {
    const { m, id } = withRoof([{ pitch: deg(45) }]);
    const back = deserializeModel(serializeModel(m));
    expect(back.version).toBe(SCHEMA_VERSION);
    expect(back.roofs![id].edges).toEqual([{ pitch: deg(45) }]);
    const raw = JSON.parse(serializeModel(m)) as { roofs: Record<string, { edges: unknown[] }> };
    raw.roofs[id].edges = [{ pitch: 3 }, { gable: true, pitch: 'x' }];
    const fixed = deserializeModel(JSON.stringify(raw));
    expect(fixed.roofs![id].edges).toEqual([{}, { gable: true }]);
  });

  it('resolveRoof solves an edge pitch with the skeleton; rect-envelope named refuses it', () => {
    const { m, id } = withRoof([{ pitch: deg(45) }]);
    expect(resolveRoof(m, m.roofs![id])).toMatchObject({ status: 'solved', solver: ROOF_SKELETON_SOLVER_ID });
    m.roofs![id].solver = 'rect-envelope@1';
    expect(resolveRoof(m, m.roofs![id])).toMatchObject({ status: 'unsolved', reason: 'unsupported' });
    m.roofs![id].solver = ROOF_SKELETON_SOLVER_ID;
    m.roofs![id].edges = undefined;
    expect(resolveRoof(m, m.roofs![id])).toMatchObject({ status: 'solved', solver: ROOF_SKELETON_SOLVER_ID });
  });

  it('roofEdgesWithPitch sets and clears one edge; a gable toggle keeps the pitches', () => {
    const { m, id } = withRoof();
    const r = m.roofs![id];
    const set = roofEdgesWithPitch(r, 2, deg(40))!;
    expect(set[2]).toEqual({ pitch: deg(40) });
    expect(roofEdgesWithPitch({ ...r, edges: set }, 2, undefined)![2]).toEqual({});
    expect(roofEdgesWithPitch(r, 9, deg(40))).toBeNull();
    for (const bad of [0, -deg(5), deg(85), Number.NaN]) expect(roofEdgesWithPitch({ ...r, edges: set }, 2, bad)).toBeNull();
    expect(roofEdgesWithGableToggled({ ...r, edges: set }, 1)).toEqual([{}, { gable: true }, { pitch: deg(40) }, {}]);
  });

  it('the roof plan labels each fall arrow with its own plane pitch', () => {
    const { m, id } = withRoof([{ pitch: deg(45) }]);
    const sym = roofPlanSymbol(m, m.roofs![id], 100);
    const labels = sym.arrows.map((a) => a.label).sort();
    expect(labels).toContain('45°');
    expect(labels).toContain('30°');
  });
});

describe('?demo=roofskeleton', () => {
  it('builds two houses whose roofs both solve with the skeleton', () => {
    const m = emptyModel();
    const ids = insertRoofSkeletonDemo(m);
    expect(ids).toHaveLength(2);
    for (const id of ids) {
      const r = resolveRoof(m, m.roofs![id]);
      expect(r, m.roofs![id].name).toMatchObject({ status: 'solved', solver: ROOF_SKELETON_SOLVER_ID });
    }
    const two = resolveRoof(m, m.roofs![ids[1]]);
    if (two.status !== 'solved') throw new Error('unsolved');
    expect(two.lines.filter((l) => l.kind === 'verge')).toHaveLength(4);
    expect(two.lines.filter((l) => l.kind === 'ridge')).toHaveLength(1);
  });
});
