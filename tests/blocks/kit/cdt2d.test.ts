/**
 * Kit self-tests for terrain-tin-cdt (design section 5.5): the face oracle
 * (geom/pslg.ts) and every invariant of invariants/cdt2d.ts on hand-made
 * cases, so a kit bug cannot be mistaken for an adapter bug. Each invariant
 * is shown to pass on a correct triangulation and to catch a broken one.
 */
import { describe, it, expect } from 'vitest';
import type { Vec2 } from '@core/geometry/vec2';
import type { Cdt2DInput, Cdt2DOutput } from '@core/blocks/terrain-tin-cdt/port';
import { cdt2dAdapter } from '@core/blocks/terrain-tin-cdt/cdt2d';
import { arrangementOf, convexHull, ringAreaRel } from './geom/pslg';
import { checkCdt2D, type CdtTruths } from './invariants/cdt2d';
import { cdt2DSpec, decodeCdt } from './specs/cdt2D';
import { toleranceFor } from './tolerance';
import type { InvariantResult } from './port-spec';

const ring = (start: number, n: number): [number, number][] => Array.from({ length: n }, (_, i) => [start + i, start + ((i + 1) % n)]);
const sq: Vec2[] = [
  [0, 0],
  [10, 0],
  [10, 10],
  [0, 10],
];
const hole: Vec2[] = [
  [4, 4],
  [6, 4],
  [6, 6],
  [4, 6],
];

const cdt = (input: Cdt2DInput): Cdt2DOutput => {
  const r = cdt2dAdapter.triangulate(input);
  if (!r.ok) throw new Error(r.reason);
  return r.value;
};
const tolOf = (input: Cdt2DInput) => toleranceFor({}, {}, cdt2DSpec.measure(input), false);
const failed = (res: InvariantResult[]): string[] => res.filter((r) => !r.ok && r.level !== 'report').map((r) => r.name);
const check = (input: Cdt2DInput, out: Cdt2DOutput, opts: { caps?: { dropsHoleInteriors?: boolean }; truths?: CdtTruths } = {}) =>
  checkCdt2D({ input, out, tol: tolOf(input), caps: opts.caps ?? {}, truths: opts.truths, seed: 'self-test', samples: 512 });

describe('kit pslg: faces and crossing depth of the constraint arrangement', () => {
  it('a square: the inside is depth 1, the outside 0', () => {
    const a = arrangementOf(sq, ring(0, 4), 1e-9);
    expect(a.oddArea).toBeCloseTo(100, 12);
    expect(a.depthAt([5, 5])).toBe(1);
    expect(a.depthAt([15, 5])).toBe(0);
    expect(a.depthAt([-1, -1])).toBe(0);
  });

  it('a hole inside is depth 2 (dropped), as cdt2d exterior:false drops it', () => {
    const a = arrangementOf([...sq, ...hole], [...ring(0, 4), ...ring(4, 4)], 1e-9);
    expect(a.oddArea).toBeCloseTo(96, 12);
    expect(a.depthAt([5, 5])).toBe(2);
    expect(a.depthAt([2, 2])).toBe(1);
  });

  it('a closed contour inside also flips the side (its inside is depth 2)', () => {
    const cc: Vec2[] = [
      [3, 3],
      [7, 3],
      [7, 7],
      [3, 7],
    ];
    const a = arrangementOf([...sq, ...cc], [...ring(0, 4), ...ring(4, 4)], 1e-9);
    expect(a.depthAt([5, 5])).toBe(2);
    expect(a.oddArea).toBeCloseTo(84, 12);
  });

  it('a hole sharing an edge with the boundary is depth 1 (kept), one touching at a vertex depth 2', () => {
    const shares = arrangementOf([...sq, [5, 3]], [...ring(0, 4), [0, 4], [4, 1]], 1e-9);
    expect(shares.depthAt([5, 1])).toBe(1);
    expect(shares.oddArea).toBeCloseTo(100, 12);
    const touches = arrangementOf([...sq, [3, 1], [1, 3]], [...ring(0, 4), [0, 4], [4, 5], [5, 0]], 1e-9);
    expect(touches.depthAt([1.2, 1.2])).toBe(2);
    expect(touches.oddArea).toBeCloseTo(100 - 4, 12);
  });

  it('an island inside a hole is depth 3 (kept), a contour from boundary to boundary splits without flipping', () => {
    const island: Vec2[] = [
      [4.5, 4.5],
      [5.5, 4.5],
      [5.5, 5.5],
      [4.5, 5.5],
    ];
    const a = arrangementOf([...sq, ...hole, ...island], [...ring(0, 4), ...ring(4, 4), ...ring(8, 4)], 1e-9);
    expect(a.depthAt([5, 5])).toBe(3);
    expect(a.oddArea).toBeCloseTo(100 - 4 + 1, 12);
    const split = arrangementOf([[0, 0], [5, 0], [10, 0], [10, 10], [5, 10], [0, 10]], [...ring(0, 6), [1, 4]], 1e-9);
    expect(split.depthAt([2, 5])).toBe(1);
    expect(split.depthAt([8, 5])).toBe(1);
    expect(split.oddArea).toBeCloseTo(100, 12);
  });

  it('nodes a T-junction and a crossing; open polylines enclose nothing; a concave notch is outside', () => {
    const t = arrangementOf([...sq, [5, 0], [5, 5]], [...ring(0, 4), [4, 5]], 1e-9);
    expect(t.chains[0].length).toBe(2); // edge 0-1 split at (5, 0)
    expect(t.oddArea).toBeCloseTo(100, 12);
    const x = arrangementOf([...sq, [2, 2], [8, 8], [2, 8], [8, 2]], [...ring(0, 4), [4, 5], [6, 7]], 1e-9);
    expect(x.crossings).toBe(1);
    expect(x.crossingPoints[0][0]).toBeCloseTo(5, 12);
    expect(x.oddArea).toBeCloseTo(100, 12);
    const open = arrangementOf([[0, 0], [1, 0], [2, 1]], [[0, 1], [1, 2]], 1e-9);
    expect(open.oddArea).toBe(0);
    const L: Vec2[] = [[0, 0], [10, 0], [10, 4], [4, 4], [4, 10], [0, 10]];
    const l = arrangementOf(L, ring(0, 6), 1e-9);
    expect(l.oddArea).toBeCloseTo(64, 12);
    expect(l.depthAt([8, 8])).toBe(0);
    expect(l.depthAt([2, 8])).toBe(1);
  });

  it('convex hull: counterclockwise, collinear points dropped', () => {
    const h = convexHull([[0, 0], [1, 0], [2, 0], [2, 2], [0, 2], [1, 1]]);
    expect(h.length).toBe(4);
    expect(ringAreaRel(h)).toBe(4);
  });
});

const holeIn: Cdt2DInput = { points: [...sq, ...hole, [2, 8], [8, 2]], edges: [...ring(0, 4), ...ring(4, 4)], delaunay: true, exterior: 'drop' };

describe('kit cdt2d invariants', () => {

  it('cdt2d passes on a square with a hole and two spot points (drop) and on its hull (keep)', () => {
    const out = cdt(holeIn);
    expect(failed(check(holeIn, out, { truths: { area: 96 } }))).toEqual([]);
    const keep = { ...holeIn, exterior: 'keep' as const };
    expect(failed(check(keep, cdt(keep), { truths: { area: 100 } }))).toEqual([]);
  });

  it('an empty result passes only when the domain is empty (collinear points, fewer than 3)', () => {
    const line: Cdt2DInput = { points: [[0, 0], [1, 0], [2, 0]], edges: [], delaunay: true, exterior: 'keep' };
    expect(failed(check(line, { triangles: [] }))).toEqual([]);
    expect(failed(check(holeIn, { triangles: [] }))).toContain('area');
  });

  it('catches a missing triangle, a reversed one, a duplicate and an index out of range', () => {
    const out = cdt(holeIn);
    expect(failed(check(holeIn, { triangles: out.triangles.slice(1) }))).toEqual(expect.arrayContaining(['area', 'coverage']));
    const rev = out.triangles.map((t, i) => (i === 0 ? ([t[0], t[2], t[1]] as [number, number, number]) : t));
    expect(failed(check(holeIn, { triangles: rev }))).toContain('ccw');
    expect(failed(check(holeIn, { triangles: [...out.triangles, out.triangles[0]] }))).toEqual(expect.arrayContaining(['duplicate-triangles', 'edge-manifold']));
    expect(failed(check(holeIn, { triangles: [[0, 1, 99]] }))).toEqual(['indices']);
  });

  it('catches a missing triangle below the area tolerance (a 1 mm feature at survey offsets)', () => {
    const o: Vec2 = [3e8, 6.25e9];
    const at = (p: Vec2): Vec2 => [p[0] + o[0], p[1] + o[1]];
    const site: Vec2[] = [[0, 0], [50_000, 0], [50_000, 30_000], [0, 30_000]];
    const feature: Vec2[] = [[10_000, 10_000], [10_001, 10_000], [10_000, 10_001]];
    const input: Cdt2DInput = { points: [...site, ...feature].map(at), edges: ring(0, 4), delaunay: true, exterior: 'drop' };
    const out = cdt(input);
    expect(failed(check(input, out))).toEqual([]);
    const tiny = out.triangles.findIndex((t) => t.every((i) => i >= 4));
    expect(tiny).toBeGreaterThanOrEqual(0);
    const res = check(input, { triangles: out.triangles.filter((_, i) => i !== tiny) });
    // 0.5 mm2 is far below the area tolerance here, so only the rim check sees the gap.
    expect(failed(res)).toEqual(['boundary-edges']);
    const keep = { ...input, exterior: 'keep' as const };
    const kout = cdt(keep);
    expect(failed(check(keep, kout))).toEqual([]);
    expect(failed(check(keep, { triangles: kout.triangles.filter((t) => !t.every((i) => i >= 4)) }))).toEqual(['boundary-edges']);
  });

  it('catches a triangle outside the drop domain (inside the hole)', () => {
    const out = cdt(holeIn);
    const extra: [number, number, number] = [4, 5, 6];
    expect(failed(check(holeIn, { triangles: [...out.triangles, extra] }))).toEqual(expect.arrayContaining(['centroids-in-domain', 'area']));
  });

  it('catches a missing constraint and a non-Delaunay edge', () => {
    // A thin rhombus: the short diagonal is the Delaunay one; as a constraint, the long one must be kept.
    const pts: Vec2[] = [[0, 0], [10, -1], [20, 0], [10, 1]];
    const free: Cdt2DInput = { points: pts, edges: ring(0, 4), delaunay: true, exterior: 'drop' };
    const longDiag: [number, number, number][] = [
      [0, 1, 2],
      [0, 2, 3],
    ];
    const shortDiag = cdt(free);
    expect(failed(check(free, shortDiag))).toEqual([]);
    expect(failed(check(free, { triangles: longDiag }))).toEqual(['delaunay']);
    const constrained: Cdt2DInput = { ...free, edges: [...ring(0, 4), [0, 2]] };
    expect(failed(check(constrained, cdt(constrained)))).toEqual([]);
    expect(failed(check(constrained, shortDiag))).toEqual(['constraints-present']);
  });

  it('catches an unused input vertex and an added point that is not a crossing', () => {
    const withSpot: Cdt2DInput = { points: [...sq, [3, 3]], edges: ring(0, 4), delaunay: true, exterior: 'drop' };
    const noSpot = cdt({ ...withSpot, points: sq });
    expect(failed(check(withSpot, noSpot))).toContain('vertices-used');
    const added: Cdt2DOutput = { triangles: noSpot.triangles, added: [[3, 3]] };
    expect(failed(check({ ...withSpot, points: sq }, added))).toContain('added-on-crossings');
  });

  it('accepts a chain through a T-junction vertex and through an added crossing point', () => {
    // Vertex 4 lies on edge 0-1: the constraint is present as 0-4-1.
    const t: Cdt2DInput = { points: [...sq, [5, 0], [5, 5]], edges: [...ring(0, 4), [4, 5]], delaunay: true, exterior: 'drop' };
    const conformed = cdt({ ...t, edges: [[0, 4], [4, 1], [1, 2], [2, 3], [3, 0], [4, 5]] });
    expect(failed(check(t, conformed))).toEqual([]);
    // Two crossing diagonals resolved with an added point 8 = (5, 5).
    const x: Cdt2DInput = { points: [...sq, [2, 2], [8, 8], [2, 8], [8, 2]], edges: [...ring(0, 4), [4, 5], [6, 7]], delaunay: true, exterior: 'drop' };
    const noded = cdt({ ...x, points: [...x.points, [5, 5]], edges: [...ring(0, 4), [4, 8], [8, 5], [6, 8], [8, 7]] });
    expect(failed(check(x, { triangles: noded.triangles, added: [[5, 5]] }))).toEqual([]);
    // cdt2d itself answers ok on the crossing and drops one of the two: wrong.
    expect(failed(check(x, cdt(x)))).toContain('constraints-present');
  });

  it('a constraint running past the boundary is needed only inside the drop domain', () => {
    // Contour 4-5 crosses the left and right boundary edges at added points 6 = (0, 2) and 7 = (10, 2).
    const past: Cdt2DInput = { points: [...sq, [-2, 2], [12, 2]], edges: [...ring(0, 4), [4, 5]], delaunay: true, exterior: 'drop' };
    const resolvedIn: Cdt2DInput = { points: [...sq, [-2, 2], [12, 2], [0, 2], [10, 2]], edges: [[0, 1], [1, 7], [7, 2], [2, 3], [3, 6], [6, 0], [6, 7]], delaunay: true, exterior: 'drop' };
    const resolved = cdt(resolvedIn);
    expect(failed(check(past, { triangles: resolved.triangles, added: [[0, 2], [10, 2]] }))).toEqual([]);
    // A triangulation of the square without the inside stretch 6-7: the contour is missing where the domain needs it.
    const withoutContour: [number, number, number][] = [
      [0, 1, 7],
      [0, 7, 2],
      [0, 2, 6],
      [6, 2, 3],
    ];
    expect(failed(check(past, { triangles: withoutContour, added: [[0, 2], [10, 2]] }))).toContain('constraints-present');
  });

  it('holes-dropped is a contract: it applies only when the adapter claims dropsHoleInteriors', () => {
    // The hole shares the boundary edge 0-1, so cdt2d keeps its inside (depth 1); the app's centroid filter drops it.
    const shares: Cdt2DInput = { points: [...sq, [5, 3]], edges: [...ring(0, 4), [0, 4], [4, 1]], delaunay: true, exterior: 'drop' };
    const out = cdt(shares);
    const truths = { holes: [[0, 1, 4]] };
    expect(failed(check(shares, out, { truths }))).toEqual([]);
    expect(failed(check(shares, out, { truths, caps: { dropsHoleInteriors: true } }))).toEqual(['holes-dropped']);
  });

  it('measures in the local frame: the same case at survey offsets passes with the same area', () => {
    const off = (p: Vec2): Vec2 => [p[0] * 1000 + 3e8, p[1] * 1000 + 6.25e9];
    const far: Cdt2DInput = { ...holeIn, points: holeIn.points.map(off) };
    const res = check(far, cdt(far), { truths: { area: 96e6 } });
    expect(failed(res)).toEqual([]);
  });
});

describe('kit cdt2D spec', () => {
  it('decodes the port input and rejects malformed or out-of-range input', () => {
    const fx = { id: 'robust/degenerate/x', input: { points: [[0, 0], [1, 0], [0, 1]], edges: [[0, 1]], delaunay: true, exterior: 'drop' } };
    expect(decodeCdt(fx).edges).toEqual([[0, 1]]);
    expect(() => decodeCdt({ ...fx, input: { ...fx.input, edges: [[0, 3]] } })).toThrow(/indices in range/);
    expect(() => decodeCdt({ ...fx, input: { ...fx.input, exterior: 'inside' } })).toThrow();
  });

  it('compare is 0 for the same triangles (any order) and positive for a flipped diagonal', () => {
    const pts: Vec2[] = [[0, 0], [10, 0], [10, 10], [0, 10]];
    const a = { points: pts, triangles: [[0, 1, 2], [0, 2, 3]] as [number, number, number][] };
    const b = { points: pts, triangles: [[2, 3, 0], [1, 2, 0]] as [number, number, number][] };
    const c = { points: pts, triangles: [[0, 1, 3], [1, 2, 3]] as [number, number, number][] };
    const tol = toleranceFor({}, {}, { maxAbs: 10, perimeterMm: 40, surfaceAreaMm2: 0 }, false);
    expect(cdt2DSpec.compare(a, b, tol).distanceMm).toBe(0);
    expect(cdt2DSpec.compare(a, c, tol).distanceMm).toBeGreaterThan(1);
  });

  it('metamorphic copies: a relabelled, reversed or rotated input gives the same area and triangle count', () => {
    const tol = tolOf(holeIn);
    const run = (i: Cdt2DInput) => {
      const r = cdt2DSpec.run(cdt2dAdapter, i);
      if (!r.ok) throw new Error(r.reason);
      return r.value;
    };
    const base = run(holeIn);
    for (const t of [{ kind: 'ring-shift', by: 3 }, { kind: 'ring-reverse' }, { kind: 'shuffle-pieces', seed: 7 }, { kind: 'rotate90', k: 1 }, { kind: 'mirror-x' }, { kind: 'scale', s: 1000 }] as const) {
      const copyIn = cdt2DSpec.metamorphic!.input(holeIn, t);
      const copy = run(copyIn);
      expect(failed(checkCdt2D({ input: copyIn, out: copy, tol: tolOf(copyIn), caps: {}, seed: 's', samples: 256 }))).toEqual([]);
      expect(failed(cdt2DSpec.metamorphic!.relate(base, copy, t, tol, tolOf(copyIn)))).toEqual([]);
    }
    const wrong = { ...base, triangles: base.triangles.slice(1) };
    expect(failed(cdt2DSpec.metamorphic!.relate(base, wrong, { kind: 'ring-reverse' }, tol, tol))).toEqual(expect.arrayContaining(['metamorphic:area', 'metamorphic:triangles']));
  });
});
