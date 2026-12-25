/**
 * The 2D derived runtime (incremental scale, stage 8; design section 6,
 * "Consumer registry"): one per-element cache per derived product, fed by
 * the ids each model step dirtied.
 *
 * A {@link DerivedTable} keeps one entry per element: its value and the input
 * **signature** it was computed from (the records and derived values the
 * compute reads; records compare by identity, then by value). Reading an
 * element on a new model costs:
 *
 * - **O(1) when the step did not dirty it.** The table remembers the last
 *   model it served and learns what changed on the way to the next one from
 *   the core step log (`changesBetween`, deps/modelSteps.ts), mapped to the
 *   element ids it dirties by the spec's `dirty` function (through the shared
 *   deps index). An entry verified on the previous model and not named since
 *   is served as it is.
 * - **One signature check otherwise**, and a compute only when the signature
 *   differs. A path the step log does not know (a load, a jump of more than a
 *   few steps, a model older than the last one served, an opaque step) marks
 *   every entry as unverified, so each is signature-checked on its next read:
 *   slower, never stale.
 * - **Early cutoff.** A recomputed value equal to the old one keeps the old
 *   object, so renderers keyed on it see no change.
 *
 * The cache is a pure function of its inputs (design rule 4): the signature
 * holds records by identity, never a last-seen value, so undo, redo and a
 * revisit of an old value all give the right result. It is only used for a
 * model whose input tables are sealed (published by the store or frozen); any
 * other model computes uncached, exactly as before.
 *
 * Guards (tests/derived2d.test.ts): every table equals its full recompute
 * along a store fuzz, and the read recorder checks that the signature and the
 * `dirty` mapping cover every table the compute reads. In dev builds the store
 * runs one consumer's full recompute per step (derived/shadow.ts).
 *
 * React-free and store-free: src/core must not import src/state.
 */
import type { ChangeSet } from '../changeSet';
import type { Id, SceneModel } from '../types';
import { changesBetween, type ModelStep } from '../deps/modelSteps';
import { isSealedTable } from '../deps/depsIndex';
import { sameSignature, sameValue } from '../sameValue';
import { derivedConfig, deepFreeze, registerPrune } from './cacheCare';

export { derivedConfig } from './cacheCare';

/** The ids a step dirtied, or every element. */
export type Dirty = Iterable<Id> | 'all';

export interface DerivedSpec<V> {
  /** Name (tests, the shadow registry, stats). */
  name: string;
  /** Top-level tables the compute reads. Caching needs each one present to be sealed. */
  tables: readonly (keyof SceneModel & string)[];
  /** The element's input signature, or null when the element does not exist. */
  signature: (m: SceneModel, id: Id) => unknown[] | null;
  /** The value from the signature's inputs (it may read the model again). */
  compute: (m: SceneModel, id: Id, sig: unknown[]) => V;
  /** The element ids one step dirties (its ChangeSet, the models before and after it), or 'all'. */
  dirty: (step: ModelStep) => Dirty;
  /** The table holding the elements (an entry whose id it lacks is pruned; see cacheCare.ts). */
  owner: keyof SceneModel & string;
}

interface Entry<V> {
  sig: unknown[];
  value: V;
  /** The epoch (model served) it was last verified on. */
  epoch: number;
}

export interface DerivedStats {
  /** Reads served from an entry the steps did not dirty. */
  trusted: number;
  /** Signature checks. */
  checks: number;
  /** Computes (signature changed or first read). */
  computes: number;
  /** Computes whose result equalled the old value (early cutoff kept it). */
  cutoffs: number;
  /** Reads on a model with unsealed input tables (uncached). */
  uncached: number;
  /** Steps whose path the step log did not know (everything unverified). */
  unknownSteps: number;
}

const emptyStats = (): DerivedStats => ({ trusted: 0, checks: 0, computes: 0, cutoffs: 0, uncached: 0, unknownSteps: 0 });

/** WeakRef (ES2021; tsconfig targets ES2020 libs); without it a strong reference. */
interface Ref<T> {
  deref(): T | undefined;
}
const WeakRefCtor = (globalThis as unknown as { WeakRef?: new <T extends object>(t: T) => Ref<T> }).WeakRef;
const ref = <T extends object>(t: T): Ref<T> => (WeakRefCtor ? new WeakRefCtor(t) : { deref: () => t });

/** How many steps of dirty sets a table keeps; an entry verified longer ago is signature-checked. */
const LOG_STEPS = 32;

export class DerivedTable<V> {
  private entries = new Map<Id, Entry<V>>();
  /** The last model served, held weakly so the table never keeps a closed model alive. */
  private cur: Ref<SceneModel> | null = null;
  private epoch = 0;
  /** log[k] = the dirty set of the step into epoch `logBase + k`. */
  private log: (Set<Id> | 'all')[] = [];
  private logBase = 1;
  stats: DerivedStats = emptyStats();

  constructor(readonly spec: DerivedSpec<V>) {
    registerPrune({ name: spec.name, table: (m) => this.ownerTable(m), sweep: (m) => this.prune(m) });
  }

  private ownerTable(m: SceneModel): object | undefined {
    return (m as unknown as Record<string, object | undefined>)[this.spec.owner];
  }

  /** Drop the entries of elements `m` does not have (the store calls it through pruneDerived). */
  prune(m: SceneModel): void {
    const t = this.ownerTable(m) as Record<Id, unknown> | undefined;
    for (const id of [...this.entries.keys()]) if (!t || !Object.prototype.hasOwnProperty.call(t, id)) this.entries.delete(id);
  }

  private current(): SceneModel | undefined {
    return this.cur?.deref();
  }

  /** Whether `m`'s input tables may be cached on (each present one sealed). */
  cacheable(m: SceneModel): boolean {
    const M = m as unknown as Record<string, unknown>;
    for (const t of this.spec.tables) {
      const v = M[t];
      if (v !== undefined && !isSealedTable(v)) return false;
    }
    return true;
  }

  /** The value of element `id` on `m`, or undefined when it does not exist. */
  get(m: SceneModel, id: Id): V | undefined {
    if (m !== this.current() && !this.cacheable(m)) {
      this.stats.uncached++;
      const sig = this.spec.signature(m, id);
      return sig ? this.spec.compute(m, id, sig) : undefined;
    }
    this.advance(m);
    const e = this.entries.get(id);
    if (e && this.trusted(e.epoch, id)) {
      e.epoch = this.epoch;
      this.stats.trusted++;
      return e.value;
    }
    this.stats.checks++;
    const sig = this.spec.signature(m, id);
    if (!sig) {
      this.entries.delete(id);
      return undefined;
    }
    if (e && sameSignature(e.sig, sig)) {
      // Keep the newer parts, so the next check short-circuits on identity.
      e.sig = sig;
      e.epoch = this.epoch;
      return e.value;
    }
    this.stats.computes++;
    let value = this.spec.compute(m, id, sig);
    if (e && sameValue(e.value, value)) {
      this.stats.cutoffs++;
      value = e.value;
    } else if (derivedConfig.freeze) deepFreeze(value);
    this.entries.set(id, { sig, value, epoch: this.epoch });
    return value;
  }

  /** The full recompute of one element, bypassing and leaving the cache (the oracle). */
  fresh(m: SceneModel, id: Id): V | undefined {
    const sig = this.spec.signature(m, id);
    return sig ? this.spec.compute(m, id, sig) : undefined;
  }

  /** Forget everything (tests; a cold derive). */
  clear(): void {
    this.entries.clear();
    this.cur = null;
    this.epoch = 0;
    this.log = [];
    this.logBase = 1;
    this.stats = emptyStats();
  }

  /** Number of cached entries (tests). */
  get size(): number {
    return this.entries.size;
  }

  private advance(m: SceneModel): void {
    const cur = this.current();
    if (m === cur) return;
    let d: Set<Id> | 'all' = 'all';
    if (cur) {
      const steps = changesBetween(cur, m);
      if (steps) {
        const set = new Set<Id>();
        for (const step of steps) {
          const r = this.spec.dirty(step);
          if (r === 'all') {
            d = 'all';
            break;
          }
          for (const id of r) set.add(id);
          d = set;
        }
        if (steps.length === 0) d = set;
      }
    }
    if (d === 'all') this.stats.unknownSteps++;
    this.cur = ref(m);
    this.epoch++;
    this.log.push(d);
    if (this.log.length > LOG_STEPS) {
      this.log.shift();
      this.logBase++;
    }
  }

  private trusted(e: number, id: Id): boolean {
    if (e === this.epoch) return true;
    if (e + 1 < this.logBase) return false;
    for (let k = e + 1; k <= this.epoch; k++) {
      const d = this.log[k - this.logBase];
      if (d === 'all' || d.has(id)) return false;
    }
    return true;
  }
}

/** Every id a ChangeSet names in `table` (empty when it names none). */
export const changedIn = (c: ChangeSet, table: string): ReadonlySet<Id> => c.tables.get(table) ?? EMPTY;
const EMPTY: ReadonlySet<Id> = new Set();

/** Whether a ChangeSet touches any of `tables` (a record or the table object itself). */
export const touchesAny = (c: ChangeSet, tables: readonly string[]): boolean => {
  for (const t of tables) if (c.top.has(t) || c.tables.has(t)) return true;
  return false;
};
