/**
 * `useBatchSync` (incremental scale stage 7, design section 5 "Layers
 * re-derive only dirty elements and push items through a single
 * useBatchSync layout effect").
 *
 * Before this stage every batched wall and extrusion placement mounted a
 * SolidMesh, and every commit re-rendered all of them (about 5,000 on large)
 * so each could hand the batcher a spec equal to the last one. Here a layer
 * hands its whole item list to one hook: the items the batcher draws in full
 * (`solidBatchPlan(...).fullyBatched`) are registered from one layout effect,
 * and only an item whose inputs changed reaches `batcher.set`; the hook
 * returns the other items (selected, pickable, with a map of their own, or no batcher),
 * which the layer renders as SolidMesh exactly as before.
 *
 * Stage 9: an item that leaves the batch (selected, on a hidden layer, out of
 * the reno filter) is parked, not removed: its slots stay in their buckets,
 * hidden by a palette write, and the same key coming back with the same body
 * and placement shows them again with one more write. Parked keys are kept up
 * to {@link PARKED_KEEP} (or a quarter of the held ones, if more); past that
 * the oldest are removed for good (a deleted element never comes back).
 *
 * Stage 1 (picking): an item's `pick` (what a 3D click selects) rides on its
 * batch entry. A change of pick alone (an open group, a lock, member focus)
 * reaches the batcher as `setPick`, which touches no bucket.
 */
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useSolidBatcher } from './SolidBatchLayer';
import { useMaterialMapSet } from './materialMapsContext';
import { solidBatchPlan, solidFlags, type PlanSolid, type PlanStyle } from './solidPlan';
import { batchPickOf, type PickSource, type SolidBatcher } from './solidBatch';
import { useGhostOthers } from './ghostOthers';

/** An item as a layer draws it: the SolidMesh props the plan reads, plus a stable key. */
export interface SyncItem extends PlanSolid {
  key: string;
}

interface Held {
  token: object;
  item: SyncItem;
  style: PlanStyle;
  /** The apply that last listed this key (stage 17: a stamp in place of a per-apply set of seen keys). */
  gen: number;
}

const sameTriple = (a?: readonly number[], b?: readonly number[]): boolean =>
  a === b || (!!a && !!b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2]);

/** Same pick candidate: the same object, or the same fields (a candidate is rebuilt every render). */
export const samePick = (a: PickSource | undefined, b: PickSource | undefined): boolean => {
  if (a === b) return true;
  // A resolver is the same only as itself.
  if (!a || !b || typeof a === 'function' || typeof b === 'function' || a.kind !== b.kind) return false;
  const x = a as unknown as Record<string, unknown>;
  const y = b as unknown as Record<string, unknown>;
  for (const k in x) if (x[k] !== y[k]) return false;
  for (const k in y) if (!(k in x)) return false;
  return true;
};

/** Whether two items give the same plan under the same style (every field the plan reads but `pick`). */
export const sameSyncItemBody = (a: SyncItem, b: SyncItem): boolean =>
  a.body === b.body &&
  a.color === b.color &&
  a.renoTint === b.renoTint &&
  a.metalness === b.metalness &&
  a.roughness === b.roughness &&
  a.opacity === b.opacity &&
  !!a.selected === !!b.selected &&
  !!a.ghost === !!b.ghost &&
  !!a.ghostEdges === !!b.ghostEdges &&
  !!a.mapOn === !!b.mapOn &&
  a.texture?.key === b.texture?.key &&
  a.surface?.key === b.surface?.key &&
  !!a.alphaBlend === !!b.alphaBlend &&
  !!a.pickable === !!b.pickable &&
  sameTriple(a.position, b.position) &&
  sameTriple(a.rotation, b.rotation) &&
  sameTriple(a.scale, b.scale);

/** Whether two items give the same plan under the same style (every field the plan reads). */
export const sameSyncItem = (a: SyncItem, b: SyncItem): boolean => sameSyncItemBody(a, b) && samePick(a.pick, b.pick);

const sameStyle = (a: PlanStyle, b: PlanStyle): boolean =>
  a.faceStyle === b.faceStyle && a.edges === b.edges && a.edgeWidth === b.edgeWidth && a.shadows === b.shadows;

/** Counters of the last sync, for the drivers and tests. */
export interface BatchSyncStats {
  set: number;
  removed: number;
  kept: number;
  /** Items that left the batch this sync and were parked. */
  parked?: number;
  ms: number;
}

/** Parked keys a sync keeps at least (selection and hides come back with a palette write). */
export const PARKED_KEEP = 512;

/**
 * The registry behind the hook (no React): `sync` registers the fully batched
 * items, drops the rest and returns them.
 */
export class BatchSync {
  private held = new Map<string, Held>();
  /** Keys that left the batch, oldest first, with the token their entry is parked under. */
  private parked = new Map<string, object>();
  private gen = 0;
  last: BatchSyncStats = { set: 0, removed: 0, kept: 0, ms: 0 };
  /** Whether a material image (by texture key) is ready to draw; an item whose
   *  image is not batches with its flat colour until it is. Null: none is. */
  ready: ((key: string) => boolean) | null = null;

  constructor(private batcher: SolidBatcher) {}

  /** Splits `items` into batched (registered) and own-drawn (returned), without touching the batcher. */
  split<T extends SyncItem>(items: readonly T[], style: PlanStyle): { batched: T[]; own: T[] } {
    const batched: T[] = [];
    const own: T[] = [];
    for (const it of items) {
      if (solidFlags(it, style, true, true).fullyBatched) batched.push(it);
      else own.push(it);
    }
    return { batched, own };
  }

  /** Registers `batched`, unregisters every key not in it. */
  apply(batched: readonly SyncItem[], style: PlanStyle): void {
    const t0 = performance.now();
    let set = 0;
    let kept = 0;
    const gen = ++this.gen;
    for (const raw of batched) {
      const it: SyncItem = raw.texture && !this.ready?.(raw.texture.key) ? { ...raw, texture: null } : raw;
      const h = this.held.get(it.key);
      if (h) h.gen = gen;
      // The same item object (a layer that kept it across renders) is the same body.
      if (h && sameStyle(h.style, style) && (h.item === it || sameSyncItemBody(h.item, it))) {
        if (!samePick(h.item.pick, it.pick)) {
          const f = solidFlags(it, style, true, true);
          this.batcher.setPick(h.token, f.batchFaces && !it.ghost && it.pick !== undefined ? batchPickOf(it.pick) : undefined);
        }
        h.item = it;
        kept++;
        continue;
      }
      const spec = solidBatchPlan(it, style, true, true).spec!;
      const back = h ? undefined : this.parked.get(it.key);
      if (back) this.parked.delete(it.key);
      const token = h?.token ?? back ?? {};
      this.batcher.set(token, spec);
      this.held.set(it.key, { token, item: it, style, gen });
      set++;
    }
    let parked = 0;
    for (const [key, h] of this.held) {
      if (h.gen === gen) continue;
      this.batcher.park(h.token);
      this.parked.set(key, h.token);
      this.held.delete(key);
      parked++;
    }
    let removed = 0;
    const keep = Math.max(PARKED_KEEP, this.held.size >> 2);
    for (const [key, token] of this.parked) {
      if (this.parked.size <= keep) break;
      this.batcher.remove(token);
      this.parked.delete(key);
      removed++;
    }
    this.last = { set, removed, kept, parked, ms: performance.now() - t0 };
  }

  /** Keys parked now (for tests). */
  get parkedCount(): number {
    return this.parked.size;
  }

  dispose(): void {
    for (const h of this.held.values()) this.batcher.remove(h.token);
    for (const t of this.parked.values()) this.batcher.remove(t);
    this.held.clear();
    this.parked.clear();
  }
}

/** Last sync of every mounted layer, by layer name (DEV: `window.__caddBatchSync`; the drivers read it). */
export const batchSyncStats = new Map<string, BatchSyncStats>();
if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__caddBatchSync = batchSyncStats;

/**
 * Registers the fully batched `items` with the scene's batcher from one layout
 * effect; returns the items the layer must still render as SolidMesh (all of
 * them outside a batch provider).
 */
export const useBatchSync = <T extends SyncItem>(name: string, listed: readonly T[], style: PlanStyle): readonly T[] => {
  const batcher = useSolidBatcher();
  // A canvas that ghosts its solids (a free form in edit, ghostOthers.ts): every item is a ghost
  // that keeps its outline (white), decided here so the layer's own memo (and its bodies) stay as they are.
  const ghostAll = useGhostOthers();
  const items = useMemo(
    () => (ghostAll ? listed.map((it) => (it.ghost && it.ghostEdges ? it : { ...it, ghost: true, ghostEdges: true })) : listed),
    [listed, ghostAll],
  );
  const [sync] = useState(() => ({ current: null as BatchSync | null, batcher: null as SolidBatcher | null }));
  if (sync.batcher !== batcher) {
    sync.current?.dispose();
    sync.current = batcher ? new BatchSync(batcher) : null;
    sync.batcher = batcher;
  }
  // Re-renders the layer when an image arrives, changes or leaves.
  const maps = useMaterialMapSet();
  if (sync.current) sync.current.ready = maps ? (key) => !!maps.drawn(key) : null;
  const split = sync.current ? sync.current.split(items, style) : { batched: [] as T[], own: items as T[] };
  const latest = useRef(split.batched);
  latest.current = split.batched;
  useLayoutEffect(() => {
    // A remount (StrictMode's simulated one included) starts a new registry.
    if (!sync.current && batcher) {
      sync.current = new BatchSync(batcher);
      sync.batcher = batcher;
    }
    if (!sync.current) return;
    sync.current.ready = maps ? (key) => !!maps.drawn(key) : null;
    sync.current.apply(latest.current, style);
    batchSyncStats.set(name, sync.current.last);
  });
  useLayoutEffect(
    () => () => {
      sync.current?.dispose();
      sync.current = null;
      sync.batcher = null;
    },
    [sync],
  );
  return split.own;
};
