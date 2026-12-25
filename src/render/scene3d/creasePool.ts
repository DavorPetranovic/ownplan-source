/**
 * Worker pool for cold-load creasing (incremental scale stage 16, design
 * section 5 "Worker pool"). No React.
 *
 * On a cold load every wall, slab and opening part is creased once
 * (`toCreasedNormals` plus `EdgesGeometry`): about 320 ms of main-thread work
 * on the large stress model (node, stage 16 probe). The pool spreads that work
 * over a few workers. The unit is one element's mesh data, posted in batches
 * of a few thousand vertices (copied: the main thread keeps its mesh data);
 * the creased arrays come back as transferables and are primed for the body
 * builders (`crease.ts` `primeCrease`), which then build each body without
 * creasing. The model itself is never posted.
 *
 * Without workers (tests, `?workers=0`, a browser that refuses module
 * workers) `prime` resolves at once with nothing primed and the builders
 * crease on the main thread as before.
 */
import { isPrimed, primeCrease, type CreaseInput, type CreasedArrays } from './crease';

/** What the pool posts to and hears from one worker (a Worker, or a stand-in in tests). */
export interface CreaseWorkerLike {
  postMessage(msg: unknown): void;
  onmessage: ((e: { data: unknown }) => void) | null;
  onerror?: ((e: unknown) => void) | null;
  terminate(): void;
}

/** Vertices per posted batch (a batch is one message each way). */
export const BATCH_VERTICES = 24_000;

export interface PrimeResult {
  /** Mesh data creased by the workers and primed. */
  primed: number;
  /** Already primed or skipped (no workers). */
  skipped: number;
  ms: number;
}

export class CreasePool {
  private workers: CreaseWorkerLike[] = [];
  private nextJob = 0;
  private next = 0;
  private waiting = new Map<number, { data: CreaseInput; angle: number; done: (ok: boolean) => void }>();
  private failed = false;

  constructor(
    private readonly spawn: (() => CreaseWorkerLike) | null,
    readonly size: number,
    /** Vertices per posted batch. */
    private readonly batchVertices = BATCH_VERTICES,
  ) {}

  /** Whether the pool can crease off the main thread. */
  get available(): boolean {
    return !!this.spawn && this.size > 0 && !this.failed;
  }

  /**
   * Creases every `data` not primed yet at `angle` in the workers and primes
   * the results; resolves when all are primed (or at once without workers).
   */
  prime(datas: readonly CreaseInput[], angle: number): Promise<PrimeResult> {
    const t0 = performance.now();
    const todo = datas.filter((d) => !isPrimed(d, angle));
    if (!this.available || todo.length === 0) return Promise.resolve({ primed: 0, skipped: datas.length, ms: 0 });
    this.ensureWorkers();
    return new Promise((resolve) => {
      let left = todo.length;
      let got = 0;
      const done = (ok: boolean) => {
        if (ok) got++;
        if (--left === 0) resolve({ primed: got, skipped: datas.length - got, ms: performance.now() - t0 });
      };
      let batch: { id: number; data: CreaseInput; angle: number }[] = [];
      let verts = 0;
      const send = () => {
        if (!batch.length) return;
        const w = this.workers[this.next++ % this.workers.length];
        w.postMessage(batch);
        batch = [];
        verts = 0;
      };
      for (const data of todo) {
        const id = this.nextJob++;
        this.waiting.set(id, { data, angle, done });
        // Copies of the arrays: the main thread keeps its mesh data.
        batch.push({ id, data: { positions: data.positions, indices: data.indices }, angle });
        verts += data.positions.length / 3;
        if (verts >= this.batchVertices) send();
      }
      send();
    });
  }

  /** Stops every worker; jobs still waiting are primed on nothing (their builders crease on the main thread). */
  dispose(): void {
    for (const w of this.workers) w.terminate();
    this.workers = [];
    this.releaseAll();
  }

  private ensureWorkers(): void {
    if (this.workers.length) return;
    for (let i = 0; i < this.size; i++) {
      const w = this.spawn!();
      w.onmessage = (e) => this.receive(e.data as ({ id: number } & CreasedArrays)[]);
      w.onerror = () => {
        // A worker that fails (a browser without module workers): stop using the pool.
        this.failed = true;
        this.dispose();
      };
      this.workers.push(w);
    }
  }

  private receive(results: ({ id: number } & CreasedArrays)[]): void {
    for (const r of results) {
      const job = this.waiting.get(r.id);
      if (!job) continue;
      this.waiting.delete(r.id);
      primeCrease(job.data, job.angle, { position: r.position, normal: r.normal, edges: r.edges });
      job.done(true);
    }
  }

  private releaseAll(): void {
    const jobs = [...this.waiting.values()];
    this.waiting.clear();
    for (const j of jobs) j.done(false);
  }
}

const pageWorkers = (): boolean =>
  typeof window !== 'undefined' && typeof Worker !== 'undefined' && new URLSearchParams(window.location.search).get('workers') !== '0';

let shared: CreasePool | null = null;

/** Tests only: replace the app pool (null: the next call builds the default one). */
export const setCreasePoolForTests = (pool: CreasePool | null): void => {
  shared = pool;
};

/** The app's pool: up to four workers, none outside a browser or with `?workers=0`. */
export const sharedCreasePool = (): CreasePool => {
  if (shared) return shared;
  const cores = typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 2;
  const size = pageWorkers() ? Math.max(1, Math.min(4, cores - 1)) : 0;
  shared = new CreasePool(
    size > 0 ? () => new Worker(new URL('./creaseWorker.ts', import.meta.url), { type: 'module' }) as unknown as CreaseWorkerLike : null,
    size,
  );
  return shared;
};
