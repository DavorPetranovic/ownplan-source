/**
 * Kit self-tests for roof-skeleton-2d (roof stage 7): the invariants accept
 * the production adapter's answer and catch a wrong one.
 */
import { describe, expect, it } from 'vitest';
import type { SkeletonInput, SkeletonOutput } from '@core/blocks/roof-skeleton-2d/port';
import { weightedWavefront } from '@core/blocks/roof-skeleton-2d/wavefront';
import { checkSkeleton2D, skeletonDistance } from './invariants/skeleton2d';
import { toleranceFor } from './tolerance';
import { measureSkeleton } from './specs/roofSkeleton2D';

const L: SkeletonInput = {
  ring: [[0, 0], [12000, 0], [12000, 6000], [6000, 6000], [6000, 10000], [0, 10000]],
  speeds: [1, 1, 1, 1, 1, 1],
};
const tol = toleranceFor({ tolerance: { lengthMm: 0.01 } }, {}, measureSkeleton(L), false);
const solve = (input: SkeletonInput): SkeletonOutput => {
  const r = weightedWavefront.skeleton(input);
  if (!r.ok) throw new Error(r.detail);
  return r.value;
};
const failed = (inv: ReturnType<typeof checkSkeleton2D>) => inv.filter((i) => !i.ok).map((i) => i.name);

describe('roof-skeleton-2d invariants', () => {
  it('pass the production answer, with the stated truths', () => {
    expect(failed(checkSkeleton2D(L, solve(L), tol, { area: 96_000_000, height: 3000 }))).toEqual([]);
  });

  it('catch a missing face', () => {
    const out = solve(L);
    expect(failed(checkSkeleton2D(L, { ...out, faces: out.faces.slice(1) }, tol))).toEqual(expect.arrayContaining(['area', 'own-edge']));
  });

  it('catch a face handed to the wrong edge', () => {
    const out = solve(L);
    const faces = out.faces.map((f, i) => (i === 0 ? { ...f, edge: (f.edge + 2) % 6 } : f));
    expect(failed(checkSkeleton2D(L, { ...out, faces }, tol))).toContain('own-edge');
  });

  it('catch a moved inner vertex (heights disagree)', () => {
    const out = solve(L);
    const faces = out.faces.map((f) => ({ ...f, outer: f.outer.map((p) => (p[0] > 100 && p[0] < 11900 && p[1] > 100 && p[1] < 5900 ? ([p[0] + 300, p[1]] as [number, number]) : p)) }));
    expect(failed(checkSkeleton2D(L, { ...out, faces }, tol))).toContain('one-height');
  });

  it('catch a face on a static edge and a wrong height truth', () => {
    const input: SkeletonInput = { ...L, speeds: [1, 0, 1, 1, 1, 1] };
    const out = solve(input);
    expect(out.faces.some((f) => f.edge === 1)).toBe(false);
    expect(failed(checkSkeleton2D(input, { ...out, faces: [...out.faces, { edge: 1, outer: out.faces[0].outer, holes: [] }] }, tol))).toContain('faces');
    expect(failed(checkSkeleton2D(L, solve(L), tol, { height: 2500 }))).toContain('truth:height');
  });

  it('distance between two answers', () => {
    const a = solve(L);
    expect(skeletonDistance(a, a)).toBe(0);
    const b = { ...a, faces: a.faces.map((f, i) => (i === 0 ? { ...f, outer: f.outer.map((p) => [p[0], p[1] + 5] as [number, number]) } : f)) };
    expect(skeletonDistance(a, b)).toBeGreaterThan(1);
  });
});
