/**
 * ModelWriter (incremental scale, stage 4): the only route by which the
 * commit passes get a mutable record.
 *
 * Since stage 4 the commit no longer clones the whole model. The user's
 * transform runs on a copy-on-write draft (store.ts `commit`), so the model the
 * passes receive shares every untouched record, table and nested array with the
 * model the commit started from, which is also the newest undo step. A pass that
 * wrote into one of those objects in place would silently change every history
 * step that shares it. So the passes (core/commitPipeline.ts) read through
 * `w.model` and write only through the writer:
 *
 * - `edit(table, id)` hands out the record as a private deep copy, made once per
 *   commit (and its table as a private shallow copy, made once per commit);
 * - `put` / `remove` add, replace or delete a record;
 * - `setTop` replaces a top-level field.
 *
 * Reads after a write see the written value: `w.model` is one object for the
 * writer's lifetime and its tables are replaced by the private copies as they
 * are made. Hold a table (`w.model.edges`) only until the next write; re-read it
 * after one.
 *
 * Nothing here decides what changed. The commit's finish compare
 * (changeSet.ts `shareUnchanged`) value-compares the result with the model the
 * commit started from and hands every data-equal record its old identity back;
 * a table the passes never wrote is the same object in both and is skipped
 * whole, so the compare costs the tables the edit touched.
 *
 * `inPlaceWriter(m)` is the same interface over a model the caller owns (a
 * private copy, a stress model being generated): writes land in `m` directly.
 * Every pass has one implementation, written against {@link Writes}.
 *
 * React-free and store-free: src/core must not import src/state.
 */
import type { Id, SceneModel } from './types';

/** Top-level fields of SceneModel that are record tables (id -> record). */
export type TableKey = {
  [K in keyof SceneModel]-?: NonNullable<SceneModel[K]> extends readonly unknown[]
    ? never
    : NonNullable<SceneModel[K]> extends Record<string, infer V>
      ? V extends object
        ? K
        : never
      : never;
}[keyof SceneModel];

/** The record type of a table. */
export type RecordOf<K extends TableKey> = NonNullable<SceneModel[K]> extends Record<string, infer V> ? V : never;

/** One write, as the test trace sees it. */
export type WriteOp =
  | { op: 'edit' | 'put' | 'remove'; table: string; id: Id }
  | { op: 'setTop'; field: string };

/** Read the model, write records. See the module comment. */
export interface Writes {
  /** The current model: reads see every write made so far. Never write into it. */
  readonly model: SceneModel;
  /** A mutable copy of the record (made once per writer), or undefined when it does not exist. */
  edit<K extends TableKey>(table: K, id: Id): RecordOf<K> | undefined;
  /** Add or replace a record. The writer does not copy `rec`; a later `edit` of it copies once. */
  put<K extends TableKey>(table: K, id: Id, rec: RecordOf<K>): void;
  /** Delete a record (nothing when it does not exist). */
  remove<K extends TableKey>(table: K, id: Id): void;
  /** Replace a top-level field. */
  setTop<K extends keyof SceneModel>(field: K, value: SceneModel[K]): void;
}

const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/**
 * Stage 17: what a commit's transform wrote (the store reads it from the
 * draft's patches). Every table in `written` is a fresh object the draft made
 * for this commit (nothing else holds it), and differs from the base model's
 * table only at the listed ids (edited, added or removed). Tables in
 * `reshaped` gained or lost a key. A table the transform replaced whole, or
 * left alone, is not listed.
 */
export interface TransformReport {
  written: ReadonlyMap<string, ReadonlySet<Id>>;
  reshaped: ReadonlySet<string>;
}

/**
 * A shallow copy of a record table, same keys in the same order. Stage 17:
 * V8 copies a large dictionary-mode object about twice as fast key by key as
 * by spread (145k edges at 10x: 85 ms of a 222 ms object width edit went to
 * the spread). A table with another prototype is spread, as before.
 */
export const copyTable = (t: Record<string, unknown>): Record<string, unknown> => {
  if (Object.getPrototypeOf(t) !== Object.prototype) return { ...t };
  const out: Record<string, unknown> = {};
  for (const k in t) out[k] = t[k];
  return out;
};

/**
 * A deep copy of plain model data (objects, arrays, primitives; typed arrays
 * are copied). Key order is kept, and so is an own key whose value is
 * undefined. Anything else is handed to structuredClone.
 */
export const copyData = <T>(x: T): T => {
  if (x === null || typeof x !== 'object') return x;
  if (Array.isArray(x)) {
    const out = new Array(x.length);
    for (let i = 0; i < x.length; i++) out[i] = copyData(x[i]);
    return out as T;
  }
  if (ArrayBuffer.isView(x)) return (x as unknown as { slice: () => T }).slice();
  const p = Object.getPrototypeOf(x);
  if (p !== Object.prototype && p !== null) return structuredClone(x);
  const out: Record<string, unknown> = p === null ? Object.create(null) : {};
  for (const k of Object.keys(x)) out[k] = copyData((x as Record<string, unknown>)[k]);
  return out as T;
};

/**
 * The copy-on-write writer the commit runs its passes through. `start` is the
 * transformed model; it and everything it holds is treated as shared (never
 * written). The writer's top-level object is a private shallow copy of `start`.
 */
export class ModelWriter implements Writes {
  private readonly cur: Record<string, unknown>;
  /** Tables whose object is the writer's own shallow copy. */
  private readonly ownTables = new Set<string>();
  /** Per table, the records that are the writer's own deep copy. */
  private readonly ownRecords = new Map<string, Set<Id>>();
  private wrote = false;

  constructor(
    private readonly start: SceneModel,
    private readonly trace?: (op: WriteOp) => void,
    /**
     * Stage 17: tables of `start` that are the caller's private objects (the
     * transform's fresh tables, `adopt.written`), each differing from
     * `adopt.base`'s only at the listed ids: the writer takes them as its own
     * copies instead of copying them again. Their records are still copied
     * before an edit, so a record the table shares with history is never
     * written. Since the writer then writes into them, `startModel` holds the
     * base's table for each, and `touchedIds` adds the transform's ids.
     */
    adopt?: { base: SceneModel; written: ReadonlyMap<string, ReadonlySet<Id>> },
  ) {
    this.cur = { ...(start as unknown as Record<string, unknown>) };
    if (adopt) {
      const view: Record<string, unknown> = { ...(start as unknown as Record<string, unknown>) };
      const base = adopt.base as unknown as Record<string, unknown>;
      for (const [k, ids] of adopt.written) {
        const t = this.cur[k];
        if (!t || typeof t !== 'object' || Array.isArray(t)) continue;
        this.ownTables.add(k);
        view[k] = base[k];
        this.adoptedIds.set(k, ids);
      }
      this.startView = view as unknown as SceneModel;
    }
  }
  private startView: SceneModel | null = null;
  private readonly adoptedIds = new Map<string, ReadonlySet<Id>>();

  /**
   * A model the writer never writes, which `touchedIds` relates to the
   * writer's model: every id that can differ is listed. The model the writer
   * started from, with an adopted table's base in its place (stage 17). The
   * member memos diff against it.
   */
  get startModel(): SceneModel {
    return this.startView ?? this.start;
  }

  /** Per table, every id edited, put or removed so far (stage 17), and an adopted table's transform ids; empty when none. */
  touchedIds(table: string): ReadonlySet<Id> {
    const a = this.adoptedIds.get(table);
    const own = this.ownTouched(table);
    if (!a) return own;
    return own.size ? new Set([...a, ...own]) : a;
  }

  private ownTouched(table: string): ReadonlySet<Id> {
    const w = this.written.get(table);
    const r = this.removed.get(table);
    if (!r) return w ?? new Set();
    if (!w) return r;
    return new Set([...w, ...r]);
  }
  private readonly removed = new Map<string, Set<Id>>();

  get model(): SceneModel {
    return this.cur as unknown as SceneModel;
  }

  /** Whether any write was made (a no-op pass leaves the start model's fields untouched). */
  get dirty(): boolean {
    return this.wrote;
  }

  /** Open journals: per table, each written id's record as it was before its first write since the journal opened. */
  private readonly journals = new Map<string, Map<Id, unknown>>();
  private note(table: string, id: Id, t: Record<string, unknown> | undefined): void {
    const j = this.journals.get(table);
    if (j && !j.has(id)) j.set(id, t && hasOwn(t, id) ? t[id] : undefined);
  }

  /**
   * Start recording what is written to `table` (stage 12's same-commit
   * settle asks whether a pass changed an edge). The writer gives up its
   * ownership of the table's records, so the next edit of each copies it
   * again and the record as it was stays intact for {@link endJournal}.
   */
  beginJournal(table: TableKey): void {
    this.ownRecords.get(table)?.clear();
    this.journals.set(table, new Map());
  }

  /** Stop recording `table`: each id written since {@link beginJournal}, with its record from before (undefined = it did not exist). */
  endJournal(table: TableKey): Map<Id, unknown> {
    const j = this.journals.get(table) ?? new Map<Id, unknown>();
    this.journals.delete(table);
    return j;
  }

  /**
   * Whether the record is the writer's own copy, which a later `edit` hands
   * out again and changes in place (stage 13: an identity-keyed memo never
   * trusts such a record). Every other record the writer's model holds is
   * never written again: the writer copies before it writes.
   */
  owns(table: TableKey | string, id: Id): boolean {
    if (!this.ownTables.has(table)) return false;
    const r = this.ownRecords.get(table);
    return r !== undefined && r.has(id);
  }

  /** The tables that are the writer's own shallow copies (a snapshot). */
  ownedTables(): ReadonlySet<string> {
    return new Set(this.ownTables);
  }

  /** Per table, every id edited or put (stage 13); tables that gained or lost a key or were replaced are in `reshaped`. */
  private readonly written = new Map<string, Set<Id>>();
  private readonly reshaped = new Set<string>();
  private touch(table: string, id: Id): void {
    let set = this.written.get(table);
    if (!set) this.written.set(table, (set = new Set()));
    set.add(id);
  }

  /**
   * The ids of `table` the writer edited or put, when that is all it did to
   * the table (no key added or removed, the table not replaced): the table
   * then differs from the start model's only at those ids, in the same key
   * order. Null otherwise. Stage 13: the finish compare checks only these.
   */
  writtenIds(table: string): ReadonlySet<Id> | null {
    if (this.reshaped.has(table)) return null;
    return this.written.get(table) ?? new Set();
  }

  private ownTable(table: string): Record<string, unknown> {
    if (this.ownTables.has(table)) return this.cur[table] as Record<string, unknown>;
    const t = this.cur[table];
    if (!t || typeof t !== 'object') this.reshaped.add(table);
    const copy: Record<string, unknown> = t && typeof t === 'object' ? copyTable(t as Record<string, unknown>) : {};
    this.cur[table] = copy;
    this.ownTables.add(table);
    return copy;
  }

  private records(table: string): Set<Id> {
    let s = this.ownRecords.get(table);
    if (!s) this.ownRecords.set(table, (s = new Set()));
    return s;
  }

  edit<K extends TableKey>(table: K, id: Id): RecordOf<K> | undefined {
    const t = this.cur[table] as Record<string, unknown> | undefined;
    if (!t || !hasOwn(t, id)) return undefined;
    this.note(table, id, t);
    const own = this.records(table);
    if (own.has(id) && this.ownTables.has(table)) return t[id] as RecordOf<K>;
    const tab = this.ownTable(table);
    const copy = copyData(tab[id]);
    tab[id] = copy;
    own.add(id);
    this.touch(table, id);
    this.wrote = true;
    this.trace?.({ op: 'edit', table, id });
    return copy as RecordOf<K>;
  }

  put<K extends TableKey>(table: K, id: Id, rec: RecordOf<K>): void {
    const before = this.cur[table] as Record<string, unknown> | undefined;
    this.note(table, id, before);
    if (!before || !hasOwn(before, id)) this.reshaped.add(table);
    this.touch(table, id);
    const tab = this.ownTable(table);
    tab[id] = rec;
    this.records(table).delete(id);
    this.wrote = true;
    this.trace?.({ op: 'put', table, id });
  }

  remove<K extends TableKey>(table: K, id: Id): void {
    const t = this.cur[table] as Record<string, unknown> | undefined;
    if (!t || !hasOwn(t, id)) return;
    this.note(table, id, t);
    this.reshaped.add(table);
    let rm = this.removed.get(table);
    if (!rm) this.removed.set(table, (rm = new Set()));
    rm.add(id);
    delete this.ownTable(table)[id];
    this.records(table).delete(id);
    this.wrote = true;
    this.trace?.({ op: 'remove', table, id });
  }

  /** Whether `setTop` replaced the field (stage 17: its written ids then say nothing). */
  replacedTop(field: string): boolean {
    return this.replaced.has(field);
  }
  private readonly replaced = new Set<string>();

  setTop<K extends keyof SceneModel>(field: K, value: SceneModel[K]): void {
    this.replaced.add(field as string);
    this.reshaped.add(field as string);
    this.cur[field as string] = value;
    this.ownTables.delete(field as string);
    this.ownRecords.delete(field as string);
    this.wrote = true;
    this.trace?.({ op: 'setTop', field: field as string });
  }
}

/** The {@link Writes} interface over a model the caller owns: every write lands in `m` itself. */
export const inPlaceWriter = (m: SceneModel): Writes => {
  const r = m as unknown as Record<string, Record<string, unknown> | undefined>;
  return {
    model: m,
    edit: (table, id) => {
      const t = r[table];
      return (t && hasOwn(t, id) ? t[id] : undefined) as never;
    },
    put: (table, id, rec) => {
      (r[table] ??= {})[id] = rec;
    },
    remove: (table, id) => {
      const t = r[table];
      if (t) delete t[id];
    },
    setTop: (field, value) => {
      (m as unknown as Record<string, unknown>)[field as string] = value;
    },
  };
};
