/**
 * commitEquivalence harness (incremental scale, stage 3; design section 7,
 * the guard of stage 4 and later): every store commit is recomputed with the
 * reference pipeline (tests/oracle/referenceCommit.ts: the commit passes with
 * the frozen solver, the finish value compare, the frozen linkViolations) on
 * independent inputs, and the two must agree.
 *
 * The reference's inputs do not come from the store's draft: it starts from
 * `pristine` (a full structuredClone the store takes before it makes its
 * draft) and from the commit's transform replayed on a full structuredClone of
 * `pristine` with the same ids. The checks:
 *
 * - the base was not written: `before` still equals `pristine` after the commit;
 * - the transform dropped or added no write: the store's transformed draft
 *   equals the replay on a full copy;
 * - the same refusal (or none);
 * - the same "unchanged" answer (a no-op keeps the model object);
 * - the same model data;
 * - the same identity: the store's result differs from `before` by identity
 *   in exactly the records the reference's value compare names (so unchanged
 *   records kept their objects, and nothing changed was handed back stale);
 * - the same ChangeSet;
 * - the same link warnings;
 * - the undo history: a changed commit pushes exactly one step, `before`, and
 *   clears the redo list; a no-op or a refusal leaves the history as it was.
 *
 * What it shares with the store, and so cannot see:
 * - the transform code itself (the store action's recipe) runs from live src
 *   on both sides, so a recipe that computes the wrong edit is not seen;
 * - the read-only helpers the frozen passes still import live (stair
 *   builders, wall offsets, wallNodeDragSet, defMemberIds; the list is pinned
 *   in tests/oracle/frozenCommit.test.ts) and pure geometry.
 * The commit passes, the finish compare and linkViolations are frozen copies
 * (tests/oracle/frozenCommit, tests/oracle/frozenSolver), so a pass that a
 * later stage moves onto a ModelWriter, scopes or caches is compared with
 * today's pass.
 *
 * What it does not see at all: model changes that do not go through `commit`.
 * Undo, redo, load and Space switch are checked by `checkHistoryStep` below;
 * the bypass setters (createItem, the parked template edit, the opening
 * catalog; edge push-pull until stage 12) are listed as unguarded in the build log until stage 4
 * routes them through commit.
 *
 * Usage: `const r = withCommitEquivalence(() => { ...store actions... })`,
 * then `expect(r.mismatches).toEqual([])`. The store hands each commit to the
 * harness through the commit tap (src/state/commitTap.ts).
 */
import { identityChangeSet, sameModelData, shareUnchanged as frozenShare, type ChangeSet } from '../oracle/frozenCommit/changeSet';
import { deserializeSaveFile, type Id, type SceneModel } from '@core/index';
import { setCommitTap, type CommitTapRecord } from '@state/commitTap';
import { MAX_HISTORY, type History } from '@state/slices/history';
import { useStore } from '@state/store';
import { commitPasses } from '../oracle/referenceCommit';
import { oracleGlueViolations } from '../oracle/glueOracle';
import { resolveModel as frozenResolve, linkViolations as frozenViolations, type LinkViolation } from '../oracle/frozenSolver/resolve';

export interface EquivalenceReport {
  commits: number;
  refused: number;
  unchanged: number;
  changed: number;
  /** Checked undo, redo, load and Space switch steps. */
  steps: number;
  /** One line per disagreement: the commit's index and label, and what differed. */
  mismatches: string[];
  /** Model changes made inside `bypass` (outside commit on purpose), by label. */
  bypassed: string[];
}

const asSorted = (c: ChangeSet | null): unknown =>
  c && { tables: Object.fromEntries([...c.tables].filter(([, v]) => v.size > 0).map(([t, v]) => [t, [...v].sort()]).sort()), top: [...c.top].sort(), opaque: c.opaque };

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Glue warnings agree: the same glues in the same order, errors within 1e-6 mm (two independent measures). */
export const sameGlueWarnings = (a: readonly { glueId: Id; error: number }[] | null, b: readonly { glueId: Id; error: number }[] | null): boolean =>
  (a?.length ?? 0) === (b?.length ?? 0) && (a ?? []).every((x, i) => x.glueId === b![i].glueId && Math.abs(x.error - b![i].error) < 1e-6);

/** The first few records (table.id, or a top-level field) whose data differs between two models, for a mismatch line. */
const differingRecords = (a: SceneModel, b: SceneModel, max = 6): string[] => {
  const out: string[] = [];
  const ra = a as unknown as Record<string, unknown>;
  const rb = b as unknown as Record<string, unknown>;
  for (const k of new Set([...Object.keys(ra), ...Object.keys(rb)])) {
    const ta = ra[k];
    const tb = rb[k];
    if (sameModelData(ta, tb)) continue;
    if (ta && tb && typeof ta === 'object' && typeof tb === 'object' && !Array.isArray(ta)) {
      const A = ta as Record<string, unknown>;
      const B = tb as Record<string, unknown>;
      for (const id of new Set([...Object.keys(A), ...Object.keys(B)])) if (!sameModelData(A[id], B[id])) out.push(`${k}.${id} store ${JSON.stringify(A[id])?.slice(0, 160)} reference ${JSON.stringify(B[id])?.slice(0, 160)}`);
    } else out.push(k);
    if (out.length >= max) break;
  }
  return out.slice(0, max);
};

/** What is wrong with the undo history around one commit (empty = right). */
const historyMismatches = (r: CommitTapRecord): string[] => {
  const hb = r.historyBefore;
  const ha = r.historyAfter;
  const out: string[] = [];
  if (r.refusal || r.unchanged) {
    const kept = ha.past.length === hb.past.length && ha.future.length === hb.future.length && ha.past.every((m, i) => m === hb.past[i]) && ha.future.every((m, i) => m === hb.future[i]);
    if (!kept) out.push(`history: a ${r.refusal ? 'refused' : 'no-op'} commit changed it (past ${hb.past.length} -> ${ha.past.length}, future ${hb.future.length} -> ${ha.future.length})`);
    return out;
  }
  const want = Math.min(hb.past.length + 1, MAX_HISTORY);
  if (ha.past.length !== want) out.push(`history: past ${hb.past.length} -> ${ha.past.length}, expected ${want} (one undo step)`);
  else {
    if (ha.past[ha.past.length - 1] !== r.before) out.push('history: the new undo step is not the model the commit started from');
    const drop = hb.past.length + 1 - want;
    for (let i = 0; i < want - 1; i++)
      if (ha.past[i] !== hb.past[i + drop]) {
        out.push(`history: older undo step ${i} was replaced`);
        break;
      }
  }
  if (ha.future.length !== 0) out.push(`history: a changed commit left ${ha.future.length} redo steps`);
  return out;
};

/** Compare one tapped store commit with the reference commit of the same edit. Returns what differed (empty = equivalent). */
export const compareWithReference = (r: CommitTapRecord): string[] => {
  const out: string[] = [];
  // The base model must come out of the commit as it went in.
  if (!sameModelData(r.pristine, r.before)) out.push('base written: the model the commit started from no longer equals its pre-commit copy');
  // The transform, replayed on a full copy of the pre-commit model.
  let input: SceneModel;
  try {
    input = r.replay();
  } catch (e) {
    out.push(`transform replay failed: ${(e as Error).message}`);
    input = structuredClone(r.transformed);
  }
  if (!sameModelData(input, r.transformed)) out.push('transform: the store draft differs from the transform replayed on a full copy (a dropped or extra write)');
  const sameHistory = () => {
    const hb = r.historyBefore;
    const ha = r.historyAfter;
    return !(ha.past.length !== hb.past.length || ha.future.length !== hb.future.length || ha.past.some((m, i) => m !== hb.past[i]) || ha.future.some((m, i) => m !== hb.future[i]));
  };
  if (r.historyless && !r.passes) {
    // A history-less commit (stage 4): no passes, no undo step, warnings kept.
    const hb = r.historyBefore;
    const ha = r.historyAfter;
    if (ha.past.length !== hb.past.length || ha.future.length !== hb.future.length || ha.past.some((m, i) => m !== hb.past[i]) || ha.future.some((m, i) => m !== hb.future[i]))
      out.push('history: a history-less commit changed the undo or redo list');
    const ref = frozenShare(r.pristine, input);
    if (ref.same !== r.unchanged) out.push(`unchanged: store ${r.unchanged}, reference ${ref.same}`);
    if (!sameModelData(r.after, ref.model)) out.push('model data differs');
    if (!same(asSorted(r.changes), asSorted(ref.changes))) out.push(`ChangeSet: store ${JSON.stringify(asSorted(r.changes))}, reference ${JSON.stringify(asSorted(ref.changes))}`);
    if (!r.unchanged && !same(asSorted(identityChangeSet(r.before, r.after)), asSorted(ref.changes))) out.push('identity: the records the store replaced differ from the reference ChangeSet');
    return out;
  }
  // A history-less commit with passes (stage 12: the parameter resolve on a Space switch):
  // the reference commit's result, warnings included, and no undo step.
  if (r.historyless) {
    if (!sameHistory()) out.push('history: a history-less commit changed the undo or redo list');
  } else out.push(...historyMismatches(r));
  const ref = commitPasses(r.pristine, input, { unhosted: r.unhosted, solver: 'frozen' });
  if (ref.refusal !== r.refusal) out.push(`refusal: store ${JSON.stringify(r.refusal)}, reference ${JSON.stringify(ref.refusal)}`);
  if (r.refusal || ref.refusal) {
    if (r.after !== r.before) out.push('a refused commit replaced the model');
    return out;
  }
  if (ref.unchanged !== r.unchanged) out.push(`unchanged: store ${r.unchanged}, reference ${ref.unchanged}`);
  if (r.unchanged && r.after !== r.before) out.push('a no-op commit replaced the model object');
  if (!sameModelData(r.after, ref.model)) out.push(`model data differs: ${differingRecords(r.after, ref.model).join(', ')}`);
  if (!same(asSorted(r.changes), asSorted(ref.changes))) out.push(`ChangeSet: store ${JSON.stringify(asSorted(r.changes))}, reference ${JSON.stringify(asSorted(ref.changes))}`);
  // Identity: what the store replaced is exactly what the reference's value compare names.
  if (!r.unchanged && !same(asSorted(identityChangeSet(r.before, r.after)), asSorted(ref.changes)))
    out.push(`identity: store replaced ${JSON.stringify(asSorted(identityChangeSet(r.before, r.after)))}, reference changed ${JSON.stringify(asSorted(ref.changes))}`);
  if (!r.unchanged && !same(r.linkWarnings, ref.violations)) out.push(`link warnings: store ${JSON.stringify(r.linkWarnings)}, reference ${JSON.stringify(ref.violations)}`);
  if (!r.unchanged && !sameGlueWarnings(r.glueWarnings, ref.glueViolations)) out.push(`glue warnings: store ${JSON.stringify(r.glueWarnings)}, reference ${JSON.stringify(ref.glueViolations)}`);
  return out;
};

// ---------------------------------------------------------------------------
// Model changes that do not go through commit (stage 3 review fix): undo,
// redo, load, Space switch, and anything else that sets the model.
// ---------------------------------------------------------------------------

/** The store fields a history step reads and writes. */
export interface StoreSide {
  model: SceneModel;
  history: History;
  linkWarnings: LinkViolation[] | null;
  glueWarnings: { glueId: Id; error: number }[] | null;
  activeSpaceId: Id;
  inactiveSpaceData: Record<Id, { model: SceneModel; history: History }>;
}

const sideOf = (s: StoreSide): StoreSide => ({
  model: s.model,
  history: s.history,
  linkWarnings: s.linkWarnings,
  glueWarnings: s.glueWarnings,
  activeSpaceId: s.activeSpaceId,
  inactiveSpaceData: s.inactiveSpaceData,
});

const sameList = (a: readonly SceneModel[], b: readonly SceneModel[]): boolean => a.length === b.length && a.every((m, i) => m === b[i]);

/**
 * What is wrong with one undo or redo step (empty = right). `before` and
 * `after` are the store sides around the step's own model change; `snapshots`
 * holds a full copy of each model taken when it entered the history, so a
 * history entry written after the fact (a copy-on-write commit that shared a
 * record and then wrote into it) shows when the step hands it back.
 *
 * Link warnings: today undo and redo keep the warnings the last commit set
 * (design section 3, "violations on undo" is a stage 12 behaviour fix). Pass
 * `warnings: 'recomputed'` once that lands: the warnings must then equal the
 * frozen linkViolations of the restored model.
 */
export const checkHistoryStep = (
  op: 'undo' | 'redo',
  before: StoreSide,
  after: StoreSide,
  snapshots: WeakMap<SceneModel, SceneModel>,
  warnings: 'kept' | 'recomputed' = 'recomputed',
): string[] => {
  const out: string[] = [];
  const hb = before.history;
  const ha = after.history;
  const from = op === 'undo' ? hb.past : hb.future;
  if (from.length === 0) {
    if (after.model !== before.model || !sameList(ha.past, hb.past) || !sameList(ha.future, hb.future))
      out.push(`${op} with nothing to ${op} changed the model or the history`);
    return out;
  }
  const want = op === 'undo' ? hb.past[hb.past.length - 1] : hb.future[0];
  if (after.model !== want) out.push(`${op}: the model is not the ${op === 'undo' ? 'last undo' : 'first redo'} step`);
  const wantPast = op === 'undo' ? hb.past.slice(0, -1) : [...hb.past, before.model].slice(-MAX_HISTORY);
  const wantFuture = op === 'undo' ? [before.model, ...hb.future].slice(0, MAX_HISTORY) : hb.future.slice(1);
  if (!sameList(ha.past, wantPast)) out.push(`${op}: undo list ${hb.past.length} -> ${ha.past.length}, expected ${wantPast.length} with the same steps`);
  if (!sameList(ha.future, wantFuture)) out.push(`${op}: redo list ${hb.future.length} -> ${ha.future.length}, expected ${wantFuture.length} with the same steps`);
  const snap = snapshots.get(after.model);
  if (snap && !sameModelData(snap, after.model)) out.push(`${op}: the restored step was written after it entered the history`);
  if (warnings === 'kept') {
    if (after.linkWarnings !== before.linkWarnings) out.push(`${op}: link warnings changed (today they are kept until the next commit)`);
  } else {
    const v = frozenViolations(after.model);
    if (!same(after.linkWarnings, v.length ? v : null)) out.push(`${op}: link warnings ${JSON.stringify(after.linkWarnings)}, recomputed ${JSON.stringify(v)}`);
    const g = oracleGlueViolations(after.model);
    if (!sameGlueWarnings(after.glueWarnings, g.length ? g : null)) out.push(`${op}: glue warnings ${JSON.stringify(after.glueWarnings)}, recomputed ${JSON.stringify(g)}`);
  }
  return out;
};

/** The store's link and glue warnings against the frozen measures of its model (empty = right). */
const warningsMismatch = (op: string, after: StoreSide): string[] => {
  const out: string[] = [];
  const v = frozenViolations(after.model);
  if (!same(after.linkWarnings, v.length ? v : null)) out.push(`${op}: link warnings ${JSON.stringify(after.linkWarnings)}, recomputed ${JSON.stringify(v)}`);
  const g = oracleGlueViolations(after.model);
  if (!sameGlueWarnings(after.glueWarnings, g.length ? g : null)) out.push(`${op}: glue warnings ${JSON.stringify(after.glueWarnings)}, recomputed ${JSON.stringify(g)}`);
  return out;
};

/**
 * What is wrong with a load (empty = right): the history starts empty, the
 * warnings are those of the loaded model (final review; they were cleared
 * before), and the active model equals a full recompute of the
 * saved bytes (deserialize, then the frozen resolveModel). Opening type
 * snapshots are compared through the round trip instead (they are rebuilt
 * from their object Spaces at load), so they are left out here.
 */
export const checkLoad = (json: string, after: StoreSide): string[] => {
  const out: string[] = [];
  if (after.history.past.length || after.history.future.length) out.push('load: the history does not start empty');
  out.push(...warningsMismatch('load', after));
  const parsed = deserializeSaveFile(json);
  const raw = 'project' in parsed ? parsed.project.models[after.activeSpaceId] : parsed.model;
  if (!raw) return [...out, `load: the file has no model for the active Space ${after.activeSpaceId}`];
  const expected = frozenResolve(raw);
  const strip = (m: SceneModel): SceneModel => ({ ...m, openingTypes: undefined });
  if (!sameModelData(strip(after.model), strip(expected))) out.push('load: the active model differs from a full recompute of the saved bytes');
  return out;
};

/**
 * What is wrong with a Space switch (empty = right): the outgoing model and
 * history are parked as they were (same objects), the incoming Space's parked
 * history becomes the store's, its model comes back with the outgoing
 * parameters (project-global, v58) and otherwise as it was parked, and the
 * warnings are those of the incoming model (final review; they were cleared
 * before). The parked model is compared with the copy taken when
 * it was parked, so a write into a parked model shows.
 */
export const checkSwitchSpace = (spaceId: Id, before: StoreSide, after: StoreSide, snapshots: WeakMap<SceneModel, SceneModel>): string[] => {
  const out: string[] = [];
  const target = before.inactiveSpaceData[spaceId];
  if (!target) return after.model === before.model ? [] : [`switch: no parked Space ${spaceId}, yet the model changed`];
  if (after.activeSpaceId !== spaceId) out.push(`switch: active Space ${after.activeSpaceId}, expected ${spaceId}`);
  const parked = after.inactiveSpaceData[before.activeSpaceId];
  if (!parked || parked.model !== before.model || parked.history !== before.history) out.push('switch: the outgoing model or history was not parked as it was');
  if (after.inactiveSpaceData[spaceId]) out.push('switch: the incoming Space is still parked');
  if (after.history !== target.history) out.push('switch: the incoming history is not the parked one');
  if (!sameModelData(after.model, { ...target.model, parameters: before.model.parameters })) out.push('switch: the incoming model is not the parked one with the current parameters');
  const snap = snapshots.get(target.model);
  if (snap && !sameModelData(snap, target.model)) out.push('switch: the parked model was written while it was parked');
  out.push(...warningsMismatch('switch', after));
  return out;
};

/** The checked store operations `withCommitEquivalence` hands its body. */
export interface EquivalenceOps {
  undo: () => void;
  redo: () => void;
  load: (json: string) => void;
  switchSpace: (spaceId: Id) => void;
  /** Run a store action that sets the model outside commit on purpose; its model changes are listed in `bypassed`, not as mismatches. */
  bypass: (label: string, fn: () => void) => void;
}

export interface EquivalenceOptions {
  /** How undo and redo treat link warnings: 'kept' today, 'recomputed' after stage 12. */
  undoWarnings?: 'kept' | 'recomputed';
}

/**
 * Run `fn` (store actions) with every commit checked against the reference
 * pipeline. Undo, redo, load and Space switch go through the ops `fn` is
 * handed (`h.undo()` and so on), which check them too. Every other change of
 * the store's model that no commit explains is a mismatch ("model changed
 * outside commit"), unless it runs inside `h.bypass(label, ...)`. At the end
 * every undo and redo step still equals the copy taken when it entered the
 * history.
 */
export const withCommitEquivalence = (fn: (ops: EquivalenceOps) => void, opts: EquivalenceOptions = {}): EquivalenceReport => {
  const report: EquivalenceReport = { commits: 0, refused: 0, unchanged: 0, changed: 0, steps: 0, mismatches: [], bypassed: [] };
  const snapshots = new WeakMap<SceneModel, SceneModel>();
  const snap = (m: SceneModel) => {
    if (!snapshots.has(m)) snapshots.set(m, structuredClone(m));
  };
  type Transition = { prev: StoreSide; next: StoreSide; by: string | null };
  const transitions: Transition[] = [];
  let bypassLabel: string | null = null;
  const unsubscribe = useStore.subscribe((s, p) => {
    if (s.model !== p.model) transitions.push({ prev: sideOf(p), next: sideOf(s), by: bypassLabel ? `bypass ${bypassLabel}` : null });
  });
  // Every model change so far must be explained by a commit, a checked op or a declared bypass.
  const settleTransitions = () => {
    for (const t of transitions.splice(0)) {
      if (t.by === null) report.mismatches.push(`model changed outside commit (no commit, undo, redo, load or Space switch explains it; ${Object.keys(t.next.model.edges).length} edges)`);
      else if (t.by.startsWith('bypass ')) report.bypassed.push(t.by.slice(7));
    }
  };
  setCommitTap((r) => {
    const i = report.commits++;
    if (r.refusal) report.refused++;
    else if (r.unchanged) report.unchanged++;
    else report.changed++;
    for (const m of compareWithReference(r)) report.mismatches.push(`#${i} ${r.label ?? 'unlabeled'}: ${m}`);
    if (!r.refusal && !r.unchanged) {
      snapshots.set(r.before, r.pristine);
      // A commit made inside a declared bypass (stage 12: the resolve after deleting the active Space) is still a checked commit.
      const t = [...transitions].reverse().find((x) => (x.by === null || x.by.startsWith('bypass ')) && x.prev.model === r.before && x.next.model === r.after);
      if (t) t.by = 'commit';
      else report.mismatches.push(`#${i} ${r.label ?? 'unlabeled'}: a changed commit with no matching store change`);
    }
  });
  /** Run one checked op: its own model change is the first one it makes; any later one must be a commit. */
  const checked = (name: string, act: () => void, check: (before: StoreSide, after: StoreSide) => string[], prepare?: (before: StoreSide) => void) => {
    settleTransitions();
    const before = sideOf(useStore.getState());
    prepare?.(before);
    const start = transitions.length;
    act();
    report.steps++;
    const own = transitions[start];
    if (own && own.by !== null) report.mismatches.push(`${name}: its first model change was a commit, not the ${name} itself`);
    if (own) own.by = name;
    const after = own ? own.next : sideOf(useStore.getState());
    for (const m of check(own ? own.prev : before, after)) report.mismatches.push(`${name}: ${m}`);
    settleTransitions();
  };
  const ops: EquivalenceOps = {
    undo: () => checked('undo', () => useStore.getState().undo(), (b, a) => checkHistoryStep('undo', b, a, snapshots, opts.undoWarnings), (b) => snap(b.model)),
    redo: () => checked('redo', () => useStore.getState().redo(), (b, a) => checkHistoryStep('redo', b, a, snapshots, opts.undoWarnings), (b) => snap(b.model)),
    load: (json) =>
      checked(
        'load',
        () => useStore.getState().loadJson(json),
        (_b, a) => checkLoad(json, a),
      ),
    switchSpace: (spaceId) =>
      checked(
        'switch',
        () => useStore.getState().switchSpace(spaceId),
        (b, a) => checkSwitchSpace(spaceId, b, a, snapshots),
        (b) => snap(b.model),
      ),
    bypass: (label, act) => {
      settleTransitions();
      bypassLabel = label;
      try {
        act();
      } finally {
        bypassLabel = null;
      }
      settleTransitions();
    },
  };
  try {
    fn(ops);
    settleTransitions();
    // Every step still in the history equals the copy taken when it entered it.
    const h = useStore.getState().history;
    let written = 0;
    for (const m of [...h.past, ...h.future]) {
      const s = snapshots.get(m);
      if (s && !sameModelData(s, m)) written++;
    }
    if (written) report.mismatches.push(`history: ${written} undo/redo steps were written after they entered the history`);
  } finally {
    setCommitTap(null);
    unsubscribe();
  }
  return report;
};
