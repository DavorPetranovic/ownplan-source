/**
 * Change log (incremental scale, stage 2): a ring of the last
 * {@link CHANGE_LOG_SIZE} model steps, each with its ChangeSet and a sequence
 * number. A reader that was not listening when a step happened (a hidden tile,
 * a closed sheet, a worker) remembers the last `seq` it saw and catches up with
 * {@link changesSince}; when it is further behind than the ring holds, it is
 * told to rebuild in full.
 *
 * Every change of `useStore.getState().model` lands here exactly once. The
 * store's commit announces its own ChangeSet (from the finish value compare)
 * through {@link announceCommitChanges} just before it sets the model; any
 * other model replacement (undo, redo, load, a Space switch, a slice that sets
 * the model directly) is diffed by object identity, which is exact between
 * models that share their unchanged records and cheap because only replaced
 * tables are walked.
 *
 * The log holds ChangeSets only, never models, so it pins no history.
 */
import { emptyChangeSet, identityChangeSet, mergeChangeSets, type ChangeSet } from '@core/changeSet';
import type { SceneModel } from '@core/index';

export const CHANGE_LOG_SIZE = 64;

/** Where a logged step came from: the commit's finish, or an identity diff of a model swap. */
export type ChangeSource = 'commit' | 'identity';

export interface ChangeLogEntry {
  seq: number;
  changes: ChangeSet;
  source: ChangeSource;
  label?: string;
}

let ring: ChangeLogEntry[] = [];
let seq = 0;
let pending: { from: SceneModel; to: SceneModel; changes: ChangeSet; label?: string } | null = null;
const listeners = new Set<(e: ChangeLogEntry) => void>();

/** The sequence number of the latest logged step (0 before any). */
export const currentChangeSeq = (): number => seq;

/**
 * The commit's ChangeSet for the step `from -> to`, consumed by the next model
 * change the store makes. Ignored if the store ends up making a different step.
 */
export const announceCommitChanges = (from: SceneModel, to: SceneModel, changes: ChangeSet, label?: string): void => {
  pending = { from, to, changes, label };
};

/** Log the step `prev -> next` (called by the store's model subscription). */
export const logModelStep = (prev: SceneModel, next: SceneModel): ChangeLogEntry | null => {
  if (prev === next) return null;
  const p = pending;
  pending = null;
  const own = p && p.from === prev && p.to === next;
  const entry: ChangeLogEntry = {
    seq: ++seq,
    changes: own ? p.changes : identityChangeSet(prev, next),
    source: own ? 'commit' : 'identity',
    ...(own && p.label !== undefined ? { label: p.label } : {}),
  };
  ring.push(entry);
  if (ring.length > CHANGE_LOG_SIZE) ring = ring.slice(-CHANGE_LOG_SIZE);
  for (const fn of listeners) {
    try {
      fn(entry);
    } catch {
      // A reader may never break an edit.
    }
  }
  return entry;
};

/**
 * Everything that changed after step `since`: the union of the logged steps,
 * `full: false`. `full: true` when the ring no longer holds every step after
 * `since` (or `since` is from the future, after a reset): rebuild in full.
 */
export const changesSince = (since: number): { full: false; seq: number; changes: ChangeSet } | { full: true; seq: number } => {
  if (since === seq) return { full: false, seq, changes: emptyChangeSet() };
  if (since > seq || since < 0) return { full: true, seq };
  const first = ring[0]?.seq ?? seq + 1;
  if (since + 1 < first) return { full: true, seq };
  return { full: false, seq, changes: mergeChangeSets(ring.filter((e) => e.seq > since).map((e) => e.changes)) };
};

/** The logged entries (oldest first), for tests and debugging. */
export const changeLogEntries = (): readonly ChangeLogEntry[] => ring;

/** Listen to every logged step; returns the unsubscribe. */
export const subscribeChanges = (fn: (e: ChangeLogEntry) => void): (() => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

/** Test hook: back to the pristine module state. */
export const _resetChangeLogForTests = (): void => {
  ring = [];
  seq = 0;
  pending = null;
  listeners.clear();
};
