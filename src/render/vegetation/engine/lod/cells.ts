/**
 * The planting as a grid of 32 m cells, planned once per camera move.
 *
 * Plants are sorted by cell and, inside a cell, by species (a "run"). Near
 * cells choose a level per plant, far cells one level per run. All arrays are
 * allocated once, and sorting reuses its views: a plan leaves some 20 KB of
 * garbage in a full view.
 */
import { WIND_REACH } from '../materials/wind';
import { INSTANCE_STRIDE, LEVEL_MESH0, LEVEL_MESH1, LEVEL_VOXEL0, type InstanceData, type Quality } from '../types';
import {
  HYSTERESIS,
  LEVEL_NONE,
  MAX_LEVELS,
  availableLevel,
  fullCandidate,
  meshCandidate,
  projectedPx,
  rankDistance,
  spendTriangles,
  costFactor,
  FINE_FIRST,
  meshLimit,
  voxelLevel,
  voxelLimit,
  type SpeciesLod,
} from './planLod';
import type { LevelMemory } from './levelMemory';
import { PrefixSorter } from './prefixSorter';

export const CELL_MM = 32_000;
/** Inside this distance every plant gets its own level. */
export const NEAR_MM = 250_000;

export interface PlanView {
  x: number;
  y: number;
  z: number;
  /** Pixels covered by 1 mm at 1 mm (see pixelFactor). */
  factor: number;
  /** Six planes as nx, ny, nz, d with the inside positive. */
  planes: Float64Array;
  /** A lens kilometres off has every plant equally far: meshes then go to the plants in the picture only. */
  farLens?: boolean;
}

/** Gives the array to write `count` instances of one species and level into. */
export type LevelSink = (species: number, level: number, count: number) => Float32Array | null;

const S = INSTANCE_STRIDE;

/** Whether a ball reaches inside the first `planes` planes. */
export function sphereInside(p: Float64Array, planes: number, x: number, y: number, z: number, r: number): boolean {
  for (let i = 0; i < planes * 4; i += 4) {
    if (p[i] * x + p[i + 1] * y + p[i + 2] * z + p[i + 3] < -r) return false;
  }
  return true;
}

export class PlantGrid {
  readonly species: readonly SpeciesLod[];
  /** Plants kept (unknown species are left out). */
  readonly count: number;
  /** Instances in cell and species order. */
  readonly data: Float32Array;
  readonly cellCount: number;
  readonly perSpecies: Int32Array;
  readonly meanScale: Float64Array;
  /** Box over all plants, whatever level they are drawn at. */
  readonly min: [number, number, number] = [0, 0, 0];
  readonly max: [number, number, number] = [0, 0, 0];

  /** Results of the last plan. */
  readonly perLevel!: Int32Array;
  readonly counts!: Int32Array;
  visible = 0;

  // Cells: bounding sphere, range of runs; tallest plant with the tree limit and with the fine one.
  readonly cellSphere: Float64Array;
  readonly cellRun: Int32Array;
  private cellHeight: Float64Array;
  private cellFine: Float64Array;
  private cellNear!: Uint8Array;
  private cellDist!: Float64Array;
  private cellVisible!: Uint8Array;
  private cellOrder!: PrefixSorter;
  private ordered = 0;
  // Runs: plants of one species in one cell.
  readonly runSpecies: Int32Array;
  readonly runStart: Int32Array;
  private runScale: Float64Array;
  private runLevel!: Uint8Array;
  // Plants.
  private level!: Uint8Array;
  private shown!: Uint8Array;
  /** 1 where the full mesh is worth its triangles. */
  private full!: Uint8Array;
  // Mesh candidates, nearest first.
  private candKey!: PrefixSorter;
  private candPlant!: Int32Array;
  private candOrder!: Int32Array;
  private candTri0!: Float64Array;
  private candTri1!: Float64Array;
  private candLevel!: Uint8Array;
  private candCount = 0;
  /** By candidate as it came: in the picture, and even its finest voxels would show as squares. */
  private squares!: Uint8Array;
  /** 1 where the light mesh is lent: see `lendMeshes`. */
  private lent!: Uint8Array;
  private cursor!: Int32Array;
  private targets!: (Float32Array | null)[];

  constructor(species: readonly SpeciesLod[], source: InstanceData, sourceCount: number) {
    this.species = species;
    const ns = species.length;

    const cellIds = new Map<number, number>();
    const keys = new Float64Array(sourceCount);
    let n = 0;
    for (let i = 0; i < sourceCount; i++) {
      const o = i * S;
      const sp = source[o + 7];
      if (!(sp >= 0 && sp < ns)) continue;
      const key =
        (Math.floor(source[o] / CELL_MM) + 0x100000) * 0x200000 + (Math.floor(source[o + 1] / CELL_MM) + 0x100000);
      let cell = cellIds.get(key);
      if (cell === undefined) {
        cell = cellIds.size;
        cellIds.set(key, cell);
      }
      // cell | species (10 bits) | source index (24 bits): exact in a double.
      keys[n++] = (cell * 1024 + sp) * 16_777_216 + i;
    }
    const sorted = keys.subarray(0, n).sort();
    const cells = cellIds.size;

    this.count = n;
    this.cellCount = cells;
    this.data = new Float32Array(n * S);
    this.perSpecies = new Int32Array(ns);
    this.meanScale = new Float64Array(ns);

    const runCell: number[] = [];
    const runSpecies: number[] = [];
    const runStart: number[] = [];
    let last = -1;
    for (let i = 0; i < n; i++) {
      const index = sorted[i] % 16_777_216;
      const run = (sorted[i] - index) / 16_777_216;
      if (run !== last) {
        runCell.push(Math.floor(run / 1024));
        runSpecies.push(run % 1024);
        runStart.push(i);
        last = run;
      }
      for (let k = 0; k < S; k++) this.data[i * S + k] = source[index * S + k];
      if (!(this.data[i * S + 8] > 0)) this.data[i * S + 8] = 1;
      this.perSpecies[run % 1024]++;
      this.meanScale[run % 1024] += source[index * S + 3];
    }
    for (let s = 0; s < ns; s++) this.meanScale[s] = this.perSpecies[s] ? this.meanScale[s] / this.perSpecies[s] : 1;
    const runs = runCell.length;
    this.runSpecies = Int32Array.from(runSpecies);
    this.runStart = Int32Array.from([...runStart, n]);
    this.runScale = new Float64Array(runs);

    this.cellSphere = new Float64Array(cells * 4);
    this.cellHeight = new Float64Array(cells);
    this.cellFine = new Float64Array(cells);
    this.cellRun = new Int32Array(cells + 1);
    for (let r = runs - 1; r >= 0; r--) this.cellRun[runCell[r]] = r;
    this.cellRun[cells] = runs;

    this.resetView();
    this.measure();
  }

  /** The same planting for another viewer: shared plants, own levels. */
  fork(): PlantGrid {
    const g = Object.create(PlantGrid.prototype) as PlantGrid;
    Object.assign(g, this);
    g.resetView();
    return g;
  }

  /** New arrays for everything a plan writes. */
  private resetView(): void {
    const n = this.count;
    const ns = this.species.length;
    const cells = this.cellCount;
    Object.assign(this, { perLevel: new Int32Array(MAX_LEVELS), counts: new Int32Array(ns * MAX_LEVELS) });
    this.visible = this.ordered = this.candCount = 0;
    this.runLevel = new Uint8Array(this.runSpecies.length).fill(LEVEL_NONE);
    this.cellNear = new Uint8Array(cells);
    this.cellDist = new Float64Array(cells);
    this.cellVisible = new Uint8Array(cells);
    this.cellOrder = new PrefixSorter(cells);
    this.level = new Uint8Array(n).fill(LEVEL_NONE);
    this.shown = new Uint8Array(n);
    this.full = new Uint8Array(n);
    this.candKey = new PrefixSorter(n);
    this.candPlant = new Int32Array(n);
    this.candOrder = new Int32Array(n);
    this.candTri0 = new Float64Array(n);
    this.candTri1 = new Float64Array(n);
    this.candLevel = new Uint8Array(n);
    this.squares = new Uint8Array(n);
    this.lent = new Uint8Array(n);
    this.cursor = new Int32Array(ns * MAX_LEVELS);
    this.targets = new Array<Float32Array | null>(ns * MAX_LEVELS).fill(null);
  }

  /** Notes the level of every plant. `pictures`: a number per species of this grid. */
  tell(memory: LevelMemory, pictures: ArrayLike<number>): void {
    memory.make(this.count);
    for (let c = 0; c < this.cellCount; c++) {
      for (let r = this.cellRun[c]; r < this.cellRun[c + 1]; r++) {
        const picture = pictures[this.runSpecies[r]];
        for (let p = this.runStart[r]; p < this.runStart[r + 1]; p++) memory.note(this.data, p, picture, !this.cellNear[c] ? this.runLevel[r] : this.lent[p] ? LEVEL_VOXEL0 : this.level[p]);
      }
    }
  }

  /** Before the first plan: every plant starts from the level it had. */
  recall(memory: LevelMemory, pictures: ArrayLike<number>): void {
    for (let r = 0; r < this.runSpecies.length; r++) {
      const picture = pictures[this.runSpecies[r]];
      for (let p = this.runStart[r]; p < this.runStart[r + 1]; p++) this.level[p] = memory.of(this.data, p, picture);
    }
    // As if all were near: a cell that is not hands the level of its plants to its runs.
    this.cellNear.fill(1);
  }

  /** Furthest any point of the plant at `o` stands from its foot in plan, at scale 1: crown, lean and wind. */
  reachOf(sp: SpeciesLod, o: number): number {
    return sp.radiusMm * this.data[o + 8] + sp.heightMm * (Math.sin(Math.abs(this.data[o + 9])) + WIND_REACH);
  }

  private measure(): void {
    const all = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let c = 0; c < this.cellCount; c++) {
      const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      for (let r = this.cellRun[c]; r < this.cellRun[c + 1]; r++) {
        const sp = this.species[this.runSpecies[r]];
        for (let i = this.runStart[r]; i < this.runStart[r + 1]; i++) {
          const o = i * S;
          const s = this.data[o + 3];
          const h = sp.heightMm * s;
          const reach = this.reachOf(sp, o) * s;
          this.runScale[r] = Math.max(this.runScale[r], s);
          const tallest = sp.fine ? this.cellFine : this.cellHeight;
          tallest[c] = Math.max(tallest[c], sp.sizeMm * s);
          b[0] = Math.min(b[0], this.data[o] - reach);
          b[1] = Math.min(b[1], this.data[o + 1] - reach);
          b[2] = Math.min(b[2], this.data[o + 2]);
          b[3] = Math.max(b[3], this.data[o] + reach);
          b[4] = Math.max(b[4], this.data[o + 1] + reach);
          b[5] = Math.max(b[5], this.data[o + 2] + h * (1 + WIND_REACH));
        }
      }
      for (let k = 0; k < 3; k++) {
        all[k] = Math.min(all[k], b[k]);
        all[k + 3] = Math.max(all[k + 3], b[k + 3]);
        this.cellSphere[c * 4 + k] = (b[k] + b[k + 3]) / 2;
      }
      this.cellSphere[c * 4 + 3] = Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]) / 2;
    }
    if (this.cellCount > 0) {
      for (let k = 0; k < 3; k++) {
        this.min[k] = all[k];
        this.max[k] = all[k + 3];
      }
    }
  }

  /** Choose a level for every plant that can be seen, and for near ones that cannot. */
  plan(view: PlanView, quality: Quality, forced: number | null): void {
    const { x, y, z, factor, planes } = view;
    this.counts.fill(0);
    this.perLevel.fill(0);
    this.visible = 0;
    this.candCount = 0;

    // A mirror casts no shadows: what it does not show needs no level.
    const aside = quality.outOfView !== 0;
    let listed = 0;
    for (let c = 0; c < this.cellCount; c++) {
      const o = c * 4;
      const cx = this.cellSphere[o];
      const cy = this.cellSphere[o + 1];
      const cz = this.cellSphere[o + 2];
      const r = this.cellSphere[o + 3];
      const dx = cx - x;
      const dy = cy - y;
      const dz = cz - z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const edge = Math.max(d - r, 1);
      // Tall plants on a large picture can still be meshes beyond 250 m.
      const near =
        edge < NEAR_MM ||
        projectedPx(this.cellHeight[c], edge, factor) >= quality.minMeshPx * 0.9 ||
        projectedPx(this.cellFine[c], edge, factor) >= quality.minFinePx * 0.9;
      const seen = sphereInside(planes, 6, cx, cy, cz, r);
      this.cellDist[c] = d;
      this.cellVisible[c] = seen ? 1 : 0;
      if (near !== (this.cellNear[c] === 1)) this.switchCell(c, near);
      if (seen || (near && aside)) this.cellOrder.keys[listed++] = Math.floor(edge) * 1_048_576 + c;
    }
    this.ordered = listed;
    this.cellOrder.sort(listed);

    const order = this.cellOrder.keys;
    for (let i = 0; i < listed; i++) {
      const c = order[i] % 1_048_576;
      if (this.cellNear[c]) this.planNear(c, view, quality, forced);
      else this.planFar(c, factor, quality, forced);
    }
    this.assignMeshes(quality);

    for (let i = 0; i < listed; i++) {
      const c = order[i] % 1_048_576;
      if (!this.cellVisible[c]) continue;
      const near = this.cellNear[c] === 1;
      for (let r = this.cellRun[c]; r < this.cellRun[c + 1]; r++) {
        const base = this.runSpecies[r] * MAX_LEVELS;
        const end = this.runStart[r + 1];
        if (near) {
          for (let p = this.runStart[r]; p < end; p++) if (this.shown[p]) this.counts[base + this.level[p]]++;
        } else {
          this.counts[base + this.runLevel[r]] += end - this.runStart[r];
        }
      }
    }
    for (let i = 0; i < this.counts.length; i++) {
      this.perLevel[i % MAX_LEVELS] += this.counts[i];
      this.visible += this.counts[i];
    }
  }

  /** Carry the level over when a cell changes between per plant and per run. */
  private switchCell(c: number, near: boolean): void {
    this.cellNear[c] = near ? 1 : 0;
    for (let r = this.cellRun[c]; r < this.cellRun[c + 1]; r++) {
      if (near) this.level.fill(this.runLevel[r], this.runStart[r], this.runStart[r + 1]);
      else this.runLevel[r] = this.level[this.runStart[r]];
    }
  }

  private planNear(c: number, view: PlanView, quality: Quality, forced: number | null): void {
    const seen = this.cellVisible[c] === 1;
    for (let r = this.cellRun[c]; r < this.cellRun[c + 1]; r++) {
      const sp = this.species[this.runSpecies[r]];
      const hasMesh = sp.triangles[0] > 0 || sp.triangles[1] > 0;
      const unitMm = sp.cellMm[0] ?? sp.heightMm / 128;
      const fixed = forced === null ? -1 : availableLevel(sp, forced);
      const minMeshPx = meshLimit(sp, quality);
      const limit = voxelLimit(sp, quality.voxelPx);
      const drop = quality.dropPx ?? 0;
      const cost = costFactor(sp.triangles[1] || sp.triangles[0]) / (sp.fine ? FINE_FIRST : 1);
      for (let p = this.runStart[r]; p < this.runStart[r + 1]; p++) {
        const o = p * S;
        const s = this.data[o + 3];
        const px = this.data[o];
        const py = this.data[o + 1];
        const pz = this.data[o + 2] + sp.heightMm * s * 0.5;
        const reach = this.reachOf(sp, o);
        const half = sp.heightMm / 2;
        this.shown[p] = seen && sphereInside(view.planes, 6, px, py, pz, Math.sqrt(reach * reach + half * half) * s) ? 1 : 0;
        if (quality.outOfView === 0 && !this.shown[p]) continue;
        if (fixed >= 0) {
          this.level[p] = fixed;
          continue;
        }
        const dx = px - view.x;
        const dy = py - view.y;
        const dz = pz - view.z;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        // A lent mesh gives no claim to one of its own, or the meshes of others would change as the view turns.
        const lent = this.lent[p] === 1;
        const before = lent ? LEVEL_VOXEL0 : this.level[p];
        this.lent[p] = 0;
        const sizePx = projectedPx(sp.sizeMm * s, d, view.factor);
        if (sizePx < drop) {
          this.shown[p] = 0;
          continue;
        }
        const pxPerMm = projectedPx(s, d, view.factor);
        if (hasMesh && (this.shown[p] || !view.farLens) && meshCandidate(sizePx, minMeshPx, before)) {
          const k = this.candCount++;
          this.squares[k] = this.shown[p] && sp.cellMm.length > 0 && sp.cellMm[0] * pxPerMm > limit * (lent ? 1 - HYSTERESIS : 1) ? 1 : 0;
          // Distance counted in the plant's own finest voxels: whoever would show the
          // largest squares comes first, cheap meshes before costly ones. For equal plants that is nearest first.
          const rank = (rankDistance(d, before) * cost) / (unitMm * s);
          this.candKey.keys[k] = Math.floor(rank * 16) * 16_777_216 + k;
          this.candPlant[k] = p;
          this.full[p] = !sp.triangles[1] || fullCandidate(sizePx, minMeshPx, before) ? 1 : 0;
        }
        const current = before >= LEVEL_VOXEL0 && before !== LEVEL_NONE ? before - LEVEL_VOXEL0 : -1;
        this.level[p] =
          LEVEL_VOXEL0 + voxelLevel(sp.cellMm, pxPerMm, limit, current);
      }
    }
  }

  private planFar(c: number, factor: number, quality: Quality, forced: number | null): void {
    const d = this.cellDist[c];
    for (let r = this.cellRun[c]; r < this.cellRun[c + 1]; r++) {
      const sp = this.species[this.runSpecies[r]];
      if (forced !== null) {
        this.runLevel[r] = availableLevel(sp, forced);
        continue;
      }
      const before = this.runLevel[r];
      const current = before >= LEVEL_VOXEL0 && before !== LEVEL_NONE ? before - LEVEL_VOXEL0 : -1;
      this.runLevel[r] =
        LEVEL_VOXEL0 +
        voxelLevel(sp.cellMm, projectedPx(this.runScale[r], d, factor), voxelLimit(sp, quality.voxelPx), current);
    }
  }

  private assignMeshes(quality: Quality): void {
    const n = this.candCount;
    if (n === 0) return;
    this.candKey.sort(n);
    const aside = quality.outOfView ?? 1;
    // Read the triangle counts in rank order without a second array of pairs.
    for (let i = 0; i < n; i++) this.candOrder[i] = this.candPlant[this.candKey.keys[i] % 16_777_216];
    for (let i = 0; i < n; i++) {
      const sp = this.species[this.data[this.candOrder[i] * S + 7]];
      const cost = this.shown[this.candOrder[i]] ? 1 : aside;
      this.candTri0[i] = this.full[this.candOrder[i]] && sp.triangles[0] ? Math.max(1, sp.triangles[0] * cost) : 0;
      this.candTri1[i] = sp.triangles[1] && Math.max(1, sp.triangles[1] * cost);
    }
    spendTriangles(n, this.candTri0, this.candTri1, quality.triangleBudget, this.candLevel, quality.lightShare);
    this.lendMeshes(quality.triangleBudget);
    for (let i = 0; i < n; i++) {
      if (this.candLevel[i] !== LEVEL_NONE) this.level[this.candOrder[i]] = this.candLevel[i];
    }
  }

  /**
   * The budget goes to plants all round, so that turning the view changes
   * none, and most of it stands behind the viewer. A plant in the picture that
   * went without and would show as squares has its light mesh all the same, as
   * long as what is drawn stays within the budget.
   */
  private lendMeshes(budget: number): void {
    const n = this.candCount;
    const trianglesOf = (i: number, level: number): number => this.species[this.data[this.candOrder[i] * S + 7]].triangles[level];
    let drawn = 0;
    let asking = false;
    for (let i = 0; i < n; i++) {
      if (!this.shown[this.candOrder[i]]) continue;
      if (this.candLevel[i] !== LEVEL_NONE) drawn += trianglesOf(i, this.candLevel[i]);
      else if (this.squares[this.candKey.keys[i] % 16_777_216]) asking = true;
    }
    for (let i = 0; asking && i < n; i++) {
      if (this.candLevel[i] !== LEVEL_NONE || !this.squares[this.candKey.keys[i] % 16_777_216]) continue;
      const level = trianglesOf(i, LEVEL_MESH1) ? LEVEL_MESH1 : LEVEL_MESH0;
      drawn += trianglesOf(i, level);
      if (drawn > budget) return;
      this.candLevel[i] = level;
      this.lent[this.candOrder[i]] = 1;
    }
  }

  /** Level code of the plant at this position of `data` after the last plan. */
  levelAt(plant: number): number {
    return this.level[plant];
  }

  /** Whether that plant has its light mesh for as long as it is in the picture, beside the share of the budget that plants all round have. */
  lentAt(plant: number): boolean {
    return this.lent[plant] === 1;
  }

  /** Copy the visible plants of the last plan into one array per species and level, nearest first. */
  fill(sink: LevelSink): void {
    for (let i = 0; i < this.counts.length; i++) {
      this.cursor[i] = 0;
      this.targets[i] =
        this.counts[i] > 0 ? sink(Math.floor(i / MAX_LEVELS), i % MAX_LEVELS, this.counts[i]) : null;
    }
    // Meshes in rank order: near ones first saves the most shading.
    for (let i = 0; i < this.candCount; i++) {
      const p = this.candOrder[i];
      if (this.candLevel[i] !== LEVEL_NONE && this.shown[p]) this.copy(p, this.level[p]);
    }
    const ranked = this.candCount > 0;
    const { data } = this;
    for (let i = 0; i < this.ordered; i++) {
      const c = this.cellOrder.keys[i] % 1_048_576;
      if (!this.cellVisible[c]) continue;
      const near = this.cellNear[c] === 1;
      for (let r = this.cellRun[c]; r < this.cellRun[c + 1]; r++) {
        const start = this.runStart[r];
        const end = this.runStart[r + 1];
        if (near) {
          for (let p = start; p < end; p++) {
            if (this.shown[p] && !(ranked && this.level[p] <= LEVEL_MESH1)) this.copy(p, this.level[p]);
          }
          continue;
        }
        const level = this.runLevel[r];
        const bucket = this.runSpecies[r] * MAX_LEVELS + level;
        const target = this.targets[bucket];
        if (!target) continue;
        let t = this.cursor[bucket] * S;
        this.cursor[bucket] += end - start;
        for (let o = start * S; o < end * S; o += S) {
          target[t] = data[o];
          target[t + 1] = data[o + 1];
          target[t + 2] = data[o + 2];
          target[t + 3] = data[o + 3];
          target[t + 4] = data[o + 4];
          target[t + 5] = data[o + 5];
          target[t + 6] = data[o + 6];
          target[t + 7] = level;
          target[t + 8] = data[o + 8];
          target[t + 9] = data[o + 9];
          target[t + 10] = data[o + 10];
          target[t + 11] = data[o + 11];
          t += S;
        }
      }
    }
  }

  private copy(p: number, level: number): void {
    const o = p * S;
    const bucket = this.data[o + 7] * MAX_LEVELS + level;
    const target = this.targets[bucket];
    if (!target) return;
    const t = this.cursor[bucket]++ * S;
    for (let k = 0; k < S; k++) target[t + k] = this.data[o + k];
    target[t + 7] = level;
  }

  /** Writes all plants, one array per species. */
  copyAll(target: (species: number) => Float32Array): void {
    const at = new Int32Array(this.species.length);
    for (let r = 0; r < this.runSpecies.length; r++) {
      const sp = this.runSpecies[r];
      target(sp).set(this.data.subarray(this.runStart[r] * S, this.runStart[r + 1] * S), at[sp] * S);
      at[sp] += this.runStart[r + 1] - this.runStart[r];
    }
  }
}
