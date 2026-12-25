/**
 * Worker pool for hidden-line projections (incremental scale stage 17). No React.
 *
 * The plan HLR of a heavy solid (an imported model's projection mesh of tens
 * of thousands of triangles) took seconds of main-thread work even in 12 ms
 * slices: a project furnished from a large imported model library spent, on its first load, about 100 s of main thread on
 * 28 projection meshes. The pool runs such a projection in a worker instead:
 * the meshes are posted (copied: the main thread keeps them), the worker runs
 * the vendored engine to the end and sends the segments back as a
 * transferable. hlrCache.ts lands the result exactly where its sliced task
 * would have landed it.
 *
 * Each worker runs one job at a time (a job is seconds long); the rest wait in
 * a first-in first-out queue. Cancelling a queued job drops it; cancelling a
 * running one terminates its worker (a new one starts for the next job), so
 * an abandoned projection never holds a worker.
 *
 * Without workers (tests, `?workers=0`, a browser that refuses module
 * workers) `available` is false and hlrCache keeps its main-thread slices.
 * A worker that fails marks the pool failed; its jobs are handed back through
 * their `onFail`, and the caller runs them on the main thread.
 */
import type { MeshData } from '@core/index';
import type { HlrMode } from '@core/blocks/hidden-line-projection/port';

/** What the pool posts to and hears from one worker (a Worker, or a stand-in in tests). */
export interface HlrWorkerLike {
  postMessage(msg: unknown): void;
  onmessage: ((e: { data: unknown }) => void) | null;
  onerror?: ((e: unknown) => void) | null;
  terminate(): void;
}

/** A projection at or above this many triangles goes to a worker; smaller ones finish in a slice or two. */
export const WORKER_MIN_TRIANGLES = 2_000;

export const meshTriangles = (meshes: readonly MeshData[]): number => {
  let n = 0;
  for (const m of meshes) n += m.indices.length / 3;
  return n;
};

interface Job {
  id: number;
  meshes: MeshData[];
  mode: HlrMode;
  onDone: (segments: Float32Array) => void;
  onFail: (reason: string) => void;
}

interface Slot {
  worker: HlrWorkerLike;
  job: Job | null;
}

/** Counters for tests and the stress driver. */
export interface HlrPoolStats {
  posted: number;
  done: number;
  cancelled: number;
  terminated: number;
}

export class HlrPool {
  private slots: (Slot | null)[];
  private queue: Job[] = [];
  private nextId = 0;
  private failed = false;
  readonly stats: HlrPoolStats = { posted: 0, done: 0, cancelled: 0, terminated: 0 };

  constructor(
    private readonly spawn: (() => HlrWorkerLike) | null,
    readonly size: number,
  ) {
    this.slots = new Array(Math.max(0, size)).fill(null);
  }

  /** Whether the pool can project off the main thread. */
  get available(): boolean {
    return !!this.spawn && this.size > 0 && !this.failed;
  }

  /** Jobs waiting for a worker, and jobs running. */
  get pending(): { queued: number; running: number } {
    return { queued: this.queue.length, running: this.slots.filter((s) => s?.job).length };
  }

  /**
   * Queues one projection; `onDone` gets the segments, `onFail` the reason
   * (an engine error, or the pool failing). Returns the cancel function:
   * after it neither callback runs.
   */
  run(meshes: MeshData[], mode: HlrMode, onDone: (segments: Float32Array) => void, onFail: (reason: string) => void): () => void {
    const job: Job = { id: this.nextId++, meshes, mode, onDone, onFail };
    this.queue.push(job);
    this.pump();
    return () => this.cancel(job);
  }

  /** Stops every worker; every job still waiting or running fails with 'disposed'. */
  dispose(): void {
    const jobs: Job[] = [...this.queue];
    this.queue = [];
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (!s) continue;
      if (s.job) jobs.push(s.job);
      s.worker.terminate();
      this.slots[i] = null;
    }
    for (const j of jobs) j.onFail('disposed');
  }

  private cancel(job: Job): void {
    const q = this.queue.indexOf(job);
    if (q >= 0) {
      this.queue.splice(q, 1);
      this.stats.cancelled++;
      return;
    }
    const i = this.slots.findIndex((s) => s?.job === job);
    if (i < 0) return; // already landed
    this.stats.cancelled++;
    this.stats.terminated++;
    this.slots[i]!.worker.terminate();
    this.slots[i] = null;
    this.pump();
  }

  private pump(): void {
    if (!this.available) {
      const jobs = this.queue;
      this.queue = [];
      for (const j of jobs) j.onFail('no-workers');
      return;
    }
    for (let i = 0; i < this.slots.length && this.queue.length; i++) {
      let s = this.slots[i];
      if (s?.job) continue;
      if (!s) s = this.slots[i] = this.start(i);
      if (!s) return;
      const job = this.queue.shift()!;
      s.job = job;
      this.stats.posted++;
      s.worker.postMessage({ id: job.id, meshes: job.meshes.map((m) => ({ positions: m.positions, indices: m.indices })), mode: job.mode });
    }
  }

  private start(i: number): Slot | null {
    let worker: HlrWorkerLike;
    try {
      worker = this.spawn!();
    } catch {
      this.fail();
      return null;
    }
    const slot: Slot = { worker, job: null };
    worker.onmessage = (e) => {
      if (this.slots[i] !== slot) return;
      const r = e.data as { id: number; ok: boolean; visible?: Float32Array; reason?: string };
      const job = slot.job;
      if (!job || job.id !== r.id) return;
      slot.job = null;
      this.stats.done++;
      if (r.ok && r.visible) job.onDone(r.visible);
      else job.onFail(r.reason ?? 'engine-error');
      this.pump();
    };
    worker.onerror = () => {
      // A worker that fails (a browser without module workers): stop using the pool.
      if (this.slots[i] !== slot) return;
      this.fail();
    };
    return slot;
  }

  private fail(): void {
    this.failed = true;
    this.dispose();
  }
}

const pageWorkers = (): boolean =>
  typeof window !== 'undefined' && typeof Worker !== 'undefined' && new URLSearchParams(window.location.search).get('workers') !== '0';

let shared: HlrPool | null = null;

/** Tests only: replace the app pool (null: the next call builds the default one). */
export const setHlrPoolForTests = (pool: HlrPool | null): void => {
  shared = pool;
};

/** The app's pool: up to three workers, none outside a browser or with `?workers=0`. */
export const sharedHlrPool = (): HlrPool => {
  if (shared) return shared;
  const cores = typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 2;
  const size = pageWorkers() ? Math.max(1, Math.min(3, cores - 2)) : 0;
  shared = new HlrPool(
    size > 0 ? () => new Worker(new URL('./hlrWorker.ts', import.meta.url), { type: 'module' }) as unknown as HlrWorkerLike : null,
    size,
  );
  return shared;
};
