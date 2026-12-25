/**
 * The tiles grass stands on, cut to outlines. Outlines may cover a whole site:
 * a tile is worked out when it is first asked for, kept in a table that wraps
 * around, and overwritten by the next tile that falls on its slot. So a moving
 * eye only pays for the tiles that come into range, and nothing is rebuilt.
 *
 * Tiles that an outline passes get the list of edges near them; the shader
 * counts crossings, so the cut is exact. Every area counts 1 and every hole
 * takes HOLE away; grass stands where the sum is above 0. So areas may overlap
 * each other, and holes may overlap and stick out. An island is open ground
 * within a hole: it gives that HOLE back, as a hole whose edges run backwards.
 */
import { boundsOf, insidePolygon, type Polygon } from '../ground/polygon';

export const TILE_OUT = 0;
export const TILE_IN = 1;
export const TILE_EDGE = 2;

export const HOLE = 1024;

/**
 * Tiles count coordinates from a point slightly off their corner, so that
 * outlines drawn on round numbers never pass exactly through it.
 */
export const REF_X = 3.17;
export const REF_Y = 5.53;

/** Texels per row of the edge texture. */
export const EDGE_ROW = 1024;

/** Tiles along the side of a cell: a tile only looks at the outlines of its cell. */
const CELL = 8;
/** Cells along the side of a block: a cell only looks at the outlines of its block. */
const BLOCK = 8;
/** Outlines over more blocks than this are looked at from every cell. */
const WIDE = 64;
const NONE = -0x7fffffff;

const blockKey = (i: number, j: number): number => (i + 4194304) * 8388608 + (j + 4194304);

interface Cell {
  i: number;
  j: number;
  /** Outlines whose bounds meet the cell. */
  rings: number[];
  /** Edges near it: outline, then its point number. */
  edges: number[];
  /** TILE_EDGE when edges pass, else the state of every tile in it. */
  state: number;
}

interface Ring {
  points: Polygon;
  /** Its points go round as its edges count. */
  forward: boolean;
  hole: boolean;
  /** What a point inside it adds to the sum. */
  weight: number;
  bounds: ReturnType<typeof boundsOf>;
}

function isCounterClockwise(p: Polygon): boolean {
  let twice = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) twice += p[j][0] * p[i][1] - p[i][0] * p[j][1];
  return twice > 0;
}

/** Does the segment meet the box? */
function meets(ax: number, ay: number, bx: number, by: number, x0: number, y0: number, x1: number, y1: number): boolean {
  if (Math.max(ax, bx) < x0 || Math.min(ax, bx) > x1 || Math.max(ay, by) < y0 || Math.min(ay, by) > y1) return false;
  // All four corners on one side of its line: no.
  const dx = bx - ax;
  const dy = by - ay;
  const a = dx * (y0 - ay) - dy * (x0 - ax);
  const b = dx * (y0 - ay) - dy * (x1 - ax);
  const c = dx * (y1 - ay) - dy * (x0 - ax);
  const d = dx * (y1 - ay) - dy * (x1 - ax);
  return !((a > 0 && b > 0 && c > 0 && d > 0) || (a < 0 && b < 0 && c < 0 && d < 0));
}

/** Edges of the tile being cut: outline, then its point number. Kept to save garbage. */
const hits: number[] = [];

export class GrassTiles {
  /** Four floats per edge, relative to the reference point of its tile; area edges before hole edges. */
  edges = new Float32Array(4 * EDGE_ROW * 4);
  /** Set when `edges` was written to; its reader clears it. */
  changed = true;
  bounds = { minX: 0, minY: 0, maxX: 0, maxY: 0 };

  /** Per slot: TILE_OUT, TILE_IN or TILE_EDGE. */
  readonly state: Uint8Array;
  /** For TILE_EDGE: first edge, number of area and of hole edges, sum at the reference point. */
  readonly first: Int32Array;
  readonly areaEdges: Int32Array;
  readonly holeEdges: Int32Array;
  readonly sum: Float32Array;
  /** Ground height at the corners 00, 10, 01, 11. */
  readonly ground: Float32Array;

  private readonly tagI: Int32Array;
  private readonly tagJ: Int32Array;
  private readonly cells: (Cell | undefined)[];
  private rings: Ring[] = [];
  /** Numbers of the outlines that meet a block, and of the wide ones. */
  private readonly blocks = new Map<number, number[]>();
  private wide: number[] = [];
  /** Edge runs come in powers of two; runs given back wait here, by exponent. */
  private free: number[][] = [];
  private top = 0;
  /** The reference point lies just outside its tile, so the margin covers that too. */
  private pad: number;

  constructor(
    readonly tile: number,
    /** Edges up to this far outside a tile still bound how far its blades may lean, mm. */
    margin: number,
    /** Tiles along the side of the table, a power of two: more than are ever in range at once. */
    private readonly side: number,
    private readonly heightAt?: (x: number, y: number) => number,
  ) {
    const n = side * side;
    this.pad = Math.max(margin, REF_X, REF_Y) + 1;
    this.state = new Uint8Array(n);
    this.first = new Int32Array(n);
    this.areaEdges = new Int32Array(n);
    this.holeEdges = new Int32Array(n);
    this.sum = new Float32Array(n);
    this.ground = new Float32Array(4 * n);
    this.tagI = new Int32Array(n).fill(NONE);
    this.tagJ = new Int32Array(n);
    this.cells = new Array((side / CELL) ** 2).fill(undefined);
  }

  setOutlines(areas: readonly Polygon[], holes: readonly Polygon[], margin = this.pad - 1, islands: readonly Polygon[] = []): void {
    this.pad = Math.max(margin, REF_X, REF_Y) + 1;
    const ring = (points: Polygon, weight: number, hole = true): Ring => ({
      points, hole, weight, forward: isCounterClockwise(points) !== (hole && weight > 0), bounds: boundsOf(points),
    });
    // Areas first, so that their edges come first in every tile.
    this.rings = [...areas.map((p) => ring(p, 1, false)), ...holes.map((p) => ring(p, -HOLE)), ...islands.map((p) => ring(p, HOLE))];
    this.bounds = boundsOf(areas.flat());
    this.blocks.clear();
    this.wide = [];
    const size = BLOCK * CELL * this.tile;
    const of = (v: number): number => Math.floor(v / size);
    this.rings.forEach(({ bounds: b }, r) => {
      const i0 = of(b.minX - this.pad);
      const i1 = of(b.maxX + this.pad);
      const j0 = of(b.minY - this.pad);
      const j1 = of(b.maxY + this.pad);
      if ((i1 - i0 + 1) * (j1 - j0 + 1) > WIDE) return void this.wide.push(r);
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const key = blockKey(i, j);
          const list = this.blocks.get(key);
          if (list) list.push(r);
          else this.blocks.set(key, [r]);
        }
      }
    });
    this.tagI.fill(NONE);
    this.state.fill(TILE_OUT);
    this.cells.fill(undefined);
    this.free = [];
    this.top = 0;
  }

  /** The slot of a tile, worked out now if it is new. It holds until a tile `side` away is asked for. */
  at(i: number, j: number): number {
    const m = this.side - 1;
    const s = (j & m) * this.side + (i & m);
    if (this.tagI[s] === i && this.tagJ[s] === j) return s;
    if (this.state[s] === TILE_EDGE) this.free[this.sizeOf(s)].push(this.first[s]);
    this.tagI[s] = i;
    this.tagJ[s] = j;
    this.cut(s, i, j);
    if (this.heightAt && this.state[s] !== TILE_OUT) {
      const t = this.tile;
      const g = this.ground;
      g[4 * s] = this.heightAt(i * t, j * t);
      g[4 * s + 1] = this.heightAt((i + 1) * t, j * t);
      g[4 * s + 2] = this.heightAt(i * t, (j + 1) * t);
      g[4 * s + 3] = this.heightAt((i + 1) * t, (j + 1) * t);
    }
    return s;
  }

  /** Exponent of the run that holds the edges of a slot. */
  private sizeOf(s: number): number {
    return 32 - Math.clz32(this.areaEdges[s] + this.holeEdges[s] - 1);
  }

  private sumAt(rings: readonly number[], x: number, y: number): number {
    let sum = 0;
    for (const r of rings) {
      const { bounds: b, points, weight } = this.rings[r];
      if (x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY && insidePolygon(points, x, y)) sum += weight;
    }
    return sum;
  }

  private cellAt(i: number, j: number): Cell {
    const m = this.side / CELL - 1;
    const s = (j & m) * (m + 1) + (i & m);
    const old = this.cells[s];
    if (old && old.i === i && old.j === j) return old;
    const size = CELL * this.tile;
    const x0 = i * size - this.pad;
    const y0 = j * size - this.pad;
    const x1 = (i + 1) * size + this.pad;
    const y1 = (j + 1) * size + this.pad;
    const cell: Cell = { i, j, rings: [], edges: [], state: TILE_EDGE };
    const own = this.blocks.get(blockKey(Math.floor(i / BLOCK), Math.floor(j / BLOCK)));
    // In the order of `rings`: areas before holes.
    const near = own ? [...this.wide, ...own].sort((p, q) => p - q) : this.wide;
    for (const r of near) {
      const { bounds: b, points: p } = this.rings[r];
      if (b.minX > x1 || b.maxX < x0 || b.minY > y1 || b.maxY < y0) continue;
      cell.rings.push(r);
      for (let k = 0, l = p.length - 1; k < p.length; l = k++) {
        if (meets(p[l][0], p[l][1], p[k][0], p[k][1], x0, y0, x1, y1)) cell.edges.push(r, l);
      }
    }
    if (!cell.edges.length) cell.state = this.sumAt(cell.rings, (i + 0.5) * size, (j + 0.5) * size) > 0 ? TILE_IN : TILE_OUT;
    return (this.cells[s] = cell);
  }

  private cut(s: number, i: number, j: number): void {
    const cell = this.cellAt(Math.floor(i / CELL), Math.floor(j / CELL));
    if (cell.state !== TILE_EDGE) {
      this.state[s] = cell.state;
      return;
    }
    const t = this.tile;
    const x0 = i * t - this.pad;
    const y0 = j * t - this.pad;
    const x1 = (i + 1) * t + this.pad;
    const y1 = (j + 1) * t + this.pad;
    hits.length = 0;
    let areas = 0;
    for (let e = 0; e < cell.edges.length; e += 2) {
      const r = this.rings[cell.edges[e]];
      const a = r.points[cell.edges[e + 1]];
      const b = r.points[(cell.edges[e + 1] + 1) % r.points.length];
      if ((a[0] === b[0] && a[1] === b[1]) || !meets(a[0], a[1], b[0], b[1], x0, y0, x1, y1)) continue;
      hits.push(cell.edges[e], cell.edges[e + 1]);
      if (!r.hole) areas++;
    }
    const count = hits.length / 2;
    if (!count) {
      this.state[s] = this.sumAt(cell.rings, (i + 0.5) * t, (j + 0.5) * t) > 0 ? TILE_IN : TILE_OUT;
      return;
    }
    const ox = i * t - REF_X;
    const oy = j * t - REF_Y;
    this.state[s] = TILE_EDGE;
    this.areaEdges[s] = areas;
    this.holeEdges[s] = count - areas;
    this.sum[s] = this.sumAt(cell.rings, ox, oy);
    this.first[s] = this.take(this.sizeOf(s));
    let o = 4 * this.first[s];
    for (let n = 0; n < hits.length; n += 2) {
      const r = this.rings[hits[n]];
      const p = r.points[hits[n + 1]];
      const q = r.points[(hits[n + 1] + 1) % r.points.length];
      const a = r.forward ? p : q;
      const b = r.forward ? q : p;
      this.edges[o++] = a[0] - ox;
      this.edges[o++] = a[1] - oy;
      this.edges[o++] = b[0] - ox;
      this.edges[o++] = b[1] - oy;
    }
    this.changed = true;
  }

  /** Room for 2 ^ size edges. */
  private take(size: number): number {
    while (this.free.length <= size) this.free.push([]);
    const used = this.free[size].pop();
    if (used !== undefined) return used;
    const at = this.top;
    this.top += 1 << size;
    if (4 * this.top > this.edges.length) {
      let n = this.edges.length;
      while (n < 4 * this.top) n *= 2;
      const bigger = new Float32Array(n);
      bigger.set(this.edges);
      this.edges = bigger;
    }
    return at;
  }
}

/**
 * The shader's clip test on the CPU: is the point (x, y), relative to the
 * tile's reference point, inside; and how far is the nearest outline. The path
 * from the reference point goes along the line x = 0 to height y, then across;
 * the point may lie on any side of the reference point.
 */
export function clipPoint(tiles: GrassTiles, s: number, x: number, y: number): { inside: boolean; edgeMm: number } {
  if (tiles.state[s] !== TILE_EDGE) return { inside: tiles.state[s] === TILE_IN, edgeMm: Infinity };
  const e = tiles.edges;
  const count = tiles.areaEdges[s] + tiles.holeEdges[s];
  let sum = tiles.sum[s];
  let best = Infinity;
  for (let n = 0; n < count; n++) {
    const k = 4 * (tiles.first[s] + n);
    const x1 = e[k];
    const y1 = e[k + 1];
    const x2 = e[k + 2];
    const y2 = e[k + 3];
    let turns = 0;
    if (x1 > 0 !== x2 > 0) {
      const at = y1 + ((y2 - y1) * -x1) / (x2 - x1);
      if (at > 0 !== at > y) turns += x2 > x1 === y > 0 ? 1 : -1;
    }
    if (y1 > y !== y2 > y) {
      const at = x1 + ((x2 - x1) * (y - y1)) / (y2 - y1);
      if (at > 0 !== at > x) turns += y2 > y1 === x > 0 ? -1 : 1;
    }
    sum += turns * (n < tiles.areaEdges[s] ? 1 : -HOLE);
    const ex = x2 - x1;
    const ey = y2 - y1;
    const u = Math.min(1, Math.max(0, ((x - x1) * ex + (y - y1) * ey) / (ex * ex + ey * ey)));
    best = Math.min(best, Math.hypot(x - x1 - u * ex, y - y1 - u * ey));
  }
  return { inside: sum > 0, edgeMm: best };
}
