/**
 * Idle verify (incremental scale, stage 13; design section 3, "Idle verify").
 *
 * The scoped commit trusts its memos: a unit or cell it skips is one it
 * believes settled on exactly its current inputs. The idle verify checks that
 * belief on the model on screen, once edits settle: the commit passes run on
 * the model as a no-op twice, once scoped (the store's path) and once in full
 * (no memo, the full cell sweep), and the two results must be equal. A
 * difference is a dependency the scoped path missed; the caller lands the full
 * result through the whole commit pipeline as its own step ("Links settled")
 * and logs it in dev builds.
 *
 * Comparing the two runs with each other, not the full run with the model,
 * keeps a cell that never settles (a legacy cycle that drifts on every solve,
 * stage 12's cap rule) from reading as a difference: both runs move it alike.
 *
 * React-free and store-free.
 */
import type { SceneModel } from './types';
import { runCommitPasses } from './commitPipeline';
import { identityChangeSet, sameModelData, shareUnchanged, type ChangeSet } from './changeSet';
import { resolveModel } from './solver/resolve';

export interface LinkVerifyResult {
  /** `table/id` (or a top-level field) of every record the scoped no-op and the full no-op disagree on. */
  diffs: string[];
  /** The full no-op's result (identities restored against the model), when the two disagree. */
  full: SceneModel | null;
  /** What the full no-op changes relative to the model, when the two disagree. */
  changes: ChangeSet | null;
  /** Wall time of the two runs, ms. */
  ms: number;
}

/** Run the commit passes on `m` as a no-op, scoped and in full, and compare. Never writes `m`. */
export const verifyPassesOn = (m: SceneModel): LinkVerifyResult => {
  const t0 = performance.now();
  const scoped = runCommitPasses(m, m, { scoped: true });
  const full = runCommitPasses(m, m, { resolve: resolveModel });
  const ms = () => performance.now() - t0;
  if (scoped.refusal !== full.refusal) return { diffs: [`refusal: scoped ${JSON.stringify(scoped.refusal)}, full ${JSON.stringify(full.refusal)}`], full: null, changes: null, ms: ms() };
  if (full.refusal) return { diffs: [], full: null, changes: null, ms: ms() };
  const a = shareUnchanged(m, scoped.next).model;
  const b = shareUnchanged(m, full.next);
  if (sameModelData(a, b.model)) return { diffs: [], full: null, changes: null, ms: ms() };
  const diffs: string[] = [];
  const id = identityChangeSet(a, b.model);
  const A = a as unknown as Record<string, Record<string, unknown> | undefined>;
  const B = b.model as unknown as Record<string, Record<string, unknown> | undefined>;
  for (const [t, ids] of id.tables) for (const x of ids) if (!sameModelData(A[t]?.[x], B[t]?.[x])) diffs.push(`${t}/${x}`);
  for (const k of id.top) if (!id.tables.has(k) && !sameModelData(A[k], B[k])) diffs.push(k);
  return { diffs, full: b.model, changes: b.changes, ms: ms() };
};

/**
 * Write what `changes` lists from `full` into `d` (a commit's draft): each
 * listed record replaced or removed, each listed top-level field replaced.
 */
export const applyVerified = (d: SceneModel, full: SceneModel, changes: ChangeSet): SceneModel => {
  const D = d as unknown as Record<string, unknown>;
  const F = full as unknown as Record<string, unknown>;
  for (const [t, ids] of changes.tables) {
    const src = F[t] as Record<string, unknown> | undefined;
    if (!src) {
      delete D[t];
      continue;
    }
    const dst = (D[t] ??= {}) as Record<string, unknown>;
    for (const x of ids) {
      if (Object.prototype.hasOwnProperty.call(src, x)) dst[x] = src[x];
      else delete dst[x];
    }
  }
  for (const k of changes.top) if (!changes.tables.has(k)) D[k] = F[k];
  return d;
};
