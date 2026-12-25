/**
 * The cell kernel (incremental scale, stage 10; design section 3): today's
 * link solve (resolveModel up to stage 9) restricted to one solve cell, and the
 * sweep that runs it over every cell of a partition.
 *
 * Semantics kept exactly:
 *
 * - links in producer-first topological order with insertion order as the
 *   tie-break, computed over the cell's links in the model's insertion order
 *   (equal to the global order restricted to the cell, because a link's
 *   producers always share its cell);
 * - the loop iterates until a pass moves nothing (sameSeg's 1e-7 and
 *   samePoint's 1e-6), capped at today's GLOBAL cap, every link of the model
 *   plus 8 (a cell-sized cap would stop a slowly converging cell short and
 *   change an oscillating legacy cycle; build log stage 3);
 * - then healing of every moved dependent in first-touch order, the vertex
 *   re-assert in insertion order, sweep drivers, and fillets in table order.
 *
 * Cells are independent as long as no shared-vertex move meets an edge of
 * another cell. Every `moveSharedVertex` origin is recorded; after the sweep a
 * contact check tests those points against the input endpoints of every other
 * edge and every position another cell's edges took during the solve. Any
 * contact (an unrelated edge snapped onto a pinned corner since the partition
 * was built, or two moving cells meeting) merges the cells that met into one
 * cell and solves again from the input, until no contact is left (stage 12
 * review: cellSweep.ts `solveWithContacts`). With no contact left, each
 * merged cell's rounds equal the whole model's rounds restricted to it, so the
 * result is today's flat solve repeated to its fixed point.
 *
 * Writes are copy-on-write: an edge is copied (`{ ...e, start, end }`, the
 * shape cloneEdges made) the first time the solve writes it, and nothing else
 * is copied. A settled cell copies nothing.
 */
import type { Edge, FilletLink, Id, Link, SceneModel } from '../types';
import { linkDistanceOf as linkDistance, rigidOffsetOf as effectiveRigidOffset, filletRadiusOf as filletRadius } from './drivers';
import { offsetEdge, rigidOffsetEdge, offsetVertexPoint, type Segment } from '../geometry/offset';
import { healCornersForEdge } from '../geometry/cornerHealing';
import { clone, distance } from '../geometry/vec2';
import { isArc, sweepForRadius } from '../geometry/arc';
import { refilletArc } from '../geometry/fillet';
import { effectiveVariableValue, type ArcVariableBinding } from '../variables';
import { PointQuery, samePoint, type Partition, type SolverCell } from './partition';

const toSegment = (e: Edge): Segment => ({ start: clone(e.start), end: clone(e.end) });

const sameSeg = (e: Edge, s: Segment, eps = 1e-7): boolean =>
  Math.abs(e.start[0] - s.start[0]) < eps &&
  Math.abs(e.start[1] - s.start[1]) < eps &&
  Math.abs(e.end[0] - s.end[0]) < eps &&
  Math.abs(e.end[1] - s.end[1]) < eps;

/** Sweep magnitude ceiling, just under a full turn, so an arc never degenerates. */
const MAX_SWEEP = Math.PI * 2 - 1e-6;
const clampSweep = (s: number): number => Math.max(-MAX_SWEEP, Math.min(MAX_SWEEP, s));

/** Copy-on-write view of the edges table: reads fall through to the input, the first write copies. */
export class CellEdges {
  readonly written = new Map<Id, Edge>();
  /** How many times {@link mut} handed out a record (every write goes through it). */
  muts = 0;
  constructor(private readonly base: Record<Id, Edge>) {}

  /** The input record (never written). */
  baseOf(id: Id): Edge | undefined {
    return this.base[id];
  }

  get(id: Id): Edge | undefined {
    return this.written.get(id) ?? this.base[id];
  }

  mut(id: Id): Edge | undefined {
    this.muts++;
    const own = this.written.get(id);
    if (own) return own;
    const b = this.base[id];
    if (!b) return undefined;
    const e = { ...b, start: clone(b.start), end: clone(b.end) };
    this.written.set(id, e);
    return e;
  }
}

/**
 * The sweep a variable or parameter prescribes for an arc edge (variable >
 * parameter > fixed), or undefined when nothing drives it or the parameter
 * is missing. Today's applyArcParameters, one edge at a time.
 */
export const drivenSweep = (
  model: SceneModel,
  arcIndex: Map<string, ArcVariableBinding>,
  e: Edge,
): number | undefined => {
  const valueOf = (target: 'arcRadius' | 'arcSweep'): number | undefined => {
    if (arcIndex.size === 0) return undefined;
    const hit = arcIndex.get(`${target}|${e.id}`);
    return hit ? effectiveVariableValue(model, hit.table, hit.varId) : undefined;
  };
  const sweepVar = valueOf('arcSweep');
  const radiusVar = valueOf('arcRadius');
  if (sweepVar !== undefined) return clampSweep((sweepVar * Math.PI) / 180);
  if (radiusVar !== undefined) return clampSweep(sweepForRadius(distance(e.start, e.end), radiusVar, e.sweep ?? 0));
  if (e.sweepParameterId) {
    const p = model.parameters[e.sweepParameterId];
    return p ? clampSweep((p.value * Math.PI) / 180) : undefined;
  }
  if (e.radiusParameterId) {
    const p = model.parameters[e.radiusParameterId];
    return p ? clampSweep(sweepForRadius(distance(e.start, e.end), p.value, e.sweep ?? 0)) : undefined;
  }
  return undefined;
};

/**
 * Equal-value write guards (incremental scale, stage 2): the solver's late
 * passes write a value only when it differs bit for bit (Object.is), so
 * skipping the write is exactly equivalent to making it, and a settled edge is
 * left untouched. A sweep that is no arc removes the key, as before.
 */
export const setSweep = (e: Edge, sweep: number): void => {
  if (isArc(sweep)) {
    if (!Object.is(e.sweep, sweep)) e.sweep = sweep;
  } else if (Object.prototype.hasOwnProperty.call(e, 'sweep')) delete e.sweep;
};

export const setEnd = (e: Edge, end: 'start' | 'end', p: readonly number[]): void => {
  const cur = e[end];
  if (cur && cur.length === p.length && Object.is(cur[0], p[0]) && Object.is(cur[1], p[1])) return;
  e[end] = clone(p as [number, number]);
};

/** Whether {@link setSweep} would write (the kernel copies an edge only then). */
const sweepDiffers = (e: Edge, sweep: number): boolean =>
  isArc(sweep) ? !Object.is(e.sweep, sweep) : Object.prototype.hasOwnProperty.call(e, 'sweep');

/** Producer-first order of one cell's links (today's topoOrder, with the vertex corners from the partition). */
const topoCell = (links: Link[], affected: Map<Id, Id[]>): Link[] => {
  if (links.length < 2) return links;
  const producers = new Map<Id, Link[]>();
  for (const l of links) {
    const ids = l.type === 'vertexOffset' ? affected.get(l.id) ?? [l.dependentEdgeId] : [l.dependentEdgeId];
    for (const eid of ids) {
      const list = producers.get(eid);
      if (list) list.push(l);
      else producers.set(eid, [l]);
    }
  }
  const placed = new Set<Id>();
  const visiting = new Set<Id>();
  const out: Link[] = [];
  const visit = (l: Link) => {
    if (placed.has(l.id) || visiting.has(l.id)) return;
    visiting.add(l.id);
    for (const p of producers.get(l.referenceEdgeId) ?? []) visit(p);
    visiting.delete(l.id);
    placed.add(l.id);
    out.push(l);
  };
  for (const l of links) visit(l);
  return out;
};

/** What one cell's solve did, for the contact check and the stats. */
export interface CellTrace {
  /** Passes the link loop ran, over every round. */
  passes: number;
  /** Rounds run (stage 12: a round repeats until it changes nothing). */
  rounds: number;
  /** Origins of every shared-vertex move. */
  from: number[][];
  /** Every endpoint position the solve wrote. */
  positions: number[][];
}

/**
 * The solve of one cell, writing into `E`. `cap` is the global pass cap
 * (every link of the model plus 8).
 *
 * Idempotent cells (incremental scale stage 12, behaviour fix 1): one round
 * is today's whole solve (the link loop, healing, the vertex re-assert,
 * sweeps, fillets). Healing and the re-assert can leave a link unsatisfied (a
 * rigid link whose reference was healed); up to stage 11 the next commit's
 * solve settled it. The round now repeats until it changes nothing, bit for
 * bit, so resolve(resolve(M)) equals resolve(M). Each round's link loop keeps
 * today's cap; a round whose link loop runs the whole cap (a legacy cycle
 * that cannot settle, a slow cell under a small model's cap) ends the rounds,
 * so such a cell lands where today's single solve left it. At most
 * `maxRounds` rounds ({@link MAX_ROUNDS}; 1 is the solve up to stage 11).
 */
export const solveCell = (
  model: SceneModel,
  cell: SolverCell,
  affected: Map<Id, Id[]>,
  arcIndex: Map<string, ArcVariableBinding>,
  E: CellEdges,
  cap: number,
  maxRounds: number = MAX_ROUNDS,
): CellTrace => {
  const trace: CellTrace = { passes: 0, rounds: 0, from: [], positions: [] };
  const track = (p: readonly number[]) => trace.positions.push(p as number[]);
  const moveShared = (from: readonly number[], to: readonly number[]) => {
    trace.from.push(from as number[]);
    track(to);
    for (const id of cell.edges) {
      const e = E.get(id)!;
      const hs = samePoint(e.start, from);
      const he = samePoint(e.end, from);
      if (!hs && !he) continue;
      const m = E.mut(id)!;
      if (hs) m.start = clone(to as [number, number]);
      if (he) m.end = clone(to as [number, number]);
    }
  };

  const links = topoCell(cell.links, affected);
  // The state each round starts from, to tell whether it moved anything. Round
  // 1 starts from the input records when the cell's edges are unwritten (cells
  // are disjoint, so always in the sweep), and needs no copy.
  let at: Float64Array | null = cell.edges.some((id) => E.written.has(id)) ? snapshotCell(cell, E) : null;
  for (let round = 0; round < maxRounds; round++) {
    const muts = E.muts;
    const passes = solveRound(model, cell, links, arcIndex, E, cap, trace, moveShared, track);
    trace.rounds++;
    // Nothing handed out for writing: the round moved nothing (the usual settled cell).
    if (passes >= cap || round + 1 >= maxRounds || E.muts === muts) break;
    const now = snapshotCell(cell, E);
    if (sameSnapshot(now, at ?? snapshotCell(cell, E, true))) break;
    at = now;
  }
  return trace;
};

/**
 * Upper bound on the rounds of {@link solveCell}. The slowest converging cell
 * in the stress models (medium's ceiling panel edit) reaches its fixed point
 * in 44 rounds.
 */
export const MAX_ROUNDS = 64;

const SNAP_W = 6;
/** Every endpoint and sweep of the cell's edges (NaN for a missing edge or an absent sweep); `base`: of the input records. */
const snapshotCell = (cell: SolverCell, E: CellEdges, base = false): Float64Array => {
  const out = new Float64Array(cell.edges.length * SNAP_W);
  for (let i = 0; i < cell.edges.length; i++) {
    const e = base ? E.baseOf(cell.edges[i]) : E.get(cell.edges[i]);
    const o = i * SNAP_W;
    if (!e) {
      out.fill(NaN, o, o + SNAP_W);
      continue;
    }
    out[o] = e.start[0];
    out[o + 1] = e.start[1];
    out[o + 2] = e.end[0];
    out[o + 3] = e.end[1];
    const has = Object.prototype.hasOwnProperty.call(e, 'sweep');
    out[o + 4] = has ? 1 : 0;
    out[o + 5] = has ? (e.sweep as number) : NaN;
  }
  return out;
};

/** Whether two snapshots are equal bit for bit (Object.is: NaN equals NaN, -0 differs from 0). */
const sameSnapshot = (a: Float64Array, b: Float64Array): boolean => {
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
};

/** One round: today's solve of the cell. Returns the passes its link loop ran. */
const solveRound = (
  model: SceneModel,
  cell: SolverCell,
  links: Link[],
  arcIndex: Map<string, ArcVariableBinding>,
  E: CellEdges,
  cap: number,
  trace: CellTrace,
  moveShared: (from: readonly number[], to: readonly number[]) => void,
  track: (p: readonly number[]) => void,
): number => {
  const touched = new Set<Id>();
  let passes = 0;
  for (let pass = 0; pass < cap; pass++) {
    trace.passes++;
    passes++;
    let mutated = false;
    for (const link of links) {
      const ref = E.get(link.referenceEdgeId);
      const dep = E.get(link.dependentEdgeId);
      if (!ref || !dep) continue;
      if (link.type === 'vertexOffset') {
        const p = link.dependentEnd === 'start' ? dep.start : dep.end;
        const next = offsetVertexPoint(toSegment(ref), p, linkDistance(model, link), link.side);
        if (!samePoint(p, next)) {
          moveShared(p, next);
          mutated = true;
        }
        continue;
      }
      const next =
        link.type === 'rigidOffset'
          ? rigidOffsetEdge(toSegment(ref), toSegment(dep), effectiveRigidOffset(model, link))
          : offsetEdge(toSegment(ref), toSegment(dep), linkDistance(model, link), link.side);
      if (!sameSeg(dep, next)) {
        const d = E.mut(link.dependentEdgeId)!;
        d.start = next.start;
        d.end = next.end;
        track(next.start);
        track(next.end);
        touched.add(link.dependentEdgeId);
        mutated = true;
      }
    }
    if (!mutated) break;
  }

  // Heal corners around every dependent that moved (first-touch order).
  for (const edgeId of touched) {
    const moved = E.get(edgeId);
    if (!moved || !moved.profileId) continue;
    const profile = model.profiles[moved.profileId];
    if (!profile) continue;
    const ordered = profile.edgeIds;
    const idx = ordered.indexOf(edgeId);
    if (idx === -1) continue;
    const wraps = profile.type === 'closedProfile' || profile.closed === true;
    const prevId = idx > 0 ? ordered[idx - 1] : wraps ? ordered[ordered.length - 1] : null;
    const nextId = idx < ordered.length - 1 ? ordered[idx + 1] : wraps ? ordered[0] : null;
    const rec: Record<Id, Edge> = {};
    for (const id of [prevId, edgeId, nextId]) {
      if (!id) continue;
      const m = E.mut(id);
      if (m) rec[id] = m;
    }
    healCornersForEdge(model, rec, edgeId);
    for (const e of Object.values(rec)) {
      track(e.start);
      track(e.end);
    }
  }

  // Pinned corners are authoritative: re-assert every vertex link (insertion order).
  if (cell.hasVertex) {
    for (const link of cell.links) {
      if (link.type !== 'vertexOffset') continue;
      const ref = E.get(link.referenceEdgeId);
      const dep = E.get(link.dependentEdgeId);
      if (!ref || !dep) continue;
      const p = link.dependentEnd === 'start' ? dep.start : dep.end;
      const next = offsetVertexPoint(toSegment(ref), p, linkDistance(model, link), link.side);
      if (!samePoint(p, next)) moveShared(p, next);
    }
  }

  // Sweep drivers, from the settled chords.
  for (const id of cell.arcEdges) {
    const e = E.get(id);
    if (!e) continue;
    const sweep = drivenSweep(model, arcIndex, e);
    if (sweep === undefined || !sweepDiffers(e, sweep)) continue;
    setSweep(E.mut(id)!, sweep);
  }

  // Constructive fillets, last (table order).
  for (const link of cell.fillets) applyFillet(model, link, E, track);
  return passes;
};

const applyFillet = (model: SceneModel, link: FilletLink, E: CellEdges, track: (p: readonly number[]) => void): void => {
  const arc0 = E.get(link.arcEdgeId);
  const a0 = E.get(link.edge1Id);
  const b0 = E.get(link.edge2Id);
  if (!arc0 || !a0 || !b0) return;
  if (isArc(a0.sweep) || isArc(b0.sweep)) return;
  const near1 = link.end1 === 'end' ? a0.end : a0.start;
  const far1 = link.end1 === 'end' ? a0.start : a0.end;
  const near2 = link.end2 === 'end' ? b0.end : b0.start;
  const far2 = link.end2 === 'end' ? b0.start : b0.end;
  const res = refilletArc(far1, near1, near2, far2, filletRadius(model, link));
  if (!res) return;
  // Copy only when a guard below would write (a settled fillet copies nothing).
  const differs = (e: Edge, end: 'start' | 'end', p: readonly number[]) => !(Object.is(e[end][0], p[0]) && Object.is(e[end][1], p[1]) && e[end].length === p.length);
  if (
    !differs(a0, link.end1, res.t1) &&
    !differs(b0, link.end2, res.t2) &&
    !differs(arc0, 'start', res.t1) &&
    !differs(arc0, 'end', res.t2) &&
    Object.is(arc0.sweep, res.sweep)
  )
    return;
  const e1 = E.mut(link.edge1Id)!;
  const e2 = E.mut(link.edge2Id)!;
  const arc = E.mut(link.arcEdgeId)!;
  setEnd(e1, link.end1, res.t1);
  setEnd(e2, link.end2, res.t2);
  setEnd(arc, 'start', res.t1);
  setEnd(arc, 'end', res.t2);
  if (!Object.is(arc.sweep, res.sweep)) arc.sweep = res.sweep;
  track(res.t1);
  track(res.t2);
};

/** The whole model as one cell: today's flat solve. */
export const wholeModelCell = (model: SceneModel, arcEdges: Id[]): SolverCell => {
  const links = Object.values(model.links);
  return {
    links,
    fillets: Object.values(model.filletLinks ?? {}),
    arcEdges,
    edges: Object.keys(model.edges),
    hasVertex: links.some((l) => l.type === 'vertexOffset'),
  };
};

/** One contact of a sweep: a shared-vertex move of cell `a` met cell `b`, or the cell-less edge `edge`. */
export type CellContact = { a: number; b: number } | { a: number; edge: Id };

/**
 * Every contact of a sweep: a shared-vertex origin of one cell coincident
 * with another cell's (or a cell-less edge's) input endpoint, or with any
 * position another cell wrote during the solve. `cellOfEdge` maps each edge
 * to the index of its cell in `traces`. Deduplicated, in discovery order.
 */
export const cellContacts = (model: SceneModel, cellOfEdge: Map<Id, number>, traces: (CellTrace | null)[]): CellContact[] => {
  const origins = new PointQuery();
  traces.forEach((t, c) => t?.from.forEach((p) => origins.add(p, c)));
  if (origins.size === 0) return [];
  const out: CellContact[] = [];
  const seen = new Set<string>();
  const add = (key: string, contact: CellContact) => {
    if (seen.has(key)) return;
    seen.add(key);
    out.push(contact);
  };
  for (const id of Object.keys(model.edges)) {
    const e = model.edges[id];
    const own = cellOfEdge.get(id) ?? -1;
    const test = (c: number) => {
      if (c === own) return;
      if (own === -1) add(`${c}|e|${id}`, { a: c, edge: id });
      else add(`${c}|${own}`, { a: c, b: own });
    };
    origins.each(e.start, test);
    origins.each(e.end, test);
  }
  traces.forEach((t, c) => {
    if (!t) return;
    for (const p of t.positions) {
      origins.each(p, (o) => {
        if (o !== c) add(`${o}|${c}`, { a: o, b: c });
      });
    }
  });
  return out;
};

/** Whether a shared-vertex move of one cell met an edge of another ({@link cellContacts}). */
export const cellsTouched = (model: SceneModel, partition: Partition, traces: (CellTrace | null)[]): boolean =>
  cellContacts(model, partition.cellOfEdge, traces).length > 0;
