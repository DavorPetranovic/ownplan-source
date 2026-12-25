/**
 * Kit self-tests for polygon-triangulation-2d (design 5.5): every tri2d
 * invariant against hand-made right and wrong triangulations, so a kit bug
 * cannot be mistaken for an adapter bug. earcut is called directly (the
 * production adapter's library) only to obtain known-good outputs and to pin
 * the catalog's door finding.
 */
import { describe, it, expect } from 'vitest';
import earcut from 'earcut';
import type { Vec2 } from '@core/geometry/vec2';
import { earcutAdapter } from '@core/blocks/polygon-triangulation-2d/earcut';
import { checkTri2D, holeTouchesOuter, regionProblems, triDistance } from './invariants/tri2d';
import { flatOf, ringsOf, transformTri, triangulation2DSpec as spec } from './specs/triangulation2D';
import { toleranceFor } from './tolerance';
import type { InvariantResult } from './port-spec';
import { readFixtures } from './load';

const sq = (x: number, y: number, w: number, h: number): Vec2[] => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];
const cw = (r: Vec2[]): Vec2[] => [...r].reverse();

const check = (rings: Vec2[][], tris: ArrayLike<number>, opts: { winding?: string; area?: number; invalid?: boolean; seed?: string } = {}): InvariantResult[] => {
  const input = flatOf(rings);
  const tol = toleranceFor({}, {}, spec.measure(input), false);
  return checkTri2D({
    coords: input.coords,
    holeStarts: input.holeStarts,
    tris,
    tol,
    caps: { winding: opts.winding },
    truths: opts.area === undefined ? {} : { area: opts.area },
    seed: opts.seed ?? 'self-test',
    samples: 512,
    edgeSampleCap: 256,
    region: opts.invalid ? 'report' : 'must',
  });
};
const failed = (res: InvariantResult[]): string[] => res.filter((r) => !r.ok && r.level !== 'report').map((r) => r.name);
const reported = (res: InvariantResult[], name: string): InvariantResult | undefined => res.find((r) => r.name === name && r.level === 'report');
const ear = (rings: Vec2[][]): number[] => {
  const f = flatOf(rings);
  return earcut(f.coords, f.holeStarts, 2);
};

const SQUARE = [sq(0, 0, 10, 10)];
const FRAME = [sq(0, 0, 10, 10), cw(sq(3, 3, 4, 4))];

describe('kit tri2d: invariants on right answers', () => {
  it('earcut on a square and on a frame passes every must and the ccw contract', () => {
    expect(failed(check(SQUARE, ear(SQUARE), { winding: 'ccw', area: 100 }))).toEqual([]);
    expect(failed(check(FRAME, ear(FRAME), { winding: 'ccw', area: 84 }))).toEqual([]);
  });

  it('is translation-safe: the frame at MGA-scale offsets (3e8, 6.25e9) still passes', () => {
    const far = FRAME.map((r) => r.map((p) => [p[0] + 3e8, p[1] + 6.25e9] as Vec2));
    expect(failed(check(far, ear(far), { winding: 'ccw', area: 84 }))).toEqual([]);
  });

  it('two different valid triangulations of one region are 0 apart; a missing triangle is not', () => {
    const f = flatOf(SQUARE);
    expect(triDistance(f.coords, f.holeStarts, [0, 1, 2, 0, 2, 3], [0, 1, 3, 1, 2, 3])).toBe(0);
    expect(triDistance(f.coords, f.holeStarts, [0, 1, 2, 0, 2, 3], [0, 1, 2])).toBeGreaterThan(1);
    expect(spec.compare([0, 1, 2, 0, 2, 3], [0, 1, 3, 1, 2, 3], toleranceFor({}, {}, spec.measure(f), false), f).distanceMm).toBe(0);
  });

  it('a hole touching its outer is measurable; flatOf and ringsOf are inverse', () => {
    const notch = [sq(0, 0, 10, 2), cw(sq(3, 0, 2, 2))];
    expect(regionProblems(notch, 1e-6)).toEqual([]);
    expect(holeTouchesOuter(notch, 1e-6)).toBe(true);
    expect(holeTouchesOuter(FRAME, 1e-6)).toBe(false);
    expect(ringsOf(flatOf(FRAME))).toEqual(FRAME);
    expect(transformTri({ kind: 'ring-shift', by: 1 }, flatOf(SQUARE)).coords).toEqual([10, 0, 10, 10, 0, 10, 0, 0]);
  });
});

describe('kit tri2d: invariants catch wrong answers', () => {
  it('a missing triangle fails area and coverage; a duplicated one fails area and coverage (overlap)', () => {
    expect(failed(check(SQUARE, [0, 1, 2]))).toEqual(expect.arrayContaining(['area', 'coverage']));
    expect(failed(check(SQUARE, [0, 1, 2, 0, 2, 3, 0, 1, 2]))).toEqual(expect.arrayContaining(['area', 'coverage']));
    expect(failed(check(SQUARE, [0, 1, 2, 0, 2, 3], { area: 99 }))).toEqual(['truth-area']);
  });

  it('a triangle moved along a 1 mm band (the Walls2D inset; same total area) fails coverage', () => {
    // Outer 30000 x 2000, hole inset 1 mm: the region is a 1 mm frame inside a 6e7 mm2 bbox, so uniform
    // samples rarely land in it, and edge samples 1 mm off a face land on the opposite face (skipped).
    const rings = [sq(0, 0, 30000, 2000), cw(sq(1, 1, 29998, 1998))];
    // outer 0-3, hole 4-7 = (1,1999) (29999,1999) (29999,1) (1,1); two triangles per band, all CCW.
    const right = [0, 1, 6, 0, 6, 7, 1, 2, 5, 1, 5, 6, 2, 3, 4, 2, 4, 5, 3, 0, 7, 3, 7, 4];
    const area = 30000 * 2000 - 29998 * 1998;
    expect(failed(check(rings, right, { winding: 'ccw', area }))).toEqual([]);
    // [2,3,4] (top band, 15000 mm2) replaced by a second copy of [0,1,6] (bottom band, 15000 mm2).
    const moved = [...right.slice(0, 12), 0, 1, 6, ...right.slice(15)];
    // Several seeds (the fixture id seeds the uniform samples): the catch must not depend on a lucky sample.
    for (const seed of ['a', 'b', 'c', 'self-test']) expect(failed(check(rings, moved, { winding: 'ccw', area, seed })), seed).toEqual(['coverage']);
  });

  it('triangles over a hole fail inside, area and coverage', () => {
    // The outer fanned as if the hole were not there (indices 0-3 only).
    expect(failed(check(FRAME, [0, 1, 2, 0, 2, 3]))).toEqual(expect.arrayContaining(['area', 'inside', 'coverage']));
  });

  it('a triangle bridging the notch of an L fails inside', () => {
    const L: Vec2[][] = [[[0, 0], [10, 0], [10, 4], [4, 4], [4, 10], [0, 10]]];
    expect(failed(check(L, ear(L)))).toEqual([]);
    // [1, 4, 0] spans from (10,0) to (4,10): its edge leaves the L across the notch.
    const bad = [1, 2, 3, 1, 3, 4, 1, 4, 0, 0, 4, 5];
    expect(failed(check(L, bad))).toEqual(expect.arrayContaining(['inside']));
  });

  it('indices: out of range, not a multiple of 3, not integers', () => {
    expect(failed(check(SQUARE, [0, 1, 4]))).toEqual(['indices-in-range']);
    expect(failed(check(SQUARE, [0, 1, 2, 0]))).toEqual(['index-count']);
    expect(failed(check(SQUARE, [0, 1, 2.5]))).toContain('index-count');
  });

  it('orientation: mixed triangles fail; the winding contract follows the claim', () => {
    expect(failed(check(SQUARE, [0, 1, 2, 0, 3, 2]))).toEqual(['orientation-consistent']);
    const cwTris = [0, 2, 1, 0, 3, 2];
    expect(failed(check(SQUARE, cwTris, { winding: 'ccw' }))).toEqual(['winding=ccw']);
    expect(failed(check(SQUARE, cwTris, { winding: 'follows-input' }))).toEqual(['winding=follows-input']);
    // A clockwise outer with clockwise triangles follows its input.
    const cwSquare = [cw(sq(0, 0, 10, 10))];
    expect(failed(check(cwSquare, [0, 1, 2, 0, 2, 3], { winding: 'follows-input' }))).toEqual([]);
  });

  it('a hole that encloses nothing (2 points, [a,b,a], collinear) may be left out of a right answer', () => {
    for (const hole of [[[2, 2], [4, 4]], [[2, 2], [4, 4], [2, 2]], [[2, 2], [4, 2], [6, 2]]] as Vec2[][]) {
      expect(failed(check([sq(0, 0, 10, 10), hole], [0, 1, 2, 0, 2, 3], { area: 100 }))).toEqual([]);
    }
  });

  it('degenerate triangles are reported, not failed', () => {
    const r = check(SQUARE, [0, 1, 2, 0, 2, 3, 0, 0, 1]);
    expect(failed(r)).toEqual([]);
    expect(reported(r, 'degenerate-triangles')?.measured).toBe(1);
  });

  it('invalid input (bow-tie, crossing holes, identical holes): the region is reported, not judged', () => {
    const bow: Vec2[][] = [[[0, 0], [10, 10], [10, 0], [0, 10]]];
    expect(regionProblems(bow, 1e-6).length).toBeGreaterThan(0);
    const r = check(bow, [0, 1, 2]);
    expect(failed(r)).toEqual([]);
    expect(reported(r, 'region-not-measurable')).toBeTruthy();
    expect(regionProblems([sq(0, 0, 10, 10), cw(sq(2, 2, 4, 4)), cw(sq(4, 4, 4, 4))], 1e-6).length).toBeGreaterThan(0);
    expect(regionProblems([sq(0, 0, 10, 10), cw(sq(2, 2, 4, 4)), cw(sq(2, 2, 4, 4))], 1e-6).length).toBeGreaterThan(0);
    expect(regionProblems([sq(0, 0, 10, 10), cw(sq(12, 2, 4, 4))], 1e-6).length).toBeGreaterThan(0);
  });
});

describe('kit tri2d: the catalog door finding (why earcut claims holesTouchingOuter: false)', () => {
  // Wall body 30 m x 200 mm with 20 door holes spanning its full thickness (touching both faces),
  // as the candidate catalog measured it; rotated, earcut 3.0.1 returns a wrong area.
  const rot = (p: Vec2, deg: number): Vec2 => {
    const a = (deg * Math.PI) / 180;
    return [p[0] * Math.cos(a) - p[1] * Math.sin(a), p[0] * Math.sin(a) + p[1] * Math.cos(a)];
  };
  const wall = (deg: number, inset = 0): Vec2[][] => {
    const rings: Vec2[][] = [sq(0, 0, 30000, 200).map((p) => rot(p, deg))];
    for (let i = 0; i < 20; i++) {
      const x0 = 600 + i * 1450;
      rings.push(cw(sq(x0 + inset, inset, 900 - 2 * inset, 200 - 2 * inset)).map((p) => rot(p, deg)));
    }
    return rings;
  };
  const AREA = 30000 * 200 - 20 * 900 * 200;

  it('axis-aligned: right', () => {
    expect(failed(check(wall(0), ear(wall(0)), { area: AREA }))).toEqual([]);
  });

  it('rotated 33 deg: earcut 3.0.1 covers more than the region (the kit fails it)', () => {
    const f = failed(check(wall(33), ear(wall(33)), { area: AREA }));
    expect(f).toEqual(expect.arrayContaining(['area', 'truth-area']));
  });

  it('rotated 33 deg with the app\'s 1 mm inset (openingQuad shrink): right, through the production adapter', () => {
    const rings = wall(33, 1);
    const f = flatOf(rings);
    const r = earcutAdapter.triangulate(f.coords, f.holeStarts);
    expect(r.ok).toBe(true);
    expect(failed(check(rings, r.ok ? r.value : [], { area: 30000 * 200 - 20 * 898 * 198 }))).toEqual([]);
  });
});

describe('kit lint: the committed polygon-triangulation-2d corpus', () => {
  const all = readFixtures('polygon-triangulation-2d');
  const CAPS = ['supportsHoles', 'steinerFree', 'holesTouchingOuter', 'winding', 'deterministic'];

  it('exists, fits the strict budget and has every robust category', () => {
    expect(all.length).toBeGreaterThan(50);
    expect(all.filter((f) => f.tier === 's' || f.tier === 'm').length).toBeLessThanOrEqual(300);
    const cats = new Set(all.filter((f) => f.id.startsWith('robust/')).map((f) => f.id.split('/')[1]));
    for (const c of ['degenerate', 'collinear', 'coincident', 'near-zero', 'survey', 'crossing']) expect(cats.has(c), c).toBe(true);
  });

  it('expect-ok inputs are measurable regions; touching holes require the cap; requires name real caps; bases exist', () => {
    const ids = new Set(all.map((f) => f.id));
    const bad: string[] = [];
    for (const f of all) {
      for (const r of f.requires) if (!CAPS.includes(r.split('=')[0])) bad.push(`${f.id}: unknown cap ${r}`);
      if (f.metamorphic && !ids.has(f.metamorphic.base)) bad.push(`${f.id}: base ${f.metamorphic.base} missing`);
      if (f.expect !== 'ok') continue;
      const input = spec.decode(f);
      const rings = ringsOf(input);
      const tol = toleranceFor(f, {}, spec.measure(input), false).lengthMm;
      const p = regionProblems(rings, tol);
      if (p.length) bad.push(`${f.id}: expect ok, but ${p.join('; ')}`);
      if (holeTouchesOuter(rings, tol) !== f.requires.includes('holesTouchingOuter')) bad.push(`${f.id}: holesTouchingOuter requirement does not match the input`);
      if (f.tags.includes('invalid-input')) bad.push(`${f.id}: invalid-input must be may-fail`);
    }
    expect(bad).toEqual([]);
  });

  it('every knownDefect names an adapter id and a build-log reference', () => {
    for (const f of all) for (const [id, ref] of Object.entries(f.knownDefect)) expect(`${id} ${ref}`).toMatch(/^\S+@\S+ (M2 F\d|build-log M2|results Q\d+ )/);
  });

  it('truth areas equal the shoelace of the input (an independent check of the generator)', () => {
    for (const f of all) {
      const a = (f.truths as { area?: number }).area;
      if (a === undefined || f.expect !== 'ok') continue;
      const rings = ringsOf(spec.decode(f));
      const o = rings[0][0];
      const loc = rings.map((r) => r.map((p) => [p[0] - o[0], p[1] - o[1]] as Vec2));
      const shoe = (r: Vec2[]) => Math.abs(r.reduce((s, p, i) => s + (p[0] * r[(i + 1) % r.length][1] - r[(i + 1) % r.length][0] * p[1]), 0) / 2);
      const region = shoe(loc[0]) - loc.slice(1).reduce((s, h) => s + shoe(h), 0);
      expect(Math.abs(region - a), f.id).toBeLessThanOrEqual(1e-9 * Math.max(1, a) + 2e-6 * spec.measure(spec.decode(f)).perimeterMm);
    }
  });
});
