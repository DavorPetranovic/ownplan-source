/**
 * Levels of detail for imported models (incremental scale stage 17, design
 * section 5 "Imported models": full, simplified, box per rev).
 *
 * A project furnished from a large imported model library carries hundreds of placements of models of 50k to
 * 400k triangles each: tens of millions of triangles drawn, one draw per part
 * and placement. While the imported triangles of a view fit the full budget
 * ({@link DEFAULT_LOD_BUDGET}), nothing changes: every placement draws at full
 * detail as before. Past it, {@link planLod} gives each placement a level,
 * nearest the camera first (the selected one always full):
 * - **full**: the placement's own parts, as before (faces, outline, texture);
 * - **simplified**: meshoptimizer's simplifier on each part (about a tenth of
 *   the triangles at 2% error, borders kept so texture seams stay closed),
 *   creased like the full parts, drawn instanced per def, part and look,
 *   without the outline;
 * - **box**: the parts' bounding box, instanced the same way.
 *
 * The levels are content-keyed: one simplification per oriented part list
 * (core/mesh/imported.ts keeps those identity-stable per rev and orientation),
 * shared by every placement and every 3D tile, computed off the main thread
 * in a worker when the page has one (`importedLodWorker.ts`), else in idle
 * time. Until a part list's simplified level is ready its placements draw as
 * boxes. No React here.
 */
import { MeshoptSimplifier } from 'meshoptimizer';
// Type-only: the simplifier worker imports this module and must not pull in the core.
import type { MeshData, OrientedPart } from '@core/index';

export type LodLevel = 'full' | 'simplified' | 'box';

/** Triangles per view: drawn at full detail, then simplified; the rest draw as boxes. */
export interface LodBudget {
  full: number;
  simplified: number;
}
export const DEFAULT_LOD_BUDGET: LodBudget = { full: 2_000_000, simplified: 6_000_000 };

/** The page's budget: `?lod=0` in the URL draws every placement at full detail (the drawing before stage 17). */
export const pageLodBudget = (): LodBudget =>
  typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('lod') === '0' ? { full: Infinity, simplified: 0 } : DEFAULT_LOD_BUDGET;

/** The simplifier's target: this share of a part's indices, at most this error (relative to the part's size). */
export const LOD_RATIO = 0.1;
export const LOD_ERROR = 0.02;

/** One placement the plan ranks. */
export interface LodCandidate {
  id: string;
  /** Triangles at full detail. */
  tris: number;
  /** Triangles simplified (null: not ready yet). */
  simpleTris: number | null;
  /** Distance from the camera (mm). */
  dist: number;
  /** Always full (the selected placement). */
  forceFull?: boolean;
}

export interface LodPlan {
  levels: Map<string, LodLevel>;
  /** Triangles at full detail with everything full; when it fits the budget every level is full. */
  total: number;
  full: number;
  simplified: number;
  box: number;
}

/**
 * The level of every placement: all full while the total fits the full
 * budget; otherwise nearest first, full while the full budget lasts, then
 * simplified while the simplified budget lasts, then box.
 */
export const planLod = (cands: readonly LodCandidate[], budget: LodBudget = DEFAULT_LOD_BUDGET): LodPlan => {
  const levels = new Map<string, LodLevel>();
  let total = 0;
  for (const c of cands) total += c.tris;
  if (total <= budget.full) {
    for (const c of cands) levels.set(c.id, 'full');
    return { levels, total, full: cands.length, simplified: 0, box: 0 };
  }
  const order = [...cands].sort((a, b) => Number(!!b.forceFull) - Number(!!a.forceFull) || a.dist - b.dist || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  let fullUsed = 0;
  let simpleUsed = 0;
  let nf = 0;
  let ns = 0;
  let nb = 0;
  for (const c of order) {
    if (c.forceFull || fullUsed + c.tris <= budget.full) {
      fullUsed += c.tris;
      levels.set(c.id, 'full');
      nf++;
    } else if (c.simpleTris !== null && simpleUsed + c.simpleTris <= budget.simplified) {
      simpleUsed += c.simpleTris;
      levels.set(c.id, 'simplified');
      ns++;
    } else {
      levels.set(c.id, 'box');
      nb++;
    }
  }
  return { levels, total, full: nf, simplified: ns, box: nb };
};

/** One part simplified: compacted vertices (UVs follow) and the kept triangles. */
export interface SimplePart {
  positions: Float32Array;
  indices: Uint32Array;
  uvs: Float32Array | null;
}

/**
 * Simplify one part (the simplifier must be ready: `MeshoptSimplifier.ready`).
 * The kept triangles reference the original vertices; the vertices they use
 * are compacted in first-use order. Borders stay put (UV-split seams of a
 * textured part are borders), so pieces of a part never open up.
 */
export const simplifyPart = (positions: Float32Array, indices: Uint32Array, uvs: Float32Array | null, ratio = LOD_RATIO, error = LOD_ERROR): SimplePart => {
  const target = Math.max(3, Math.floor((indices.length * ratio) / 3) * 3);
  const [kept] = indices.length > target ? MeshoptSimplifier.simplify(indices, positions, 3, target, error, ['LockBorder']) : [indices.slice()];
  const remap = new Int32Array(positions.length / 3).fill(-1);
  let n = 0;
  const out = new Uint32Array(kept.length);
  for (let i = 0; i < kept.length; i++) {
    const v = kept[i];
    if (remap[v] < 0) remap[v] = n++;
    out[i] = remap[v];
  }
  const pos = new Float32Array(n * 3);
  const uv = uvs ? new Float32Array(n * 2) : null;
  for (let v = 0; v < remap.length; v++) {
    const r = remap[v];
    if (r < 0) continue;
    pos[r * 3] = positions[v * 3];
    pos[r * 3 + 1] = positions[v * 3 + 1];
    pos[r * 3 + 2] = positions[v * 3 + 2];
    if (uv && uvs) {
      uv[r * 2] = uvs[v * 2];
      uv[r * 2 + 1] = uvs[v * 2 + 1];
    }
  }
  return { positions: pos, indices: out, uvs: uv };
};

/**
 * A mesh on one vertex a position. A part with normals of
 * its own has its vertices split at every crease, which the simplifier would
 * keep as they are; its simplified level is creased again, so it can do
 * without the splits. (The simplifier also counts vertices no triangle uses,
 * so the positions are joined too.)
 */
export const joinByPosition = ({ positions, indices }: MeshData): MeshData => {
  const first = new Map<string, number>();
  const to = new Uint32Array(positions.length / 3);
  const out = new Float32Array(positions.length);
  for (let v = 0; v < to.length; v++) {
    // On a grid of 1 µm, as the core welds the body the drawings use.
    const key = `${Math.round(positions[v * 3] * 1000)},${Math.round(positions[v * 3 + 1] * 1000)},${Math.round(positions[v * 3 + 2] * 1000)}`;
    let at = first.get(key);
    if (at === undefined) {
      first.set(key, (at = first.size));
      out.set(positions.subarray(v * 3, v * 3 + 3), at * 3);
    }
    to[v] = at;
  }
  return { positions: out.slice(0, first.size * 3), indices: indices.map((v) => to[v]) };
};

/** The axis box of every vertex of `parts`, as 12 outward triangles (null: no vertices). */
export const boxOfParts = (parts: readonly { mesh: MeshData }[]): MeshData | null => {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const p of parts) {
    const a = p.mesh.positions;
    for (let i = 0; i < a.length; i += 3)
      for (let c = 0; c < 3; c++) {
        if (a[i + c] < lo[c]) lo[c] = a[i + c];
        if (a[i + c] > hi[c]) hi[c] = a[i + c];
      }
  }
  if (!Number.isFinite(lo[0])) return null;
  const [x0, y0, z0] = lo;
  const [x1, y1, z1] = hi;
  const positions = new Float32Array([x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1]);
  // CCW seen from outside.
  const indices = new Uint32Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7]);
  return { positions, indices };
};

/** The grey a textured (or uncoloured) part counts as in a box's average colour. */
export const BOX_NEUTRAL = '#808080';

const srgbToLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const linearToSrgb = (c: number): number => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

/** Surface area of a triangle mesh (mm^2). */
const meshArea = (m: MeshData): number => {
  const p = m.positions;
  const ix = m.indices;
  let a = 0;
  for (let i = 0; i < ix.length; i += 3) {
    const o = ix[i] * 3;
    const b = ix[i + 1] * 3;
    const c = ix[i + 2] * 3;
    const ux = p[b] - p[o];
    const uy = p[b + 1] - p[o + 1];
    const uz = p[b + 2] - p[o + 2];
    const vx = p[c] - p[o];
    const vy = p[c + 1] - p[o + 1];
    const vz = p[c + 2] - p[o + 2];
    const cx = uy * vz - uz * vy;
    const cy = uz * vx - ux * vz;
    const cz = ux * vy - uy * vx;
    a += Math.sqrt(cx * cx + cy * cy + cz * cz) / 2;
  }
  return a;
};

/**
 * The colour a box stands in with: the area-weighted average of the parts'
 * colours (in linear light; a translucent part weighs by its opacity, a
 * textured or uncoloured part counts as mid grey). Undefined when no part
 * carries a colour: the box draws in the placement's material, as before.
 */
export const boxColorOfParts = (parts: readonly Pick<OrientedPart, 'mesh' | 'color' | 'opacity'>[]): string | undefined => {
  if (!parts.some((p) => p.color !== undefined)) return undefined;
  let w = 0;
  const sum = [0, 0, 0];
  for (const p of parts) {
    const weight = meshArea(p.mesh) * (p.opacity ?? 1);
    if (!(weight > 0)) continue;
    const hex = p.color ?? BOX_NEUTRAL;
    for (let k = 0; k < 3; k++) sum[k] += srgbToLinear(parseInt(hex.slice(1 + k * 2, 3 + k * 2), 16) / 255) * weight;
    w += weight;
  }
  if (!(w > 0)) return undefined;
  return `#${sum.map((v) => Math.round(Math.min(1, Math.max(0, linearToSrgb(v / w))) * 255).toString(16).padStart(2, '0')).join('')}`;
};

/** What a worker (or the main-thread stand-in) answers for one part. */
interface Job {
  id: number;
  positions: Float32Array;
  indices: Uint32Array;
  uvs: Float32Array | null;
}

export interface LodWorkerLike {
  postMessage(msg: unknown, transfer?: Transferable[]): void;
  onmessage: ((e: { data: unknown }) => void) | null;
  onerror?: ((e: unknown) => void) | null;
  terminate(): void;
}

interface Entry {
  /** Simplified parts, aligned with the full ones (null until every part is back). */
  parts: OrientedPart[] | null;
  tris: number;
  waiting: number;
}

/**
 * The simplified level of every oriented part list, computed once and shared.
 * `simplified` returns null and starts the work the first time it is asked;
 * listeners hear when a list is ready.
 */
export class ImportedLodStore {
  private entries = new WeakMap<readonly OrientedPart[], Entry>();
  private boxes = new WeakMap<readonly OrientedPart[], OrientedPart[] | null>();
  private jobs = new Map<number, { entry: Entry; full: readonly OrientedPart[]; index: number }>();
  private nextJob = 0;
  private worker: LodWorkerLike | null = null;
  private workerFailed = false;
  private listeners = new Set<() => void>();
  /** Parts simplified (counters for the driver and tests). */
  stats = { lists: 0, parts: 0, ms: 0, inWorker: 0 };

  constructor(private readonly spawn: (() => LodWorkerLike) | null = null) {}

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  /** Triangles of the simplified level, or null while it is not ready. */
  simplifiedTris(full: readonly OrientedPart[]): number | null {
    const e = this.entries.get(full);
    return e?.parts ? e.tris : null;
  }

  /** The simplified parts, or null (work started) while not ready. */
  simplified(full: readonly OrientedPart[]): OrientedPart[] | null {
    let e = this.entries.get(full);
    if (!e) {
      e = { parts: null, tris: 0, waiting: full.length };
      this.entries.set(full, e);
      this.stats.lists++;
      const slots: (OrientedPart | null)[] = full.map(() => null);
      (e as Entry & { slots?: (OrientedPart | null)[] }).slots = slots;
      full.forEach((_, i) => this.post(e!, full, i));
    }
    return e.parts;
  }

  /** The bounding box level (one untextured box over all parts, in their average colour). */
  box(full: readonly OrientedPart[]): OrientedPart[] | null {
    if (this.boxes.has(full)) return this.boxes.get(full)!;
    const mesh = boxOfParts(full);
    const color = mesh ? boxColorOfParts(full) : undefined;
    // A box over a textured part is as opaque as the part, whatever the placement's material.
    const solid = !color && full.some((p) => p.texture !== undefined);
    const out = mesh ? [{ mesh, uvs: null, ...(color ? { color } : {}), ...(solid ? { opacity: 1 } : {}) }] : null;
    this.boxes.set(full, out);
    return out;
  }

  /** Whether a simplified level is being made. */
  get busy(): boolean {
    return this.jobs.size > 0;
  }

  /** Resolves when no part is waiting (tests, probes). */
  async idle(): Promise<void> {
    while (this.busy) await new Promise((r) => setTimeout(r, 5));
  }

  private post(entry: Entry, full: readonly OrientedPart[], index: number): void {
    const id = this.nextJob++;
    this.jobs.set(id, { entry, full, index });
    const p = full[index];
    const { positions, indices } = p.normals && !p.uvs ? joinByPosition(p.mesh) : p.mesh;
    const job: Job = { id, positions, indices, uvs: p.uvs };
    const w = this.workerOrNull();
    if (w) {
      // Copies: the main thread keeps its arrays (they are the full level).
      w.postMessage({ ...job, positions: job.positions.slice(), indices: job.indices.slice(), uvs: job.uvs ? job.uvs.slice() : null });
      return;
    }
    // Main thread, one part per task, so a burst of new defs does not block a frame.
    void MeshoptSimplifier.ready.then(
      () =>
        new Promise<void>((r) =>
          setTimeout(() => {
            const t0 = performance.now();
            const s = simplifyPart(job.positions, job.indices, job.uvs);
            this.stats.ms += performance.now() - t0;
            this.done(id, s);
            r();
          }, 0),
        ),
    );
  }

  private workerOrNull(): LodWorkerLike | null {
    if (this.worker || this.workerFailed || !this.spawn) return this.worker;
    try {
      const w = this.spawn();
      w.onmessage = (e) => {
        const d = e.data as { id: number; part: SimplePart; ms: number };
        this.stats.ms += d.ms;
        this.stats.inWorker++;
        this.done(d.id, d.part);
      };
      w.onerror = () => {
        // A broken worker: the parts it held are done on the main thread.
        this.workerFailed = true;
        this.worker = null;
        w.terminate();
        const left = [...this.jobs];
        this.jobs.clear();
        for (const [, j] of left) this.post(j.entry, j.full, j.index);
      };
      this.worker = w;
    } catch {
      this.workerFailed = true;
    }
    return this.worker;
  }

  private done(id: number, s: SimplePart): void {
    const job = this.jobs.get(id);
    if (!job) return;
    this.jobs.delete(id);
    const { entry, full, index } = job;
    const src = full[index];
    const slots = (entry as Entry & { slots?: (OrientedPart | null)[] }).slots!;
    slots[index] = {
      mesh: { positions: s.positions, indices: s.indices },
      uvs: s.uvs,
      ...(src.texture !== undefined ? { texture: src.texture } : {}),
      ...(src.alpha !== undefined ? { alpha: src.alpha } : {}),
      ...(src.color !== undefined ? { color: src.color } : {}),
      ...(src.opacity !== undefined ? { opacity: src.opacity } : {}),
      ...(src.material !== undefined ? { material: src.material } : {}),
      ...(src.tint !== undefined ? { tint: src.tint } : {}),
      ...(src.finish ? { finish: src.finish } : {}),
    };
    this.stats.parts++;
    entry.tris += s.indices.length / 3;
    if (--entry.waiting > 0) return;
    entry.parts = slots as OrientedPart[];
    for (const fn of this.listeners) fn();
  }
}

/** Whether the page simplifies in a worker (`?workers=0` turns workers off, as for creasing). */
const pageWorkers = (): boolean =>
  typeof window !== 'undefined' && typeof Worker !== 'undefined' && new URLSearchParams(window.location.search).get('workers') !== '0';

let shared: ImportedLodStore | null = null;
/** The LOD store every 3D tile shares. */
export const sharedImportedLod = (): ImportedLodStore =>
  (shared ??= new ImportedLodStore(
    pageWorkers() ? () => new Worker(new URL('./importedLodWorker.ts', import.meta.url), { type: 'module' }) as unknown as LodWorkerLike : null,
  ));
