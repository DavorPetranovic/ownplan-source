/**
 * The body store (incremental scale stage 7, design section 5 cache 1): one
 * CPU-side store of 3D bodies, shared by every 3D layer and every 3D tile,
 * keyed on content.
 *
 * A body (`SolidBody`: creased face geometry plus crease-edge segments) depends
 * on nothing but its mesh data and the smooth angle (`buildSolidBody`). The
 * store keys it on a 64-bit hash of the positions and indices (two independent
 * 32-bit lanes, design decision 5) plus the angle and the two array lengths, so
 * an element that comes back to an earlier shape (undo, redo, a move back and
 * forth) finds its body instead of creasing it again, and two elements of the
 * same shape share one body. The hash is computed once per mesh data object
 * (a WeakMap), so a mesh the per-element derive kept costs one lookup.
 *
 * A key hit is confirmed against the slot's own smooth angle and its source
 * arrays, word for word, so a hash collision between two different meshes (or
 * one mesh at two angles) builds a second body instead of drawing one
 * element's body for another (forced in tests/bodyStore.test.ts through an
 * injected hash). The full compare costs one pass, and only on a key hit for
 * a mesh data object the store has not seen; the slot keeps its source arrays
 * for it and counts them in its bytes.
 *
 * When the last open lease closes (every 3D layer unmounted: the 3D view
 * closed), the store retires and disposes every idle body and runs its close
 * listeners (sharedMeshes.ts drops the per-element mesh derive), so a closed
 * 3D view holds no bodies.
 *
 * Bodies are reference counted through leases (one per layer and canvas: see
 * {@link BodyLease}). A body nobody holds moves to an idle list, least
 * recently used first, kept up to {@link IDLE_BUDGET_BYTES}; past that the
 * oldest idle bodies are retired. A retired body's geometry may still be on
 * screen until the render that dropped it commits, so `releaseRetired` (called
 * from a layout effect) disposes it (the rule the per-layer SolidBodyCache
 * kept before this stage).
 *
 * Edge segments are kept as one Float32Array (`edges`, x, y, z per endpoint),
 * the values the crease extraction produced (float32 already, so nothing is
 * lost). `edgePoints`, the tuple list older consumers read, is built on first
 * use only.
 */
import * as THREE from 'three';
import type { MeshData } from '@core/index';
import { buildSolidGeometry, type SolidBody } from './solidBody';
import { creaseEdges, primedCrease } from './crease';

/** Idle (unreferenced) bodies kept for reuse, in bytes of their arrays. */
export const IDLE_BUDGET_BYTES = 64 * 1024 * 1024;

type Pt3 = [number, number, number];

/** A body the store owns: the SolidBody contract plus its flat edge list. */
export interface StoreBody extends SolidBody {
  /** Crease-edge segment endpoints, x, y, z each, pairs in order. Shared: never mutate. */
  readonly edges: Float32Array;
}

const F64 = new Float64Array(1);
const U32 = new Uint32Array(F64.buffer);

/** The two 32-bit lanes of a mesh's content hash (lane A FNV-1a words, lane B a multiply-xorshift). */
export type MeshHash = (positions: Float32Array, indices: Uint32Array | Uint16Array, angle: number) => [number, number];

export const meshHash64: MeshHash = (positions, indices, angle) => {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  const word = (w: number): void => {
    a = Math.imul(a ^ w, 0x01000193);
    b = Math.imul(b ^ w, 0x5bd1e995);
    b ^= b >>> 15;
  };
  const pos = new Uint32Array(positions.buffer, positions.byteOffset, positions.length);
  for (let i = 0; i < pos.length; i++) word(pos[i]);
  word(0xdeadbeef);
  for (let i = 0; i < indices.length; i++) word(indices[i]);
  F64[0] = angle;
  word(U32[0]);
  word(U32[1]);
  return [a >>> 0, b >>> 0];
};

let hashFn: MeshHash = meshHash64;
/** Tests only: replace the hash (null restores it), e.g. to force a collision. */
export const setBodyHashForTests = (fn: MeshHash | null): void => {
  hashFn = fn ?? meshHash64;
};

/** Bit-exact equality of two position arrays (compared as words, so -0 and NaN payloads count). */
const samePositions = (a: Float32Array, b: Float32Array): boolean => {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  const x = new Uint32Array(a.buffer, a.byteOffset, a.length);
  const y = new Uint32Array(b.buffer, b.byteOffset, b.length);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
};
const sameIndices = (a: Uint32Array | Uint16Array, b: Uint32Array | Uint16Array): boolean => {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

interface Slot {
  key: string;
  body: StoreBody;
  bytes: number;
  refs: number;
  angle: number;
  /** The arrays the body was built from (a key hit is confirmed against them). */
  positions: Float32Array;
  indices: Uint32Array | Uint16Array;
}

/** Creased faces plus the flat crease-edge list (the same segments buildEdgePoints lists). */
export const buildStoreBody = (data: MeshData, smoothAngleDeg: number): StoreBody => {
  // A crease worker's arrays (stage 16) when primed: the values the lines below make.
  const geom = buildSolidGeometry(data, smoothAngleDeg);
  const edges = primedCrease(data, smoothAngleDeg)?.edges ?? creaseEdges(data, smoothAngleDeg);
  let tuples: Pt3[] | null = null;
  return {
    geom,
    edges,
    get edgePoints(): Pt3[] {
      if (!tuples) {
        tuples = [];
        for (let i = 0; i + 2 < edges.length; i += 3) tuples.push([edges[i], edges[i + 1], edges[i + 2]]);
      }
      return tuples;
    },
    set edgePoints(_v: Pt3[]) {
      throw new Error('bodyStore: a store body is shared; build a new body object to change its outline');
    },
  };
};

const bytesOf = (b: StoreBody): number => {
  let n = b.edges.byteLength;
  for (const a of Object.values(b.geom.attributes)) n += (a as THREE.BufferAttribute).array.byteLength;
  return n;
};

export interface BodyStoreStats {
  builds: number;
  hits: number;
  /** Key hits refused by the angle and full-content check (a hash collision). */
  collisions: number;
  live: number;
  idle: number;
  idleBytes: number;
  retired: number;
  /** Leases that have begun a pass and not been disposed. */
  openLeases: number;
}

export class BodyStore {
  private bySlotKey = new Map<string, Slot[]>();
  private slotOf = new Map<StoreBody, Slot>();
  private keyOfData = new WeakMap<MeshData, Map<number, Slot>>();
  /** Zero-reference slots, least recently released first. */
  private idle = new Set<Slot>();
  private idleBytes = 0;
  private retired: StoreBody[] = [];
  private openLeases = 0;
  private closePending = false;
  private closeListeners = new Set<() => void>();
  builds = 0;
  hits = 0;
  collisions = 0;

  constructor(public budgetBytes: number = IDLE_BUDGET_BYTES) {}

  /** The body of `data` at `smoothAngleDeg`, with one more reference. Pair with {@link release}. */
  acquire(data: MeshData, smoothAngleDeg: number): StoreBody {
    const slot = this.find(data, smoothAngleDeg);
    if (slot.refs === 0 && this.idle.delete(slot)) this.idleBytes -= slot.bytes;
    slot.refs++;
    return slot.body;
  }

  /** Whether this mesh data object already has its body at `smoothAngleDeg` (no hashing: a cheap cold check). */
  knows(data: MeshData, smoothAngleDeg: number): boolean {
    const slot = this.keyOfData.get(data)?.get(smoothAngleDeg);
    return !!slot && this.slotOf.get(slot.body) === slot;
  }

  /** Drops `n` references; a body left with none goes idle (and may be retired later). */
  release(body: SolidBody, n = 1): void {
    const slot = this.slotOf.get(body as StoreBody);
    if (!slot) return;
    slot.refs -= n;
    if (slot.refs > 0) return;
    slot.refs = 0;
    this.idle.add(slot);
    this.idleBytes += slot.bytes;
    this.evict();
  }

  /** Disposes the geometry of bodies retired so far. Call after the render that dropped them committed. */
  releaseRetired(): void {
    for (const b of this.retired) b.geom.dispose();
    this.retired = [];
  }

  /** Retires every idle body (a tile closed, a test). */
  trim(): void {
    const keep = this.budgetBytes;
    this.budgetBytes = 0;
    this.evict();
    this.budgetBytes = keep;
  }

  /** A lease began its first pass (BodyLease calls it). */
  leaseOpened(): void {
    this.openLeases++;
  }

  /**
   * A lease that had opened was disposed (BodyLease calls it). When none is
   * left open, every 3D layer is gone: idle bodies are retired and disposed
   * (nothing draws them any more), and the close listeners run. The check is
   * deferred to a microtask and runs only if no lease reopened by then, so a
   * remount within one commit (React StrictMode's simulated unmount, a view
   * replaced by another) keeps the bodies on screen.
   */
  leaseClosed(): void {
    if (this.openLeases > 0) this.openLeases--;
    if (this.openLeases > 0 || this.closePending) return;
    this.closePending = true;
    queueMicrotask(() => {
      this.closePending = false;
      if (this.openLeases > 0) return;
      this.trim();
      this.releaseRetired();
      for (const fn of this.closeListeners) fn();
    });
  }

  /** One more reference to a body the store still holds (false: it was retired). */
  retain(body: StoreBody, n = 1): boolean {
    const slot = this.slotOf.get(body);
    if (!slot) return false;
    if (slot.refs === 0 && this.idle.delete(slot)) this.idleBytes -= slot.bytes;
    slot.refs += n;
    return true;
  }

  /** Runs `fn` whenever the last open lease closes; returns the unsubscribe. */
  onAllLeasesClosed(fn: () => void): () => void {
    this.closeListeners.add(fn);
    return () => {
      this.closeListeners.delete(fn);
    };
  }

  stats(): BodyStoreStats {
    let live = 0;
    for (const s of this.slotOf.values()) if (s.refs > 0) live++;
    return {
      builds: this.builds,
      hits: this.hits,
      collisions: this.collisions,
      live,
      idle: this.idle.size,
      idleBytes: this.idleBytes,
      retired: this.retired.length,
      openLeases: this.openLeases,
    };
  }

  private find(data: MeshData, angle: number): Slot {
    let byAngle = this.keyOfData.get(data);
    const known = byAngle?.get(angle);
    if (known && this.slotOf.get(known.body) === known) {
      this.hits++;
      return known;
    }
    const [a, b] = hashFn(data.positions, data.indices, angle);
    const key = `${a.toString(36)}.${b.toString(36)}`;
    const list = this.bySlotKey.get(key);
    if (list) {
      for (const s of list) {
        if (Object.is(s.angle, angle) && samePositions(s.positions, data.positions) && sameIndices(s.indices, data.indices)) {
          this.hits++;
          if (!byAngle) this.keyOfData.set(data, (byAngle = new Map()));
          byAngle.set(angle, s);
          return s;
        }
        this.collisions++;
      }
    }
    this.builds++;
    const body = buildStoreBody(data, angle);
    const slot: Slot = {
      key,
      body,
      bytes: bytesOf(body) + data.positions.byteLength + data.indices.byteLength,
      refs: 0,
      angle,
      positions: data.positions,
      indices: data.indices,
    };
    if (list) list.push(slot);
    else this.bySlotKey.set(key, [slot]);
    this.slotOf.set(body, slot);
    if (!byAngle) this.keyOfData.set(data, (byAngle = new Map()));
    byAngle.set(angle, slot);
    return slot;
  }

  private evict(): void {
    while (this.idleBytes > this.budgetBytes && this.idle.size > 0) {
      const slot = this.idle.values().next().value as Slot;
      this.idle.delete(slot);
      this.idleBytes -= slot.bytes;
      this.slotOf.delete(slot.body);
      const list = this.bySlotKey.get(slot.key);
      if (list) {
        const i = list.indexOf(slot);
        if (i >= 0) list.splice(i, 1);
        if (list.length === 0) this.bySlotKey.delete(slot.key);
      }
      this.retired.push(slot.body);
    }
  }
}

/**
 * One layer's hold on the store, pass by pass: `begin`, `get` for every body
 * the layer draws, `end`. `end` releases what the previous pass held, so a
 * body kept from one pass to the next never goes idle. A pass begun again
 * without `end` (a discarded render) gives its references back first.
 * `dispose` releases everything (the layer unmounts). A lease counts as open
 * in the store from its first `begin` until `dispose`; the last one to close
 * empties the store's idle list.
 */
export class BodyLease {
  private held = new Map<StoreBody, number>();
  private next: Map<StoreBody, number> | null = null;
  /** Counted as open in the store from the first `begin` until `dispose`. */
  private open = false;
  private parked: Map<StoreBody, number> | null = null;

  constructor(private store: BodyStore) {}

  begin(): void {
    this.parked = null;
    if (!this.open) {
      this.open = true;
      this.store.leaseOpened();
    }
    if (this.next) for (const [b, n] of this.next) this.store.release(b, n);
    this.next = new Map();
  }

  get(data: MeshData, smoothAngleDeg: number): StoreBody {
    if (!this.next) throw new Error('BodyLease.get outside begin/end');
    const body = this.store.acquire(data, smoothAngleDeg);
    this.next.set(body, (this.next.get(body) ?? 0) + 1);
    return body;
  }

  end(): void {
    if (!this.next) return;
    const prev = this.held;
    this.held = this.next;
    this.next = null;
    for (const [b, n] of prev) this.store.release(b, n);
  }

  dispose(): void {
    if (this.next) for (const [b, n] of this.next) this.store.release(b, n);
    this.next = null;
    for (const [b, n] of this.held) this.store.release(b, n);
    // Kept for `attach`: a remount without a new render draws these again.
    this.parked = this.held;
    this.held = new Map();
    if (this.open) {
      this.open = false;
      this.store.leaseClosed();
    }
  }

  /**
   * Called from the layer's mount effect. After a `dispose` the layer may be
   * mounted again without rendering (React StrictMode's simulated unmount):
   * the lease reopens and takes back the bodies it last held, so they stay
   * counted while they are on screen. A first mount does nothing.
   */
  attach(): void {
    const parked = this.parked;
    this.parked = null;
    if (!parked || this.open) return;
    this.open = true;
    this.store.leaseOpened();
    for (const [b, n] of parked) if (this.store.retain(b, n)) this.held.set(b, (this.held.get(b) ?? 0) + n);
  }

  releaseRetired(): void {
    this.store.releaseRetired();
  }
}

/** The store every 3D layer and tile shares. */
export const sharedBodyStore = new BodyStore();
