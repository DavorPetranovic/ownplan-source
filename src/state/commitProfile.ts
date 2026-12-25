/**
 * Commit phase profiler (incremental scale, stage 0 baseline).
 *
 * The store's commit (store.ts) calls `activeCommitProfile()` once per commit.
 * With no profiler installed that is one null check and the commit runs as it
 * always did. A measuring script (scripts/stress/node-baseline.ts, the browser
 * driver scripts/stress/measure.ts through `window.__caddCommitProfile`)
 * installs one with `startCommitProfile()`, runs edits, and reads back one
 * record per commit: the wall time of each pipeline phase, in pipeline order.
 *
 * The profiler only reads the clock and the models handed to `end`; it never
 * changes what a commit computes.
 */
import type { SceneModel } from '@core/index';
import type { ChangeSet } from '@core/changeSet';

/** The commit pipeline's phases, in the order commit() runs them. */
export const COMMIT_PHASES = [
  'freeze',
  'clone',
  'transform',
  'parameters',
  'stairs',
  'tags',
  'memberVariables',
  'glue',
  'resolve',
  'repositionMembers',
  'wallHosts',
  'reprojectOpenings',
  'shareUnchanged',
  'linkViolations',
  'set',
  'actionLog',
] as const;
export type CommitPhase = (typeof COMMIT_PHASES)[number];

export type CommitRecord = {
  label: string | undefined;
  refused: boolean;
  unchanged: boolean;
  /** Milliseconds per phase that ran (a refused or no-op commit skips the later ones). */
  phases: Partial<Record<CommitPhase, number>>;
  totalMs: number;
  /** The model before the commit and the one the store holds after it (the same object for a no-op or a refusal). */
  before: SceneModel;
  after: SceneModel;
  /** The commit's ChangeSet (stage 2): absent for a refused commit, empty for a no-op. */
  changes?: ChangeSet;
};

export type CommitProfile = {
  lap: (phase: CommitPhase) => void;
  end: (r: { label: string | undefined; refused: boolean; unchanged: boolean; before: SceneModel; after: SceneModel; changes?: ChangeSet }) => void;
};

type Session = { records: CommitRecord[]; keepModels: boolean };
let session: Session | null = null;

/**
 * The profile for the commit that is starting, or null when nobody measures.
 * Called once at the top of each commit, before the clone.
 */
export const activeCommitProfile = (): CommitProfile | null => {
  const s = session;
  if (!s) return null;
  const t0 = performance.now();
  let last = t0;
  const phases: Partial<Record<CommitPhase, number>> = {};
  return {
    lap: (phase) => {
      const now = performance.now();
      phases[phase] = (phases[phase] ?? 0) + (now - last);
      last = now;
    },
    end: ({ label, refused, unchanged, before, after, changes }) => {
      const rec: CommitRecord = { label, refused, unchanged, phases, totalMs: performance.now() - t0, before, after, ...(changes ? { changes } : {}) };
      if (!s.keepModels) {
        // Drop the model references so a long measuring run does not pin every step.
        (rec as { before: SceneModel | null }).before = null;
        (rec as { after: SceneModel | null }).after = null;
      }
      s.records.push(rec);
    },
  };
};

/**
 * Start recording commits. `keepModels` keeps each record's before/after models
 * (for counting changed records); leave it off when measuring memory.
 */
export const startCommitProfile = (opts: { keepModels?: boolean } = {}): void => {
  session = { records: [], keepModels: !!opts.keepModels };
};

/** Stop recording and return what was recorded since the last start. */
export const stopCommitProfile = (): CommitRecord[] => {
  const out = session?.records ?? [];
  session = null;
  return out;
};

/** Records so far, without stopping. */
export const commitProfileRecords = (): CommitRecord[] => session?.records ?? [];
