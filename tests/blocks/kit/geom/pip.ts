/**
 * Point membership and boundary proximity for MultiPolys (design section 5.5,
 * membership oracle). Call in the local frame.
 *
 * Membership is even-odd within each piece (its outer and its holes), OR-ed
 * across pieces. For a valid MultiPoly (disjoint pieces) that is the even-odd
 * rule over all rings; for inputs whose pieces overlap (acceptsOverlappingPieces)
 * it is still the region the caller means, where a global even-odd would punch
 * the overlaps out. Crossing tests use the exact orient2d.
 *
 * An EdgeIndex buckets edges by row (crossing count) and by grid cell padded by
 * the proximity distance (boundary skip), so a query costs a few edges.
 */
import type { Vec2 } from '@core/geometry/vec2';
import type { MultiPoly } from '@core/geometry/polyTypes';
import { orient, pointSegDist } from './segments';
import { bboxOf, bboxEmpty, ringsOf, type Bbox } from './frame';

const clampInt = (v: number, lo: number, hi: number): number => (v > hi ? hi : v >= lo ? v : lo); // NaN -> lo
/** A usable bucket size: a degenerate extent (all edges horizontal, one point) gives 0 or NaN. */
const safeSize = (v: number): number => (v > 0 && Number.isFinite(v) ? v : 1);

export class EdgeIndex {
  private readonly ax: Float64Array;
  private readonly ay: Float64Array;
  private readonly bx: Float64Array;
  private readonly by: Float64Array;
  private readonly piece: Int32Array;
  private readonly box: Bbox;
  private readonly rows: number;
  private readonly rowH: number;
  private readonly rowEdges: number[][];
  private readonly cols: number;
  private readonly cellW: number;
  private readonly cellH: number;
  private readonly cells: number[][];
  private readonly parity: Uint8Array;
  readonly edgeCount: number;
  readonly pieceCount: number;

  /** `pad` is the largest distance nearBoundary() will be asked about. */
  constructor(m: MultiPoly, readonly pad: number) {
    const ax: number[] = [];
    const ay: number[] = [];
    const bx: number[] = [];
    const by: number[] = [];
    const piece: number[] = [];
    m.forEach((p, pi) => {
      for (const r of [p.outer, ...p.holes]) {
        for (let i = 0; i < r.length; i++) {
          const a = r[i];
          const b = r[(i + 1) % r.length];
          ax.push(a[0]);
          ay.push(a[1]);
          bx.push(b[0]);
          by.push(b[1]);
          piece.push(pi);
        }
      }
    });
    this.ax = Float64Array.from(ax);
    this.ay = Float64Array.from(ay);
    this.bx = Float64Array.from(bx);
    this.by = Float64Array.from(by);
    this.piece = Int32Array.from(piece);
    this.edgeCount = ax.length;
    this.pieceCount = m.length;
    this.parity = new Uint8Array(Math.max(1, m.length));
    this.box = bboxOf(ringsOf(m));
    const n = this.edgeCount;
    const side = clampInt(Math.ceil(Math.sqrt(n)), 1, 256);
    const empty = bboxEmpty(this.box);
    const w = empty ? 1 : this.box.maxX - this.box.minX;
    const h = empty ? 1 : this.box.maxY - this.box.minY;
    this.rows = side;
    this.rowH = safeSize(h / side);
    this.rowEdges = Array.from({ length: side }, () => []);
    this.cols = side;
    this.cellW = safeSize((w + 2 * pad) / side);
    this.cellH = safeSize((h + 2 * pad) / side);
    this.cells = Array.from({ length: side * side }, () => []);
    for (let e = 0; e < n; e++) {
      const y0 = Math.min(this.ay[e], this.by[e]);
      const y1 = Math.max(this.ay[e], this.by[e]);
      for (let r = this.rowOf(y0); r <= this.rowOf(y1); r++) this.rowEdges[r].push(e);
      const x0 = Math.min(this.ax[e], this.bx[e]) - pad;
      const x1 = Math.max(this.ax[e], this.bx[e]) + pad;
      const c0 = this.colOf(x0);
      const c1 = this.colOf(x1);
      const r0 = this.cellRowOf(y0 - pad);
      const r1 = this.cellRowOf(y1 + pad);
      for (let cr = r0; cr <= r1; cr++) for (let cc = c0; cc <= c1; cc++) this.cells[cr * this.cols + cc].push(e);
    }
  }

  private rowOf(y: number): number {
    return clampInt(Math.floor((y - this.box.minY) / this.rowH), 0, this.rows - 1);
  }
  private colOf(x: number): number {
    return clampInt(Math.floor((x - (this.box.minX - this.pad)) / this.cellW), 0, this.cols - 1);
  }
  private cellRowOf(y: number): number {
    return clampInt(Math.floor((y - (this.box.minY - this.pad)) / this.cellH), 0, this.cols - 1);
  }

  /** Inside the region (even-odd per piece, OR across pieces). Points on the boundary may go either way. */
  inside(p: Vec2): boolean {
    if (this.edgeCount === 0 || p[1] < this.box.minY || p[1] > this.box.maxY || p[0] > this.box.maxX) return false;
    const touched: number[] = [];
    for (const e of this.rowEdges[this.rowOf(p[1])]) {
      const ay = this.ay[e];
      const by = this.by[e];
      const up = ay <= p[1] && p[1] < by;
      const down = by <= p[1] && p[1] < ay;
      if (!up && !down) continue;
      const a: Vec2 = [this.ax[e], ay];
      const b: Vec2 = [this.bx[e], by];
      // The crossing is right of p when p is left of the upward-directed edge.
      const o = up ? orient(a, b, p) : orient(b, a, p);
      if (o > 0) {
        const pi = this.piece[e];
        if (this.parity[pi] === 0) touched.push(pi);
        this.parity[pi] ^= 1;
        if (this.parity[pi] === 0) touched.splice(touched.indexOf(pi), 1);
      }
    }
    const hit = touched.length > 0;
    for (const pi of touched) this.parity[pi] = 0;
    return hit;
  }

  /** Pieces containing p (even-odd within each piece), for overlap checks. */
  piecesContaining(p: Vec2): number[] {
    const out: number[] = [];
    if (this.edgeCount === 0 || p[1] < this.box.minY || p[1] > this.box.maxY || p[0] > this.box.maxX) return out;
    const par = new Map<number, number>();
    for (const e of this.rowEdges[this.rowOf(p[1])]) {
      const ay = this.ay[e];
      const by = this.by[e];
      const up = ay <= p[1] && p[1] < by;
      const down = by <= p[1] && p[1] < ay;
      if (!up && !down) continue;
      const a: Vec2 = [this.ax[e], ay];
      const b: Vec2 = [this.bx[e], by];
      if ((up ? orient(a, b, p) : orient(b, a, p)) > 0) par.set(this.piece[e], (par.get(this.piece[e]) ?? 0) ^ 1);
    }
    for (const [pi, v] of par) if (v) out.push(pi);
    return out.sort((x, y) => x - y);
  }

  /** Is p within d (<= pad) of any edge? */
  nearBoundary(p: Vec2, d: number): boolean {
    if (this.edgeCount === 0) return false;
    if (p[0] < this.box.minX - this.pad || p[0] > this.box.maxX + this.pad) return false;
    if (p[1] < this.box.minY - this.pad || p[1] > this.box.maxY + this.pad) return false;
    for (const e of this.cells[this.cellRowOf(p[1]) * this.cols + this.colOf(p[0])]) {
      if (pointSegDist(p, [this.ax[e], this.ay[e]], [this.bx[e], this.by[e]]) <= d) return true;
    }
    return false;
  }

  /** Distance from p to the nearest edge (brute force; for small checks and tests). */
  distance(p: Vec2): number {
    let m = Infinity;
    for (let e = 0; e < this.edgeCount; e++) m = Math.min(m, pointSegDist(p, [this.ax[e], this.ay[e]], [this.bx[e], this.by[e]]));
    return m;
  }
}

/** One-off membership (builds an index; use EdgeIndex for many queries). */
export const insideMulti = (m: MultiPoly, p: Vec2): boolean => new EdgeIndex(m, 0).inside(p);
