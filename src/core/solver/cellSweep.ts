/**
 * The cell sweep (incremental scale, stage 10; design section 3): partition,
 * solve every cell, fall back to one whole-model cell on contact, and, on the
 * commit path, a per-cell memo that skips cells known to be settled.
 *
 * **Per-cell memo with fingerprint verify.** The commit's link solve keeps one
 * {@link SolverState}: the partition, a value snapshot of every edge field the
 * solver reads (start, end, sweep, profileId, sweepParameterId,
 * radiusParameterId), and for each cell whether its last solve wrote nothing
 * plus the driver values it read (link distances, rigid offsets, fillet
 * radii, arc variable and parameter values). A cell is skipped when its last
 * solve wrote nothing, none of its edges differs from the snapshot by value,
 * and its driver values are equal (Object.is). The solve is a deterministic
 * function of exactly those inputs, so a skipped cell would have written
 * nothing again.
 *
 * Trust: edges are compared by value every time, never by identity (the
 * commit's writer can still own and edit an edge record after the solver).
 * Profiles, links and fillet links are compared by identity, and only when
 * the table is sealed (published by the store) or frozen, which the store's
 * contract keeps immutable (depsIndex.ts, stage 5). Anything else (an unsealed
 * table, a different link set, an edge added or removed, a changed sweep
 * driver set, a changed edge that touches a pinned corner at its old or new
 * position) rebuilds the partition and solves every cell, and so does any
 * model a caller hands in without the memo (resolveModel, the stress
 * generator, push-pull, object types). The state is never read or written for
 * a model whose structural tables are not sealed, so the commit shadow check's
 * full copies cannot evict it.
 */
import type { Edge, Id, SceneModel, Variable, VertexOffsetLink } from '../types';
import { linkDistanceOf as linkDistance, rigidOffsetOf as effectiveRigidOffset, filletRadiusOf as filletRadius } from './drivers';
import { effectiveVariableValue, type ArcVariableBinding } from '../variables';
import { isSealedTable, isSealedVariableTable } from '../deps/depsIndex';
import { partitionFor, PointQuery, type Partition, type SolverCell } from './partition';
import { CellEdges, cellContacts, solveCell, type CellContact, type CellTrace } from './cellKernel';

/** The contact path of the last {@link solveLinks} call that met one: merge sweeps run, and the cells and links in the largest merged cell. */
export const lastContactStats = { merges: 0, mergedCells: 0, mergedLinks: 0 };

/**
 * The solve after a contact (stage 12 review fix). Up to stage 11 a contact
 * ran the whole model as one cell for one round; stage 12's repeated rounds
 * made that path run every link of the model per round (5.5 s for one panel
 * edit on large). Instead, the cells that met are merged into one cell (a
 * cell-less edge that was met joins its partner's cell) and every cell is
 * solved again from the input; this repeats until a sweep meets no contact.
 * Each sweep coarsens the cells, so it ends (at worst with one cell holding
 * everything that moves, the old fallback).
 *
 * A merged cell lists its links, fillets, arc edges and edges in table order,
 * so its link order, re-assert order and fillet order are the whole model's
 * restricted to it. With no contact in the final sweep no cell's move reaches
 * another, so a whole-model round is the union of the cells' rounds and the
 * result is the flat solve repeated to its fixed point (oracle:
 * tests/oracle/fixpoint.ts on the contact fixtures).
 */
const solveWithContacts = (
  model: SceneModel,
  partition: Partition,
  arcIndex: Map<string, ArcVariableBinding>,
  cap: number,
  first: CellContact[],
): { E: CellEdges; passes: number; solved: number; merges: number; mergedCells: number; mergedLinks: number } => {
  const n = partition.cells.length;
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  };
  /** Cell-less edges a contact absorbed, by the original cell they joined. */
  const loose = new Map<Id, number>();
  const linkOrder = new Map<Id, number>();
  Object.keys(model.links).forEach((id, i) => linkOrder.set(id, i));
  const filletOrder = new Map<Id, number>();
  Object.keys(model.filletLinks ?? {}).forEach((id, i) => filletOrder.set(id, i));
  const edgeOrder = new Map<Id, number>();
  Object.keys(model.edges).forEach((id, i) => edgeOrder.set(id, i));
  const byEdge = (x: Id, y: Id) => edgeOrder.get(x)! - edgeOrder.get(y)!;

  /** Original cell index of each cell of the current sweep. */
  let origin: number[] = [];
  let contacts = first;
  let merges = 0;
  let solved = 0;
  for (;;) {
    let grew = false;
    for (const c of contacts) {
      const a = origin.length ? origin[c.a] : c.a;
      if ('edge' in c) {
        const had = loose.get(c.edge);
        if (had === undefined) {
          loose.set(c.edge, a);
          grew = true;
        } else if (find(had) !== find(a)) {
          union(had, a);
          grew = true;
        }
        continue;
      }
      const b = origin.length ? origin[c.b] : c.b;
      if (find(a) !== find(b)) {
        union(a, b);
        grew = true;
      }
    }
    // Every contact joins two cells of the last sweep, so a sweep always grows a cell; the guard only stops a defect from looping.
    if (!grew) throw new Error('solveWithContacts: a contact merged nothing');
    merges++;
    // The cells of this sweep: one per root, merged when it has more than one member or absorbed edges.
    const members = new Map<number, number[]>();
    for (let i = 0; i < n; i++) {
      const r = find(i);
      const list = members.get(r);
      if (list) list.push(i);
      else members.set(r, [i]);
    }
    const looseOf = new Map<number, Id[]>();
    for (const [id, c] of loose) {
      const r = find(c);
      const list = looseOf.get(r);
      if (list) list.push(id);
      else looseOf.set(r, [id]);
    }
    const cells: SolverCell[] = [];
    origin = [];
    let mergedCells = 1;
    let mergedLinks = 0;
    for (const [r, list] of members) {
      const extra = looseOf.get(r);
      origin.push(r);
      if (list.length === 1 && !extra) {
        cells.push(partition.cells[r]);
        continue;
      }
      mergedCells = Math.max(mergedCells, list.length);
      const parts = list.map((i) => partition.cells[i]);
      mergedLinks = Math.max(mergedLinks, parts.reduce((k, p) => k + p.links.length, 0));
      cells.push({
        links: parts.flatMap((p) => p.links).sort((x, y) => linkOrder.get(x.id)! - linkOrder.get(y.id)!),
        fillets: parts.flatMap((p) => p.fillets).sort((x, y) => filletOrder.get(x.id)! - filletOrder.get(y.id)!),
        arcEdges: parts.flatMap((p) => p.arcEdges).sort(byEdge),
        edges: [...parts.flatMap((p) => p.edges), ...(extra ?? [])].sort(byEdge),
        hasVertex: parts.some((p) => p.hasVertex),
      });
    }
    const cellOfEdge = new Map<Id, number>();
    cells.forEach((c, i) => c.edges.forEach((id) => cellOfEdge.set(id, i)));
    const E = new CellEdges(model.edges);
    const traces: CellTrace[] = [];
    let passes = 1;
    for (const cell of cells) {
      const t = solveCell(model, cell, partition.affected, arcIndex, E, cap);
      solved++;
      traces.push(t);
      if (t.passes > passes) passes = t.passes;
    }
    contacts = cellContacts(model, cellOfEdge, traces);
    if (contacts.length === 0) return { E, passes, solved, merges, mergedCells, mergedLinks };
  }
};

/** Pass count and cell census of the last {@link solveLinks} call (stats for the drivers and tests). */
export const lastSolveStats = {
  passes: 0,
  maxPasses: 0,
  cells: 0,
  solvedCells: 0,
  contact: false,
  /** Whether the memo's partition was reused (false: built for this solve). */
  reused: false,
  /** Why the memo was not used ('' when reused, or when the memo was not asked for). */
  rebuild: '',
  /** Where the time went (ms): arc index, partition reuse or build, the cell loop, the contact check and fallback. */
  ms: { arcIndex: 0, partition: 0, cells: 0, contact: 0 },
};

/** The outcome of one link solve: the edges it wrote (copies, possibly data-equal to the input). */
export interface LinkSolve {
  written: Map<Id, Edge>;
  /** True when a shared-vertex move met another cell and the whole model ran as one cell. */
  contact: boolean;
}

/** The solver's view of one edge (every field the kernel reads). */
const SWEEP_NONE = Symbol('no sweep');
interface EdgeSnap {
  sx: number;
  sy: number;
  ex: number;
  ey: number;
  sweep: number | typeof SWEEP_NONE;
  profileId: Id | undefined;
  sweepParameterId: Id | undefined;
  radiusParameterId: Id | undefined;
}

const snapOf = (e: Edge): EdgeSnap => ({
  sx: e.start[0],
  sy: e.start[1],
  ex: e.end[0],
  ey: e.end[1],
  sweep: Object.prototype.hasOwnProperty.call(e, 'sweep') ? (e.sweep as number) : SWEEP_NONE,
  profileId: e.profileId,
  sweepParameterId: e.sweepParameterId,
  radiusParameterId: e.radiusParameterId,
});

const sameSnap = (s: EdgeSnap, e: Edge): boolean =>
  e.start.length === 2 &&
  e.end.length === 2 &&
  Object.is(s.sx, e.start[0]) &&
  Object.is(s.sy, e.start[1]) &&
  Object.is(s.ex, e.end[0]) &&
  Object.is(s.ey, e.end[1]) &&
  (Object.prototype.hasOwnProperty.call(e, 'sweep') ? Object.is(s.sweep, e.sweep) : s.sweep === SWEEP_NONE) &&
  s.profileId === e.profileId &&
  s.sweepParameterId === e.sweepParameterId &&
  s.radiusParameterId === e.radiusParameterId;

/**
 * Every driver value a cell's solve reads, in a fixed order: per link its
 * distance (a rigid link: both offset components), per fillet its radius, per
 * arc-driven edge its four driver inputs (each as presence and value). `emit`
 * receives them in turn and may return false to stop early.
 */
const visitDrivers = (
  model: SceneModel,
  cell: SolverCell,
  arcIndex: Map<string, ArcVariableBinding>,
  emit: (v: number) => boolean,
): boolean => {
  for (const l of cell.links) {
    if (l.type === 'rigidOffset') {
      const o = effectiveRigidOffset(model, l);
      if (!emit(o[0]) || !emit(o[1])) return false;
    } else if (!emit(linkDistance(model, l))) return false;
  }
  for (const f of cell.fillets) if (!emit(filletRadius(model, f))) return false;
  const opt = (v: number | undefined) => (v === undefined ? emit(0) && emit(0) : emit(1) && emit(v));
  for (const id of cell.arcEdges) {
    const e = model.edges[id];
    if (!e) {
      if (!emit(-1)) return false;
      continue;
    }
    const sv = arcIndex.get(`arcSweep|${id}`);
    const rv = arcIndex.get(`arcRadius|${id}`);
    if (!opt(sv ? effectiveVariableValue(model, sv.table, sv.varId) : undefined)) return false;
    if (!opt(rv ? effectiveVariableValue(model, rv.table, rv.varId) : undefined)) return false;
    if (!opt(e.sweepParameterId ? model.parameters[e.sweepParameterId]?.value : undefined)) return false;
    if (!opt(e.radiusParameterId ? model.parameters[e.radiusParameterId]?.value : undefined)) return false;
  }
  return true;
};

/** The driver values of a cell (see {@link visitDrivers}). */
export const cellDrivers = (model: SceneModel, cell: SolverCell, arcIndex: Map<string, ArcVariableBinding>): number[] => {
  const out: number[] = [];
  visitDrivers(model, cell, arcIndex, (v) => (out.push(v), true));
  return out;
};

/** Two recorded driver lists hold the same values (Object.is). */
const sameDrivers = (a: readonly number[] | null, b: readonly number[] | null): boolean => {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
};

/**
 * The owner keys of a cell's driver tables (stage 13 side tables): a link's or
 * fillet's variable reference ('' = the model's own table, else the owner id)
 * and each sweep-driven edge's two arc bindings.
 */
const ownerKeysOf = (cell: SolverCell): string[] => {
  const keys: string[] = [];
  for (const l of cell.links) if (l.distanceVariable) keys.push(`v|${l.distanceVariable.ownerId ?? ''}`);
  for (const f of cell.fillets) if (f.radiusVariable) keys.push(`v|${f.radiusVariable.ownerId ?? ''}`);
  for (const id of cell.arcEdges) keys.push(`arcSweep|${id}`, `arcRadius|${id}`);
  return keys;
};

/** The variable table an owner key resolves to now (drivers.ts varTable; the arc index for an arc key). */
const ownerVtOf = (m: SceneModel, key: string, arcIndex: Map<string, ArcVariableBinding>): unknown => {
  if (!key.startsWith('v|')) return arcIndex.get(key)?.table;
  const id = key.slice(2);
  if (id === '') return m.variables;
  const r = m.revolves[id] ?? m.extrusions[id] ?? m.groups[id];
  return r ? r.variables : undefined;
};

/** A view of `m` whose parameters table records every id read into `ids`. */
const paramView = (m: SceneModel, ids: Set<Id>): SceneModel => {
  const proxy = new Proxy(m.parameters, {
    get(target, key, receiver) {
      if (typeof key === 'string') ids.add(key);
      return Reflect.get(target, key, receiver);
    },
  });
  const view = Object.create(m) as SceneModel;
  Object.defineProperty(view, 'parameters', { value: proxy, enumerable: true });
  return view;
};

/** A cell's driver values, recording the parameters they read into the side tables. */
const recordDrivers = (model: SceneModel, s: SolverState, c: number, cell: SolverCell, arcIndex: Map<string, ArcVariableBinding>): number[] => {
  const ids = new Set<Id>();
  const drivers = cellDrivers(paramView(model, ids), cell, arcIndex);
  const old = s.cellParams[c];
  if (old) for (const id of old) s.paramCells.get(id)?.delete(c);
  for (const id of ids) {
    let set = s.paramCells.get(id);
    if (!set) s.paramCells.set(id, (set = new Set()));
    set.add(c);
    if (!s.paramSeen.has(id)) {
      const p = Object.prototype.hasOwnProperty.call(model.parameters, id) ? model.parameters[id] : undefined;
      s.paramSeen.set(id, { present: !!p, value: p?.value });
    }
  }
  s.cellParams[c] = ids.size ? [...ids] : null;
  return drivers;
};

/**
 * The cells whose driver inputs may have changed since they were last read
 * (stage 13): a variable table now a different object, or a parameter now of
 * a different value. Costs the owner keys and parameters the cells read,
 * never the cells. Updates what was last seen.
 */
const driverCandidates = (model: SceneModel, s: SolverState, arcIndex: Map<string, ArcVariableBinding>, out: Set<number>): void => {
  for (const [key, cells] of s.ownerCells) {
    const vt = ownerVtOf(model, key, arcIndex);
    if (vt === s.ownerVt.get(key)) continue;
    s.ownerVt.set(key, vt);
    for (const c of cells) out.add(c);
  }
  const params = model.parameters;
  for (const [id, seen] of s.paramSeen) {
    const p = Object.prototype.hasOwnProperty.call(params, id) ? params[id] : undefined;
    if (!!p === seen.present && (!p || Object.is(p.value, seen.value))) continue;
    s.paramSeen.set(id, { present: !!p, value: p?.value });
    const cells = s.paramCells.get(id);
    if (cells) for (const c of cells) out.add(c);
  }
};

/** What the commit's link solve remembers between commits. */
interface SolverState {
  profiles: object;
  links: object;
  filletLinks: object | undefined;
  arcKeys: Set<Id>;
  partition: Partition;
  /** The edge ids of the last input in table order, their snapshots (same order) and each id's position. */
  snapIds: Id[];
  snaps: EdgeSnap[];
  snapPos: Map<Id, number>;
  /** Vertex pins at the snapshot positions (tag = index into pinLinks). */
  pins: PointQuery;
  pinLinks: VertexOffsetLink[];
  /** Per cell: the last solve wrote nothing and moved no shared vertex. */
  settled: Uint8Array;
  /** Per cell: the driver values the last solve read. */
  drivers: (number[] | null)[];
  /**
   * Stage 13: the edge object last compared at each snapshot position (null:
   * the commit's writer owned it then, so its identity says nothing). An edge
   * that is the same object again is unchanged without a value compare.
   */
  seen: (Edge | null)[];
  /** Stage 13 side tables: the cells whose drivers read each variable table (by owner key), and the table last seen there. */
  ownerCells: Map<string, number[]>;
  ownerVt: Map<string, unknown>;
  /** Stage 13 side tables: the parameters each cell's drivers read, the cells reading each, and the value last seen. */
  cellParams: (Id[] | null)[];
  paramCells: Map<Id, Set<number>>;
  paramSeen: Map<Id, { present: boolean; value: number | undefined }>;
  /** The last input's edges table when it was sealed (never written since): the same table again means no edge changed. */
  edgesTable: object | null;
  /**
   * Stage 17: a table the snapshot describes except at `ids` (set by the
   * store after a commit: the committed edges table and every edge the commit
   * wrote). The next solve whose caller names that table as its base compares
   * only those ids and the caller's own. Any memo solve clears it.
   */
  follow: { table: object; ids: ReadonlySet<Id> } | null;
}

let state: SolverState | null = null;

/**
 * Stage 17: after a commit, tell the memo that `table` (the committed edges
 * table) differs from the input the memo last compared only at `ids` (every
 * edge the commit wrote, a superset of those written after its last solve).
 * The next commit's first solve then compares those ids and the ones its own
 * transform and passes wrote, instead of every edge. Ignored without a memo.
 */
export const followSolvedEdges = (table: object, ids: Iterable<Id>): void => {
  if (state) state.follow = { table, ids: new Set(ids) };
};

/**
 * Counters over every solve that could use the memo (sealed structural tables),
 * for the tests and drivers: memo reuses, rebuilds by reason, cells solved and
 * skipped, contacts, and the last such solve. `resetSolverCounters` clears them.
 */
export const solverCounters = {
  reused: 0,
  rebuilt: {} as Record<string, number>,
  cellsSolved: 0,
  cellsSkipped: 0,
  /** Cells solved, and cells in all, over the solves that reused the memo. */
  reusedSolved: 0,
  reusedCells: 0,
  contacts: 0,
  /** Stage 17: solves that compared only the edges a follow note and the caller named. */
  followed: 0,
  last: null as null | { reused: boolean; rebuild: string; cells: number; solvedCells: number; written: Id[] },
};
export const resetSolverCounters = (): void => {
  Object.assign(solverCounters, { reused: 0, rebuilt: {}, cellsSolved: 0, cellsSkipped: 0, reusedSolved: 0, reusedCells: 0, contacts: 0, followed: 0, last: null });
};

/** Drop the memo (tests; a contact). */
export const resetSolverMemo = (): void => {
  state = null;
};

const sealedOrAbsent = (t: unknown): boolean => t === undefined || isSealedTable(t);

const arcKeysOf = (arcIndex: Map<string, ArcVariableBinding>): Set<Id> => {
  const keys = new Set<Id>();
  for (const k of arcIndex.keys()) keys.add(k.slice(k.indexOf('|') + 1));
  return keys;
};

/**
 * The arc variable index and the edge ids it binds, cached while the tables
 * it reads (the model's variables, revolves, extrusions) are the same sealed
 * objects; built fresh otherwise, exactly as arcVariableIndex builds it.
 */
let arcCache: { variables: object | undefined; revolves: object; extrusions: object; index: Map<string, ArcVariableBinding>; keys: Set<Id> } | null = null;
export const arcIndexOf = (m: SceneModel): { index: Map<string, ArcVariableBinding>; keys: Set<Id> } => {
  const c = arcCache;
  const sealed = sealedOrAbsent(m.variables) && isSealedTable(m.revolves) && isSealedTable(m.extrusions);
  if (sealed && c && c.variables === m.variables && c.revolves === m.revolves && c.extrusions === m.extrusions) return c;
  const index = arcIndexByTables(m);
  const keys = arcKeysOf(index);
  if (sealed) arcCache = { variables: m.variables, revolves: m.revolves, extrusions: m.extrusions, index, keys };
  return { index, keys };
};

/**
 * Stage 13: `arcVariableIndex(m)` built from a per-table list of arc
 * bindings, kept for every sealed variable table (a published table is never
 * written), so a commit that replaced the extrusions table rescans only the
 * tables it replaced. Same walk order, same first-wins rule.
 */
const arcBindingsOf = new WeakMap<object, readonly (readonly [string, Id])[]>();
const arcIndexByTables = (m: SceneModel): Map<string, ArcVariableBinding> => {
  const index = new Map<string, ArcVariableBinding>();
  const add = (table: Record<Id, Variable> | undefined) => {
    if (!table) return;
    let list = arcBindingsOf.get(table);
    if (!list) {
      const out: (readonly [string, Id])[] = [];
      for (const v of Object.values(table)) {
        for (const b of v.bindings) {
          if (b.target !== 'arcRadius' && b.target !== 'arcSweep') continue;
          out.push([`${b.target}|${b.edgeId}`, v.id]);
        }
      }
      list = out;
      if (isSealedVariableTable(table) || table === m.variables && isSealedTable(table)) arcBindingsOf.set(table, list);
    }
    for (const [key, varId] of list) if (!index.has(key)) index.set(key, { table, varId });
  };
  add(m.variables);
  for (const r of Object.values(m.revolves)) add(r.variables);
  for (const ex of Object.values(m.extrusions)) add(ex.variables);
  return index;
};

const sameSet = (a: Set<Id>, b: Set<Id>): boolean => {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
};

const pinPoint = (l: VertexOffsetLink, dep: Edge): readonly number[] => (l.dependentEnd === 'start' ? dep.start : dep.end);

/** Every vertex link with an existing driven edge, and a query over their pinned corners (tag = index). */
const pinsOf = (model: SceneModel): { pins: PointQuery; pinLinks: VertexOffsetLink[] } => {
  const pins = new PointQuery();
  const pinLinks: VertexOffsetLink[] = [];
  for (const l of Object.values(model.links)) {
    if (l.type !== 'vertexOffset' || l.frozen) continue;
    const dep = model.edges[l.dependentEdgeId];
    if (!dep) continue;
    pins.add(pinPoint(l, dep), pinLinks.length);
    pinLinks.push(l);
  }
  return { pins, pinLinks };
};

const sameIds = (a: readonly Id[] | undefined, b: readonly Id[]): boolean => !!a && a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Try to reuse the memo for `model`: the partition holds when the structural
 * tables are the same sealed objects, the edge id set and the sweep drivers
 * are the same, and no edge that changed touches a pinned corner. Returns the
 * cells whose edges changed, or a reason to rebuild.
 */
const reuse = (
  model: SceneModel,
  s: SolverState,
  arcKeys: Set<Id>,
  owns?: (id: Id) => boolean,
  hint?: Iterable<Id>,
): { dirty: Uint8Array } | { rebuild: string } => {
  if (model.profiles !== s.profiles || model.links !== s.links || model.filletLinks !== s.filletLinks) return { rebuild: 'structure' };
  if (!sameSet(arcKeys, s.arcKeys)) return { rebuild: 'arc drivers' };
  if (s.edgesTable !== null && model.edges === s.edgesTable) return { dirty: new Uint8Array(s.partition.cells.length) };
  const edges = model.edges;
  const dirty = new Uint8Array(s.partition.cells.length);
  // Positions (into the snapshot) and records of the changed edges. Same count and every id
  // found means the same id set; the usual case keeps the table order and needs no lookup.
  const changed: number[] = [];
  const changedRecs: Edge[] = [];
  // Stage 13: the caller names every edge that can differ from the last input
  // (the commit's second solve), so only those are compared.
  let ids: Id[];
  if (hint) {
    ids = [];
    for (const id of hint) {
      const k = s.snapPos.get(id);
      const e = Object.prototype.hasOwnProperty.call(edges, id) ? edges[id] : undefined;
      if (k === undefined || !e) return { rebuild: 'edge set' };
      if (e === s.seen[k]) continue;
      s.seen[k] = owns?.(id) ? null : e;
      const snap = s.snaps[k];
      if (sameSnap(snap, e)) continue;
      if (snap.sweepParameterId !== e.sweepParameterId || snap.radiusParameterId !== e.radiusParameterId) return { rebuild: 'arc drivers' };
      changed.push(k);
      changedRecs.push(e);
    }
  } else ids = Object.keys(edges);
  if (!hint && ids.length !== s.snapIds.length) return { rebuild: 'edge set' };
  for (let i = 0; !hint && i < ids.length; i++) {
    let k = i;
    if (s.snapIds[i] !== ids[i]) {
      const p = s.snapPos.get(ids[i]);
      if (p === undefined) return { rebuild: 'edge set' };
      k = p;
    }
    const e = edges[ids[i]];
    // Stage 13: the same edge object as last compared holds the same data
    // (a record the writer does not own is never written), so no value compare.
    if (e === s.seen[k]) continue;
    s.seen[k] = owns?.(ids[i]) ? null : e;
    const snap = s.snaps[k];
    if (sameSnap(snap, e)) continue;
    if (snap.sweepParameterId !== e.sweepParameterId || snap.radiusParameterId !== e.radiusParameterId) return { rebuild: 'arc drivers' };
    changed.push(k);
    changedRecs.push(e);
  }
  // A changed edge at a pinned corner (at its old or new position; a pin's own driven edge
  // counts, since its old end is the pin) may change which edges sit on that corner. Those
  // pins are listed again at the current positions; the partition holds when every list
  // equals the one it was built from.
  const touched = new Set<number>();
  const hit = (t: number) => void touched.add(t);
  for (let j = 0; j < changed.length; j++) {
    const old = s.snaps[changed[j]];
    const e = changedRecs[j];
    s.pins.each([old.sx, old.sy], hit);
    s.pins.each([old.ex, old.ey], hit);
    s.pins.each(e.start, hit);
    s.pins.each(e.end, hit);
  }
  if (touched.size) {
    const q = new PointQuery();
    const lists = new Map<number, Id[]>();
    for (const t of touched) {
      const l = s.pinLinks[t];
      q.add(pinPoint(l, edges[l.dependentEdgeId]), t);
      lists.set(t, []);
    }
    const tags: number[] = [];
    const onStart = (t: number) => void tags.push(t);
    const onEnd = (t: number) => void (tags.includes(t) || tags.push(t));
    for (const id of hint ? Object.keys(edges) : ids) {
      const e = edges[id];
      tags.length = 0;
      q.each(e.start, onStart);
      q.each(e.end, onEnd);
      for (const t of tags) lists.get(t)!.push(id);
    }
    for (const [t, list] of lists) if (!sameIds(s.partition.affected.get(s.pinLinks[t].id), list)) return { rebuild: 'pinned corner' };
    s.pins = pinsOf(model).pins;
  }
  for (let j = 0; j < changed.length; j++) {
    const k = changed[j];
    s.snaps[k] = snapOf(changedRecs[j]);
    const c = s.partition.cellOfEdge.get(s.snapIds[k]);
    if (c !== undefined) dirty[c] = 1;
  }
  return { dirty };
};

/**
 * The link solve by cells. Never writes `model`; returns only what it wrote.
 * `memo` (the commit path) reuses the partition and skips settled cells.
 */
export const solveLinks = (
  model: SceneModel,
  opts: {
    memo?: boolean;
    owns?: (id: Id) => boolean;
    /** Stage 13: every edge id that can differ from the last memo solve's input (the commit's second solve); the rest are not compared. */
    changed?: Iterable<Id>;
    /**
     * Stage 17: the input's edges differ from `table`'s only at `ids` (the
     * commit's first solve: `table` is the base model's edges). When the memo
     * follows `table` (followSolvedEdges), only those ids and the memo's are
     * compared.
     */
    since?: { table: object; ids: Iterable<Id> };
  } = {},
): LinkSolve => {
  const t0 = performance.now();
  // Stage 17: a follow note holds until the next memo solve, which uses it or drops it.
  const follow = opts.memo && state ? state.follow : null;
  if (opts.memo && state) state.follow = null;
  let hint = opts.changed;
  if (!hint && follow && opts.since && opts.since.table === follow.table) {
    const ids = new Set(follow.ids);
    for (const id of opts.since.ids) ids.add(id);
    hint = ids;
    solverCounters.followed++;
  }
  const { index: arcIndex, keys: arcKeys } = arcIndexOf(model);
  const t1 = performance.now();
  const canMemo = !!opts.memo && isSealedTable(model.profiles) && isSealedTable(model.links) && sealedOrAbsent(model.filletLinks);
  let partition: Partition;
  let dirty: Uint8Array | null = null;
  let s: SolverState | null = null;
  let rebuild = opts.memo ? 'unsealed' : '';
  if (canMemo && state) {
    const r = reuse(model, state, arcKeys, opts.owns, hint);
    if ('dirty' in r) {
      s = state;
      dirty = r.dirty;
      rebuild = '';
    } else rebuild = r.rebuild;
  } else if (canMemo) rebuild = 'cold';
  if (s) partition = s.partition;
  else {
    partition = partitionFor(model, arcKeys);
    if (canMemo) {
      const snapIds = Object.keys(model.edges);
      const snaps = snapIds.map((id) => snapOf(model.edges[id]));
      const seen = snapIds.map((id) => (opts.owns?.(id) ? null : model.edges[id]));
      const ownerCells = new Map<string, number[]>();
      partition.cells.forEach((cell, c) => {
        for (const key of ownerKeysOf(cell)) {
          const list = ownerCells.get(key);
          if (!list) ownerCells.set(key, [c]);
          else if (list[list.length - 1] !== c) list.push(c);
        }
      });
      const ownerVt = new Map<string, unknown>();
      for (const key of ownerCells.keys()) ownerVt.set(key, ownerVtOf(model, key, arcIndex));
      const snapPos = new Map<Id, number>();
      snapIds.forEach((id, i) => snapPos.set(id, i));
      s = state = {
        profiles: model.profiles,
        links: model.links,
        filletLinks: model.filletLinks,
        arcKeys,
        partition,
        snapIds,
        snaps,
        snapPos,
        ...pinsOf(model),
        settled: new Uint8Array(partition.cells.length),
        drivers: new Array(partition.cells.length).fill(null),
        edgesTable: null,
        follow: null,
        seen,
        ownerCells,
        ownerVt,
        cellParams: new Array(partition.cells.length).fill(null),
        paramCells: new Map(),
        paramSeen: new Map(),
      };
    }
  }

  const t2 = performance.now();
  const cap = partition.linkCount + 8;
  let E = new CellEdges(model.edges);
  const n = partition.cells.length;
  const traces: (CellTrace | null)[] = new Array(n).fill(null);
  let passes = 1;
  let solved = 0;
  // Stage 13: with the memo, visit only the cells that can need a solve: an
  // edge changed, the last solve wrote, or a driver input changed (side
  // tables). Every other cell was settled on exactly the inputs it has now.
  let visit: Iterable<number>;
  const driverCand = new Set<number>();
  if (s && dirty) {
    driverCandidates(model, s, arcIndex, driverCand);
    const list: number[] = [];
    for (let c = 0; c < n; c++) if (dirty[c] || !s.settled[c] || driverCand.has(c)) list.push(c);
    visit = list;
  } else {
    if (s) driverCandidates(model, s, arcIndex, driverCand);
    visit = { [Symbol.iterator]: function* () { for (let c = 0; c < n; c++) yield c; } };
  }
  for (const c of visit) {
    const cell = partition.cells[c];
    // A driver candidate re-records its parameter reads even when its values
    // compare equal: a formula or binding now pointed at a parameter of the
    // same value must still tie the cell to that parameter (stage 13 review).
    const drivers = s ? recordDrivers(model, s, c, cell, arcIndex) : null;
    if (s && dirty && !dirty[c] && s.settled[c] && sameDrivers(drivers, s.drivers[c])) continue;
    const before = E.written.size;
    const t = solveCell(model, cell, partition.affected, arcIndex, E, cap);
    solved++;
    traces[c] = t;
    if (t.passes > passes) passes = t.passes;
    if (s) {
      s.settled[c] = E.written.size === before && t.from.length === 0 ? 1 : 0;
      s.drivers[c] = drivers;
    }
  }
  if (s) s.edgesTable = isSealedTable(model.edges) ? model.edges : null;
  const t3 = performance.now();
  const contacts = cellContacts(model, partition.cellOfEdge, traces);
  const contact = contacts.length > 0;
  if (contact) {
    const r = solveWithContacts(model, partition, arcIndex, cap, contacts);
    E = r.E;
    passes = r.passes;
    solved = r.solved;
    lastContactStats.merges = r.merges;
    lastContactStats.mergedCells = r.mergedCells;
    lastContactStats.mergedLinks = r.mergedLinks;
    if (s) state = null;
  }
  Object.assign(lastSolveStats, {
    passes,
    maxPasses: cap,
    cells: partition.cells.length,
    solvedCells: solved,
    contact,
    reused: !!dirty,
    rebuild,
    ms: { arcIndex: t1 - t0, partition: t2 - t1, cells: t3 - t2, contact: performance.now() - t3 },
  });
  if (canMemo) {
    if (dirty) {
      solverCounters.reused++;
      solverCounters.reusedSolved += solved;
      solverCounters.reusedCells += partition.cells.length;
    }
    else solverCounters.rebuilt[rebuild] = (solverCounters.rebuilt[rebuild] ?? 0) + 1;
    solverCounters.cellsSolved += solved;
    solverCounters.cellsSkipped += partition.cells.length - (contact ? 0 : solved);
    if (contact) solverCounters.contacts++;
    solverCounters.last = { reused: !!dirty, rebuild, cells: partition.cells.length, solvedCells: solved, written: [...E.written.keys()] };
  }
  return { written: E.written, contact };
};
