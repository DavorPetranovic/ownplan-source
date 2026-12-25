/**
 * GPU residency of the 3D buckets (incremental scale stage 17, decisions 8 and 9).
 *
 * Every 3D tile is its own WebGL context, so each one uploads its own copy of
 * every bucket it draws. One {@link GpuResidency} (the shared
 * {@link sharedResidency}) holds a single byte budget for all tiles: each
 * tile registers the buckets it could draw (bytes, world box, or "always"
 * for the site-wide instanced classes), and a plan ranks every bucket of
 * every tile by what it costs to leave out:
 *
 * 1. buckets marked `always` (instanced classes, a few, site wide);
 * 2. buckets in the tile's view frustum, nearest first;
 * 3. buckets outside the frustum, nearest first.
 *
 * Buckets are granted in that order, across tiles interleaved by rank, until
 * the budget is spent; the rest are not resident: the tile does not mount
 * them and frees their GPU buffers (the CPU arrays stay, so a bucket that
 * comes back is uploaded again from them). While everything fits, everything
 * is resident and the tiles draw exactly what they drew before this stage.
 *
 * The plan is pure (no WebGL, no React) and runs when a tile's buckets
 * change or its camera moves (throttled by the tile). Pane code reads
 * `isResident`; the stress driver reads {@link residencyStats}.
 */
import * as THREE from 'three';

/** One bucket a tile could draw. */
export interface ResidencyItem {
  id: string;
  /** GPU bytes the bucket's buffers take in one context. */
  bytes: number;
  /** World box (null: unknown, ranked as in view at distance 0). */
  box: THREE.Box3 | null;
  /** Always resident (site-wide instanced classes). */
  always?: boolean;
}

/** What a tile tells the plan: its buckets and its camera. */
export interface ResidencyTile {
  items: readonly ResidencyItem[];
  /** World position of the camera. */
  eye: THREE.Vector3;
  /** View frustum (null: everything counts as in view). */
  frustum: THREE.Frustum | null;
  /** Called with the tile's resident ids after a plan that changed them. */
  onChange: (resident: ReadonlySet<string>) => void;
}

/** Default shared budget: 512 MB of bucket buffers across all 3D tiles (`?gpuBudget=<MB>` overrides). */
export const DEFAULT_GPU_BUDGET = 512 * 1024 * 1024;

export interface ResidencyStats {
  budget: number;
  /** Bytes the tiles would upload with everything resident. */
  wanted: number;
  /** Bytes granted. */
  used: number;
  tiles: number;
  items: number;
  resident: number;
  evicted: number;
  plans: number;
}

/** GPU bytes of a geometry's attributes and index (one context's copy). */
export const geometryBytes = (g: THREE.BufferGeometry): number => {
  let n = g.index ? g.index.array.byteLength : 0;
  const seen = new Set<ArrayBufferLike>();
  for (const a of Object.values(g.attributes)) {
    const arr = (a as THREE.BufferAttribute | THREE.InterleavedBufferAttribute) as unknown as { array?: ArrayLike<number> & { buffer: ArrayBufferLike; byteLength: number }; data?: { array: { buffer: ArrayBufferLike; byteLength: number } } };
    const data = arr.data ? arr.data.array : arr.array;
    if (!data || seen.has(data.buffer)) continue;
    seen.add(data.buffer);
    n += data.byteLength;
  }
  return n;
};

const tmpBox = new THREE.Box3();

/** Distance from `eye` to `box` (0 inside). */
const distanceTo = (eye: THREE.Vector3, box: THREE.Box3): number => tmpBox.copy(box).distanceToPoint(eye);

export class GpuResidency {
  budget: number;
  private tiles = new Map<object, ResidencyTile>();
  private resident = new Map<object, Set<string>>();
  private plans = 0;
  private last: Omit<ResidencyStats, 'plans' | 'budget' | 'tiles'> = { wanted: 0, used: 0, items: 0, resident: 0, evicted: 0 };

  constructor(budget = DEFAULT_GPU_BUDGET) {
    this.budget = budget;
  }

  /** Register or update a tile (keyed by `token`) and re-plan. */
  set(token: object, tile: ResidencyTile): void {
    this.tiles.set(token, tile);
    this.plan();
  }

  /** Remove a tile; the budget it held goes to the others. */
  remove(token: object): void {
    this.tiles.delete(token);
    this.resident.delete(token);
    this.plan();
  }

  /** Whether `id` of `token`'s tile is resident (unknown tiles and ids: true). */
  isResident(token: object, id: string): boolean {
    const r = this.resident.get(token);
    return !r || r.has(id);
  }

  /**
   * Rank every bucket of every tile and grant the budget in rank order.
   * Each tile is told its resident set when it changed.
   */
  plan(): void {
    this.plans++;
    interface Ranked {
      token: object;
      id: string;
      bytes: number;
      /** 0 always, 1 in view, 2 out of view. */
      band: number;
      dist: number;
      /** Position in its tile's own ranking (interleaves tiles). */
      order: number;
    }
    const ranked: Ranked[] = [];
    let wanted = 0;
    for (const [token, t] of this.tiles) {
      const own: Ranked[] = [];
      for (const it of t.items) {
        wanted += it.bytes;
        if (it.always || !it.box) {
          own.push({ token, id: it.id, bytes: it.bytes, band: it.always ? 0 : 1, dist: 0, order: 0 });
          continue;
        }
        const inView = !t.frustum || t.frustum.intersectsBox(it.box);
        own.push({ token, id: it.id, bytes: it.bytes, band: inView ? 1 : 2, dist: distanceTo(t.eye, it.box), order: 0 });
      }
      own.sort((a, b) => a.band - b.band || a.dist - b.dist || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      own.forEach((r, i) => (r.order = i));
      ranked.push(...own);
    }
    // Interleave tiles: bands first, then each tile's own order, so no tile starves the others.
    ranked.sort((a, b) => a.band - b.band || a.order - b.order || a.dist - b.dist);
    const next = new Map<object, Set<string>>();
    for (const token of this.tiles.keys()) next.set(token, new Set());
    let used = 0;
    let resident = 0;
    const fits = wanted <= this.budget;
    for (const r of ranked) {
      // Always-resident buckets are granted even past the budget (they are what the view is made of).
      if (fits || r.band === 0 || used + r.bytes <= this.budget) {
        used += r.bytes;
        resident++;
        next.get(r.token)!.add(r.id);
      }
    }
    this.last = { wanted, used, items: ranked.length, resident, evicted: ranked.length - resident };
    for (const [token, t] of this.tiles) {
      const before = this.resident.get(token);
      const now = next.get(token)!;
      this.resident.set(token, now);
      if (!before || before.size !== now.size || [...now].some((id) => !before.has(id))) t.onChange(now);
    }
  }

  stats(): ResidencyStats {
    return { budget: this.budget, tiles: this.tiles.size, plans: this.plans, ...this.last };
  }
}

/** The page's budget: `?gpuBudget=<MB>` in the URL, else the default. */
export const pageGpuBudget = (): number => {
  if (typeof window === 'undefined') return DEFAULT_GPU_BUDGET;
  const v = Number(new URLSearchParams(window.location.search).get('gpuBudget'));
  return Number.isFinite(v) && v > 0 ? v * 1024 * 1024 : DEFAULT_GPU_BUDGET;
};

/** The residency every 3D tile of the page shares (decision 8: one budget across tiles). */
export const sharedResidency = new GpuResidency(pageGpuBudget());

/** The shared residency's numbers (the stress driver reads them through `window.__caddResidency`). */
export const residencyStats = (): ResidencyStats => sharedResidency.stats();

if (import.meta.env?.DEV && typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__caddResidency = sharedResidency;
