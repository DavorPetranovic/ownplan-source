/**
 * The shared reverse-dependency index (incremental scale, stage 5; design
 * section 2 rule 3, section 6 "Remove the quadratics first").
 *
 * A **relation** maps a key (a profile id, a wall id, a def id...) to the ids
 * of the records in one source table whose data names that key: "which
 * extrusion owns profile p", "which openings sit on wall w", "which
 * dimensions are anchored to edge e". Today's code answers these by scanning
 * the whole source table per question, which turns a pass over N edges into
 * N x table work (resolveAppearance over large's grouped edges: seconds).
 *
 * **Keyed on the table object.** A relation belongs to one source table
 * object and is a pure function of it (rule 4: state keyed on identity, never
 * on a last-seen value), so undo, redo and every model that shares the table
 * share the relation. It is only trusted for a **sealed** table: one the store
 * published (models the store holds are never written, stage 4) or one that is
 * frozen (dev builds and tests deep-freeze every committed model). A table
 * anywhere else (a transform's draft, a model a pass edits in place, the stress
 * generator, the read recorder's Proxy) gets `null` from {@link relationIds},
 * and the caller scans as it always did. So a stale index cannot be read: the
 * only tables it serves cannot change.
 *
 * **Delta maintenance.** The store tells the index about every model step with
 * its ChangeSet ({@link noteModelStep}). A table the step replaced, whose
 * predecessor had relations built, is marked pending with the changed ids and
 * the predecessor's records for them. The first lookup on the new table then
 * derives its relation from the predecessor's in O(changed ids) plus a shallow
 * copy of the predecessor's relation Map (O(keys), no record is read), instead
 * of rebuilding it in O(table). Memory: each table version that gets looked up
 * keeps its own Map (the id lists of unchanged keys are shared), held through
 * the WeakMap keyed on that table, so history (MAX_HISTORY steps) retains one
 * Map copy per looked-up step: about 100 KB per step for one relation on the
 * large stress model (build log, stage 5 review fixes). Bounded by the history
 * depth; a persistent map would share it if the heap ever needs it.
 * {@link buildRelation} is the full rebuild, and the
 * guard test (tests/depsIndex.test.ts) checks delta == fresh after every step
 * of an edit fuzz.
 *
 * **Order.** A relation is a set: its id lists are in no particular order.
 * Callers that today return the first match or a filtered list in table order
 * get that order back through {@link inTableOrder} / {@link firstInTableOrder},
 * which rank by a per-table position map built once per table object, and only
 * when a key has more than one id.
 *
 * React-free and store-free: src/core must not import src/state.
 */
import type { ChangeSet } from '../changeSet';
import { isPlainRecord } from '../changeSet';
import type { SceneModel } from '../types';
import { recordModelStep } from './modelSteps';

/** One relation: which records of `table` name which keys. */
export interface RelationSpec {
  /** Unique name (a relation is cached per table object under it). */
  name: string;
  /** The source table (a top-level record table of the model). */
  table: keyof SceneModel & string;
  /** The keys one record names. Must read the record only (never the model). Duplicates are allowed. */
  keys: (rec: never) => Iterable<string>;
}

/** key -> ids of the source records naming it (no order; no duplicates). */
export type Relation = Map<string, readonly string[]>;

type Table = Record<string, unknown>;

// --- Sealing ----------------------------------------------------------------

const sealedTables = new WeakSet<object>();

/**
 * Declare every table of `m` immutable: the store calls this for each model it
 * holds. A sealed table is never written again (the store's contract since
 * stage 4, enforced by deep-freezing in dev and tests).
 */
export const sealModel = (m: SceneModel): void => {
  // Stage 10: the variable tables of every record in a newly sealed owner
  // table are sealed too (drivers.ts trusts a variable table by itself, so a
  // writer's copy of the groups table does not hide that the other groups'
  // tables are the published, immutable ones). Costs the owner tables a step
  // replaced.
  for (const k of VARIABLE_OWNERS) {
    const t = (m as unknown as Record<string, unknown>)[k];
    if (!isPlainRecord(t) || sealedTables.has(t)) continue;
    for (const r of Object.values(t)) {
      const vt = (r as { variables?: unknown } | undefined)?.variables;
      if (vt && typeof vt === 'object') sealedVariableTables.add(vt);
    }
  }
  for (const v of Object.values(m as unknown as Record<string, unknown>)) if (isPlainRecord(v)) sealedTables.add(v);
};

/** The tables whose records carry a `variables` table (variableOwnerRecord, variables.ts). */
const VARIABLE_OWNERS = ['groups', 'extrusions', 'revolves'] as const;
const sealedVariableTables = new WeakSet<object>();

/** Whether a record's variable table was published by the store inside a sealed owner table (or is frozen). */
export const isSealedVariableTable = (vt: unknown): boolean =>
  !!vt && typeof vt === 'object' && (sealedVariableTables.has(vt) || Object.isFrozen(vt));

/** Whether the index may serve `t` (published by the store, or frozen). */
export const isSealedTable = (t: unknown): t is Table =>
  !!t && typeof t === 'object' && (sealedTables.has(t) || Object.isFrozen(t));

// --- Relations ---------------------------------------------------------------

/** Built relations per table object, by spec name. */
const built = new WeakMap<object, Map<string, Relation>>();

/** A table that replaced a predecessor with relations: what its relations derive from. */
interface Pending {
  /** The predecessor's built relations (shared Map: later builds on it count too). */
  base: Map<string, Relation>;
  /** Changed ids -> the predecessor's record (undefined = the id was added). */
  old: Map<string, unknown>;
}
const pending = new WeakMap<object, Pending>();

/** Above this many changed ids, a pending delta is dropped and the relation is rebuilt on first use. */
const DELTA_LIMIT = 1 << 15;

const addKey = (rel: Map<string, string[]>, key: string, id: string): void => {
  const ids = rel.get(key);
  if (!ids) rel.set(key, [id]);
  else if (!ids.includes(id)) ids.push(id);
};

/** The full rebuild of `spec` over `table` (also the oracle for the delta path). */
export const buildRelation = (spec: RelationSpec, table: Table | undefined): Relation => {
  const rel = new Map<string, string[]>();
  if (!table) return rel;
  for (const id of Object.keys(table)) {
    const rec = table[id];
    if (rec == null) continue;
    for (const k of spec.keys(rec as never)) addKey(rel, k, id);
  }
  return rel;
};

/** Derive the relation of the new table from its predecessor's by the changed ids. */
const applyDelta = (spec: RelationSpec, prev: Relation, old: Map<string, unknown>, table: Table): Relation => {
  const rel = new Map(prev) as Map<string, readonly string[]>;
  const owned = new Set<string>(); // keys whose id list is already this relation's own copy
  const own = (k: string): string[] => {
    const had = rel.get(k);
    if (owned.has(k)) return had as string[];
    const copy = had ? [...had] : [];
    rel.set(k, copy);
    owned.add(k);
    return copy;
  };
  for (const [id, before] of old) {
    if (before != null)
      for (const k of spec.keys(before as never)) {
        if (!rel.has(k)) continue;
        const ids = own(k);
        const i = ids.indexOf(id);
        if (i >= 0) ids.splice(i, 1);
        if (ids.length === 0) rel.delete(k), owned.delete(k);
      }
  }
  for (const id of old.keys()) {
    const now = table[id];
    if (now == null) continue;
    for (const k of spec.keys(now as never)) {
      const ids = own(k);
      if (!ids.includes(id)) ids.push(id);
    }
  }
  return rel;
};

const relationsOf = (table: object): Map<string, Relation> => {
  let byName = built.get(table);
  if (!byName) built.set(table, (byName = new Map()));
  return byName;
};

/** Counters for tests and the stress probe: how relations were obtained. */
export const depsStats = { fresh: 0, delta: 0, hits: 0 };

/**
 * The relation `spec` for a sealed `table`: cached, derived from the
 * predecessor's by delta when the store noted the step, else built in full.
 */
export const relationOf = (spec: RelationSpec, table: Table): Relation => {
  const byName = relationsOf(table);
  const hit = byName.get(spec.name);
  if (hit) {
    depsStats.hits++;
    return hit;
  }
  let rel: Relation;
  const p = pending.get(table);
  const base = p?.base.get(spec.name);
  if (p && base) {
    rel = applyDelta(spec, base, p.old, table);
    depsStats.delta++;
  } else {
    rel = buildRelation(spec, table);
    depsStats.fresh++;
  }
  byName.set(spec.name, rel);
  // Once every relation the predecessor had is rebuilt here, the delta is spent.
  if (p && [...p.base.keys()].every((n) => byName.has(n))) pending.delete(table);
  return rel;
};

const EMPTY: readonly string[] = Object.freeze([]);

/**
 * The ids of the `spec.table` records naming `key`, in no particular order;
 * `null` when the table is not sealed (the caller scans as before). A model
 * without the table at all has no records naming anything.
 */
export const relationIds = (m: SceneModel, spec: RelationSpec, key: string): readonly string[] | null => {
  const table = (m as unknown as Record<string, unknown>)[spec.table];
  if (table === undefined) return EMPTY;
  if (!isSealedTable(table)) return null;
  return relationOf(spec, table).get(key) ?? EMPTY;
};

// --- Table order ---------------------------------------------------------------

const positions = new WeakMap<object, Map<string, number>>();

/** id -> position in the table's own key order (what Object.values / .find see). */
const positionsOf = (table: Table): Map<string, number> => {
  let pos = positions.get(table);
  if (!pos) {
    pos = new Map();
    let i = 0;
    for (const id of Object.keys(table)) pos.set(id, i++);
    positions.set(table, pos);
  }
  return pos;
};

/** `ids` sorted into the table's key order (a fresh array). */
export const inTableOrder = (table: Table, ids: readonly string[]): string[] => {
  if (ids.length < 2) return [...ids];
  const pos = positionsOf(table);
  return [...ids].sort((a, b) => (pos.get(a) ?? Infinity) - (pos.get(b) ?? Infinity));
};

/** The id of `ids` that comes first in the table's key order, or undefined. */
export const firstInTableOrder = (table: Table, ids: readonly string[]): string | undefined => {
  if (ids.length < 2) return ids[0];
  const pos = positionsOf(table);
  let best: string | undefined;
  let bp = Infinity;
  for (const id of ids) {
    const p = pos.get(id) ?? Infinity;
    if (p < bp) (bp = p), (best = id);
  }
  return best;
};

// --- Model steps ----------------------------------------------------------------

/**
 * The store's hook for every model step `prev -> next` (commit, undo, redo,
 * load, Space switch): seals `next` and marks each table the step replaced as
 * pending on its predecessor's relations, so the next lookup derives them by
 * delta. `changes` must name every record whose identity differs between the
 * two tables (the ChangeSet contract, changeSet.ts). An opaque step, a table
 * whose predecessor has nothing built, and a delta of more than
 * {@link DELTA_LIMIT} ids are left to a full rebuild on first use.
 */
export const noteModelStep = (prev: SceneModel | null, next: SceneModel, changes: ChangeSet | null): void => {
  sealModel(next);
  recordModelStep(prev, next, changes); // the derived runtime's step log (stage 8, modelSteps.ts)
  if (!prev || !changes || changes.opaque || prev === next) return;
  const P = prev as unknown as Record<string, unknown>;
  const N = next as unknown as Record<string, unknown>;
  for (const field of changes.top) {
    const pt = P[field];
    const nt = N[field];
    if (pt === nt || !isPlainRecord(pt) || !isPlainRecord(nt)) continue;
    if (built.has(nt) || pending.has(nt)) continue; // seen before (undo, redo)
    const ids = changes.tables.get(field); // absent: only re-ordered, the sets are equal
    const own = built.get(pt);
    const pp = pending.get(pt);
    let base: Map<string, Relation> | undefined;
    let old: Map<string, unknown>;
    if (own && own.size > 0) {
      base = own;
      old = new Map();
    } else if (pp) {
      // The predecessor never built anything: chain onto its own base, so no
      // table older than the latest built one is kept alive.
      base = pp.base;
      old = new Map(pp.old);
    } else continue;
    if (ids) for (const id of ids) if (!old.has(id)) old.set(id, pt[id]);
    if (old.size > DELTA_LIMIT) continue;
    pending.set(nt, { base, old });
  }
};

/** Whether a relation of `spec` is built for this table object (tests). */
export const hasRelation = (spec: RelationSpec, table: object): boolean => !!built.get(table)?.has(spec.name);

/** Relations as plain sorted data, for comparing a delta-maintained relation with a fresh build. */
export const relationSnapshot = (rel: Relation): Record<string, string[]> => {
  const out: Record<string, string[]> = {};
  for (const k of [...rel.keys()].sort()) out[k] = [...(rel.get(k) ?? [])].sort();
  return out;
};
