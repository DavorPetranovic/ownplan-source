/**
 * FROZEN ORACLE COPY (incremental scale, stage 3 review fix). Do not edit.
 *
 * Verbatim copy of src/core/commitPipeline.ts at stream/scale 3c7c6956 (behaviour identical to f1af428d), imports
 * rewritten to the other frozen copies. The solver seam (`resolve`) defaults to the frozen resolveModel. The reference commit
 * (tests/oracle/referenceCommit.ts) runs only these copies, so the copy-on-write
 * commit (stage 4) and the scoped passes (stage 13) cannot share a bug with it.
 * Its content hash is pinned by tests/oracle/frozenCommit.test.ts.
 */
/**
 * The commit's model passes, in the order the store's commit runs them
 * (store.ts `commit`), after the user's transform and before the finish value
 * compare (changeSet.ts `shareUnchanged`). Pulled out of the store (incremental
 * scale, stage 2) so the write-guard test runs exactly the commit's sequence,
 * and so the copy-on-write commit (stage 4) has one place to route through its
 * writer.
 *
 * Order and arguments are today's: calculated parameters, stair fit, orphan tag
 * prune, member variables, glue (prev against edited), the link solver, member
 * reposition, wall hosts, opening reprojection. Every pass writes only when the
 * value differs (the identity spine's equal-value write guards), so on a
 * settled model a no-op transform writes nothing in place. One exception until
 * stage 10: the solver copies every edge (cloneEdges, solver/resolve.ts), so
 * its own guards act on copies and the edges table it returns is all new
 * objects, data-equal on a settled model.
 */
import type { Id, SceneModel } from '../../../src/core/types';
import { recomputeCalculatedParameters } from './parameters';
import { fitStairsToSites } from './stairsEdit';
import { pruneOrphanElementTags } from './tags';
import { propagateMemberVariables, repositionMembers } from './objectMembers';
import { resolveGlue } from './glue';
import { resolveModel } from '../frozenSolver/resolve';
import { settleWallHosts } from './wallHost';
import { reprojectOpenings } from './openings';

/** The pass names commitProfile.ts times, in pipeline order. */
export type CommitPassPhase =
  | 'parameters'
  | 'stairs'
  | 'tags'
  | 'memberVariables'
  | 'glue'
  | 'resolve'
  | 'repositionMembers'
  | 'wallHosts'
  | 'reprojectOpenings';

export type CommitPassResult = { next: SceneModel; refusal: null } | { next: SceneModel; refusal: string };

/**
 * Run the commit passes on `transformed` (the edited draft; mutated) against
 * `before` (the model the edit started from; only read). Returns the settled
 * model, and the refusal notice when an opening no longer fits (the caller then
 * drops the whole edit).
 */
export const runCommitPasses = (
  before: SceneModel,
  transformed: SceneModel,
  opts: {
    unhosted?: readonly Id[];
    lap?: (phase: CommitPassPhase) => void;
    /**
     * Test seam (the write recorder): sees the solver's result and returns the
     * model the post-solver passes run on. The solver copies every edge and
     * returns a fresh top-level object, so a recorder wrapped round the input
     * cannot see what reposition, wall hosts and opening reprojection write
     * there. The store never sets it.
     */
    observeSolved?: (solved: SceneModel) => SceneModel;
    /**
     * Test seam (the solver oracle, incremental scale stage 3): the link
     * solver to run in place of resolveModel, so the reference commit can run
     * the frozen copy (tests/oracle/frozenSolver). The store never sets it.
     */
    resolve?: (model: SceneModel) => SceneModel;
  } = {},
): CommitPassResult => {
  const lap = opts.lap ?? (() => {});
  // Calculated parameters (v74) settle first: member variables and the solver
  // read `Parameter.value`, which holds each formula's result. Write only if
  // different: an unchanged table is not re-assigned.
  const params = recomputeCalculatedParameters(transformed.parameters);
  if (params !== transformed.parameters) transformed.parameters = params;
  lap('parameters');
  // Stairs (v80): a riser count that follows the stair height is recounted
  // here, so a moved storey, a relinked top or a new going lands in this step.
  fitStairsToSites(transformed);
  lap('stairs');
  // Element tags (v97) leave with their element, in the same undo step.
  pruneOrphanElementTags(transformed);
  lap('tags');
  // Object editors (v56): propagate object-variable aliases onto member
  // variables BEFORE the solver (so an aliased value drives the member's
  // geometry this pass), then reconcile member placement offsets AFTER it.
  const edited = propagateMemberVariables(transformed);
  lap('memberVariables');
  // Wall-mount objects (v90): one this edit moved lands on the wall face it
  // is now on (or comes free), then every hosted object re-seats on its wall.
  const unhosted = opts.unhosted?.length ? new Set(opts.unhosted) : undefined;
  // Glue runs first: it diffs the pre-edit model against the edited draft to
  // pick the edit-time master (the side the user moved) and drags followers;
  // then the one-directional offset-link solver settles the rest.
  const glued = resolveGlue(before, edited);
  lap('glue');
  const resolved = (opts.resolve ?? resolveModel)(glued);
  const solved = opts.observeSolved ? opts.observeSolved(resolved) : resolved;
  lap('resolve');
  const placed = repositionMembers(solved);
  lap('repositionMembers');
  const next = settleWallHosts(before, placed, unhosted);
  lap('wallHosts');
  // Openings follow their wall through every baseline edit (re-projected from
  // their old world centre); an edit that leaves one without room is refused
  // whole, with a notice naming it, rather than drawing a stale or dropped door.
  const refusal = reprojectOpenings(before, next);
  lap('reprojectOpenings');
  return refusal ? { next, refusal } : { next, refusal: null };
};
