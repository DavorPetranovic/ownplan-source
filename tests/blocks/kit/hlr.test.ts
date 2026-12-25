/**
 * Kit self-tests for hidden-line-projection (design section 5.5): the exact
 * oracle on hand-made scenes whose visible plan is known, and the invariants
 * against the oracle's own output and broken copies of it. A kit bug must
 * never be mistaken for an adapter bug.
 */
import { describe, expect, it } from 'vitest';
import type { MeshData } from '@core/mesh/extrude';
import { buildScene, exactHlr, hiddenIntervals, meshTolerance, triTriSegment, unite, complement } from './oracles/exactHlr';
import { checkHlr } from './invariants/hlr';
import { canonicalSegments, hiddenLineSpec } from './specs/hiddenLine';
import { encodeValue } from './codec';
import { exactHlrAdapter } from './oracles/exactHlr';
import { readFixtures } from './load';
import type { FixtureJson } from './fixture';
import { threeEdgeProjectionVendored } from '@render/blocks/hidden-line-projection/threeEdgeProjection';

/** Axis-aligned box as 12 triangles on 8 shared vertices (outward CCW faces). */
export const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): MeshData => {
  const p = [
    [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
  ];
  const f = [
    [0, 2, 1], [0, 3, 2], // bottom
    [4, 5, 6], [4, 6, 7], // top
    [0, 1, 5], [0, 5, 4],
    [1, 2, 6], [1, 6, 5],
    [2, 3, 7], [2, 7, 6],
    [3, 0, 4], [3, 4, 7],
  ];
  return { positions: new Float32Array(p.flat()), indices: new Uint32Array(f.flat()) };
};

const totalLength = (s: Float32Array): number => {
  let l = 0;
  for (let i = 0; i < s.length; i += 4) l += Math.hypot(s[i + 2] - s[i], s[i + 3] - s[i + 1]);
  return l;
};
const caps = { creaseAngleDeg: 50, intersectionEdges: true };
const oracle = (meshes: MeshData[]) => exactHlr(meshes, { creaseAngleDeg: 50, intersectionEdges: true, tol: meshTolerance(meshes) });
const check = (meshes: MeshData[], visible: Float32Array) => {
  const r = checkHlr({ meshes, visible, stride: 4, tol: meshTolerance(meshes), caps, samples: 2048 }).invariants;
  return { all: r, failed: r.filter((i) => !i.ok && i.level !== 'report').map((i) => i.name), get: (n: string) => r.find((i) => i.name === n) };
};

const SCENES: Record<string, { meshes: MeshData[]; visibleLength: number }> = {
  'single box: top outline only': { meshes: [box(0, 0, 0, 1000, 2000, 3000)], visibleLength: 6000 },
  'box under a slab 3 m above (heightOffset defect)': { meshes: [box(0, 0, 0, 1000, 1000, 1000), box(-1500, -1500, 4000, 2500, 2500, 4200)], visibleLength: 16000 },
  'tall box over half a low box': { meshes: [box(0, 0, 0, 2000, 1000, 1000), box(1000, -500, 0, 3000, 1500, 2000)], visibleLength: 3000 + 8000 },
  'column through a slab (intersection edges hidden on its outline)': { meshes: [box(0, 0, 1000, 4000, 4000, 1200), box(1800, 1800, 0, 2200, 2200, 3000)], visibleLength: 16000 + 1600 },
  'box on a box, same footprint': { meshes: [box(0, 0, 0, 1000, 1000, 1000), box(0, 0, 1000, 1000, 1000, 2000)], visibleLength: 4000 },
  'single triangle': { meshes: [{ positions: new Float32Array([0, 0, 0, 3000, 0, 0, 0, 4000, 0]), indices: new Uint32Array([0, 1, 2]) }], visibleLength: 12000 },
  'survey offset (6.25e9 mm)': { meshes: [box(6.25e9, 3e8, 0, 6.25e9 + 4096, 3e8 + 2048, 3000)], visibleLength: 12288 },
};

describe('exact-hlr oracle: hand-made scenes with a known visible plan', () => {
  for (const [name, s] of Object.entries(SCENES)) {
    it(name, () => {
      const r = oracle(s.meshes);
      const tol = meshTolerance(s.meshes);
      expect(Math.abs(totalLength(r.visible) - s.visibleLength), `visible length ${totalLength(r.visible)}`).toBeLessThanOrEqual(64 * tol + 1e-6);
      const c = check(s.meshes, r.visible);
      expect(c.failed, JSON.stringify(c.all)).toEqual([]);
    });
  }

  it('the single box gives exactly 4 visible segments', () => {
    expect(oracle(SCENES['single box: top outline only'].meshes).visible.length / 4).toBe(4);
  });

  it('empty input gives nothing and passes', () => {
    expect(oracle([]).visible.length).toBe(0);
    expect(check([], new Float32Array(0)).failed).toEqual([]);
  });

  it('hides a box edge under a slab in every reading, and keeps the slab outline visible', () => {
    const meshes = SCENES['box under a slab 3 m above (heightOffset defect)'].meshes;
    const scene = buildScene(meshes, { creaseAngleDeg: 50, intersectionEdges: true, tol: meshTolerance(meshes) });
    // Box top edges: local z 1000 (the frame origin is the input's minimum, z = 0), under the slab at 4000.
    const boxEdges = scene.edges.filter((e) => e.A[2] === 1000 && e.B[2] === 1000 && e.kind === 'crease');
    expect(boxEdges.length).toBe(4);
    for (const e of boxEdges) for (const v of ['exact', 'sure', 'maybe'] as const) expect(complement(hiddenIntervals(scene, e, v)), v).toEqual([]);
    const slabTop = scene.edges.filter((e) => e.A[2] === 4200 && e.B[2] === 4200 && e.kind === 'crease');
    expect(slabTop.length).toBe(4);
    for (const e of slabTop) for (const v of ['exact', 'sure', 'maybe'] as const) expect(hiddenIntervals(scene, e, v), v).toEqual([]);
  });

  it('a column through a slab yields its intersection square', () => {
    const meshes = SCENES['column through a slab (intersection edges hidden on its outline)'].meshes;
    const scene = buildScene(meshes, { creaseAngleDeg: 50, intersectionEdges: true, tol: meshTolerance(meshes) });
    const inter = scene.edges.filter((e) => e.kind === 'intersection');
    const zs = new Set(inter.map((e) => e.A[2]));
    expect(zs).toEqual(new Set([1000, 1200]));
    const len = inter.filter((e) => e.A[2] === 1200).reduce((s, e) => s + Math.hypot(e.B[0] - e.A[0], e.B[1] - e.A[1]), 0);
    expect(len).toBeCloseTo(1600, 6);
  });

  it('triTriSegment: crossing, touching and disjoint pairs', () => {
    const A: [number, number, number][] = [[0, 0, 0], [10, 0, 0], [0, 10, 0]];
    const crossing: [number, number, number][] = [[2, 2, -5], [2, 2, 5], [6, 2, 5]];
    const nA = [0, 0, 1];
    const n2 = [0, 1, 0];
    const s = triTriSegment(A, nA, crossing, n2, 1e-12);
    expect(s?.proper).toBe(true);
    expect(Math.hypot(s!.Y[0] - s!.X[0], s!.Y[1] - s!.X[1])).toBeCloseTo(2, 9);
    expect(triTriSegment(A, nA, [[2, 2, 1], [2, 2, 5], [6, 2, 5]], n2, 1e-12)).toBeNull();
    const touch = triTriSegment(A, nA, [[2, 2, 0], [2, 2, 5], [6, 2, 5]], n2, 1e-12);
    expect(touch === null || touch.proper === false).toBe(true);
  });

  it('interval helpers', () => {
    expect(unite([[0.5, 0.7], [0.1, 0.3], [0.2, 0.4]])).toEqual([[0.1, 0.4], [0.5, 0.7]]);
    expect(complement([[0.1, 0.4], [0.5, 0.7]])).toEqual([[0, 0.1], [0.4, 0.5], [0.7, 1]]);
  });
});

describe('hlr invariants catch broken outputs', () => {
  const slabScene = SCENES['box under a slab 3 m above (heightOffset defect)'].meshes;
  const good = oracle(slabScene).visible;
  const tol = meshTolerance(slabScene);
  const with_ = (...segs: number[][]) => new Float32Array([...good, ...segs.flat()]);

  it('dropping a visible segment fails completeness', () => {
    expect(check(slabScene, good.slice(4)).failed).toContain('complete');
  });
  it('drawing an occluded edge fails sound-visibility (the heightOffset defect)', () => {
    expect(check(slabScene, with_([0, 0, 1000, 0])).failed).toContain('sound-visibility');
  });
  it('a line on no mesh edge fails on-mesh-edge', () => {
    expect(check(slabScene, with_([0, 500, 1000, 500])).failed).toContain('on-mesh-edge');
  });
  it('a shifted drawing fails provenance and completeness', () => {
    const shifted = good.map((v, i) => (i % 2 === 1 ? v + 20 * tol : v));
    expect(check(slabScene, shifted).failed).toEqual(expect.arrayContaining(['on-mesh-edge', 'complete']));
  });
  it('a drawn triangulation diagonal fails sound-features', () => {
    // The slab's top-face diagonal: a mesh edge between coplanar faces.
    const f = check(slabScene, with_([-1500, -1500, 2500, 2500], [-1500, 2500, 2500, -1500]));
    expect(f.failed).toContain('sound-features');
  });
  it('non-finite numbers, zero-length segments and points outside the view fail', () => {
    expect(check(slabScene, with_([NaN, 0, 1, 1])).failed).toContain('finite');
    expect(check(slabScene, with_([5, 5, 5, 5])).failed).toContain('no-zero-length');
    expect(check(slabScene, with_([-9000, 0, -8000, 0])).failed).toContain('in-view');
  });
  it('lines cut short at both ends fail completeness even at one sample per edge (midpoints alone never see it)', () => {
    const cube = [box(0, 0, 0, 1000, 1000, 1000)];
    const full = oracle(cube).visible;
    const run = (visible: Float32Array) => checkHlr({ meshes: cube, visible, stride: 4, tol: meshTolerance(cube), caps, samples: 4 }).invariants;
    expect(run(full).filter((i) => !i.ok && i.level !== 'report').map((i) => i.name)).toEqual([]);
    // Every segment keeps only its middle 10 %: four 1 m top edges, one completeness sample each.
    const short = new Float32Array(full.length);
    for (let i = 0; i < full.length; i += 4) {
      const [a, b, c, d] = [full[i], full[i + 1], full[i + 2], full[i + 3]];
      short.set([a + 0.45 * (c - a), b + 0.45 * (d - b), c - 0.45 * (c - a), d - 0.45 * (d - b)], i);
    }
    expect(run(short).find((i) => i.name === 'complete')?.ok).toBe(false);
  });
  it('a doubled drawing passes the musts and reports its overlap', () => {
    const c = check(slabScene, new Float32Array([...good, ...good]));
    expect(c.failed).toEqual([]);
    expect(c.get('overlap-ratio')?.measured).toBe(1);
  });
});

describe('hidden-line spec: canonical form, decode, adapter', () => {
  it('the canonical segment set ignores order and direction', () => {
    const a = new Float32Array([1, 2, 3, 4, 9, 9, 0, 0, 5, 5, 5, 6]);
    const b = new Float32Array([5, 5, 5, 6, 3, 4, 1, 2, 0, 0, 9, 9]);
    expect(Array.from(canonicalSegments(a))).toEqual(Array.from(canonicalSegments(b)));
    const out = (v: Float32Array) => ({ stride: 4 as const, visible: v });
    expect(hiddenLineSpec.hash(out(a))).toBe(hiddenLineSpec.hash(out(b)));
    expect(hiddenLineSpec.hash(out(a))).not.toBe(hiddenLineSpec.hash(out(a.slice(4))));
  });

  it('decodes a fixture input with typed arrays and runs the oracle adapter through the spec', () => {
    const meshes = SCENES['single box: top outline only'].meshes;
    const input = encodeValue({ mode: 'plan', meshes });
    const decoded = hiddenLineSpec.decode({ id: 'robust/degenerate/x', input } as unknown as FixtureJson);
    expect(decoded.meshes[0].positions).toBeInstanceOf(Float32Array);
    const r = hiddenLineSpec.run(exactHlrAdapter, decoded);
    expect(r.ok && r.value.visible.length).toBe(16);
  });
});

describe('hlr invariants: whole lines removed from the incumbent drawing (the M5 gatekeeper escapes)', () => {
  // The gatekeeper's mutant: the incumbent's longest segment and every segment on its line (within 2 tol), removed.
  const withoutLongestLine = (v: Float32Array, tol: number): Float32Array => {
    const segs = Array.from({ length: v.length / 4 }, (_, i) => Array.from(v.subarray(4 * i, 4 * i + 4)));
    const len = (s: number[]) => Math.hypot(s[2] - s[0], s[3] - s[1]);
    const L = segs.reduce((m, s) => (len(s) > len(m) ? s : m), segs[0]);
    const ux = (L[2] - L[0]) / len(L), uy = (L[3] - L[1]) / len(L);
    const off = (x: number, y: number) => Math.abs((x - L[0]) * uy - (y - L[1]) * ux);
    return new Float32Array(segs.filter((s) => !(Math.abs(ux * (s[3] - s[1]) - uy * (s[2] - s[0])) < 1e-3 * len(s) && off(s[0], s[1]) <= 2 * tol && off(s[2], s[3]) <= 2 * tol)).flat());
  };
  const corpus = readFixtures('hidden-line-projection');
  const judge = (name: string) => {
    const fx = corpus.find((f) => f.id === name) as FixtureJson;
    const { meshes } = hiddenLineSpec.decode(fx);
    const tol = meshTolerance(meshes);
    const r = hiddenLineSpec.run(threeEdgeProjectionVendored, { mode: 'plan', meshes });
    if (!r.ok) throw new Error(r.reason);
    const run = (visible: Float32Array) => checkHlr({ meshes, visible, stride: 4, tol, caps, samples: 2048 }).invariants.filter((i) => !i.ok && i.level !== 'report').map((i) => i.name);
    return { own: run(r.value.visible), mutant: run(withoutLongestLine(r.value.visible, tol)) };
  };

  it("a seam three's generators leave open by 1e-13 mm is judged under the fuzzy weld: the torus's outer silhouette", () => {
    // Before: the seam ran along the outer equator, so the outline was a non-sure boundary and 80 % of the drawing went unjudged.
    const j = judge('robust/coincident/torus-2304');
    expect(j.own).toEqual([]);
    expect(j.mutant).toContain('complete');
  });

  it('a zero-area triangle on an edge does not stop it being judged: the front line of the box', () => {
    const j = judge('robust/degenerate/box-with-degenerate-triangles');
    expect(j.own).toEqual([]);
    expect(j.mutant).toContain('complete');
  });

  it('a whole line left out is wrong whatever its share of the drawing: one 12 mm ring segment of a 256-slice lathe (0.39 %)', () => {
    const j = judge('robust/coincident/lathe-256-slices');
    expect(j.own).toEqual([]);
    expect(j.mutant).toEqual(['complete-lines']); // inside the 0.5 % budget of `complete`
  });
});

describe('kit lint: the committed hidden-line-projection corpus', () => {
  const all = readFixtures('hidden-line-projection');

  it('exists, fits the strict budget and has every robust category', () => {
    expect(all.length).toBeGreaterThan(50);
    expect(all.filter((f) => f.tier === 's' || f.tier === 'm').length).toBeLessThanOrEqual(300);
    const cats = new Set(all.filter((f) => f.id.startsWith('robust/')).map((f) => f.id.split('/')[1]));
    for (const c of ['degenerate', 'collinear', 'coincident', 'near-zero', 'survey', 'crossing']) expect(cats.has(c), c).toBe(true);
  });

  it('decodes; metamorphic bases exist; scenes past 1e7 mm are may-fail float32-limit', () => {
    const ids = new Set(all.map((f) => f.id));
    const bad: string[] = [];
    for (const f of all) {
      if (f.metamorphic && !ids.has(f.metamorphic.base)) bad.push(`${f.id}: base ${f.metamorphic.base} missing`);
      const maxAbs = hiddenLineSpec.measure(hiddenLineSpec.decode(f)).maxAbs;
      if (maxAbs >= 1e7 && (f.expect !== 'may-fail' || !f.tags.includes('float32-limit'))) bad.push(`${f.id}: at ${maxAbs} mm must be may-fail + float32-limit`);
    }
    expect(bad).toEqual([]);
  });

  it('every knownDefect names an adapter id and a reference', () => {
    for (const f of all) for (const [id, ref] of Object.entries(f.knownDefect)) expect(`${id} ${ref}`).toMatch(/^\S+@\S+ (BUILD-LOG|results Q\d+ )/);
  });
});
