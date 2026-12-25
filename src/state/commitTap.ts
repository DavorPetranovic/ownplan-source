/**
 * Commit tap (incremental scale, stage 3): a test seam that hands each store
 * commit's inputs and outputs to an observer, so the commitEquivalence
 * harness (tests/helpers/commitEquivalence.ts) can recompute the commit with
 * the reference pipeline and check that the store computed the same.
 *
 * The store's commit (store.ts) calls `activeCommitTap()` once per commit;
 * with no tap installed that is one null check. With one installed, the
 * commit also takes a full copy of the model before anything runs
 * (`pristine`), records the ids its transform draws, and copies the
 * transformed draft before the passes mutate it. That is what lets the
 * harness see a write that landed in the base model, a write the draft
 * dropped (by replaying the transform on a full copy of `pristine`), and a
 * wrong undo step (the history before and after). The tap only reads; it
 * never changes what a commit computes. Nothing in the app installs one.
 */
import type { Id, SceneModel } from '@core/index';
import type { ChangeSet } from '@core/changeSet';
import type { LinkViolation } from '@core/solver/resolve';
import type { GlueViolation } from '@core/solver/glueViolations';
import type { History } from '@state/slices/history';

export interface CommitTapRecord {
  label: string | undefined;
  /** The model the commit started from (the live object; the store's undo target). */
  before: SceneModel;
  /** A full structuredClone of `before`, taken before the draft was made. */
  pristine: SceneModel;
  /** A copy of the draft after the transform and before the passes. */
  transformed: SceneModel;
  /** The commit's transform run again on a full structuredClone of `pristine`, with the same ids. */
  replay: () => SceneModel;
  unhosted: readonly Id[] | undefined;
  /** A history-less commit (stage 4): no passes, no undo step, warnings kept. */
  historyless?: boolean;
  /** Whether the commit ran the passes (every commit but a plain history-less one; stage 12). */
  passes?: boolean;
  /** The refusal notice, when the edit was refused. */
  refusal: string | null;
  /** The model the store holds after the commit (`before` for a refusal or a no-op). */
  after: SceneModel;
  unchanged: boolean;
  /** The commit's ChangeSet (null for a refusal). */
  changes: ChangeSet | null;
  /** The store's linkWarnings after the commit. */
  linkWarnings: LinkViolation[] | null;
  /** The store's glueWarnings after the commit (stage 12 fix 3). */
  glueWarnings: GlueViolation[] | null;
  /** The undo history before and after the commit (the store's objects). */
  historyBefore: History;
  historyAfter: History;
}

export type CommitTap = (record: CommitTapRecord) => void;

let tap: CommitTap | null = null;

/** Install (or with null, remove) the commit tap. */
export const setCommitTap = (next: CommitTap | null): void => {
  tap = next;
};

/** The installed tap, or null (the store's commit asks once per commit). */
export const activeCommitTap = (): CommitTap | null => tap;
