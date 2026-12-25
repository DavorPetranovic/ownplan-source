/**
 * Uniform-grid spatial index (P1-T1). A pure, renderer-agnostic acceleration
 * structure for pick / marquee: bucket items by the cells their bounding box
 * overlaps, then answer rectangle and point-radius queries by visiting only the
 * relevant cells instead of scanning every item (the O(n) `Object.values` scan
 * the architecture notes flag as the near-term ceiling).
 *
 * A uniform grid (not a quadtree) suits this model: items are short edges spread
 * across a plan of comparable scale, so a grid sized to ~1 item/cell gives
 * near-O(1) local queries with trivial, allocation-light build. Keep it generic
 * so pick (edges), marquee (edges), and later per-level buckets all reuse it.
 */
import { type Vec2 } from '../geometry/vec2';

/** Axis-aligned bounds in model units. */
export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** An item to index: an opaque value plus its bounding box. */
export interface SpatialItem<T> {
  value: T;
  bounds: Bounds;
}

export const boundsOfSegment = (a: Vec2, b: Vec2): Bounds => ({
  minX: Math.min(a[0], b[0]),
  minY: Math.min(a[1], b[1]),
  maxX: Math.max(a[0], b[0]),
  maxY: Math.max(a[1], b[1]),
});

export const boundsOfPoints = (pts: Vec2[]): Bounds => {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
};

/** Grow a bounds by `r` on every side (for a point-radius query rect). */
export const expandBounds = (b: Bounds, r: number): Bounds => ({
  minX: b.minX - r,
  minY: b.minY - r,
  maxX: b.maxX + r,
  maxY: b.maxY + r,
});

export const boundsIntersect = (a: Bounds, b: Bounds): boolean =>
  a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;

const unionAll = (items: { bounds: Bounds }[]): Bounds => {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const { bounds } of items) {
    if (bounds.minX < minX) minX = bounds.minX;
    if (bounds.minY < minY) minY = bounds.minY;
    if (bounds.maxX > maxX) maxX = bounds.maxX;
    if (bounds.maxY > maxY) maxY = bounds.maxY;
  }
  return { minX, minY, maxX, maxY };
};

export interface Grid<T> {
  /** Items whose bounds overlap `rect` (deduped, in no particular order). */
  query(rect: Bounds): T[];
  /** Items whose bounds are within `radius` of point `p` (a box query). */
  queryPoint(p: Vec2, radius: number): T[];
  /** Every indexed item. */
  all(): T[];
  /** The grid's overall extent (union of item bounds), or null when empty. */
  readonly extent: Bounds | null;
}

export interface GridOptions {
  /** Explicit cell size (model units). Default: derived for ~1 item/cell. */
  cellSize?: number;
  /** Explicit extent. Default: the union of all item bounds. */
  bounds?: Bounds;
}

/**
 * Build a uniform grid over `items`. Empty input yields a grid whose queries
 * return `[]`. The cell size defaults to roughly one item per cell (clamped to a
 * sane minimum), so a query visits a small constant number of cells.
 */
export const buildGrid = <T>(items: SpatialItem<T>[], opts: GridOptions = {}): Grid<T> => {
  const all = items.map((it) => it.value);
  if (items.length === 0) {
    return { query: () => [], queryPoint: () => [], all: () => [], extent: null };
  }

  const extent = opts.bounds ?? unionAll(items);
  const w = Math.max(extent.maxX - extent.minX, 1);
  const h = Math.max(extent.maxY - extent.minY, 1);
  // Aim for ~1 item per cell: cell ≈ sqrt(area / n). Clamp so a degenerate
  // (all-coincident) set doesn't collapse to a zero-size cell.
  const cell = Math.max(opts.cellSize ?? (Math.sqrt((w * h) / items.length) || 1), 1e-6);

  const cols = Math.max(1, Math.ceil(w / cell));
  const rows = Math.max(1, Math.ceil(h / cell));

  const colOf = (x: number) => Math.min(cols - 1, Math.max(0, Math.floor((x - extent.minX) / cell)));
  const rowOf = (y: number) => Math.min(rows - 1, Math.max(0, Math.floor((y - extent.minY) / cell)));

  // cellIndex → list of item indices.
  const cells = new Map<number, number[]>();
  const put = (c: number, r: number, i: number) => {
    const key = r * cols + c;
    const list = cells.get(key);
    if (list) list.push(i);
    else cells.set(key, [i]);
  };

  items.forEach((it, i) => {
    const c0 = colOf(it.bounds.minX);
    const c1 = colOf(it.bounds.maxX);
    const r0 = rowOf(it.bounds.minY);
    const r1 = rowOf(it.bounds.maxY);
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) put(c, r, i);
  });

  const query = (rect: Bounds): T[] => {
    const c0 = colOf(rect.minX);
    const c1 = colOf(rect.maxX);
    const r0 = rowOf(rect.minY);
    const r1 = rowOf(rect.maxY);
    const seen = new Set<number>();
    const result: T[] = [];
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const list = cells.get(r * cols + c);
        if (!list) continue;
        for (const i of list) {
          if (seen.has(i)) continue;
          // Confirm the item's bounds actually overlap the query rect (a cell can
          // hold items whose bounds only touch a neighbouring corner of the rect).
          if (!boundsIntersect(items[i].bounds, rect)) continue;
          seen.add(i);
          result.push(items[i].value);
        }
      }
    }
    return result;
  };

  return {
    query,
    queryPoint: (p, radius) =>
      query({ minX: p[0] - radius, minY: p[1] - radius, maxX: p[0] + radius, maxY: p[1] + radius }),
    all: () => all,
    extent,
  };
};
