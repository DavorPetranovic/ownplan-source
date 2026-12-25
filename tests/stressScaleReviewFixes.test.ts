/**
 * Regression tests for the incremental scale stage 0 review fixes:
 * - the stress driver's online save flag uses the worker's own ceiling and test;
 * - the history footprint that later stages compare against is deterministic and counts what a
 *   step does not share with the step before it.
 */
import { describe, expect, it } from 'vitest';
import { MAX_SAVE_BYTES as WORKER_MAX, validateSavePayload } from '../worker/logic';
import { MAX_SAVE_BYTES, overOnlineLimit } from '../scripts/stress/saveLimit';
import { chainFootprints, stepFootprint } from '../scripts/stress/historyFootprint';

describe('stress driver online save limit', () => {
  it('is the worker ceiling', () => {
    expect(MAX_SAVE_BYTES).toBe(WORKER_MAX);
    expect(MAX_SAVE_BYTES).toBe(25_000_000);
  });

  it('flags exactly the lengths the worker refuses', () => {
    // The old driver constant (25 MiB) let 25,000,001 through while the worker refused it.
    for (const n of [WORKER_MAX - 1, WORKER_MAX, WORKER_MAX + 1, 25 * 1024 * 1024]) {
      expect(overOnlineLimit(n)).toBe(n > WORKER_MAX);
    }
    // Same verdict as validateSavePayload on a body of that length (a large body only gets the
    // structural check, so a padded object string is accepted below the ceiling).
    const body = (n: number) => '{' + ' '.repeat(n - 2) + '}';
    for (const n of [WORKER_MAX, WORKER_MAX + 1]) {
      expect(validateSavePayload(body(n)) !== null).toBe(overOnlineLimit(n));
    }
  });
});

describe('history footprint per step', () => {
  const rec = (x: number) => ({ id: `r${x}`, x });

  it('counts re-identified records and the entries of re-created tables', () => {
    const shared = rec(1);
    const a = { walls: { r1: shared, r2: rec(2) }, levels: { l: { id: 'l' } }, n: 1 };
    const b = { walls: { r1: shared, r2: rec(3) }, levels: a.levels, n: 2 };
    const fp = stepFootprint(a, b);
    // walls re-created (2 entries), only r2 re-identified; levels shared; n changed.
    expect(fp.recreatedTableEntries).toBe(2);
    expect(fp.unsharedRecordJsonBytes).toBe(JSON.stringify(rec(3)).length + JSON.stringify(2).length);
  });

  it('is zero for a step that shares everything', () => {
    const a = { walls: { r1: rec(1) }, n: 1 };
    expect(stepFootprint(a, { ...a })).toEqual({ unsharedRecordJsonBytes: 0, recreatedTableEntries: 0 });
  });

  it('gives the same numbers for the same chain built twice', () => {
    const build = () => {
      const m0 = { walls: { r1: rec(1), r2: rec(2) } };
      const m1 = { walls: { ...m0.walls, r2: rec(5) } };
      const m2 = { walls: { ...m1.walls, r1: rec(7) } };
      return [m0, m1, m2];
    };
    const one = chainFootprints(build());
    expect(one).toEqual(chainFootprints(build()));
    expect(one).toHaveLength(2);
    expect(one.map((f) => f.recreatedTableEntries)).toEqual([2, 2]);
  });
});
