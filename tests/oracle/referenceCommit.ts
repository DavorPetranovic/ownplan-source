/**
 * The reference commit (incremental scale, stage 3): today's commit pipeline
 * in its plainest form, frozen. A full structuredClone of the model, the
 * transform, the commit passes, the finish value compare (shareUnchanged) and
 * linkViolations, all from the frozen copies in tests/oracle/frozenCommit and
 * tests/oracle/frozenSolver (pinned by hash; their live imports are limited
 * to types, pure geometry and a named list of read-only helpers, see
 * tests/oracle/frozenCommit.test.ts). It is what the store's commit computed
 * at stage 2, and what every later commit (copy-on-write, passes on a
 * ModelWriter, solver cells, scoped passes) must still compute:
 * tests/helpers/commitEquivalence.ts compares the two commit by commit. The
 * harness calls `commitPasses` on its own inputs: the store's pre-commit copy
 * and the transform replayed on a full copy of it.
 *
 * `solver: 'current'` swaps only the link solver for the live resolveModel
 * (the solver differential in frozenResolve.test.ts); every other pass stays
 * frozen. Stage 3 review fix: the non-solver passes ran from live src here
 * before, so a pass rewritten in stage 4 or 13 would have run on both sides.
 *
 * **Stage 12 (behaviour fixes)** changed what the commit computes; each fix
 * is built here from the frozen copies, and `mode` picks which are on:
 * - fix 1, idempotent cells: the frozen solve repeated to its fixed point
 *   (tests/oracle/fixpoint.ts);
 * - fix 2, same-commit settle: the solver, member reposition and wall hosts
 *   repeat while reposition or wall hosts moved an edge, at most three
 *   rounds (tests/oracle/stage12Passes.ts, frozen passes only);
 * - fix 3, glue report: the glues the committed model leaves open
 *   (tests/oracle/glueOracle.ts), reported beside the link warnings;
 * `mode: 'stage12'` (the default) is every fix, `'stage11'` none (the
 * behaviour up to stage 11, for the tests and the golden diff that show what
 * changed), `'fixN'` one fix alone.
 */
import type { Id, SceneModel } from '@core/index';
import { runCommitPasses } from './frozenCommit/commitPipeline';
import { shareUnchanged, type ChangeSet } from './frozenCommit/changeSet';
import { resolveModel as frozenResolve, linkViolations as frozenViolations, type LinkViolation } from './frozenSolver/resolve';
import { resolveModel, linkViolations } from '@core/solver/resolve';
import { frozenFixpointResolve } from './fixpoint';
import { stage12Passes } from './stage12Passes';
import { oracleGlueViolations, type OracleGlueViolation } from './glueOracle';

/** Which link solver the reference runs: the frozen copy (under the mode's rules) or the live one. */
export type ReferenceSolver = 'frozen' | 'current';

/** Which stage 12 behaviour fixes the reference applies. */
export type ReferenceMode = 'stage12' | 'stage11' | 'fix1' | 'fix2' | 'fix3';

interface Fixes {
  fixpoint: boolean;
  settle: boolean;
  glue: boolean;
}
const fixesOf = (mode: ReferenceMode): Fixes => ({
  fixpoint: mode === 'stage12' || mode === 'fix1',
  settle: mode === 'stage12' || mode === 'fix2',
  glue: mode === 'stage12' || mode === 'fix3',
});

export interface ReferenceOptions {
  unhosted?: readonly Id[];
  solver?: ReferenceSolver;
  mode?: ReferenceMode;
}

export interface CommitOutcome {
  /** The refusal notice when the edit was refused (the model then stays `before`). */
  refusal: string | null;
  /** The model after the commit (`before` itself when nothing changed or it was refused). */
  model: SceneModel;
  unchanged: boolean;
  changes: ChangeSet | null;
  /** Link warnings the commit sets (null = none); unchanged and refused commits set none. */
  violations: LinkViolation[] | null;
  /** Glue warnings the commit sets (stage 12 fix 3; null = none, and always null without the fix). */
  glueViolations: OracleGlueViolation[] | null;
}

/** Run one commit of `transformed` (an edited copy of `before`) through the passes. */
export const commitPasses = (before: SceneModel, transformed: SceneModel, opts: ReferenceOptions = {}): CommitOutcome => {
  const frozen = (opts.solver ?? 'frozen') === 'frozen';
  const fixes = fixesOf(opts.mode ?? 'stage12');
  const resolve = !frozen ? resolveModel : fixes.fixpoint ? frozenFixpointResolve : frozenResolve;
  const r = fixes.settle
    ? stage12Passes(before, transformed, { unhosted: opts.unhosted, resolve })
    : runCommitPasses(before, transformed, { unhosted: opts.unhosted, resolve });
  if (r.refusal) return { refusal: r.refusal, model: before, unchanged: true, changes: null, violations: null, glueViolations: null };
  const shared = shareUnchanged(before, r.next);
  if (shared.same) return { refusal: null, model: before, unchanged: true, changes: shared.changes, violations: null, glueViolations: null };
  const v = (frozen ? frozenViolations : linkViolations)(shared.model);
  const g = fixes.glue ? oracleGlueViolations(shared.model) : [];
  return { refusal: null, model: shared.model, unchanged: false, changes: shared.changes, violations: v.length ? v : null, glueViolations: g.length ? g : null };
};

/** The reference commit of `transform` on `before`: clone, transform, passes with the frozen solver, finish compare. */
export const referenceCommit = (
  before: SceneModel,
  transform: (draft: SceneModel) => SceneModel,
  opts: ReferenceOptions = {},
): CommitOutcome => commitPasses(before, transform(structuredClone(before)), opts);

/** Commit with no edit until nothing changes (at most `max` rounds); returns the settled model and the rounds it took. */
export const settle = (m: SceneModel, solver: ReferenceSolver = 'frozen', max = 50, mode: ReferenceMode = 'stage12'): { model: SceneModel; rounds: number } => {
  let model = m;
  for (let i = 0; i < max; i++) {
    const r = referenceCommit(model, (d) => d, { solver, mode });
    if (r.unchanged) return { model, rounds: i };
    model = r.model;
  }
  return { model, rounds: max };
};
