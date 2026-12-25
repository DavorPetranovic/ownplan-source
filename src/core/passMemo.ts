/**
 * Scoped commit passes (incremental scale, stage 13; design section 3,
 * "Scoped passes"): an identity-keyed memo per pass unit.
 *
 * A unit is the smallest piece of a pass whose output depends only on what it
 * reads: one variable table for member variable propagation, one positioned
 * member for member reposition. When a unit ran and wrote nothing, the memo
 * keeps the objects it read (record identity, design rule 4) and the
 * parameter values it read. On a later commit the unit is skipped when every
 * one of those objects is still the same object and every parameter has the
 * same value: a deterministic unit that wrote nothing on those inputs writes
 * nothing again. Anything else (a unit that wrote, a dependency that is now a
 * different object, or one the commit's writer owns and may still change)
 * runs the unit exactly as the full pass does.
 *
 * Why identity is safe: a record the writer does not own is never written
 * (the writer copies before it writes, stage 4), and a published record is
 * sealed for good. A dependency that is writer-owned when the unit runs is
 * never trusted (the unit is not memoised). So the same object later always
 * holds the same data, across undo, redo, Space switches and previews, with no
 * notion of "the last model".
 *
 * The oracle: the store runs the passes scoped; verifyCommits (on in vitest)
 * re-runs every commit's passes unscoped on a full clone and compares, and the
 * stage 13 tests compare scoped and full commits on fuzzed edit sequences.
 *
 * React-free and store-free: src/core must not import src/state.
 */
import type { Id, SceneModel } from './types';
import type { ModelWriter, RecordOf, TableKey, Writes } from './modelWriter';

/** One parameter a unit read: whether it existed and its value. */
export interface ParamRead {
  id: Id;
  present: boolean;
  value: number | undefined;
}

/** One record a unit read: the table (null for a top-level field), the id (the field name) and the object. */
export type Dep = readonly [table: string | null, id: string, obj: unknown];

interface Entry {
  tag: unknown;
  deps: Dep[];
  params: ParamRead[];
}

const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** The object a dep names in `m` now (undefined when absent). */
export const depNow = (m: SceneModel, table: string | null, id: string): unknown => {
  const r = m as unknown as Record<string, unknown>;
  if (table === null) return r[id];
  const t = r[table] as Record<string, unknown> | undefined;
  return t && hasOwn(t, id) ? t[id] : undefined;
};

/** Whether `w` is the commit's copy-on-write writer and owns (may still change) the record. */
export const writerOwns = (w: Writes, table: string | null, id: string): boolean => {
  const own = (w as Partial<Pick<ModelWriter, 'owns'>>).owns;
  if (!own) return true; // an in-place writer: everything is mutable, trust nothing
  return table === null ? false : own.call(w, table as TableKey, id);
};

/** Counters the tests and drivers read: units skipped and run per pass, since the last reset. */
export const passMemoStats: Record<string, { skipped: number; ran: number; full: number; indexed: number }> = {};
export const resetPassMemoStats = (): void => {
  for (const k of Object.keys(passMemoStats)) delete passMemoStats[k];
};
const statsOf = (name: string) => (passMemoStats[name] ??= { skipped: 0, ran: 0, full: 0, indexed: 0 });

/**
 * The memo of one pass: unit key -> what it read on its last clean run.
 * `isClean` answers whether a unit may be skipped on model `m`.
 *
 * Stage 17, change-driven walks: up to stage 16 a scoped pass asked
 * `isClean` of every unit on every commit (30 to 60 ms per edit on the 10x
 * campus, about 550 ms at 100x). The memo now also indexes its entries by
 * the records and parameters they read, and at the end of each walk keeps a
 * snapshot: the writer's start model (immutable) and the ids the writer had
 * touched by then. The next walk asks {@link dirtySince} for the units that
 * may not be clean: those whose recorded dependency is at an id that differs
 * by identity between the snapshot and the model now, or that the snapshot's
 * writer touched, or whose parameter record changed, plus every unit that ran
 * and was not memoised (pending). Every other unit is clean, by the memo's
 * own rule: an entry's dependency was the snapshot's object at its id (an id
 * the writer had touched is in the snapshot's touched set), and that id did
 * not change since. The answer is a superset of the units `isClean` rejects
 * at the start of the walk; with {@link setMemoIndexVerify} (on in the tests
 * that fuzz it) the walk checks that claim on every unit.
 */
export class UnitMemo<K> {
  private readonly entries = new Map<K, Entry>();
  /** Per table (TOP for a top-level dependency), id -> units whose entry read it. */
  private readonly links = new Map<string, Map<string, Set<K>>>();
  private readonly paramLinks = new Map<Id, Set<K>>();
  /** Units that ran and are not memoised: they run on the next walk. */
  private readonly pending = new Set<K>();
  /** The fields any entry depends on (tables, top-level fields, and 'parameters'). */
  private readonly fields: Set<string>;
  private snap: { start: Record<string, unknown>; touched: Map<string, ReadonlySet<Id>> } | null = null;
  constructor(
    readonly name: string,
    watch: readonly string[] = [],
  ) {
    this.fields = new Set(['parameters', ...watch]);
  }

  /** Whether unit `k` wrote nothing last time on exactly the inputs it would read in `m` now. */
  isClean(w: Writes, k: K, tag?: unknown): boolean {
    const e = this.entries.get(k);
    if (!e || e.tag !== tag) return false;
    const m = w.model as unknown as Record<string, Record<string, unknown> | undefined>;
    const own = (w as Partial<Pick<ModelWriter, 'owns'>>).owns;
    if (!own) return false;
    for (const d of e.deps) {
      const t = d[0];
      const obj = d[2];
      if (t === null) {
        if ((m as unknown as Record<string, unknown>)[d[1]] !== obj) return false;
        continue;
      }
      const tab = m[t];
      const now = tab === undefined ? undefined : tab[d[1]];
      if (now !== obj) return false;
      if (obj !== undefined && own.call(w, t, d[1])) return false;
    }
    const params = w.model.parameters;
    for (const r of e.params) {
      const p = hasOwn(params, r.id) ? params[r.id] : undefined;
      if (!!p !== r.present || (p && !Object.is(p.value, r.value))) return false;
    }
    return true;
  }

  private link(k: K, e: Entry): void {
    for (const [t, id] of e.deps) {
      const table = t ?? TOP;
      this.fields.add(t ?? id);
      let byId = this.links.get(table);
      if (!byId) this.links.set(table, (byId = new Map()));
      let set = byId.get(id);
      if (!set) byId.set(id, (set = new Set()));
      set.add(k);
    }
    for (const r of e.params) {
      let set = this.paramLinks.get(r.id);
      if (!set) this.paramLinks.set(r.id, (set = new Set()));
      set.add(k);
    }
  }

  private unlink(k: K): void {
    const e = this.entries.get(k);
    if (!e) return;
    for (const [t, id] of e.deps) {
      const byId = this.links.get(t ?? TOP);
      const set = byId?.get(id);
      if (!set) continue;
      set.delete(k);
      if (set.size === 0) byId!.delete(id);
    }
    for (const r of e.params) {
      const set = this.paramLinks.get(r.id);
      if (!set) continue;
      set.delete(k);
      if (set.size === 0) this.paramLinks.delete(r.id);
    }
  }

  /** Record a clean run of `k` (it wrote nothing) with what it read; a writer-owned dependency forgets the unit instead. */
  recordClean(w: Writes, k: K, deps: Dep[], params: ParamRead[], tag?: unknown): void {
    for (const [t, id, obj] of deps) {
      if (obj !== undefined && writerOwns(w, t, id)) {
        this.forget(k);
        return;
      }
    }
    this.unlink(k);
    const e: Entry = { tag, deps, params };
    this.entries.set(k, e);
    this.link(k, e);
    this.pending.delete(k);
  }

  /** Drop `k`'s entry: it runs on the next walk. */
  forget(k: K): void {
    this.unlink(k);
    this.entries.delete(k);
    this.pending.add(k);
  }

  clear(): void {
    this.entries.clear();
    this.links.clear();
    this.paramLinks.clear();
    this.pending.clear();
    this.snap = null;
  }

  get size(): number {
    return this.entries.size;
  }

  /** The units whose entry read record `id` of `table` (null: a top-level field named `id`). */
  unitsReading(table: string | null, id: string): ReadonlySet<K> | undefined {
    return this.links.get(table ?? TOP)?.get(id);
  }

  /**
   * End of a walk: keep the writer's start model and the ids it touched so
   * far, for the next walk's {@link dirtySince}. A writer that is not the
   * commit's copy-on-write writer leaves no snapshot (the next walk is full).
   */
  snapshot(w: Writes): void {
    const cw = w as Partial<Pick<ModelWriter, 'startModel' | 'touchedIds'>>;
    if (typeof cw.touchedIds !== 'function' || !cw.startModel) {
      this.snap = null;
      return;
    }
    const start = cw.startModel as unknown as Record<string, unknown>;
    const touched = new Map<string, ReadonlySet<Id>>();
    for (const f of this.fields) {
      const ids = cw.touchedIds.call(w, f);
      if (ids.size > 0) touched.set(f, new Set(ids));
    }
    this.snap = { start, touched };
  }

  /** Start a full walk: every unit is asked, so nothing is pending from before. */
  beginFullWalk(): void {
    this.pending.clear();
  }

  /**
   * The units that may not be clean on `w` now (see the class comment), or
   * null when there is no snapshot to compare with: then walk every unit.
   * `unitOf` names the unit a changed record of one of `unitTables` stands
   * for by itself (a new group's own variable table, say), when no entry has
   * read it yet; those tables are diffed whole, the others only at the ids
   * an entry read.
   */
  dirtySince(w: Writes, unitOf?: (table: string, id: Id) => K | undefined, unitTables: readonly string[] = []): Set<K> | null {
    const snap = this.snap;
    if (!snap) return null;
    const now = w.model as unknown as Record<string, unknown>;
    const dirty = new Set<K>(this.pending);
    const add = (set: ReadonlySet<K> | undefined) => {
      if (set) for (const k of set) dirty.add(k);
    };
    for (const f of this.fields) {
      const was = snap.start[f];
      const is = now[f];
      const touched = snap.touched.get(f);
      if (was === is && !touched) continue;
      // The field as a whole (a top-level dependency such as the model's own variables).
      if (was !== is || (touched && touched.size > 0)) add(this.links.get(TOP)?.get(f));
      const byId = this.links.get(f);
      const visit = (id: Id) => {
        if (f === 'parameters') add(this.paramLinks.get(id));
        add(byId?.get(id));
        const u = unitOf?.(f, id);
        if (u !== undefined) dirty.add(u);
      };
      if (touched) for (const id of touched) visit(id);
      if (was === is) continue;
      // A table changed by identity. Only the ids an entry read matter, so
      // compare those (a 145k-key edges table costs its linked edges, not
      // every key), unless `unitOf` asks for every changed id (new records)
      // or the table is the parameters (read by the parameter index).
      if (f === 'parameters' || (unitOf && unitTables.includes(f))) {
        for (const id of diffIds(was, is)) visit(id);
        continue;
      }
      if (!byId) continue;
      const ta = was && typeof was === 'object' ? (was as Record<string, unknown>) : null;
      const tb = is && typeof is === 'object' ? (is as Record<string, unknown>) : null;
      for (const id of byId.keys()) {
        const a = ta && hasOwn(ta, id) ? ta[id] : undefined;
        const b = tb && hasOwn(tb, id) ? tb[id] : undefined;
        if (a !== b) visit(id);
      }
    }
    return dirty;
  }

  skipped(n = 1): void {
    statsOf(this.name).skipped += n;
  }
  ran(): void {
    statsOf(this.name).ran++;
  }
  fullRun(): void {
    statsOf(this.name).full++;
  }
  /** A walk led by the change index (stage 17). */
  indexed(): void {
    statsOf(this.name).indexed++;
  }
}

/** The key of top-level dependencies in the link index. */
const TOP = '\u0000top';

/** Ids whose record differs by identity between two tables (added and removed ids included). */
export const diffIds = (a: unknown, b: unknown): Set<Id> => {
  const out = new Set<Id>();
  const ta = a && typeof a === 'object' ? (a as Record<string, unknown>) : null;
  const tb = b && typeof b === 'object' ? (b as Record<string, unknown>) : null;
  if (ta === tb) return out;
  if (!ta || !tb) {
    for (const k of Object.keys(ta ?? tb ?? {})) out.add(k);
    return out;
  }
  let common = 0;
  for (const k in tb) {
    if (!hasOwn(tb, k)) continue;
    if (hasOwn(ta, k)) {
      common++;
      if (ta[k] !== tb[k]) out.add(k);
    } else out.add(k);
  }
  let na = 0;
  for (const k in ta) if (hasOwn(ta, k)) na++;
  if (na !== common) for (const k in ta) if (hasOwn(ta, k) && !hasOwn(tb, k)) out.add(k);
  return out;
};

/** Tests: every indexed walk also asks `isClean` of every unit and throws when the index missed one. */
// On under vitest (every test's commits check the index), off in the app and the probes.
let verifyIndex = typeof process !== 'undefined' && !!(process as { env?: Record<string, string | undefined> }).env?.VITEST;
export const setMemoIndexVerify = (on: boolean): void => {
  verifyIndex = on;
};
export const memoIndexVerifyOn = (): boolean => verifyIndex;

/** Turn the change-driven walks off (the stage 16 walk over every unit); a probe's before and after. */
let indexOff = false;
export const setMemoIndexOff = (off: boolean): void => {
  indexOff = off;
};
export const memoIndexOff = (): boolean => indexOff;

/** A min-heap of unit positions (the pass's order), each position once. */
export class PositionQueue {
  private readonly heap: number[] = [];
  private readonly seen = new Set<number>();
  push(i: number): void {
    if (this.seen.has(i)) return;
    this.seen.add(i);
    const h = this.heap;
    h.push(i);
    let c = h.length - 1;
    while (c > 0) {
      const p = (c - 1) >> 1;
      if (h[p] <= h[c]) break;
      [h[p], h[c]] = [h[c], h[p]];
      c = p;
    }
  }
  pop(): number | undefined {
    const h = this.heap;
    if (h.length === 0) return undefined;
    const top = h[0];
    const last = h.pop()!;
    if (h.length > 0) {
      h[0] = last;
      let p = 0;
      for (;;) {
        const l = 2 * p + 1;
        const r = l + 1;
        let m = p;
        if (l < h.length && h[l] < h[m]) m = l;
        if (r < h.length && h[r] < h[m]) m = r;
        if (m === p) break;
        [h[p], h[m]] = [h[m], h[p]];
        p = m;
      }
    }
    return top;
  }
  get size(): number {
    return this.heap.length;
  }
}

/**
 * A {@link Writes} that forwards to `w`, counts the writes, and reads the
 * parameters through a proxy that records every id read (the value plumbing
 * reads parameters only as `parameters[id]`, then `.value`). `model` is a view
 * whose other fields are `w.model`'s, current after every write.
 */
export class RecordingWrites implements Writes {
  writes = 0;
  /** What the unit wrote: [table, id], or [null, field] for a top-level field (stage 17: its dependents run later in the walk). */
  readonly wrote: [string | null, string][] = [];
  readonly params = new Map<Id, ParamRead>();
  readonly model: SceneModel;

  constructor(private readonly w: Writes) {
    const seen = this.params;
    const handler: ProxyHandler<Record<Id, { value: number }>> = {
      get(target, key, receiver) {
        const v = Reflect.get(target, key, receiver);
        if (typeof key === 'string' && !seen.has(key)) {
          const rec = hasOwn(target, key) ? (v as { value: number } | undefined) : undefined;
          seen.set(key, { id: key, present: !!rec, value: rec?.value });
        }
        return v;
      },
    };
    let lastTable: object | null = null;
    let lastProxy: object | null = null;
    const view = Object.create(w.model) as SceneModel;
    Object.defineProperty(view, 'parameters', {
      enumerable: true,
      get: () => {
        const t = w.model.parameters as unknown as Record<Id, { value: number }>;
        if (t !== lastTable) {
          lastTable = t;
          lastProxy = new Proxy(t, handler);
        }
        return lastProxy;
      },
    });
    this.model = view;
  }

  /** Start a new unit: zero the write count and the parameter reads. */
  reset(): void {
    this.writes = 0;
    this.wrote.length = 0;
    this.params.clear();
  }

  paramReads(): ParamRead[] {
    return [...this.params.values()];
  }

  edit<T extends TableKey>(table: T, id: Id): RecordOf<T> | undefined {
    const r = this.w.edit(table, id);
    if (r !== undefined) {
      this.writes++;
      this.wrote.push([table, id]);
    }
    return r;
  }
  put<T extends TableKey>(table: T, id: Id, rec: RecordOf<T>): void {
    this.writes++;
    this.wrote.push([table, id]);
    this.w.put(table, id, rec);
  }
  remove<T extends TableKey>(table: T, id: Id): void {
    if (depNow(this.w.model, table, id) !== undefined) {
      this.writes++;
      this.wrote.push([table, id]);
    }
    this.w.remove(table, id);
  }
  setTop<T extends keyof SceneModel>(field: T, value: SceneModel[T]): void {
    this.writes++;
    this.wrote.push([null, field as string]);
    this.w.setTop(field, value);
  }
}
