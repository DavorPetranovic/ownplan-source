/**
 * Upkeep shared by the cross-model 2D caches of incremental scale stage 8
 * (derived/derivedTable.ts, wall/junctions.ts, wall/skins.ts,
 * wall/enclosure.ts, rooms.ts):
 *
 * - **Freezing.** A cached value is shared by every later model that reuses
 *   it, so an in-place write by any caller would corrupt them all. When
 *   `derivedConfig.freeze` is on (the store sets it whenever it freezes
 *   models: dev builds and tests), each cache deep-freezes the values it
 *   stores, so such a write throws at once.
 * - **Pruning.** Each cache registers a prune that drops the entries of
 *   elements (or storeys) the given model no longer has. The store calls
 *   {@link pruneDerived} on every model it publishes; each prune runs only
 *   when the table it keys on is a new object (a WeakSet remembers the tables
 *   already swept, and never keeps one alive), so a step that leaves the walls
 *   alone costs the wall caches nothing. Without it the caches would keep
 *   entries, and the records they pin, from every project loaded in the
 *   session.
 *
 * Pruning only deletes entries: a pruned element that comes back (an undo)
 * is computed again, so results never depend on it.
 *
 * React-free and store-free: src/core must not import src/state.
 */
import type { SceneModel } from '../types';

/** Runtime switches the store sets (core reads no build environment). */
export const derivedConfig = {
  /** Deep-freeze cached values, so a caller writing into a shared result throws (dev builds and tests). */
  freeze: false,
};

/** Freeze `x` and everything it reaches (stops at frozen objects and typed arrays; a Map's entries are its caller's to freeze). */
export const deepFreeze = (x: unknown): void => {
  if (!x || typeof x !== 'object' || Object.isFrozen(x) || ArrayBuffer.isView(x)) return;
  Object.freeze(x);
  for (const k of Object.keys(x)) deepFreeze((x as Record<string, unknown>)[k]);
};

/** Deep-freeze `x` when `derivedConfig.freeze` is on; returns `x`. */
export const freezeShared = <T>(x: T): T => {
  if (derivedConfig.freeze) deepFreeze(x);
  return x;
};

/** A prune: the table it keys on (any object; undefined = none) and the sweep run when that table is new. */
export interface DerivedPrune {
  name: string;
  table: (m: SceneModel) => object | undefined;
  sweep: (m: SceneModel) => void;
}

const prunes: { prune: DerivedPrune; seen: WeakSet<object> }[] = [];

/** Register a cache's prune (re-registering a name replaces it). */
export const registerPrune = (prune: DerivedPrune): void => {
  const i = prunes.findIndex((p) => p.prune.name === prune.name);
  const entry = { prune, seen: new WeakSet<object>() };
  if (i >= 0) prunes[i] = entry;
  else prunes.push(entry);
};

/** Drop every cached entry `m` no longer has, for each cache whose keyed table changed since its last sweep. */
export const pruneDerived = (m: SceneModel): void => {
  for (const p of prunes) {
    const t = p.prune.table(m);
    if (t !== undefined) {
      if (p.seen.has(t)) continue;
      p.seen.add(t);
    }
    p.prune.sweep(m);
  }
};

/** The registered prunes' names (tests). */
export const pruneNames = (): string[] => prunes.map((p) => p.prune.name);
