/**
 * The commit's model passes, in the order the store's commit runs them
 * (store.ts `commit`), after the user's transform and before the finish value
 * compare (changeSet.ts `shareUnchanged`). Pulled out of the store (incremental
 * scale, stage 2) so the write-guard test runs exactly the commit's sequence.
 *
 * Order and arguments are today's: calculated parameters, stair fit, orphan tag
 * prune and slab railings, member variables, glue (prev against edited),
 * footings, the link solver, member reposition, wall hosts, opening reprojection, room
 * outlines. Every pass writes only when the
 * value differs (the identity spine's equal-value write guards).
 *
 * Since stage 4 the passes run through a {@link ModelWriter}: the transformed
 * model they receive shares its untouched records with the model the commit
 * started from (the newest undo step), so no pass writes into a record in
 * place; each takes a private copy through the writer. Since stage 10 the
 * link solver works by cells and copies an edge only when it writes it
 * ({@link applyLinkSolve}), with a memo that skips settled cells; the
 * reference commit's frozen solver still returns a whole model, merged back
 * edge by edge ({@link mergeSolved}). On a settled model a no-op transform
 * makes no write at all.
 */
import type { Id, SceneModel } from './types';
import { recomputeCalculatedParameters } from './parameters';
import { fitStairsToSitesW } from './stairs/edit';
import { pruneOrphanElementTagsW } from './annotation/annoKit';
import { propagateMemberVariablesW, repositionMembersW } from './objectMembers';
import { resolveGlueW } from './solver/glue';
import { followFootingsW } from './parts/footing';
import { dropSlabRailingsW } from './railings';
import { solveLinks, type LinkSolve } from './solver/resolve';
import { syncTerrainRegionOutlines } from './model';
import { settleWallHostsW } from './objectTypes/wallHost';
import { reprojectOpeningsW } from './wall/openings';
import { keepRoomOutlinesW } from './rooms';
import { pinDrawingsW } from './layout/drawingPlacement';
import { dropUnusedPicturesW } from './doc/pictures';
import { ModelWriter, type TableKey, type TransformReport, type WriteOp, type Writes } from './modelWriter';
import { isPlainRecord, sameModelData } from './changeSet';
import { writerOwns } from './passMemo';

const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

const samePointExact = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
};

/**
 * Whether the solver's copy of an edge holds exactly the input edge's data.
 * The copy is `{ ...e, start, end }` (cloneEdges), so every field but the two
 * endpoints is the input's own value unless the solver replaced or deleted it
 * (it writes `start`, `end` and `sweep` only).
 */
const sameSolvedEdge = (a: Record<string, unknown>, b: Record<string, unknown>): boolean => {
  if (a === b) return true;
  const kb = Object.keys(b);
  if (kb.length !== Object.keys(a).length) return false;
  for (const k of kb) {
    if (!hasOwn(a, k)) return false;
    if (k === 'start' || k === 'end') {
      if (!samePointExact(a[k], b[k])) return false;
    } else if (!Object.is(a[k], b[k])) return false;
  }
  return true;
};

/**
 * Merge a solved model (the link solver's result on `w.model`) back into the
 * writer: an edge whose data the solve left as it was keeps the input's record;
 * a moved edge, and any other record or field the solve replaced (terrain
 * region outlines), goes through the writer. Costs one pass over the edges.
 */
export const mergeSolved = (w: Writes, input: SceneModel, solved: SceneModel): void => {
  if (solved === input) return;
  const a = input as unknown as Record<string, unknown>;
  const b = solved as unknown as Record<string, unknown>;
  for (const k of Object.keys(b)) {
    const pa = a[k];
    const nb = b[k];
    if (pa === nb && hasOwn(a, k)) continue;
    if (k === 'edges' && isPlainRecord(pa) && isPlainRecord(nb)) {
      for (const id of Object.keys(nb)) {
        const x = pa[id] as Record<string, unknown> | undefined;
        const y = nb[id] as Record<string, unknown>;
        if (x && sameSolvedEdge(x, y)) continue;
        w.put('edges', id, y as never);
      }
      for (const id of Object.keys(pa)) if (!hasOwn(nb, id)) w.remove('edges', id);
      continue;
    }
    if (isPlainRecord(pa) && isPlainRecord(nb)) {
      for (const id of Object.keys(nb)) if (pa[id] !== nb[id] || !hasOwn(pa, id)) w.put(k as TableKey, id, nb[id] as never);
      for (const id of Object.keys(pa)) if (!hasOwn(nb, id)) w.remove(k as TableKey, id);
      continue;
    }
    w.setTop(k as keyof SceneModel, nb as never);
  }
  for (const k of Object.keys(a)) if (!hasOwn(b, k)) throw new Error(`mergeSolved: the solver dropped the top-level field ${k}`);
};

/**
 * Put a cell solve's result into the writer (incremental scale, stage 10):
 * each edge the solve wrote whose data changed, then the terrain region
 * outlines that mirror their profiles. Costs the written edges, so a commit
 * whose edit moved one cell writes that cell's edges only.
 */
export const applyLinkSolve = (w: Writes, input: SceneModel, solve: LinkSolve): void => {
  for (const [id, e] of solve.written) {
    const x = input.edges[id] as unknown as Record<string, unknown> | undefined;
    if (x && sameSolvedEdge(x, e as unknown as Record<string, unknown>)) continue;
    w.put('edges', id, e);
  }
  const synced = syncTerrainRegionOutlines(w.model);
  if (synced === w.model) return;
  const before = w.model.terrains;
  for (const id of Object.keys(synced.terrains)) if (synced.terrains[id] !== before[id]) w.put('terrains', id, synced.terrains[id]);
};

/** Whether any journalled edge differs from its record before the journal (value compare; a removed or added edge counts). */
const edgesChanged = (m: SceneModel, journal: Map<Id, unknown>): boolean => {
  for (const [id, was] of journal) {
    const now = m.edges[id];
    if (now === was) continue;
    if (!now || !was || !sameModelData(now, was)) return true;
  }
  return false;
};

/** Decision 1's bound on the settle rounds of one commit (stage 12 behaviour fix 2); the live loop needs two (see runCommitPasses). */
export const SETTLE_ROUNDS = 3;

/** The last {@link runCommitPasses} call: solver rounds run (1 or 2), and whether edges were left for the next commit (never, see runCommitPasses). */
export const settleStats = { rounds: 0, leftover: false };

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

export type CommitPassResult = ({ next: SceneModel; refusal: null } | { next: SceneModel; refusal: string }) & {
  /** Tables of `next` that are the writer's own copies and that nothing else holds (stage 13: the finish compare may restore identities in them in place). */
  privateTables: ReadonlySet<string>;
  /**
   * Stage 13: for a table the transform left as the `before` model's own
   * object and the writer only edited or put existing records in, the ids it
   * wrote: `next`'s table differs from `before`'s only there, in the same key
   * order, so the finish compare checks just those ids.
   */
  writtenOnly: ReadonlyMap<string, ReadonlySet<Id>>;
  /**
   * Stage 17: every edge id the commit wrote (the transform's report and the
   * writer), or null when unknown (no report, or the edges table replaced
   * whole). The store hands it to the link solver's memo (followSolvedEdges).
   */
  edgeIds: ReadonlySet<Id> | null;
};

/**
 * Run the commit passes on `transformed` (the edited draft; never written:
 * every write goes through a writer that copies) against `before` (the model
 * the edit started from; only read). Returns the settled model, and the
 * refusal notice when an opening no longer fits (the caller then drops the
 * whole edit). Records no pass wrote are the transformed model's own objects.
 */
export const runCommitPasses = (
  before: SceneModel,
  transformed: SceneModel,
  opts: {
    unhosted?: readonly Id[];
    lap?: (phase: CommitPassPhase) => void;
    /**
     * Test seam (the write guards): sees every write the passes make through
     * the writer, in order. The store never sets it.
     */
    trace?: (op: WriteOp) => void;
    /**
     * Test seam (the solver oracle, incremental scale stage 3): the link
     * solver to run in place of resolveModel, so the reference commit can run
     * the frozen copy (tests/oracle/frozenSolver). The store never sets it.
     */
    resolve?: (model: SceneModel) => SceneModel;
    /** Test seam: false runs one solver round, the pipeline up to stage 11 (no same-commit settle). */
    settle?: boolean;
    /**
     * Stage 13: run the member passes scoped (passMemo.ts) and the link
     * solve against its identity-keyed side tables. The store's commits and
     * preview frames set it; the shadow check (verifyCommit), the reference
     * commit and every other caller run the full passes, which is the oracle.
     */
    scoped?: boolean;
    /**
     * Stage 17: what the transform wrote (the draft's patches). Its tables
     * are the caller's private objects: the writer takes them as its own (no
     * second copy), the finish compare checks only the written ids, and the
     * link solver compares only those edges. The store's commit sets it.
     */
    transformReport?: TransformReport | null;
  } = {},
): CommitPassResult => {
  const lap = opts.lap ?? (() => {});
  const report = opts.transformReport ?? null;
  const w = new ModelWriter(transformed, opts.trace, report ? { base: before, written: report.written } : undefined);
  const bm = before as unknown as Record<string, unknown>;
  const tm = transformed as unknown as Record<string, unknown>;
  // The edges the transform wrote, when the edges table is the base's or a
  // fresh copy of it (null: replaced whole, or no report).
  const transformEdges: ReadonlySet<Id> | null =
    tm.edges === bm.edges ? new Set() : report?.written.get('edges') ?? null;
  // Calculated parameters (v74) settle first: member variables and the solver
  // read `Parameter.value`, which holds each formula's result. Write only if
  // different: an unchanged table is not re-assigned.
  const params = recomputeCalculatedParameters(w.model.parameters);
  if (params !== w.model.parameters) w.setTop('parameters', params);
  lap('parameters');
  // Stairs (v80): a riser count that follows the stair height is recounted
  // here, so a moved storey, a relinked top or a new going lands in this step.
  fitStairsToSitesW(w);
  lap('stairs');
  // Element tags (v97) leave with their element, in the same undo step.
  pruneOrphanElementTagsW(w);
  // A slab's edge railings leave with the slab, the same way.
  dropSlabRailingsW(before, w);
  lap('tags');
  // Object editors (v56): propagate object-variable aliases onto member
  // variables BEFORE the solver (so an aliased value drives the member's
  // geometry this pass), then reconcile member placement offsets AFTER it.
  propagateMemberVariablesW(w, { scoped: opts.scoped });
  lap('memberVariables');
  // Wall-mount objects (v90): one this edit moved lands on the wall face it
  // is now on (or comes free), then every hosted object re-seats on its wall.
  const unhosted = opts.unhosted?.length ? new Set(opts.unhosted) : undefined;
  // Glue runs first: it diffs the pre-edit model against the edited draft to
  // pick the edit-time master (the side the user moved) and drags followers;
  // then the one-directional offset-link solver settles the rest.
  resolveGlueW(before, w);
  // Footings follow their wall or column, glue-moved walls included, before the
  // solver reads their edges. A footing that moved is an edit glue has not seen:
  // glue runs again so an edge glued to it follows, and footings again for a
  // wall that glue moved. Each round must follow more footings than the last,
  // so the loop ends; a model with no footings skips it.
  for (let n = 0, k = followFootingsW(before, w); k > n; ) {
    n = k;
    resolveGlueW(before, w);
    k = followFootingsW(before, w);
  }
  lap('glue');
  // Same-commit settle (incremental scale stage 12, behaviour fix 2): member
  // reposition runs after the solver and can move an edge a link reads (a
  // link from a member edge a memberOffset variable moves); up to stage 11
  // the next commit's solve caught that link up. The solver now runs again in
  // the same commit when reposition or wall hosts changed an edge.
  //
  // Decision 1 bounds the loop (solver, reposition, wall hosts, solver) at
  // SETTLE_ROUNDS = 3. A second reposition or wall-host pass can never write:
  // reposition reads variables and its own placement records (it moves a
  // member by target minus applied, then records the target as applied), and
  // wall hosts read walls and group transforms; the solver writes none of
  // these. So the live loop ends after the second solve, and the reference
  // (tests/oracle/stage12Passes.ts) runs all three passes in every round, up
  // to three rounds, which checks that claim on every fixture and fuzz.
  settleStats.rounds = 1;
  settleStats.leftover = false;
  // Stage 13: the second solve's input differs from the first's only in the
  // edges the first solve wrote and the edges written after it (the journal),
  // so its memo compares those ids instead of every edge.
  let firstWritten: Id[] = [];
  const solve = (changed?: Iterable<Id>) => {
    const input = w.model;
    if (opts.resolve) mergeSolved(w, input, opts.resolve(input));
    else {
      // Stage 17: the first solve's input differs from `before`'s edges only
      // at the edges the transform and the writer wrote so far.
      const since =
        opts.scoped && !changed && transformEdges && isPlainRecord(bm.edges)
          && !w.replacedTop('edges')
          ? { table: bm.edges as object, ids: [...transformEdges, ...w.touchedIds('edges')] }
          : undefined;
      const r = solveLinks(input, { memo: true, owns: (id) => writerOwns(w, 'edges', id), changed: opts.scoped ? changed : undefined, since });
      firstWritten = [...r.written.keys()];
      applyLinkSolve(w, input, r);
    }
    lap('resolve');
  };
  solve();
  const written1 = firstWritten;
  w.beginJournal('edges');
  repositionMembersW(w, { scoped: opts.scoped });
  lap('repositionMembers');
  settleWallHostsW(before, w, unhosted);
  lap('wallHosts');
  const journal = opts.settle !== false ? w.endJournal('edges') : null;
  if (journal && edgesChanged(w.model, journal)) {
    settleStats.rounds = 2;
    solve(new Set([...written1, ...journal.keys()]));
  }
  // Openings follow their wall through every baseline edit (re-projected from
  // their old world centre); an edit that leaves one without room is refused
  // whole, with a notice naming it, rather than drawing a stale or dropped door.
  const refusal = reprojectOpeningsW(before, w);
  // A room keeps the last outline its walls enclosed (stored before each wall edit near it).
  if (!refusal) keepRoomOutlinesW(before, w);
  // Drawings on sheets stay where they are, and pictures no drawing shows any more go (v129).
  if (!refusal) {
    pinDrawingsW(before, w);
    dropUnusedPicturesW(before, w);
  }
  lap('reprojectOpenings');
  const next = w.model;
  const privateTables = w.ownedTables();
  const writtenOnly = new Map<string, ReadonlySet<Id>>();
  for (const k of privateTables) {
    if (!isPlainRecord(bm[k])) continue;
    const ids = w.writtenIds(k);
    if (!ids) continue;
    if (tm[k] === bm[k]) writtenOnly.set(k, ids);
    else {
      // Stage 17: a fresh table of the transform's that kept its key set.
      const fromTransform = report?.written.get(k);
      if (fromTransform && !report!.reshaped.has(k)) writtenOnly.set(k, new Set([...fromTransform, ...ids]));
    }
  }
  const edgeIds = transformEdges && !w.replacedTop('edges') ? new Set([...transformEdges, ...w.touchedIds('edges')]) : null;
  return refusal ? { next, refusal, privateTables, writtenOnly, edgeIds } : { next, refusal: null, privateTables, writtenOnly, edgeIds };
};
