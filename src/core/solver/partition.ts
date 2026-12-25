/**
 * Solve cells (incremental scale, stage 10; design section 3, "solve cells").
 *
 * A cell is a set of edges that can only influence each other through the
 * link solver. It is built by union-find over:
 *
 * - every profile's edges (corner healing moves an edge's profile neighbours);
 * - every link's reference and dependent edge;
 * - every fillet link's three edges;
 * - every vertex link's driven corner: all edges with an endpoint on the
 *   pinned point at the input positions, found through a point query (the
 *   same set `linkAffectedEdges` lists, which today's topological order and
 *   `moveSharedVertex` act on).
 *
 * Edge ids that links or fillets name but the model lacks are nodes too, so
 * two dangling links through the same missing id share a cell: today's
 * topological order visits producers through such an id, and keeping them in
 * one cell keeps every cell's link order equal to the global order restricted
 * to the cell.
 *
 * The partition is geometric: it holds for the input positions. A solve can
 * bring a pinned corner onto a foreign edge's endpoint; the kernel
 * (cellKernel.ts) detects that contact and falls back to the flat solve.
 */
import type { Edge, FilletLink, Id, Link, SceneModel } from '../types';
import { isSealedTable } from '../deps/depsIndex';

/** Coincidence tolerance for shared vertices (matches `samePoint` in resolve.ts). */
export const VEPS = 1e-6;
export const samePoint = (a: readonly number[], b: readonly number[]): boolean =>
  Math.abs(a[0] - b[0]) < VEPS && Math.abs(a[1] - b[1]) < VEPS;

/** Bucket width of the point queries (mm). Any width far above VEPS is exact: a hit lies in the same or a neighbouring bucket. */
const BUCKET = 1;

/**
 * A small set of query points, bucketed by x, that a scan over many endpoints
 * tests against. Each point carries a payload (an index the caller chooses).
 */
export class PointQuery {
  private readonly byX = new Map<number, { p: readonly number[]; tag: number }[]>();
  size = 0;

  add(p: readonly number[], tag: number): void {
    const bx = Math.floor(p[0] / BUCKET);
    const list = this.byX.get(bx);
    if (list) list.push({ p, tag });
    else this.byX.set(bx, [{ p, tag }]);
    this.size++;
  }

  /** Calls `hit(tag)` for every query point coincident with `q` (within VEPS). */
  each(q: readonly number[], hit: (tag: number) => void): void {
    if (this.size === 0) return;
    const bx = Math.floor(q[0] / BUCKET);
    for (let dx = -1; dx <= 1; dx++) {
      const list = this.byX.get(bx + dx);
      if (!list) continue;
      for (const c of list) if (samePoint(c.p, q)) hit(c.tag);
    }
  }
}

/** One solve cell: everything the kernel needs to run today's solve restricted to it. */
export interface SolverCell {
  /** Links of the cell in the model's insertion order (re-assert order; topological order is derived from it). */
  links: Link[];
  /** Fillet links of the cell in table order. */
  fillets: FilletLink[];
  /** Edges of the cell whose sweep a variable or parameter drives (table order). */
  arcEdges: Id[];
  /** Every existing edge of the cell (table order); the shared-vertex moves scan these. */
  edges: Id[];
  /** Whether a vertex link sits in the cell (only those cells move shared vertices). */
  hasVertex: boolean;
}

export interface Partition {
  cells: SolverCell[];
  /** For each vertex link, the edges with an endpoint on its pinned corner at the input positions (table order). */
  affected: Map<Id, Id[]>;
  /** Cell index of every edge id that sits in a solving cell. */
  cellOfEdge: Map<Id, number>;
  /** Total links in the model: today's pass cap is `linkCount + 8`. */
  linkCount: number;
}

/** Whether an edge carries a sweep driver: a variable binding (from the arc index) or a parameter. */
export const isArcDriven = (e: Edge, arcKeys: ReadonlySet<Id>): boolean =>
  arcKeys.has(e.id) || !!e.sweepParameterId || !!e.radiusParameterId;

/**
 * {@link buildPartition}, kept per sealed tables (stage 17): the partition
 * reads the edges, profiles, links and fillet links and the arc keys only, and
 * no caller writes it, so a second solve of the same tables (the idle verify's
 * scoped and full runs, a full solve after a memo solve) shares one. 1.1 s of a
 * 10x load-and-verify profile was buildPartition. One slot, for the latest
 * tables only: a cache per edges table kept a partition alive for every model
 * undo history holds (about 23 MB each at 10x).
 */
export const partitionFor = (model: SceneModel, arcKeys: ReadonlySet<Id>): Partition => {
  const tables = [model.edges, model.profiles, model.links, model.filletLinks] as const;
  if (!tables.every((t, i) => isSealedTable(t) || (i === 3 && t === undefined))) return buildPartition(model, arcKeys);
  const hit = partitionCache;
  if (hit && hit.tables.every((t, i) => t === tables[i]) && sameKeySet(hit.arcKeys, arcKeys)) return hit.partition;
  const partition = buildPartition(model, arcKeys);
  partitionCache = { tables, arcKeys: new Set(arcKeys), partition };
  return partition;
};
let partitionCache: { tables: readonly unknown[]; arcKeys: ReadonlySet<Id>; partition: Partition } | null = null;
const sameKeySet = (a: ReadonlySet<Id>, b: ReadonlySet<Id>): boolean => {
  if (a.size !== b.size) return false;
  for (const k of a) if (!b.has(k)) return false;
  return true;
};

/**
 * Build the partition of `model` at its current positions. `arcKeys` holds the
 * edge ids an arc variable binds (arcRadius or arcSweep). Cells with no link,
 * fillet or arc driver are left out: the solver does nothing to them.
 */
export const buildPartition = (model: SceneModel, arcKeys: ReadonlySet<Id>): Partition => {
  const edges = model.edges;
  const edgeIds = Object.keys(edges);
  const index = new Map<Id, number>();
  for (let i = 0; i < edgeIds.length; i++) index.set(edgeIds[i], i);
  const extra: Id[] = [];
  const node = (id: Id): number => {
    let i = index.get(id);
    if (i === undefined) {
      i = edgeIds.length + extra.length;
      index.set(id, i);
      extra.push(id);
    }
    return i;
  };
  // Grows with the extra nodes; parents start as themselves.
  let parent = new Int32Array(Math.max(16, edgeIds.length * 1.1) | 0);
  for (let i = 0; i < parent.length; i++) parent[i] = i;
  const ensure = (n: number) => {
    if (n < parent.length) return;
    const next = new Int32Array(Math.max(n + 1, parent.length * 2));
    next.set(parent);
    for (let i = parent.length; i < next.length; i++) next[i] = i;
    parent = next;
  };
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const union = (a: number, b: number): void => {
    ensure(Math.max(a, b));
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };

  for (const p of Object.values(model.profiles)) {
    const ids = p.edgeIds;
    if (ids.length < 2) continue;
    const first = node(ids[0]);
    for (let i = 1; i < ids.length; i++) union(first, node(ids[i]));
  }

  // Frozen links and fillets (stage 13, decision 3) are kept but not solved:
  // they join no cell. The pass cap still counts every link of the model.
  const allLinks = Object.values(model.links);
  const links = allLinks.filter((l) => !l.frozen);
  // Vertex links: the edges on each pinned corner, from one scan over all endpoints.
  const affected = new Map<Id, Id[]>();
  const pins = new PointQuery();
  const vertexLinks: Link[] = [];
  for (const l of links) {
    if (l.type !== 'vertexOffset') continue;
    const dep = edges[l.dependentEdgeId];
    if (!dep) {
      affected.set(l.id, [l.dependentEdgeId]);
      continue;
    }
    affected.set(l.id, []);
    pins.add(l.dependentEnd === 'start' ? dep.start : dep.end, vertexLinks.length);
    vertexLinks.push(l);
  }
  if (pins.size) {
    const tags: number[] = [];
    const onStart = (t: number) => void tags.push(t);
    // Both ends on the same pin: list the edge once, as linkAffectedEdges does.
    const onEnd = (t: number) => void (tags.includes(t) || tags.push(t));
    for (const id of edgeIds) {
      const e = edges[id];
      tags.length = 0;
      pins.each(e.start, onStart);
      pins.each(e.end, onEnd);
      for (const t of tags) affected.get(vertexLinks[t].id)!.push(id);
    }
  }

  for (const l of links) {
    const r = node(l.referenceEdgeId);
    const d = node(l.dependentEdgeId);
    union(r, d);
    const aff = affected.get(l.id);
    if (aff) for (const id of aff) union(d, node(id));
  }
  const fillets = Object.values(model.filletLinks ?? {}).filter((f) => !f.frozen);
  for (const f of fillets) {
    const a = node(f.arcEdgeId);
    union(a, node(f.edge1Id));
    union(a, node(f.edge2Id));
  }
  ensure(edgeIds.length + extra.length);

  // Group: a cell exists for each root that has a link, a fillet or an arc driver.
  const cellOfRoot = new Map<number, number>();
  const cells: SolverCell[] = [];
  const cellFor = (root: number): SolverCell => {
    let c = cellOfRoot.get(root);
    if (c === undefined) {
      c = cells.length;
      cellOfRoot.set(root, c);
      cells.push({ links: [], fillets: [], arcEdges: [], edges: [], hasVertex: false });
    }
    return cells[c];
  };
  for (const l of links) {
    const cell = cellFor(find(index.get(l.dependentEdgeId)!));
    cell.links.push(l);
    if (l.type === 'vertexOffset') cell.hasVertex = true;
  }
  for (const f of fillets) cellFor(find(index.get(f.arcEdgeId)!)).fillets.push(f);
  for (let i = 0; i < edgeIds.length; i++) {
    const e = edges[edgeIds[i]];
    if (isArcDriven(e, arcKeys)) cellFor(find(i)).arcEdges.push(e.id);
  }
  const cellOfEdge = new Map<Id, number>();
  for (let i = 0; i < edgeIds.length; i++) {
    const c = cellOfRoot.get(find(i));
    if (c === undefined) continue;
    cells[c].edges.push(edgeIds[i]);
    cellOfEdge.set(edgeIds[i], c);
  }
  return { cells, affected, cellOfEdge, linkCount: allLinks.length };
};
