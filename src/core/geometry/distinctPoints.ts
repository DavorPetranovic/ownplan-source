/**
 * Distinct plan points (incremental scale stage 17). React-free.
 *
 * `add` keeps a point unless an earlier kept point is equal to it by
 * `vec2.equals` (both coordinates closer than `eps`): the result of the loop
 * `if (!out.some((q) => equals(q, p, eps))) out.push(p)`, which the plan's
 * vertex handles ran over every vertex of the storey (quadratic: about 190 ms
 * self per 10x edit profile). Kept points sit in a grid of `eps`-sized cells;
 * a point is tested, with the same comparison, against the points in the
 * cells within two of its own (rounding of `x / eps` can move a neighbour
 * closer than `eps` at most two cells away), so the answer is the same.
 */
import type { Vec2 } from './vec2';

/** Cell numbers past this are no longer whole numbers apart. */
const GRID_LIMIT = 2 ** 52;

export class DistinctPoints {
  readonly points: [number, number][] = [];
  private rows = new Map<number, Map<number, number[]>>();

  constructor(private readonly eps = 1e-6) {}

  private near(p: Vec2, q: readonly number[]): boolean {
    return Math.abs(q[0] - p[0]) < this.eps && Math.abs(q[1] - p[1]) < this.eps;
  }

  private seen(p: Vec2, cx: number, cy: number): boolean {
    // Far out (or infinite) the cells cannot be trusted: the linear loop.
    if (Math.abs(cx) > GRID_LIMIT || Math.abs(cy) > GRID_LIMIT) return this.points.some((q) => this.near(p, q));
    for (let dx = -2; dx <= 2; dx++) {
      const row = this.rows.get(cx + dx);
      if (!row) continue;
      for (let dy = -2; dy <= 2; dy++) {
        const cell = row.get(cy + dy);
        if (cell) for (const i of cell) if (this.near(p, this.points[i])) return true;
      }
    }
    return false;
  }

  /** Adds a copy of `p` unless a kept point equals it; returns whether it was added. */
  add(p: Vec2): boolean {
    const cx = Math.floor(p[0] / this.eps);
    const cy = Math.floor(p[1] / this.eps);
    if (this.seen(p, cx, cy)) return false;
    // A NaN coordinate never equals anything: kept (in the NaN cell), as the linear loop keeps it.
    let row = this.rows.get(cx);
    if (!row) this.rows.set(cx, (row = new Map()));
    let cell = row.get(cy);
    if (!cell) row.set(cy, (cell = []));
    cell.push(this.points.length);
    this.points.push([p[0], p[1]]);
    return true;
  }
}
