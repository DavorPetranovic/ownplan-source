/**
 * Read recorder (incremental scale, stage 3; design section 2 rule 3 and
 * section 6 "correctness nets"): run a derive function over a model wrapped
 * in a Proxy that only records what it reads, in the ChangeSet's vocabulary
 * (core/changeSet.ts), so a recorded read can be checked against a consumer's
 * declared inputs and against the records a commit changed.
 *
 * What is recorded:
 * - `fields`: every top-level model field the function read (`model.levels`,
 *   `model.docSettings`...);
 * - `records`: per table (a top-level plain record, as shareUnchanged treats
 *   it), every id read from it (`model.walls[id]`, `id in model.walls`);
 * - `enumerated`: every table the function listed (`Object.values`,
 *   `Object.keys`, `for...in`, spread). Such a read depends on the whole
 *   table: any added, removed or changed record in it can change the result.
 *
 * Records come back unwrapped, so identity checks and WeakMap caches keyed on
 * records behave as without the recorder; reads below a record are not split
 * further (the dependency unit is the record, as in the ChangeSet). A table
 * comes back wrapped, so a function that compares a table object with another
 * by identity sees a different object, and a WeakMap keyed on the model or a
 * table misses (it recomputes; the result is the same). structuredClone of the
 * wrapped model throws, so a derive that clones the whole model cannot be
 * recorded as is.
 *
 * The recorder only reads. Later stages (5 deps index, 7 3D derive, 8 2D
 * runtime) declare each consumer's inputs and run this in CI to fail on a
 * read missing from them; stage 3 records today's reads as the baseline
 * (tests/readRecorder.test.ts).
 */
import type { SceneModel } from '../types';
import { isPlainRecord } from '../changeSet';

export interface ReadSet {
  fields: Set<string>;
  records: Map<string, Set<string>>;
  enumerated: Set<string>;
}

/** Keys runtimes probe on any object (JSON.stringify, await, inspection): never record ids. */
const PROBES: ReadonlySet<string> = new Set(['toJSON', 'then', 'asymmetricMatch', '$$typeof', 'nodeType', '@@__IMMUTABLE_ITERABLE__@@', '@@__IMMUTABLE_RECORD__@@']);

export const emptyReadSet =(): ReadSet => ({ fields: new Set(), records: new Map(), enumerated: new Set() });

/** Run `fn` on a recording view of `model`; returns its result and what it read. */
export const recordReads = <T>(model: SceneModel, fn: (m: SceneModel) => T): { result: T; reads: ReadSet } => {
  const reads = emptyReadSet();
  const tableProxies = new Map<string, unknown>();
  const tableProxy = (name: string, table: Record<string, unknown>): unknown => {
    const had = tableProxies.get(name);
    if (had) return had;
    const addId = (id: string): void => {
      let s = reads.records.get(name);
      if (!s) reads.records.set(name, (s = new Set()));
      s.add(id);
    };
    // The Proxy targets an unfrozen shallow stand-in, here and for the root: on a
    // frozen target a get trap must return the property's own value, so wrapping a
    // table would break the Proxy invariant and throw. The stand-in holds the same
    // records, which come back unwrapped as before.
    // The target is an empty, extensible object with the table's prototype; every own key is
    // answered from the table itself (stage 15: a shallow copy cost O(table) per recorded call,
    // 3-4 ms for a large model's edges). Descriptors come back configurable, which an extensible
    // target with no such own property allows even when the table is frozen.
    const own = (key: PropertyKey): boolean => Object.prototype.hasOwnProperty.call(table, key);
    const p = new Proxy(Object.create(Object.getPrototypeOf(table)) as Record<string, unknown>, {
      get(target, key, receiver) {
        if (typeof key === 'string' && own(key)) {
          addId(key);
          return table[key];
        }
        if (typeof key === 'string' && !(key in Object.prototype) && !PROBES.has(key)) addId(key); // a miss is a read too
        return own(key) ? (table as Record<PropertyKey, unknown>)[key] : Reflect.get(target, key, receiver);
      },
      has(target, key) {
        if (typeof key === 'string') addId(key);
        return own(key) || Reflect.has(target, key);
      },
      ownKeys() {
        reads.enumerated.add(name);
        return Reflect.ownKeys(table);
      },
      getOwnPropertyDescriptor(_target, key) {
        if (typeof key === 'string') addId(key);
        const d = Reflect.getOwnPropertyDescriptor(table, key);
        return d ? { ...d, configurable: true } : undefined;
      },
      set() {
        throw new Error(`readRecorder: write to ${name} during a recorded read`);
      },
      deleteProperty() {
        throw new Error(`readRecorder: delete from ${name} during a recorded read`);
      },
    });
    tableProxies.set(name, p);
    return p;
  };
  const root = new Proxy({ ...(model as unknown as Record<string, unknown>) }, {
    get(target, key, receiver) {
      const v = Reflect.get(target, key, receiver);
      if (typeof key !== 'string') return v;
      reads.fields.add(key);
      return isPlainRecord(v) ? tableProxy(key, v) : v;
    },
    has(target, key) {
      if (typeof key === 'string') reads.fields.add(key);
      return Reflect.has(target, key);
    },
    set() {
      throw new Error('readRecorder: write to the model during a recorded read');
    },
    deleteProperty() {
      throw new Error('readRecorder: delete from the model during a recorded read');
    },
  }) as unknown as SceneModel;
  const result = fn(root);
  return { result, reads };
};

/** A plain, sorted view of a read set (for tests, logs and baselines). */
export const readSetSummary = (r: ReadSet): { fields: string[]; enumerated: string[]; records: Record<string, number> } => ({
  fields: [...r.fields].sort(),
  enumerated: [...r.enumerated].sort(),
  records: Object.fromEntries([...r.records].map(([t, s]) => [t, s.size] as const).sort((a, b) => (a[0] < b[0] ? -1 : 1))),
});

/**
 * Reads in `recorded` that `declared` does not cover: a field not declared,
 * a table enumerated without being declared enumerated, a record read from a
 * table that is neither declared enumerated nor lists that id. Empty = the
 * declaration covers every read. This is the CI check later stages run on
 * each consumer.
 */
export const readsMissingFrom = (recorded: ReadSet, declared: ReadSet): string[] => {
  const out: string[] = [];
  for (const f of recorded.fields) if (!declared.fields.has(f)) out.push(`field ${f}`);
  for (const t of recorded.enumerated) if (!declared.enumerated.has(t)) out.push(`enumerates ${t}`);
  for (const [t, ids] of recorded.records) {
    // A declared enumeration covers every id; an undeclared one is already reported above
    // (listing a table reads each of its keys, which would only repeat it per id).
    if (declared.enumerated.has(t) || recorded.enumerated.has(t)) continue;
    const have = declared.records.get(t);
    for (const id of ids) if (!have?.has(id)) out.push(`${t}.${id}`);
  }
  return out;
};
