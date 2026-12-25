/**
 * DEV shadow mode of the 2D derived runtime (incremental scale, stage 8;
 * design section 6, "Correctness nets"): each model step, one consumer, in
 * turn, recomputes every element in full and compares with what its cache
 * serves. A difference is a missed dependency: it is logged with
 * console.error and counted, never repaired silently.
 *
 * The store turns it on in dev builds (not under `?freezeModels=0`, the stress
 * driver's production timing, nor `?derivedShadow=0`). Each check reads the
 * incremental path too, so it also warms the caches; it never writes them
 * from the full recompute.
 *
 * React-free and store-free.
 */
import type { SceneModel } from '../types';

export type ShadowCheck = (m: SceneModel) => string[];

const checks: { name: string; check: ShadowCheck }[] = [];
let next = 0;

/** Shadow counters (tests and the console). */
export const shadowStats = { runs: 0, mismatches: 0, skipped: 0, last: null as null | { name: string; ids: string[] } };

/** Register a consumer's full-recompute check (one per consumer; re-registering replaces it). */
export const registerShadow = (name: string, check: ShadowCheck): void => {
  const i = checks.findIndex((c) => c.name === name);
  if (i >= 0) checks[i] = { name, check };
  else checks.push({ name, check });
};

/** The registered consumers' names (tests). */
export const shadowNames = (): string[] => checks.map((c) => c.name);

/** Run the next consumer's check on `m` (round robin). Returns its name and the ids that differ. */
export const runDerivedShadow = (m: SceneModel): { name: string; ids: string[] } | null => {
  if (checks.length === 0) return null;
  const c = checks[next % checks.length];
  next++;
  shadowStats.runs++;
  let ids: string[];
  try {
    ids = c.check(m);
  } catch (e) {
    // A model the consumer itself cannot read (a partial test model, a missing
    // table): the shadow never adds a throw of its own to a store step.
    shadowStats.skipped++;
    console.warn(`[derived shadow] ${c.name}: skipped (${(e as Error)?.message ?? String(e)})`);
    return { name: c.name, ids: [] };
  }
  if (ids.length > 0) {
    shadowStats.mismatches += ids.length;
    shadowStats.last = { name: c.name, ids };
    console.error(`[derived shadow] ${c.name}: ${ids.length} element(s) differ from a full recompute`, ids.slice(0, 20));
  }
  return { name: c.name, ids };
};

/** Run every consumer's check on `m` (tests). */
export const runAllDerivedShadows = (m: SceneModel): Record<string, string[]> => {
  const out: Record<string, string[]> = {};
  for (const c of checks) out[c.name] = c.check(m);
  return out;
};
