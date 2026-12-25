/**
 * Opening-type parameter keys by recorded reads (incremental scale, stage 6;
 * design section 6 "Opening-type parameters").
 *
 * Evaluating an opening type copies the project's whole parameter table into
 * the type snapshot and runs the member pipeline on it (resolve.ts), so a
 * parameter can be read through any field those passes read. Instead of a
 * static walk of the snapshot, the table the evaluation sees is a recording
 * Proxy: the ids it reads are the parameters the result depends on. Every
 * cache over an evaluation (the evaluated parts, the motion analysis, the plan
 * symbol) is a {@link TracedCache}: it keys an entry on the non-parameter
 * inputs (type, revision, host size, the opening's own values, the mode) plus
 * the values of exactly the parameters that entry's computation read.
 *
 * Why this is exact. The evaluation is deterministic in its inputs, and every
 * parameter value it sees comes through the recorded table. If two parameter
 * tables agree on every id one run read, a second run takes the same path,
 * reads the same ids and returns the same result (a read set may depend on the
 * values, for example a calculated variable that picks one parameter or
 * another; the run still only depends on the ids it did read). So an entry is
 * reused only when its own read ids carry the same values. A base may hold a
 * few read sets (one per path seen); a lookup tries each.
 *
 * Reads are compared by `value` rounded to 1e-6, as the all-parameter keys
 * before this stage did. Listing the table (`Object.keys`, `Object.values`,
 * spread, `for...in`) or writing into it marks the run as reading every
 * parameter: it then keys on the whole table, exactly as before.
 *
 * Nested caches compose: a computation that calls a cached evaluation inside
 * {@link traceParameterReads} collects the reads of that evaluation, from a
 * hit (its stored read set) or a miss (the run's recorded reads), so the
 * motion analysis keys on the union of its three evaluations' reads and the
 * plan symbol on the reads under its motion analysis.
 */
import type { Id, Parameter } from '../types';

/** The parameter ids a computation read, sorted and unique, or 'all' when it listed or wrote the table. */
export type ParamReads = readonly Id[] | 'all';

/** Open recording scopes, innermost last; null = this scope read every parameter. */
const scopes: (Set<Id> | null)[] = [];

const noteRead = (id: Id): void => {
  const top = scopes.length - 1;
  if (top >= 0 && scopes[top]) scopes[top]!.add(id);
};
const noteAll = (): void => {
  if (scopes.length) scopes[scopes.length - 1] = null;
};

/** Replay a cached result's reads into the open scope (a cache hit counts as having read them). */
export const noteParameterReads = (reads: ParamReads): void => {
  if (!scopes.length) return;
  if (reads === 'all') return noteAll();
  for (const id of reads) noteRead(id);
};

/**
 * Run `fn` and return its result with the parameter ids it read through a
 * {@link recordingParameters} table or replayed from a cache hit. The reads
 * also count for any enclosing scope.
 */
export const traceParameterReads = <T>(fn: () => T): { result: T; reads: ParamReads } => {
  const depth = scopes.length;
  scopes.push(new Set());
  let result!: T;
  let reads: ParamReads = 'all';
  try {
    result = fn();
  } finally {
    // Also on a throw: what was read passes up, so an enclosing scope never under-reports.
    const s = scopes[depth];
    scopes.length = depth;
    reads = s ? [...s].sort() : 'all';
    noteParameterReads(reads);
  }
  return { result, reads };
};

/**
 * A view of `table` that records each parameter read into the open scope. The
 * caller owns `table` (a copy): writes pass through and mark every parameter
 * as read, which keys the run on the whole table.
 */
export const recordingParameters = (table: Record<Id, Parameter>): Record<Id, Parameter> =>
  new Proxy(table, {
    get(target, key, receiver) {
      if (typeof key === 'string' && (Object.prototype.hasOwnProperty.call(target, key) || !(key in Object.prototype))) noteRead(key);
      return Reflect.get(target, key, receiver);
    },
    has(target, key) {
      if (typeof key === 'string') noteRead(key);
      return Reflect.has(target, key);
    },
    getOwnPropertyDescriptor(target, key) {
      if (typeof key === 'string') noteRead(key);
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
    ownKeys(target) {
      noteAll();
      return Reflect.ownKeys(target);
    },
    set(target, key, value, receiver) {
      noteAll();
      return Reflect.set(target, key, value, receiver);
    },
    defineProperty(target, key, desc) {
      noteAll();
      return Reflect.defineProperty(target, key, desc);
    },
    deleteProperty(target, key) {
      noteAll();
      return Reflect.deleteProperty(target, key);
    },
  });

const r6 = (n: number): number => Math.round(n * 1e6) / 1e6;

/** The part of a cache key the parameters contribute: the values of the ids read (all of them for 'all'). */
export const parameterSignature = (reads: ParamReads, parameters: Record<Id, Parameter>): string => {
  if (reads === 'all') {
    return `*${Object.keys(parameters)
      .sort()
      .map((k) => `${k}=${r6(parameters[k].value)}`)
      .join(',')}`;
  }
  return reads.map((k) => (Object.prototype.hasOwnProperty.call(parameters, k) ? `${k}=${r6(parameters[k].value)}` : `${k}=_`)).join(',');
};

const readsId = (reads: ParamReads): string => (reads === 'all' ? '*' : reads.join(','));

/** Read sets one base keeps (paths seen); a lookup tries each, newest first. */
const READ_SETS_PER_BASE = 4;

interface TracedEntry<V> {
  value: V;
  reads: ParamReads;
  weight: number;
}

/**
 * A bounded LRU cache over a computation that reads parameters only through
 * {@link recordingParameters} tables (its own or nested cached computations).
 */
export class TracedCache<V> {
  private readonly sets = new Map<string, ParamReads[]>();
  private readonly entries = new Map<string, TracedEntry<V>>();
  private weightTotal = 0;

  /**
   * @param maxEntries entries kept before the oldest is evicted
   * @param weigh an entry's weight (vertices, say), with `budget` the total kept
   */
  constructor(
    private readonly maxEntries: number,
    private readonly weigh: (v: V) => number = () => 0,
    private readonly budget = Infinity,
  ) {}

  get size(): number {
    return this.entries.size;
  }

  /** The value cached for `base` at these parameters, or undefined. A hit replays its reads into the open scope. */
  get(base: string, parameters: Record<Id, Parameter>): V | undefined {
    const sets = this.sets.get(base);
    if (!sets) return undefined;
    for (const reads of sets) {
      const key = `${base}#${readsId(reads)}#${parameterSignature(reads, parameters)}`;
      const hit = this.entries.get(key);
      if (!hit) continue;
      this.entries.delete(key); // refresh recency
      this.entries.set(key, hit);
      noteParameterReads(hit.reads);
      return hit.value;
    }
    return undefined;
  }

  /** The read set the newest entry of `base` was computed with (tests, keys built from reads). */
  readsOf(base: string): ParamReads | undefined {
    return this.sets.get(base)?.[0];
  }

  /** Store `value`, computed for `base` with `reads` at these parameters. */
  set(base: string, reads: ParamReads, parameters: Record<Id, Parameter>, value: V): void {
    const id = readsId(reads);
    let sets = this.sets.get(base);
    if (!sets) {
      sets = [];
      this.sets.set(base, sets);
      // Read sets of bases no entry uses any more only cost a miss; bound them loosely.
      while (this.sets.size > 2 * this.maxEntries) this.sets.delete(this.sets.keys().next().value as string);
    }
    const at = sets.findIndex((r) => readsId(r) === id);
    if (at >= 0) sets.splice(at, 1);
    sets.unshift(reads);
    if (sets.length > READ_SETS_PER_BASE) sets.length = READ_SETS_PER_BASE;

    const key = `${base}#${id}#${parameterSignature(reads, parameters)}`;
    const old = this.entries.get(key);
    if (old) {
      this.weightTotal -= old.weight;
      this.entries.delete(key);
    }
    const weight = this.weigh(value);
    this.entries.set(key, { value, reads, weight });
    this.weightTotal += weight;
    // Evict the least recently used, never the entry just added.
    while (this.entries.size > 1 && (this.entries.size > this.maxEntries || this.weightTotal > this.budget)) {
      const oldest = this.entries.keys().next().value as string;
      this.weightTotal -= this.entries.get(oldest)!.weight;
      this.entries.delete(oldest);
    }
  }

  /** The cached value, or `compute()` traced and stored. */
  getOrCompute(base: string, parameters: Record<Id, Parameter>, compute: () => V): V {
    const hit = this.get(base, parameters);
    if (hit !== undefined) return hit;
    const { result, reads } = traceParameterReads(compute);
    this.set(base, reads, parameters, result);
    return result;
  }

  clear(): void {
    this.sets.clear();
    this.entries.clear();
    this.weightTotal = 0;
  }
}
