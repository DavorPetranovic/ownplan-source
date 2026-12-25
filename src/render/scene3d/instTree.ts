/**
 * A bounding volume tree over the world boxes of an instanced class's
 * instances (scale stage 17), so a click ray visits the instances near it
 * instead of every instance of the class (the front ray of a 10x campus took
 * 20 ms, mostly box tests over 164k instances).
 *
 * The tree indexes a flat box array (six floats per instance, min then max,
 * `InstBucketOut.boxes`). Building splits at the median of the longest axis
 * of the boxes' centres, four instances a leaf. A box rewritten in place
 * (same count) refits the tree, bottom up; a grown or shrunk class, or
 * {@link REBUILD_AFTER} refits in a row, builds it again. Nodes are written
 * parent first, so every child's index is larger than its parent's and a
 * refit is one reverse pass.
 *
 * The tree only orders and prunes the search: what counts as a hit is the
 * caller's per-instance test, so the answer is the brute-force one.
 */

/** Instances per leaf. */
const LEAF = 4;
/** Refits in a row before the tree is rebuilt (a refit loosens the boxes). */
export const REBUILD_AFTER = 64;

export interface BoxTree {
  /** Node boxes: min x, y, z, max x, y, z. */
  bounds: Float32Array;
  /** Per node: [left, right] for an inner node; [-(start + 1), count] into `order` for a leaf. */
  kids: Int32Array;
  /** Instance indices in leaf order. */
  order: Uint32Array;
  nodes: number;
  /** Instances indexed. */
  count: number;
  refits: number;
}

export const boxTreeStats = { built: 0, refits: 0 };

/** Builds a tree over the first `count` boxes. */
export const buildBoxTree = (boxes: ArrayLike<number>, count: number): BoxTree => {
  boxTreeStats.built++;
  const order = new Uint32Array(count);
  for (let i = 0; i < count; i++) order[i] = i;
  const maxNodes = Math.max(1, 2 * Math.ceil(count / LEAF) + 1);
  let bounds = new Float32Array(maxNodes * 6);
  let kids = new Int32Array(maxNodes * 2);
  let nodes = 0;
  const centre = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const o = i * 6;
    centre[i * 3] = (boxes[o] + boxes[o + 3]) / 2;
    centre[i * 3 + 1] = (boxes[o + 1] + boxes[o + 4]) / 2;
    centre[i * 3 + 2] = (boxes[o + 2] + boxes[o + 5]) / 2;
  }
  const grow = () => {
    const b = new Float32Array(bounds.length * 2);
    b.set(bounds);
    bounds = b;
    const k = new Int32Array(kids.length * 2);
    k.set(kids);
    kids = k;
  };
  // Explicit stack of [node, start, end).
  const stack: number[] = [];
  const alloc = (): number => {
    if ((nodes + 1) * 6 > bounds.length) grow();
    return nodes++;
  };
  const root = alloc();
  stack.push(root, 0, count);
  while (stack.length > 0) {
    const end = stack.pop()!;
    const start = stack.pop()!;
    const node = stack.pop()!;
    // Node box and centre box.
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    let cx0 = Infinity, cy0 = Infinity, cz0 = Infinity, cx1 = -Infinity, cy1 = -Infinity, cz1 = -Infinity;
    for (let i = start; i < end; i++) {
      const k = order[i];
      const o = k * 6;
      if (boxes[o] < x0) x0 = boxes[o];
      if (boxes[o + 1] < y0) y0 = boxes[o + 1];
      if (boxes[o + 2] < z0) z0 = boxes[o + 2];
      if (boxes[o + 3] > x1) x1 = boxes[o + 3];
      if (boxes[o + 4] > y1) y1 = boxes[o + 4];
      if (boxes[o + 5] > z1) z1 = boxes[o + 5];
      const c = k * 3;
      if (centre[c] < cx0) cx0 = centre[c];
      if (centre[c] > cx1) cx1 = centre[c];
      if (centre[c + 1] < cy0) cy0 = centre[c + 1];
      if (centre[c + 1] > cy1) cy1 = centre[c + 1];
      if (centre[c + 2] < cz0) cz0 = centre[c + 2];
      if (centre[c + 2] > cz1) cz1 = centre[c + 2];
    }
    const nb = node * 6;
    bounds[nb] = x0;
    bounds[nb + 1] = y0;
    bounds[nb + 2] = z0;
    bounds[nb + 3] = x1;
    bounds[nb + 4] = y1;
    bounds[nb + 5] = z1;
    const n = end - start;
    const ex = cx1 - cx0;
    const ey = cy1 - cy0;
    const ez = cz1 - cz0;
    if (n <= LEAF || Math.max(ex, ey, ez) <= 0) {
      kids[node * 2] = -(start + 1);
      kids[node * 2 + 1] = n;
      continue;
    }
    const axis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2;
    const mid = start + (n >> 1);
    nthElement(order, start, end, mid, (k) => centre[k * 3 + axis]);
    const left = alloc();
    const right = alloc();
    kids[node * 2] = left;
    kids[node * 2 + 1] = right;
    stack.push(left, start, mid, right, mid, end);
  }
  return { bounds, kids, order, nodes, count, refits: 0 };
};

/** Partial sort: order[k] lands where a full sort by `key` would put it (quickselect). */
const nthElement = (a: Uint32Array, lo: number, hi: number, k: number, key: (i: number) => number): void => {
  let l = lo;
  let r = hi - 1;
  while (l < r) {
    const pivot = key(a[(l + r) >> 1]);
    let i = l;
    let j = r;
    while (i <= j) {
      while (key(a[i]) < pivot) i++;
      while (key(a[j]) > pivot) j--;
      if (i <= j) {
        const t = a[i];
        a[i] = a[j];
        a[j] = t;
        i++;
        j--;
      }
    }
    if (k <= j) r = j;
    else if (k >= i) l = i;
    else return;
  }
};

/** Recomputes every node box from the instance boxes (same instances, boxes moved). */
export const refitBoxTree = (t: BoxTree, boxes: ArrayLike<number>): void => {
  boxTreeStats.refits++;
  t.refits++;
  const { bounds, kids, order } = t;
  for (let node = t.nodes - 1; node >= 0; node--) {
    const a = kids[node * 2];
    const nb = node * 6;
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    if (a < 0) {
      const start = -a - 1;
      const end = start + kids[node * 2 + 1];
      for (let i = start; i < end; i++) {
        const o = order[i] * 6;
        if (boxes[o] < x0) x0 = boxes[o];
        if (boxes[o + 1] < y0) y0 = boxes[o + 1];
        if (boxes[o + 2] < z0) z0 = boxes[o + 2];
        if (boxes[o + 3] > x1) x1 = boxes[o + 3];
        if (boxes[o + 4] > y1) y1 = boxes[o + 4];
        if (boxes[o + 5] > z1) z1 = boxes[o + 5];
      }
    } else {
      for (const c of [a, kids[node * 2 + 1]]) {
        const cb = c * 6;
        if (bounds[cb] < x0) x0 = bounds[cb];
        if (bounds[cb + 1] < y0) y0 = bounds[cb + 1];
        if (bounds[cb + 2] < z0) z0 = bounds[cb + 2];
        if (bounds[cb + 3] > x1) x1 = bounds[cb + 3];
        if (bounds[cb + 4] > y1) y1 = bounds[cb + 4];
        if (bounds[cb + 5] > z1) z1 = bounds[cb + 5];
      }
    }
    bounds[nb] = x0;
    bounds[nb + 1] = y0;
    bounds[nb + 2] = z0;
    bounds[nb + 3] = x1;
    bounds[nb + 4] = y1;
    bounds[nb + 5] = z1;
  }
};

/**
 * Entry parameter of a ray (origin o, direction d) into a box at `b[at..at+6]`,
 * clamped to 0 when the origin is inside; -1 on a miss. three's slab test.
 */
export const rayBoxEnter = (
  ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, b: ArrayLike<number>, at: number,
): number => {
  let tmin: number, tmax: number;
  const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz;
  if (ix >= 0) {
    tmin = (b[at] - ox) * ix;
    tmax = (b[at + 3] - ox) * ix;
  } else {
    tmin = (b[at + 3] - ox) * ix;
    tmax = (b[at] - ox) * ix;
  }
  let ymin: number, ymax: number;
  if (iy >= 0) {
    ymin = (b[at + 1] - oy) * iy;
    ymax = (b[at + 4] - oy) * iy;
  } else {
    ymin = (b[at + 4] - oy) * iy;
    ymax = (b[at + 1] - oy) * iy;
  }
  if (tmin > ymax || ymin > tmax) return -1;
  if (ymin > tmin || tmin !== tmin) tmin = ymin;
  if (ymax < tmax || tmax !== tmax) tmax = ymax;
  let zmin: number, zmax: number;
  if (iz >= 0) {
    zmin = (b[at + 2] - oz) * iz;
    zmax = (b[at + 5] - oz) * iz;
  } else {
    zmin = (b[at + 5] - oz) * iz;
    zmax = (b[at + 2] - oz) * iz;
  }
  if (tmin > zmax || zmin > tmax) return -1;
  if (zmin > tmin || tmin !== tmin) tmin = zmin;
  if (zmax < tmax || tmax !== tmax) tmax = zmax;
  if (tmax < 0) return -1;
  return tmin >= 0 ? tmin : 0;
};

/**
 * Visits the leaves' instances along a ray, nearest node first, skipping any
 * node whose entry distance (parameter times |d|) is past `limit()`. `visit`
 * receives each instance and returns nothing; `limit` is re-read after every
 * visit, so a hit found prunes what is farther.
 */
export const walkBoxTree = (
  t: BoxTree,
  o: { x: number; y: number; z: number },
  d: { x: number; y: number; z: number },
  limit: () => number,
  visit: (instance: number) => void,
): void => {
  if (t.count === 0) return;
  const len = Math.hypot(d.x, d.y, d.z) || 1;
  const { bounds, kids, order } = t;
  const stackN: number[] = [0];
  const stackT: number[] = [rayBoxEnter(o.x, o.y, o.z, d.x, d.y, d.z, bounds, 0)];
  if (stackT[0] < 0) return;
  while (stackN.length > 0) {
    const node = stackN.pop()!;
    const tEnter = stackT.pop()!;
    // A little slack: a hit inside a box is never nearer than its entry, up to rounding.
    if (tEnter * len > limit() * (1 + 1e-9) + 1e-6) continue;
    const a = kids[node * 2];
    if (a < 0) {
      const start = -a - 1;
      const end = start + kids[node * 2 + 1];
      for (let i = start; i < end; i++) visit(order[i]);
      continue;
    }
    const b = kids[node * 2 + 1];
    const ta = rayBoxEnter(o.x, o.y, o.z, d.x, d.y, d.z, bounds, a * 6);
    const tb = rayBoxEnter(o.x, o.y, o.z, d.x, d.y, d.z, bounds, b * 6);
    // Push the farther first so the nearer is visited first.
    if (ta >= 0 && tb >= 0) {
      if (ta <= tb) {
        stackN.push(b, a);
        stackT.push(tb, ta);
      } else {
        stackN.push(a, b);
        stackT.push(ta, tb);
      }
    } else if (ta >= 0) {
      stackN.push(a);
      stackT.push(ta);
    } else if (tb >= 0) {
      stackN.push(b);
      stackT.push(tb);
    }
  }
};
