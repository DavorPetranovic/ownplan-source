/**
 * FROZEN ORACLE COPY (incremental scale, stage 3 review fix). Do not edit.
 *
 * Verbatim copy of src/core/changeSet.ts at stream/scale 3c7c6956 (behaviour identical to f1af428d), imports
 * rewritten to the other frozen copies. The reference commit
 * (tests/oracle/referenceCommit.ts) runs only these copies, so the copy-on-write
 * commit (stage 4) and the scoped passes (stage 13) cannot share a bug with it.
 * Its content hash is pinned by tests/oracle/frozenCommit.test.ts.
 */
/**
 * The identity spine (incremental scale, stage 2): what a commit changed.
 *
 * A {@link ChangeSet} names, per record table (walls, edges, extrusions...),
 * the ids a model step added, removed or changed, and the top-level fields
 * whose value object was replaced. It is the single source of "what changed"
 * for history, the action log and (later stages) the derived caches and 3D
 * layers, so nothing downstream has to re-diff the model.
 *
 * Until the copy-on-write commit lands (roadmap stage 4) the commit's
 * ChangeSet is a by-product of {@link shareUnchanged}, the value compare that
 * hands every unchanged record its old identity back (the interim finish()).
 * That walk is still O(model); its output already has the final shape.
 *
 * Contract, for a commit step `prev -> next` that went through shareUnchanged:
 * a record keeps its object identity exactly when it is not listed, so
 * `identityChangeSet(prev, next)` equals the commit's ChangeSet. Steps that do
 * not go through commit (undo, redo, load, a Space switch) are diffed by
 * identity, which is cheap because unchanged tables and records are shared.
 *
 * React-free and store-free: src/core must not import src/state.
 */
import type { SceneModel } from '../../../src/core/types';

export interface ChangeSet {
  /**
   * Per record table: the ids added, removed, or whose record changed. Only
   * tables with at least one such id appear. A table that appeared or
   * disappeared as a whole lists every id it holds.
   */
  tables: Map<string, Set<string>>;
  /**
   * Every top-level field whose value object is not the one the previous model
   * held (scalars that changed, tables that were replaced, fields added or
   * removed). A table listed in `tables` is always listed here too; a table
   * here with no entry in `tables` was only re-ordered.
   */
  top: Set<string>;
  /**
   * The step could not be itemised (a whole new model, such as a file load):
   * a consumer must treat everything as changed. `tables` and `top` still name
   * what differs by identity.
   */
  opaque: boolean;
}

export const emptyChangeSet = (): ChangeSet => ({ tables: new Map(), top: new Set(), opaque: false });

export const isEmptyChangeSet = (c: ChangeSet): boolean => !c.opaque && c.top.size === 0 && c.tables.size === 0;

/** Number of record ids the change set names, over all tables. */
export const changeSetRecordCount = (c: ChangeSet): number => {
  let n = 0;
  for (const ids of c.tables.values()) n += ids.size;
  return n;
};

const addId = (c: ChangeSet, table: string, id: string): void => {
  let ids = c.tables.get(table);
  if (!ids) c.tables.set(table, (ids = new Set()));
  ids.add(id);
};

/** Union of change sets, in order (the merged result of consecutive steps, as a superset). */
export const mergeChangeSets = (sets: readonly ChangeSet[]): ChangeSet => {
  const out = emptyChangeSet();
  for (const c of sets) {
    if (c.opaque) out.opaque = true;
    for (const k of c.top) out.top.add(k);
    for (const [t, ids] of c.tables) for (const id of ids) addId(out, t, id);
  }
  return out;
};

/**
 * The action log's `touched` payload (ActionEvent.touched): per table, the ids
 * the step added, removed or changed. Tables with no ids are omitted, so an
 * empty object is a no-op step. Replaces the JSON diff (diffModelIds) the
 * commit used to run for it.
 */
export const changeSetTouched = (c: ChangeSet): Record<string, string[]> => {
  const out: Record<string, string[]> = {};
  for (const [t, ids] of c.tables) if (ids.size) out[t] = [...ids];
  return out;
};

/**
 * Structural equality for two model snapshots (plain JSON-like data: objects,
 * arrays, primitives, typed arrays). Anything else compares by reference, so an
 * unknown shape counts as changed and still records an undo step. Exits on the
 * first difference, so a real edit costs little.
 */
export const sameModelData = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameModelData(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  if (ArrayBuffer.isView(a) || ArrayBuffer.isView(b)) {
    if (!ArrayBuffer.isView(a) || !ArrayBuffer.isView(b) || a.constructor !== b.constructor) return false;
    const x = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
    const y = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
    if (x.length !== y.length) return false;
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
    return true;
  }
  const pa = Object.getPrototypeOf(a);
  const pb = Object.getPrototypeOf(b);
  if (pa !== pb || (pa !== Object.prototype && pa !== null)) return false;
  const ka = Object.keys(a as object);
  const kb = Object.keys(b as object);
  if (ka.length !== kb.length) return false;
  const ob = b as Record<string, unknown>;
  const oa = a as Record<string, unknown>;
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(ob, k)) return false;
    if (!sameModelData(oa[k], ob[k])) return false;
  }
  return true;
};

export const isPlainRecord = (x: unknown): x is Record<string, unknown> => {
  if (!x || typeof x !== 'object' || Array.isArray(x) || ArrayBuffer.isView(x)) return false;
  const p = Object.getPrototypeOf(x);
  return p === Object.prototype || p === null;
};

const listAll = (c: ChangeSet, table: string, rec: unknown): void => {
  if (isPlainRecord(rec)) for (const id of Object.keys(rec)) addId(c, table, id);
};

/**
 * Reconcile a freshly resolved model against the one it replaces, so data that
 * did not change keeps its object identity (structural sharing). Every
 * top-level field, and every entry of a top-level record table (walls, edges,
 * extrusions...), that is data-equal to the previous one is taken from
 * `prev`. A table whose entries were all reused, in the same key order, is
 * itself reused. The result holds exactly `next`'s data with `next`'s key
 * order, so nothing a reader can see changes; undo snapshots then share their
 * unchanged records and a renderer can skip an element whose record kept its
 * identity. `same` is true when `next` holds the same data as `prev` (what
 * `sameModelData(prev, next)` answers), in which case `model` is `prev`.
 *
 * `changes` is the step's ChangeSet (empty when `same`): every record that did
 * not keep its identity, every removed record, every replaced top-level field.
 * Shared records must never be edited in place: commits always edit a clone.
 */
export const shareUnchanged = (
  prev: SceneModel,
  next: SceneModel,
): { model: SceneModel; same: boolean; changes: ChangeSet } => {
  const changes = emptyChangeSet();
  if (prev === next) return { model: prev, same: true, changes };
  const a = prev as unknown as Record<string, unknown>;
  const b = next as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const prevKeys = Object.keys(a);
  const nextKeys = Object.keys(b);
  let same = prevKeys.length === nextKeys.length;
  let identical = same;
  nextKeys.forEach((k, i) => {
    const has = Object.prototype.hasOwnProperty.call(a, k);
    if (!has) same = false;
    if (prevKeys[i] !== k) identical = false;
    const pa = has ? a[k] : undefined;
    const nb = b[k];
    if (has && isPlainRecord(pa) && isPlainRecord(nb)) {
      const pk = Object.keys(pa);
      const nk = Object.keys(nb);
      let tableSame = pk.length === nk.length;
      let tableIdentical = tableSame;
      const table: Record<string, unknown> = {};
      nk.forEach((id, j) => {
        const hasId = Object.prototype.hasOwnProperty.call(pa, id);
        const reuse = hasId && sameModelData(pa[id], nb[id]);
        if (!reuse) {
          tableSame = false;
          addId(changes, k, id);
        }
        if (!reuse || pk[j] !== id) tableIdentical = false;
        table[id] = reuse ? pa[id] : nb[id];
      });
      // Removed records: in prev only. Only possible when not every prev id was matched.
      if (pk.length !== nk.length || !tableSame) {
        for (const id of pk) if (!Object.prototype.hasOwnProperty.call(nb, id)) addId(changes, k, id);
      }
      if (!tableSame) same = false;
      if (tableIdentical) out[k] = pa;
      else {
        identical = false;
        out[k] = table;
        changes.top.add(k);
      }
      return;
    }
    if (has && sameModelData(pa, nb)) out[k] = pa;
    else {
      same = false;
      identical = false;
      out[k] = nb;
      changes.top.add(k);
      // A table that appeared, disappeared or changed shape: every id it held or holds.
      listAll(changes, k, pa);
      listAll(changes, k, nb);
    }
  });
  // Top-level fields the new model dropped.
  if (prevKeys.length !== nextKeys.length || !same) {
    for (const k of prevKeys) {
      if (Object.prototype.hasOwnProperty.call(b, k)) continue;
      changes.top.add(k);
      listAll(changes, k, a[k]);
    }
  }
  if (same) return { model: prev, same: true, changes: emptyChangeSet() };
  return { model: (identical ? prev : out) as unknown as SceneModel, same: false, changes };
};

/**
 * The ChangeSet between two models by object identity: a record or field is
 * listed when it is not the same object in both. Exact for steps whose models
 * share unchanged records (commit results, undo and redo between them), and a
 * superset otherwise. Cost: one identity check per top-level field, plus one
 * per entry of each table that was replaced. `opaque` is set when the two
 * models share no table at all (a file load, a reset), so consumers rebuild.
 */
export const identityChangeSet = (prev: SceneModel, next: SceneModel): ChangeSet => {
  const changes = emptyChangeSet();
  if (prev === next) return changes;
  const a = prev as unknown as Record<string, unknown>;
  const b = next as unknown as Record<string, unknown>;
  let tables = 0;
  let sharedTables = 0;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    const pa = a[k];
    const nb = b[k];
    const isTable = isPlainRecord(pa) || isPlainRecord(nb);
    if (isTable) tables++;
    const hasA = Object.prototype.hasOwnProperty.call(a, k);
    const hasB = Object.prototype.hasOwnProperty.call(b, k);
    if (pa === nb && hasA === hasB) {
      // A table object shared by both models: the step is a model edit, not a replacement.
      // (Two separate loads never share a table object, not even an empty one.)
      if (isTable) sharedTables++;
      continue;
    }
    changes.top.add(k);
    if (isPlainRecord(pa) && isPlainRecord(nb)) {
      for (const id of Object.keys(nb)) if (pa[id] !== nb[id] || !Object.prototype.hasOwnProperty.call(pa, id)) addId(changes, k, id);
      for (const id of Object.keys(pa)) if (!Object.prototype.hasOwnProperty.call(nb, id)) addId(changes, k, id);
    } else {
      listAll(changes, k, pa);
      listAll(changes, k, nb);
    }
  }
  if (tables > 0 && sharedTables === 0 && changes.top.size > 0) changes.opaque = true;
  return changes;
};
