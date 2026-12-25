/**
 * The reference commit passes after stage 12's behaviour fix 2 (same-commit
 * settle of post-solver writes, design section 3 and decision 1), composed
 * only of the frozen copies in tests/oracle/frozenCommit (pinned by hash).
 *
 * Up to stage 11 the passes ran the solver once, then member reposition and
 * wall hosts: a link whose reference a member offset moved (order case 3) was
 * left short until the next commit. Now the solver, member reposition and
 * wall hosts repeat while reposition or wall hosts changed an edge, at most
 * three rounds; whatever the third round leaves is solved by the next commit
 * (the memo sees those edges as changed, the "pending-dirty" cells).
 *
 * Reposition and wall hosts run in every round here (wall hosts with the
 * round's starting model as their `prev`; round 1: the model the commit
 * started from), so this oracle also checks the live pipeline's claim that a
 * second reposition or wall-host pass has nothing to do
 * (src/core/commitPipeline.ts stops after the second solve). The histogram
 * counts the rounds each call ran; the fuzz asserts none ran three.
 *
 * Edge changes are found by value: a structured copy of the edges before
 * reposition, compared after wall hosts.
 */
import type { Id, SceneModel } from '../../src/core/types';
import { recomputeCalculatedParameters } from './frozenCommit/parameters';
import { fitStairsToSites } from './frozenCommit/stairsEdit';
import { pruneOrphanElementTags } from './frozenCommit/tags';
import { propagateMemberVariables, repositionMembers } from './frozenCommit/objectMembers';
import { resolveGlue } from './frozenCommit/glue';
import { settleWallHosts } from './frozenCommit/wallHost';
import { reprojectOpenings } from './frozenCommit/openings';
import { sameModelData } from './frozenCommit/changeSet';
import { oracleKeepRoomOutlines } from './roomOutlinesOracle';

/** The bound on settle rounds (src/core/commitPipeline.ts SETTLE_ROUNDS, decision 1), restated. */
export const ORACLE_SETTLE_ROUNDS = 3;

/** Rounds the last call ran (tests read it), and how many calls ran each round count since the last reset. */
export const settleStats = { rounds: 0, leftover: false, histogram: [0, 0, 0, 0] as number[] };
export const resetSettleHistogram = (): void => {
  settleStats.histogram = [0, 0, 0, 0];
};

export type PassResult = { next: SceneModel; refusal: string | null };

/** Stage 12's commit passes on `transformed` (mutated, as the frozen pipeline does) against `before`. */
export const stage12Passes = (
  before: SceneModel,
  transformed: SceneModel,
  opts: { unhosted?: readonly Id[]; resolve: (m: SceneModel) => SceneModel },
): PassResult => {
  const params = recomputeCalculatedParameters(transformed.parameters);
  if (params !== transformed.parameters) transformed.parameters = params;
  fitStairsToSites(transformed);
  pruneOrphanElementTags(transformed);
  const edited = propagateMemberVariables(transformed);
  const unhosted = opts.unhosted?.length ? new Set(opts.unhosted) : undefined;
  let cur = resolveGlue(before, edited);
  let prev: SceneModel = before;
  settleStats.rounds = 0;
  settleStats.leftover = false;
  for (let r = 0; r < ORACLE_SETTLE_ROUNDS; r++) {
    settleStats.rounds++;
    const solved = opts.resolve(cur);
    const edgesBefore = structuredClone(solved.edges);
    const placed = repositionMembers(solved);
    const hosted = settleWallHosts(prev, placed, unhosted);
    cur = hosted;
    if (sameModelData(edgesBefore, hosted.edges)) break;
    if (r + 1 === ORACLE_SETTLE_ROUNDS) {
      settleStats.leftover = true;
      break;
    }
    prev = { ...hosted, groups: structuredClone(hosted.groups), walls: structuredClone(hosted.walls) };
  }
  settleStats.histogram[settleStats.rounds]++;
  const refusal = reprojectOpenings(before, cur);
  // Room outlines (weekly review 2026-11-28): the one pass not frozen, its own plain oracle.
  if (!refusal) oracleKeepRoomOutlines(before, cur);
  return { next: cur, refusal };
};
