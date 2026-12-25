/** Leaf density on a coarse grid: gives crown normals and openness to mesh and voxels alike. */
import type { Vec3 } from '../types';

const RES = 24;

export interface HasPosition {
  p: Vec3;
}

export class DensityField {
  private cells = new Float32Array(RES * RES * RES);
  private cell: number;
  private middle: Vec3;

  constructor(vertices: readonly HasPosition[], leafIndices: readonly number[], private origin: Vec3, edge: number) {
    this.cell = edge / RES;
    let sum = 0;
    const middle: Vec3 = [0, 0, 0];
    for (let i = 0; i < leafIndices.length; i += 3) {
      const a = vertices[leafIndices[i]].p;
      const b = vertices[leafIndices[i + 1]].p;
      const c = vertices[leafIndices[i + 2]].p;
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      const area = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
      const mid: Vec3 = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
      this.cells[this.index(mid)] += area;
      for (let k = 0; k < 3; k++) middle[k] += mid[k] * area;
      sum += area;
    }
    this.middle = [middle[0] / sum, middle[1] / sum, middle[2] / sum];
    for (let n = 0; n < 3; n++) this.blur();
    // Leaf area per cell to optical depth per cell: half of it faces any one direction, half is gaps.
    for (let i = 0; i < this.cells.length; i++) this.cells[i] *= 0.25 / (this.cell * this.cell);
  }

  private index(p: Vec3): number {
    const at = (k: number) => Math.min(RES - 1, Math.max(0, Math.floor((p[k] - this.origin[k]) / this.cell)));
    return (at(2) * RES + at(1)) * RES + at(0);
  }

  private blur(): void {
    for (const step of [1, RES, RES * RES]) {
      const from = this.cells.slice();
      for (let i = 0; i < from.length; i++) {
        const along = Math.floor(i / step) % RES;
        const a = along > 0 ? from[i - step] : 0;
        const b = along < RES - 1 ? from[i + step] : 0;
        this.cells[i] = from[i] * 0.5 + (a + b) * 0.25;
      }
    }
  }

  private sample(x: number, y: number, z: number): number {
    const g = [(x - this.origin[0]) / this.cell - 0.5, (y - this.origin[1]) / this.cell - 0.5, (z - this.origin[2]) / this.cell - 0.5];
    const b = g.map(Math.floor);
    let sum = 0;
    for (let c = 0; c < 8; c++) {
      const ix = b[0] + (c & 1);
      const iy = b[1] + ((c >> 1) & 1);
      const iz = b[2] + (c >> 2);
      if (ix < 0 || iy < 0 || iz < 0 || ix >= RES || iy >= RES || iz >= RES) continue;
      const wx = c & 1 ? g[0] - b[0] : 1 - g[0] + b[0];
      const wy = (c >> 1) & 1 ? g[1] - b[1] : 1 - g[1] + b[1];
      const wz = c >> 2 ? g[2] - b[2] : 1 - g[2] + b[2];
      sum += this.cells[(iz * RES + iy) * RES + ix] * wx * wy * wz;
    }
    return sum;
  }

  /** Out of the crown: down the density slope, steadied by the direction from its middle. */
  normal(p: Vec3): Vec3 {
    const h = this.cell;
    const slope: Vec3 = [
      this.sample(p[0] - h, p[1], p[2]) - this.sample(p[0] + h, p[1], p[2]),
      this.sample(p[0], p[1] - h, p[2]) - this.sample(p[0], p[1] + h, p[2]),
      this.sample(p[0], p[1], p[2] - h) - this.sample(p[0], p[1], p[2] + h),
    ];
    const out: Vec3 = [p[0] - this.middle[0], p[1] - this.middle[1], p[2] - this.middle[2]];
    const ls = Math.hypot(...slope) || 1;
    const lo = Math.hypot(...out) || 1;
    const n: Vec3 = [0, 0, 0];
    for (let k = 0; k < 3; k++) n[k] = (slope[k] / ls) * 0.6 + (out[k] / lo) * 0.4;
    n[2] += 0.15;
    const l = Math.hypot(...n) || 1;
    return [n[0] / l, n[1] / l, n[2] / l];
  }

  /** Share of the sky that reaches a point, 0..1. */
  open(p: Vec3): number {
    let light = 0;
    let weight = 0;
    for (const [dx, dy, dz, w] of SKY) {
      let depth = 0;
      for (let s = 1; s <= 10; s++) {
        const r = s * this.cell;
        depth += this.sample(p[0] + dx * r, p[1] + dy * r, p[2] + dz * r);
      }
      light += w * Math.exp(-depth);
      weight += w;
    }
    return 0.25 + 0.75 * (light / weight);
  }
}

const SKY: readonly (readonly [number, number, number, number])[] = [
  [0, 0, 1, 1],
  [0.7, 0, 0.71, 0.8],
  [-0.7, 0, 0.71, 0.8],
  [0, 0.7, 0.71, 0.8],
  [0, -0.7, 0.71, 0.8],
  [0.7, 0.7, 0.1, 0.4],
  [-0.7, 0.7, 0.1, 0.4],
  [0.7, -0.7, 0.1, 0.4],
  [-0.7, -0.7, 0.1, 0.4],
];
