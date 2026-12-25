/**
 * The copy-on-write commit (incremental scale, stage 4): the user's transform
 * runs on a Mutative draft of the model instead of a full structuredClone.
 *
 * - `draftTransform` runs a transform on a draft and returns the finished
 *   model: the records and tables the transform wrote are new objects, every
 *   other record, table and nested array is the base model's own. The
 *   transform contract is unchanged: it mutates the draft and returns it (or
 *   returns a new model built from it, as some do). While the draft is open,
 *   core's `cloneData` unwraps drafts before copying (structuredClone refuses a
 *   Proxy).
 * - `freezeModel` deep-freezes a model in dev builds and tests, so a write into
 *   a record that history shares throws where it happens. It stops at frozen
 *   objects, so after the first commit it costs the parts the last step made.
 * - `verifyCommit` is the shadow check (`?verifyCommits=1` in a dev build, on by
 *   default in vitest): the passes and the finish compare run again on a full
 *   clone of the transformed model, and the two must agree on refusal, no-op
 *   answer, model data, identity and ChangeSet.
 */
import { create, current, isDraft } from 'mutative';
import type { Id, SceneModel } from '@core/index';
import { setCloneUnwrap, setReadSnapshot } from '@core/cloneData';
import { identityChangeSet, sameModelData, shareUnchanged, type ChangeSet } from '@core/changeSet';
import { runCommitPasses } from '@core/commitPipeline';
import type { TransformReport } from '@core/modelWriter';

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object';

/** `v` with every draft inside it replaced by a plain snapshot of its current state. */
const deepCurrent = <T>(v: T): T => {
  if (!isObj(v)) return v;
  if (isDraft(v)) return current(v) as T;
  if (ArrayBuffer.isView(v)) return v;
  let out: Record<string, unknown> | unknown[] = v as Record<string, unknown>;
  for (const k of Object.keys(v)) {
    const c = (v as Record<string, unknown>)[k];
    const n = deepCurrent(c);
    if (n !== c) {
      if (out === v) out = Array.isArray(v) ? [...v] : { ...(v as Record<string, unknown>) };
      (out as Record<string, unknown>)[k] = n;
    }
  }
  return out as T;
};

/** A draft's current state as plain objects (core's readSnapshot); anything else as itself. */
const snapshotOf = <T>(v: T): T => (isObj(v) && isDraft(v) ? (current(v) as T) : v);

let injectDraftFailure = false;
/**
 * Tests only: make every draft attempt fail after the transform ran (as a
 * draft kept past the commit does), so the store's full-clone fallback runs
 * through real actions. Pair it with `setDraftFallback(true)`.
 */
export const setInjectDraftFailure = (on: boolean): void => {
  injectDraftFailure = on;
};

let fallbackOverride: boolean | null = null;
/**
 * Switch the commit's full-clone fallback on or off; null goes back to the
 * default (on outside vitest, off in vitest so a transform the draft cannot run
 * fails its test). Only the fallback's own tests turn it on.
 */
export const setDraftFallback = (on: boolean | null): void => {
  fallbackOverride = on;
};
export const draftFallbackEnabled = (): boolean => fallbackOverride ?? import.meta.env.MODE !== 'test';

/** Stage 17: the report of each draft-made model, by the model object (see {@link transformReportOf}). */
const reports = new WeakMap<SceneModel, TransformReport>();

/**
 * Stage 17: what the transform that made `transformed` wrote, from Mutative's
 * patches (draftTransform), or null when unknown (a transform that returned a
 * new model object, the full-clone fallback, a model no draft made).
 */
export const transformReportOf = (transformed: SceneModel): TransformReport | null => reports.get(transformed) ?? null;

/**
 * The transform's report from its patches. A patch at `[table, id, ...]`
 * names a written id of a table Mutative copied for this draft (a fresh object
 * nothing else holds); `add` or `remove` at `[table, id]` changes the table's
 * key set. A patch at `[field]` (the table replaced whole, or a scalar) leaves
 * the field out of `written`; one at `[]` (a new root) makes the report unknown.
 */
const reportOf = (base: SceneModel, out: SceneModel, patches: readonly { op: string; path: readonly (string | number)[] }[]): TransformReport | null => {
  const written = new Map<string, Set<Id>>();
  const reshaped = new Set<string>();
  const whole = new Set<string>();
  for (const p of patches) {
    if (p.path.length === 0) return null;
    const k = String(p.path[0]);
    if (p.path.length === 1) {
      whole.add(k);
      continue;
    }
    const id = String(p.path[1]);
    let ids = written.get(k);
    if (!ids) written.set(k, (ids = new Set()));
    ids.add(id);
    if (p.path.length === 2 && p.op !== 'replace') reshaped.add(k);
  }
  const b = base as unknown as Record<string, unknown>;
  const o = out as unknown as Record<string, unknown>;
  for (const k of [...written.keys()]) {
    // Only a table Mutative copied for this draft is the commit's own.
    if (whole.has(k) || o[k] === b[k] || !isObj(o[k]) || Array.isArray(o[k])) {
      written.delete(k);
      reshaped.delete(k);
    }
  }
  return { written, reshaped };
};

/** Run `transform` on a copy-on-write draft of `model`; the finished model shares everything the transform left alone. */
export const draftTransform = (model: SceneModel, transform: (m: SceneModel) => SceneModel): SceneModel => {
  setCloneUnwrap(deepCurrent);
  setReadSnapshot(snapshotOf);
  try {
    // Stage 17: with patches, so the commit knows the ids the transform wrote
    // (transformReportOf) and compares only those.
    const [out, patches] = create(
      model,
      (draft) => {
        const r = transform(draft as SceneModel);
        if (injectDraftFailure) throw new Error('DataCloneError: injected draft failure (setInjectDraftFailure)');
        // The draft itself (the usual contract): Mutative finishes it. A new
        // object built from it: Mutative replaces the unchanged drafts inside.
        return (r === draft || r === undefined ? undefined : r) as never;
      },
      { enablePatches: true },
    ) as unknown as [SceneModel, { op: string; path: (string | number)[] }[]];
    if (out !== model) {
      const report = reportOf(model, out, patches);
      if (report) reports.set(out, report);
    }
    return out;
  } finally {
    setCloneUnwrap(null);
    setReadSnapshot(null);
  }
};

/** Whether an error came from the draft machinery rather than from the transform's own logic. */
export const isDraftFailure = (e: unknown): boolean => {
  const msg = e instanceof Error ? `${e.name} ${e.message}` : String(e);
  return /DataCloneError|could not be cloned|revoked|Either the value is returned|draft/i.test(msg);
};

let freezeOverride: boolean | null = null;
/**
 * Switch model freezing on or off; null goes back to the default (on in dev
 * builds and tests, never in production). Only the harness self-tests turn it
 * off, to plant the in-place write the freeze otherwise refuses.
 */
export const setFreezeModels = (on: boolean | null): void => {
  freezeOverride = on;
};

const deepFreeze = (x: unknown): void => {
  if (!isObj(x) || Object.isFrozen(x) || ArrayBuffer.isView(x)) return;
  Object.freeze(x);
  for (const k of Object.keys(x)) deepFreeze(x[k]);
};

/** On in dev builds, unless the page was opened with `?freezeModels=0` (the stress driver, which times production behaviour). */
const freezeDefault = ((): boolean => {
  if (!import.meta.env.DEV) return false;
  try {
    return !(typeof location !== 'undefined' && new URLSearchParams(location.search).get('freezeModels') === '0');
  } catch {
    return true;
  }
})();

/** Whether models are frozen now (dev builds and tests, unless switched off). */
export const modelsFrozen = (): boolean => freezeOverride ?? freezeDefault;

/**
 * DEV shadow mode of the 2D derived runtime (stage 8, core/derived/shadow.ts):
 * on in dev builds and tests; off under `?freezeModels=0` or with freezing
 * switched off (the stress driver and node probes time production behaviour),
 * under `?derivedShadow=0`, or with CADD_DERIVED_SHADOW=0.
 */
const shadowDefault = ((): boolean => {
  if (!import.meta.env.DEV) return false;
  if (typeof process !== 'undefined' && process.env?.CADD_DERIVED_SHADOW === '0') return false;
  if (import.meta.env.MODE === 'test') return true;
  try {
    if (typeof location === 'undefined') return true;
    const q = new URLSearchParams(location.search);
    return q.get('freezeModels') !== '0' && q.get('derivedShadow') !== '0';
  } catch {
    return true;
  }
})();
let shadowOverride: boolean | null = null;
/** Switch the derived shadow on or off; null goes back to the default. */
export const setDerivedShadow = (on: boolean | null): void => {
  shadowOverride = on;
};
export const derivedShadowEnabled = (): boolean => shadowOverride ?? (freezeOverride === false ? false : shadowDefault);

/** Deep-freeze `x` (dev and tests): stops at an object already frozen. */
export const freezeModel = (x: unknown): void => {
  if (freezeOverride ?? freezeDefault) deepFreeze(x);
};

const verifyFlag = (): boolean => {
  if (!import.meta.env.DEV) return false;
  if (import.meta.env.MODE === 'test') return typeof process === 'undefined' || process.env.CADD_VERIFY_COMMITS !== '0';
  try {
    return typeof location !== 'undefined' && new URLSearchParams(location.search).get('verifyCommits') === '1';
  } catch {
    return false;
  }
};

let verifyOverride: boolean | null = null;
/** Switch the shadow check on or off (tests and the stress drivers); null goes back to the default. */
export const setVerifyCommits = (on: boolean | null): void => {
  verifyOverride = on;
};
export const verifyCommitsEnabled = (): boolean => verifyOverride ?? verifyFlag();

const sortedChanges = (c: ChangeSet): string =>
  JSON.stringify({
    tables: [...c.tables].filter(([, v]) => v.size > 0).map(([t, v]) => [t, [...v].sort()]).sort(),
    top: [...c.top].sort(),
    opaque: c.opaque,
  });

/**
 * The shadow check: run the passes and the finish compare again on a full
 * structuredClone of the transformed model (the stage 3 way: nothing shared,
 * every record compared) and return what differs from the store's result
 * (empty = the same). The transform itself is not run again: transforms push
 * ids and notices into their closures, so a second run inside the app would
 * change what the action returns. The commitEquivalence harness replays it
 * under its own control (tests/helpers/commitEquivalence.ts).
 */
export const verifyCommit = (args: {
  before: SceneModel;
  transformed: SceneModel;
  unhosted?: readonly Id[];
  refusal: string | null;
  unchanged: boolean;
  result: SceneModel;
  changes: ChangeSet | null;
}): string[] => {
  const out: string[] = [];
  const ref = runCommitPasses(args.before, structuredClone(args.transformed), { unhosted: args.unhosted });
  if (ref.refusal !== args.refusal) out.push(`refusal: draft ${JSON.stringify(args.refusal)}, full clone ${JSON.stringify(ref.refusal)}`);
  if (ref.refusal || args.refusal) return out;
  const shared = shareUnchanged(args.before, ref.next);
  if (shared.same !== args.unchanged) out.push(`unchanged: draft ${args.unchanged}, full clone ${shared.same}`);
  if (!sameModelData(shared.model, args.result)) out.push('model data differs from the full-clone commit');
  const idDiff = identityChangeSet(args.before, args.result);
  if (sortedChanges(idDiff) !== sortedChanges(shared.changes)) out.push(`identity: the records the draft commit replaced differ from the full-clone ChangeSet (${sortedChanges(idDiff)} vs ${sortedChanges(shared.changes)})`);
  if (args.changes && sortedChanges(args.changes) !== sortedChanges(shared.changes)) out.push('ChangeSet differs from the full-clone commit');
  return out;
};
