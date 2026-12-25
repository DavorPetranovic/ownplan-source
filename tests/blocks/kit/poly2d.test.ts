/**
 * Kit self-tests: polygon-boolean-2d invariants on hand-made outputs (design
 * 5.5: every invariant is tested here, so a kit bug cannot pass for an adapter bug).
 */
import { describe, it, expect } from 'vitest';
import type { MultiPoly, Ring } from '@core/geometry/polyTypes';
import type { BoolOp } from '@core/blocks/polygon-boolean-2d/port';
import { checkPoly2D, holeProblems, isCleanMultiPoly, pieceOverlapProblems, ringProblems, sameRegion, sampledPieceOverlaps, type Poly2DCheckInput } from './invariants/poly2d';
import { toleranceFor } from './tolerance';
import { measurePolyBool } from './specs';
import { ringSpurs, segmentDefects } from './geom/segments';

const rect = (x: number, y: number, w: number, h: number): Ring => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];
const one = (r: Ring, ...holes: Ring[]): MultiPoly => [{ outer: r, holes }];

// A = [0,10]^2, B = [5,15] x [0,10]: every op by hand.
const A = one(rect(0, 0, 10, 10));
const B = one(rect(5, 0, 10, 10));
const RIGHT: Record<BoolOp, MultiPoly> = {
  union: one(rect(0, 0, 15, 10)),
  intersection: one(rect(5, 0, 5, 10)),
  difference: one(rect(0, 0, 5, 10)),
  xor: [{ outer: rect(0, 0, 5, 10), holes: [] }, { outer: rect(10, 0, 5, 10), holes: [] }],
};

const run = (outputs: Partial<Record<BoolOp, MultiPoly | null>>, over: Partial<Poly2DCheckInput> = {}) => {
  const subject = over.subject ?? A;
  const clip = over.clip ?? B;
  const tol = toleranceFor({}, {}, measurePolyBool({ subject, clip }), false);
  return checkPoly2D({ subject, clip, outputs, tol, caps: { orientation: 'library', quantumMm: 0 }, seed: 'self-test', samples: 256, pieceSampleCap: 64, ...over });
};
const failed = (res: ReturnType<typeof run>) => res.filter((r) => !r.ok && r.level !== 'report').map((r) => r.name);

describe('kit poly2d: a correct answer passes every check', () => {
  it('hand-computed outputs for two overlapping squares', () => {
    const res = run(RIGHT, { truths: { area: { union: 150, intersection: 50, difference: 50, xor: 100 }, pieces: { xor: 2 } } });
    expect(failed(res)).toEqual([]);
    expect(res.find((r) => r.name === 'membership:union')?.measured).toMatch(/^0\/\d+$/);
    expect(Number(String(res.find((r) => r.name === 'membership:xor')?.measured).split('/')[1])).toBeGreaterThan(100); // samples were judged
    expect(res.some((r) => r.name === 'area:union+intersection=A+B')).toBe(true);
  });

  it('idempotence on A = A', () => {
    const res = run({ union: A, intersection: A, difference: [], xor: [] }, { clip: A });
    expect(failed(res)).toEqual([]);
    expect(res.filter((r) => r.name.startsWith('idempotence:')).length).toBe(4);
    expect(failed(run({ union: A, intersection: A, difference: A, xor: [] }, { clip: A }))).toContain('idempotence:difference=0');
  });

  it('a failed op (null) skips its checks and the identities that need it', () => {
    const res = run({ union: RIGHT.union, intersection: null, difference: RIGHT.difference, xor: RIGHT.xor });
    expect(failed(res)).toEqual([]);
    expect(res.some((r) => r.name.endsWith(':intersection'))).toBe(false);
  });
});

describe('kit poly2d: each defect is caught by its own check', () => {
  it('closed ring, two-point ring, zero-length edge, repeated vertex, non-finite point', () => {
    expect(ringProblems(one([[0, 0], [1, 0], [1, 1], [0, 0]]))[0]).toMatch(/closed/);
    expect(ringProblems(one([[0, 0], [1, 0]]))[0]).toMatch(/2 points/);
    expect(ringProblems(one([[0, 0], [1, 0], [1, 0], [1, 1]])).join()).toMatch(/zero-length edge/);
    expect(ringProblems(one([[0, 0], [2, 0], [1, 1], [2, 0], [2, 2]])).join()).toMatch(/repeated vertex/);
    expect(ringProblems(one([[0, 0], [NaN, 0], [1, 1]])).join()).toMatch(/non-finite/);
    expect(failed(run({ ...RIGHT, union: one([[0, 0], [15, 0], [15, 10], [0, 10], [0, 0]]) }))).toContain('valid-rings:union');
  });

  it('self-intersecting output (bow-tie) fails simple', () => {
    expect(failed(run({ ...RIGHT, intersection: one([[5, 0], [10, 10], [10, 0], [5, 10]]) }))).toContain('simple:intersection');
  });

  it('a hole outside its outer, or larger than it', () => {
    expect(holeProblems(one(rect(0, 0, 10, 10), rect(20, 20, 1, 1)), 1e-6)[0]).toMatch(/outside its outer/);
    expect(holeProblems(one(rect(0, 0, 10, 10), rect(2, 2, 2, 2)), 1e-6)).toEqual([]);
    expect(holeProblems(one(rect(0, 0, 10, 10), rect(9, 9, 2, 2)), 1e-6)[0]).toMatch(/outside its outer/); // straddles the outer
  });

  it('a hole nested in another hole (an island encoded as a hole) fails holes-inside; holes touching at a vertex do not', () => {
    expect(holeProblems(one(rect(0, 0, 30, 30), rect(5, 5, 20, 20), rect(10, 10, 10, 10)), 1e-6)[0]).toMatch(/inside hole h1/);
    expect(holeProblems(one(rect(0, 0, 30, 30), rect(5, 5, 5, 5), rect(10, 10, 5, 5)), 1e-6)).toEqual([]);
    // Island in a hole of a frame, union with a far square: right as two pieces, wrong as one piece with a nested hole.
    const frame = { outer: rect(0, 0, 30, 30), holes: [[...rect(5, 5, 20, 20)].reverse()] };
    const island = { outer: rect(10, 10, 10, 10), holes: [] };
    const far = one(rect(50, 0, 5, 5));
    const nested: MultiPoly = [{ outer: frame.outer, holes: [frame.holes[0], [...island.outer].reverse()] }, ...far];
    const over = { subject: [frame, island], clip: far };
    expect(failed(run({ union: [frame, island, ...far] }, over))).toEqual([]);
    expect(failed(run({ union: nested }, over))).toContain('holes-inside:union');
  });

  it('overlapping output pieces: by a vertex inside, by an edge midpoint or by samples when every vertex is on a boundary', () => {
    const lap: MultiPoly = [{ outer: rect(0, 0, 10, 10), holes: [] }, { outer: rect(5, 5, 10, 10), holes: [] }];
    expect(pieceOverlapProblems(lap, 1e-6).length).toBeGreaterThan(0);
    const strip: MultiPoly = [{ outer: rect(0, 0, 10, 10), holes: [] }, { outer: rect(5, 0, 10, 10), holes: [] }];
    expect(pieceOverlapProblems(strip, 1e-6)[0]).toMatch(/edge midpoint/); // vertices all on the other's boundary
    expect(sampledPieceOverlaps(strip, 1e-6, 't')).toBeGreaterThan(0);
    // Two 45 deg wall bands (6200 x 200) overlapping 200 mm at their ends: every vertex of each lies on the
    // other's boundary, and the 16 samples per piece bbox (4.5 m square) miss the 200 x 200 overlap.
    const c = Math.SQRT1_2;
    const band = (x0: number): Ring => rect(x0, -100, 6200, 200).map(([x, y]) => [x * c - y * c, x * c + y * c] as [number, number]);
    const bands: MultiPoly = [{ outer: band(-100), holes: [] }, { outer: band(5900), holes: [] }];
    expect(pieceOverlapProblems(bands, 1e-6).length).toBeGreaterThan(0);
    expect(isCleanMultiPoly(bands, 1e-6)).toBe(false);
    expect(isCleanMultiPoly(strip, 1e-6)).toBe(false);
    expect(isCleanMultiPoly([{ outer: rect(0, 0, 1, 1), holes: [] }, { outer: rect(1, 0, 1, 1), holes: [] }], 1e-6)).toBe(true); // sharing an edge is fine
    expect(failed(run({ ...RIGHT, union: lap }))).toEqual(expect.arrayContaining(['pieces-disjoint:union']));
  });

  it('wrong areas break the identities and the truths', () => {
    const bad = run({ ...RIGHT, union: one(rect(0, 0, 16, 10)) }, { truths: { area: { union: 150 } } });
    expect(failed(bad)).toEqual(expect.arrayContaining(['area:xor=union-intersection', 'area:union+intersection=A+B', 'truth:area:union']));
    expect(failed(run(RIGHT, { truths: { pieces: { xor: 1 } } }))).toContain('truth:pieces:xor');
  });

  it('an output vertex off every input boundary fails on-input-boundary (a 1 um drift included)', () => {
    expect(failed(run({ ...RIGHT, union: one([[0, 0], [15, 0], [15, 10], [7, 11], [0, 10]]) }))).toContain('on-input-boundary:union');
    const drift = one(rect(0, 0, 15, 10).map(([x, y]) => [x + 1e-3, y] as [number, number]));
    expect(failed(run({ ...RIGHT, union: drift }))).toEqual(['on-input-boundary:union', 'membership:union']); // the boundary samples see it too
    expect(failed(run({ ...RIGHT, union: drift }, { boundarySamples: false }))).toEqual(['on-input-boundary:union']);
    // Inserted collinear vertices are still on the boundary.
    expect(failed(run({ ...RIGHT, union: one([[0, 0], [5, 0], [15, 0], [15, 10], [0, 10]]) }))).toEqual([]);
  });

  it('the membership oracle catches a wrong region of the right area', () => {
    // difference answered with the right-hand half instead of the left: same area, wrong place.
    const res = run({ ...RIGHT, difference: one(rect(10, 0, 5, 10)) });
    expect(failed(res)).toContain('membership:difference');
    expect(failed(res)).not.toContain('area:difference+intersection=A');
  });

  it('membership samples just off every edge: a 120 mm error beside a 2e7 mm strip cannot pass', () => {
    // A 60 m wall band cut by a 900 mm opening strip 2e7 mm long (the shape wall/mesh.ts intersectRings sees); the
    // difference answered with the opening moved 120 mm along the wall: same area, every vertex on an input edge, so
    // only membership can see it, and seeded samples over a 6e4 x 2e7 mm bbox and 16 per piece bbox do not land in
    // the two 120 x 240 mm regions.
    const band = one(rect(0, 0, 60000, 240));
    const strip = one(rect(20000, -1e7, 900, 2e7));
    const pieces = (...rs: Ring[]): MultiPoly => rs.map((outer) => ({ outer, holes: [] }));
    const right: Record<BoolOp, MultiPoly> = {
      union: one([[0, 0], [20000, 0], [20000, -1e7], [20900, -1e7], [20900, 0], [60000, 0], [60000, 240], [20900, 240], [20900, 1e7], [20000, 1e7], [20000, 240], [0, 240]]),
      intersection: one(rect(20000, 0, 900, 240)),
      difference: pieces(rect(0, 0, 20000, 240), rect(20900, 0, 39100, 240)),
      xor: pieces(rect(0, 0, 20000, 240), rect(20900, 0, 39100, 240), rect(20000, -1e7, 900, 1e7), rect(20000, 240, 900, 1e7 - 240)),
    };
    const moved = pieces(rect(0, 0, 20120, 240), rect(21020, 0, 38980, 240));
    const over = { subject: band, clip: strip };
    expect(failed(run(right, over))).toEqual([]);
    expect(failed(run({ ...right, difference: moved }, { ...over, boundarySamples: false }))).toEqual([]); // the blind spot
    expect(failed(run({ ...right, difference: moved }, over))).toEqual(['membership:difference']);
  });

  it('invalid input: membership is reported, not judged', () => {
    const res = run({ ...RIGHT, difference: one(rect(10, 0, 5, 10)) }, { membership: 'report' });
    expect(failed(res)).not.toContain('membership:difference');
    expect(res.find((r) => r.name === 'membership-even-odd:difference')?.level).toBe('report');
  });

  it('contracts apply only when claimed: orientation normalized, quantum grid', () => {
    const cwUnion = one([...rect(0, 0, 15, 10)].reverse());
    expect(failed(run({ ...RIGHT, union: cwUnion }))).toEqual([]);
    expect(failed(run({ ...RIGHT, union: cwUnion }, { caps: { orientation: 'normalized', quantumMm: 0 } }))).toContain('orientation:union');
    // A CW sliver far below the tolerance (mean width 1e-9 mm) has no measurable orientation: reported, not judged.
    const sliver = one([[5, 5], [5 + 1e-9, 5 + 1e-9], [10, 5]]);
    const withSliver = run({ ...RIGHT, intersection: sliver }, { caps: { orientation: 'normalized', quantumMm: 0 } });
    expect(withSliver.find((r) => r.name === 'orientation:intersection')?.ok).toBe(true);
    expect(withSliver.find((r) => r.name === 'orientation-sub-tolerance-rings:intersection')?.measured).toBe(1);
    // The same winding on a ring 10 tol wide is judged.
    const thin = one([[5, 5], [5, 5 + 1e-5], [10, 5 + 1e-5], [10, 5]]);
    expect(run({ ...RIGHT, intersection: thin }, { caps: { orientation: 'normalized', quantumMm: 0 } }).find((r) => r.name === 'orientation:intersection')?.ok).toBe(false);
    const off = one([[0, 0], [15, 0], [15, 10.3], [0, 10.3]]);
    const q = run({ union: off }, { caps: { orientation: 'library', quantumMm: 0.25 } });
    expect(q.find((r) => r.name === 'quantum-grid:union')?.ok).toBe(false);
    expect(run({ union: RIGHT.union }, { caps: { orientation: 'library', quantumMm: 0.25 } }).find((r) => r.name === 'quantum-grid:union')?.ok).toBe(true);
  });

  it('inputs the kit cannot measure skip the |A| / |B| identities but keep membership', () => {
    const overlapping: MultiPoly = [{ outer: rect(0, 0, 10, 10), holes: [] }, { outer: rect(5, 0, 10, 10), holes: [] }];
    const res = run({ union: one(rect(0, 0, 15, 10)) }, { subject: overlapping, clip: [] });
    expect(failed(res)).toEqual([]);
    expect(res.some((r) => r.name === 'area:union+intersection=A+B')).toBe(false);
    expect(res.find((r) => r.name === 'area:inputs-measurable')?.measured).toBe('-B');
    expect(failed(run({ union: one(rect(0, 0, 10, 10)) }, { subject: overlapping, clip: [] }))).toContain('membership:union');
  });
});

describe('kit poly2d: zero-width spurs within tolerance (M1F open issue 7)', () => {
  // A 10 m square with a slit 1,224 mm long and 1.6e-9 mm wide along an input edge (clipper2-wasm's shape on
  // fuzz-rooms-5eed03-2 before M1F task 1): in along y = 5000 to x = 8776, back to 1.6e-9 mm above where it left.
  const spur: Ring = [[0, 0], [10000, 0], [10000, 5000], [8776, 5000], [10000, 5000 + 1.6e-9], [10000, 10000], [0, 10000]];
  const square = one(rect(0, 0, 10000, 10000));
  const lowerHalf = one(rect(0, 0, 10000, 5000)); // its top edge is the slit's input edge

  it('a near-collinear fold-back is a spur; segmentDefects alone (exact collinearity) never saw it', () => {
    const d = segmentDefects(one(spur), 1e-6);
    expect([...d.crossings, ...d.overlaps, ...d.selfTouches]).toEqual([]); // the old blind spot
    expect(ringSpurs(one(spur), 1e-6)).toEqual([expect.stringMatching(/^p0r0v3 \(1224 mm long, 1\.6e-9 mm wide\)$/)]);
    // The union of the square with its lower half, answered with the slit: every vertex on an input edge, the right
    // region and area, so only `simple` can see it.
    expect(failed(run({ union: square }, { subject: square, clip: lowerHalf }))).toEqual([]);
    const res = run({ union: one(spur) }, { subject: square, clip: lowerHalf });
    expect(failed(res)).toEqual(['simple:union']);
    expect(res.find((r) => r.name === 'simple:union')?.detail).toMatch(/^spur p0r0v3/);
  });

  it('an exact fold-back stays an overlap (not counted twice); a sharp wedge, a sub-tolerance sliver ring and a spur within 2 tol are not spurs', () => {
    const exact: Ring = [[0, 0], [10000, 0], [10000, 5000], [11224, 5000], [10000, 5000], [10000, 10000], [0, 10000]];
    expect(segmentDefects(one(exact), 1e-6).overlaps.length).toBeGreaterThan(0);
    expect(ringSpurs(one(exact), 1e-6)).toEqual([]);
    expect(ringSpurs(one([[0, 0], [1000, 0], [0, 1]]), 1e-6)).toEqual([]); // 1 mm wide at its open end
    expect(ringSpurs(one([[5, 5], [5 + 1e-9, 5 + 1e-9], [10, 5]]), 1e-6)).toEqual([]); // the whole ring is narrower than tol
    const tiny: Ring = [[0, 0], [10000, 0], [10000, 5000], [10000 + 1.5e-6, 5000], [10000, 5000 + 1e-12], [10000, 10000], [0, 10000]];
    expect(ringSpurs(one(tiny), 1e-6)).toEqual([]); // 1.5e-6 mm long: within 2 tol, a vertex-scale notch
  });
});

describe('kit poly2d: sameRegion (metamorphic relation)', () => {
  it('samples just off every edge: the band pieces moved 120 mm along the wall beside a 2e7 mm strip cannot pass', () => {
    // The membership self-test's shape (a 60 m wall band and a 900 mm x 2e7 mm opening strip): the xor, and the same
    // xor with its two band pieces moved 120 mm along the wall. Same area; the 2e7 mm strip pieces stretch the joint
    // bbox, so uniform and per-piece samples do not land in the two 120 x 240 mm regions.
    const pieces = (...rs: Ring[]): MultiPoly => rs.map((outer) => ({ outer, holes: [] }));
    const strips = [rect(20000, -1e7, 900, 1e7), rect(20000, 240, 900, 1e7 - 240)];
    const xor = pieces(rect(0, 0, 20000, 240), rect(20900, 0, 39100, 240), ...strips);
    const moved = pieces(rect(0, 0, 20120, 240), rect(21020, 0, 38980, 240), ...strips);
    const bad = (r: ReturnType<typeof sameRegion>) => r.filter((i) => !i.ok && i.level !== 'report').map((i) => i.name);
    expect(bad(sameRegion('m', xor, xor, 1e-6, 1e-3, 's'))).toEqual([]);
    expect(bad(sameRegion('m', xor, moved, 1e-6, 1e-3, 's', 256, 64, { boundarySamples: false }))).toEqual([]); // the blind spot
    expect(bad(sameRegion('m', xor, moved, 1e-6, 1e-3, 's'))).toEqual(['m:membership']);
  });

  it('the same region in another encoding passes; a shifted one fails; a sub-tolerance sliver does not count', () => {
    const shifted = [...rect(0, 0, 15, 10).slice(1), rect(0, 0, 15, 10)[0]];
    expect(sameRegion('m', RIGHT.union, one(shifted), 1e-6, 1e-3, 's').filter((r) => !r.ok && r.level !== 'report')).toEqual([]);
    expect(sameRegion('m', RIGHT.union, one(rect(1, 0, 15, 10)), 1e-6, 1e-3, 's').filter((r) => !r.ok).map((r) => r.name)).toEqual(['m:membership']); // same area, moved
    expect(sameRegion('m', RIGHT.union, one(rect(0, 0, 16, 10)), 1e-6, 1e-3, 's').filter((r) => !r.ok).map((r) => r.name)).toEqual(['m:membership', 'm:area']);
    // Two pieces vs one piece joined by a 1e-13 sliver along y = 0: same region within tolerance.
    const joined = one([[0, 0], [15, 0], [15, 10], [10, 10], [10, 1e-13], [5, 1e-13], [5, 10], [0, 10]]);
    const res = sameRegion('m', RIGHT.xor, joined, 1e-6, 1e-3, 's');
    expect(res.filter((r) => !r.ok && r.level !== 'report')).toEqual([]);
    expect(Number(res.find((r) => r.name === 'm:hausdorff')?.measured)).toBeGreaterThan(1); // why Hausdorff is report-only
  });
});
