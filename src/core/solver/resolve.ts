/**
 * Parametric propagation.
 *
 * Links are one-directional (reference controls dependent), so the dependency
 * graph is a forest with no cycles by construction. Resolution applies each
 * affected link's offset, then heals corners on the touched profiles.
 *
 * All functions here are pure: they take a model and return a new model with
 * updated edge geometry. They never mutate the input.
 */

import {
  type SceneModel,
  type Edge,
  type Id,
  type Link,
} from '../types';
import { linkDistance, effectiveRigidOffset, filletRadius, syncTerrainRegionOutlines } from '../model';
import { offsetEdge, rigidOffsetEdge, offsetVertexPoint, signedOffset, type Segment } from '../geometry/offset';
import { healCornersForEdge } from '../geometry/cornerHealing';
import { clone, distance } from '../geometry/vec2';
import { isArc, sweepForRadius } from '../geometry/arc';
import { refilletArc } from '../geometry/fillet';
import { arcVariableIndex, effectiveVariableValue } from '../variables';
import { solveLinks } from './cellSweep';
import { setSweep, setEnd } from './cellKernel';
import { linkDistanceOf, rigidOffsetOf } from './drivers';

/** Coincidence tolerance for shared vertices (matches `coincidentEndpoints`). */
const VEPS = 1e-6;
const samePoint = (a: [number, number], b: [number, number]): boolean =>
  Math.abs(a[0] - b[0]) < VEPS && Math.abs(a[1] - b[1]) < VEPS;

/**
 * Move a shared vertex (v50): every edge endpoint coincident with `from` goes
 * to `to` — the same semantics as an interactive vertex move, so the corner's
 * profiles stay connected without corner healing. Returns the edges touched.
 */
const moveSharedVertex = (
  edges: Record<Id, Edge>,
  from: [number, number],
  to: [number, number],
): Id[] => {
  const touched: Id[] = [];
  for (const e of Object.values(edges)) {
    let hit = false;
    if (samePoint(e.start, from)) {
      e.start = clone(to);
      hit = true;
    }
    if (samePoint(e.end, from)) {
      e.end = clone(to);
      hit = true;
    }
    if (hit) touched.push(e.id);
  }
  return touched;
};

/**
 * Equal-value write guards (incremental scale, stage 2), live in the commit
 * since stage 10: the cell kernel (cellKernel.ts) writes through them, so a
 * settled edge is never copied. Re-exported here for the dirty-cone path and
 * their unit test (tests/identitySpine.test.ts).
 */
export { setSweep, setEnd } from './cellKernel';

/** Sweep magnitude ceiling — just under a full turn, so an arc never degenerates. */
const MAX_SWEEP = Math.PI * 2 - 1e-6;

/**
 * Apply parameter/variable-driven arc geometry (v33, extended v51): an edge
 * bound to a **variable** (arcRadius mm / arcSweep deg) takes precedence; then
 * a **parameter** (sweepParameterId / radiusParameterId); then the fixed sweep.
 * A sweep driver sets the sweep directly; a radius driver recomputes sweep to
 * hold that radius against the current chord (preserving rotation sign and
 * minor/major class). Runs last in the solve — after links + healing settle the
 * chords — so it is the source of truth for a bound arc. Mutates `edges`.
 */
const applyArcParameters = (model: SceneModel, edges: Record<Id, Edge>): void => {
  const clampSweep = (s: number): number => Math.max(-MAX_SWEEP, Math.min(MAX_SWEEP, s));
  // One pass over the variable tables per resolve. Scanning them per edge made
  // this step quadratic (edges x solids) and dominated every commit on big models.
  const index = arcVariableIndex(model);
  const valueOf = (target: 'arcRadius' | 'arcSweep', edgeId: Id): number | undefined => {
    if (index.size === 0) return undefined;
    const hit = index.get(`${target}|${edgeId}`);
    return hit ? effectiveVariableValue(model, hit.table, hit.varId) : undefined;
  };
  for (const e of Object.values(edges)) {
    // Variable bindings take precedence (variable > parameter > fixed).
    const sweepVar = valueOf('arcSweep', e.id);
    const radiusVar = valueOf('arcRadius', e.id);
    if (sweepVar !== undefined) {
      const sweep = clampSweep((sweepVar * Math.PI) / 180);
      setSweep(e, sweep);
    } else if (radiusVar !== undefined) {
      const sweep = clampSweep(sweepForRadius(distance(e.start, e.end), radiusVar, e.sweep ?? 0));
      setSweep(e, sweep);
    } else if (e.sweepParameterId) {
      const p = model.parameters[e.sweepParameterId];
      if (!p) continue;
      const sweep = clampSweep((p.value * Math.PI) / 180);
      setSweep(e, sweep);
    } else if (e.radiusParameterId) {
      const p = model.parameters[e.radiusParameterId];
      if (!p) continue;
      const sweep = clampSweep(sweepForRadius(distance(e.start, e.end), p.value, e.sweep ?? 0));
      setSweep(e, sweep);
    }
  }
};

/**
 * Constructive fillet links (v52): re-derive each live fillet's arc from its
 * two straight neighbours' current support lines + the driven radius, sliding
 * the tangent points along the walls so the arc stays tangent (unlike an
 * `arcRadius`-driven arc, which holds its chord). Runs last — after offset
 * links + healing settle the neighbour lines — so it is the source of truth for
 * a fillet arc. Trims each neighbour's shared endpoint to the new tangent point
 * and rewrites the arc's chord + sweep. A neighbour that turned into an arc, a
 * parallel pair (no corner) or a radius that no longer fits leaves the fillet
 * untouched this pass. Mutates `edges`.
 */
const applyFilletLinks = (model: SceneModel, edges: Record<Id, Edge>): void => {
  for (const link of Object.values(model.filletLinks ?? {})) {
    const arc = edges[link.arcEdgeId];
    const e1 = edges[link.edge1Id];
    const e2 = edges[link.edge2Id];
    if (!arc || !e1 || !e2) continue;
    if (isArc(e1.sweep) || isArc(e2.sweep)) continue; // neighbours must be straight
    const near1 = link.end1 === 'end' ? e1.end : e1.start;
    const far1 = link.end1 === 'end' ? e1.start : e1.end;
    const near2 = link.end2 === 'end' ? e2.end : e2.start;
    const far2 = link.end2 === 'end' ? e2.start : e2.end;
    const res = refilletArc(far1, near1, near2, far2, filletRadius(model, link));
    if (!res) continue;
    setEnd(e1, link.end1, res.t1);
    setEnd(e2, link.end2, res.t2);
    setEnd(arc, 'start', res.t1);
    setEnd(arc, 'end', res.t2);
    if (!Object.is(arc.sweep, res.sweep)) arc.sweep = res.sweep;
  }
};

const toSegment = (e: Edge): Segment => ({ start: clone(e.start), end: clone(e.end) });

const cloneEdges = (edges: Record<Id, Edge>, written?: Map<Id, Edge>): Record<Id, Edge> => {
  const out: Record<Id, Edge> = {};
  for (const [id, e] of Object.entries(edges)) {
    out[id] = written?.get(id) ?? { ...e, start: clone(e.start), end: clone(e.end) };
  }
  return out;
};

/**
 * The edges a link's solve pass moves: the dependent edge, or — for a vertex
 * link — every edge sharing the driven corner. Shared by dirty-cone scoping,
 * topological ordering, and the creation-time cycle guard.
 */
export const linkAffectedEdges = (link: Link, edges: Record<Id, Edge>): Id[] => {
  if (link.type !== 'vertexOffset') return [link.dependentEdgeId];
  const dep = edges[link.dependentEdgeId];
  if (!dep) return [link.dependentEdgeId];
  const p = link.dependentEnd === 'start' ? dep.start : dep.end;
  const out: Id[] = [];
  for (const e of Object.values(edges)) {
    if (samePoint(e.start, p) || samePoint(e.end, p)) out.push(e.id);
  }
  return out;
};

/**
 * Would a link `referenceEdgeId → affected` close a loop? True when the
 * reference is reachable FROM the would-be dependents through the existing
 * links (the dependents already — transitively — drive the reference). Used
 * at creation time so the graph stays acyclic by construction.
 */
export const wouldCreateCycle = (m: SceneModel, referenceEdgeId: Id, affected: Id[]): boolean => {
  const reached = new Set(affected);
  const links = Object.values(m.links);
  let grew = true;
  while (grew) {
    grew = false;
    for (const l of links) {
      if (!reached.has(l.referenceEdgeId)) continue;
      for (const eid of linkAffectedEdges(l, m.edges)) {
        if (!reached.has(eid)) {
          reached.add(eid);
          grew = true;
        }
      }
    }
  }
  return reached.has(referenceEdgeId);
};

/**
 * Order links so producers run before consumers (a link whose reference is
 * moved by another link resolves after it) — chains then settle in one pass
 * and the result no longer depends on creation order. The graph is acyclic by
 * construction (see {@link wouldCreateCycle}); members of a cycle a legacy
 * file smuggled in just keep their relative insertion order (the visiting
 * guard breaks the recursion) and the fixed-point loop still caps.
 */
const topoOrder = (links: Link[], edges: Record<Id, Edge>): Link[] => {
  const producers = new Map<Id, Link[]>(); // edge id → links that move it
  for (const l of links) {
    for (const eid of linkAffectedEdges(l, edges)) {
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

/** One link whose prescribed relation the solved model does not satisfy. */
export interface LinkViolation {
  linkId: Id;
  /** How far off, in mm. */
  error: number;
}

/**
 * Post-solve consistency check: how far each link's dependent sits from its
 * prescribed relation. Anything beyond `tol` means the constraint system is
 * over-determined (conflicting links) — the solver terminates deterministically
 * but cannot satisfy everything, so the UI surfaces it instead of staying
 * silently wrong.
 *
 * Driver values come through the identity cache (drivers.ts, stage 10): equal
 * to linkDistance / effectiveRigidOffset, evaluated again unless every input is
 * a sealed, unchanged object.
 */
/** How far one link is off (mm), or null when either edge is missing (the link is skipped). */
export const linkError = (model: SceneModel, link: Link): number | null => {
  // A frozen link (stage 13, decision 3) is not reported; frozenLinkErrors measures it on demand.
  if (link.frozen) return null;
  return measureLinkError(model, link);
};

/** How far one link is off (mm), frozen or not, or null when either edge is missing. */
export const measureLinkError = (model: SceneModel, link: Link): number | null => {
  const ref = model.edges[link.referenceEdgeId];
  const dep = model.edges[link.dependentEdgeId];
  if (!ref || !dep) return null;
  if (link.type === 'rigidOffset') {
    // Constraint: the dependent's support line passes through refMid+offset
    // (the dependent may slide along itself legitimately).
    const o = rigidOffsetOf(model, link);
    const target: [number, number] = [
      (ref.start[0] + ref.end[0]) / 2 + o[0],
      (ref.start[1] + ref.end[1]) / 2 + o[1],
    ];
    return Math.abs(signedOffset(toSegment(dep), target));
  }
  const prescribed = (link.side === 'left' ? 1 : -1) * linkDistanceOf(model, link);
  const at: [number, number] =
    link.type === 'vertexOffset'
      ? link.dependentEnd === 'start'
        ? dep.start
        : dep.end
      : [(dep.start[0] + dep.end[0]) / 2, (dep.start[1] + dep.end[1]) / 2];
  return Math.abs(signedOffset(toSegment(ref), at) - prescribed);
};

export const linkViolations = (model: SceneModel, tol = 0.5): LinkViolation[] => {
  const out: LinkViolation[] = [];
  for (const link of Object.values(model.links)) {
    const error = linkError(model, link);
    if (error !== null && error > tol) out.push({ linkId: link.id, error });
  }
  return out;
};

/** Options for {@link resolveModel}. */
export interface ResolveOptions {
  /**
   * Incremental re-solve (P1-T6): the ids of edges that changed since the last
   * resolve. Only links in the forward cone of these edges (and the dependents
   * they touch) are re-evaluated, so a single-edge move is O(affected), not
   * O(model). **Precondition:** the model was already at a fixed point before
   * those edges changed (which `commit()` guarantees). Omit it — or pass a
   * structural change (added/removed links) — to do the full solve.
   */
  dirty?: Id[];
}

/**
 * The links whose reference is (transitively) one of the dirty edges, plus the
 * set of dependents they will touch. Walks the acyclic link forest forward from
 * the dirty set: a link is in scope when its reference is dirty; processing it
 * marks its dependent dirty, which may pull further links into scope.
 */
const scopeFromDirty = (
  links: Link[],
  dirty: Id[],
  edges: Record<Id, Edge>,
): { scoped: Link[]; dirtySet: Set<Id> } => {
  const dirtySet = new Set(dirty);
  const scoped: Link[] = [];
  const inScope = new Set<Id>();
  let grew = true;
  while (grew) {
    grew = false;
    for (const link of links) {
      if (inScope.has(link.id)) continue;
      // A vertex link's edges aren't locked (isDependentEdge), so a hand edit
      // of the corner's own edge must also pull the constraint into scope.
      const triggered =
        dirtySet.has(link.referenceEdgeId) ||
        (link.type === 'vertexOffset' && dirtySet.has(link.dependentEdgeId));
      if (!triggered) continue;
      inScope.add(link.id);
      scoped.push(link);
      // A vertex link (v50) moves every edge sharing the driven corner, so
      // all of them enter the dirty cone (ids from the pre-solve positions —
      // the walk only needs identity, not final geometry).
      for (const eid of linkAffectedEdges(link, edges)) {
        if (!dirtySet.has(eid)) {
          dirtySet.add(eid);
          grew = true;
        }
      }
    }
  }
  return { scoped, dirtySet };
};

export { solveLinks, lastSolveStats, resetSolverMemo, followSolvedEdges, type LinkSolve } from './cellSweep';

/**
 * Recompute dependent edges from their references, then heal the affected
 * profiles. Iterating to a fixed point lets chains (A->B->C) settle. Without
 * `opts.dirty` this solves every cell (the full solve, {@link solveLinks});
 * with it, only the dirty cone of the flat solve, producing an identical
 * result when the input was already resolved (see {@link ResolveOptions.dirty}).
 *
 * Contract kept from before solve cells: the input is never written and the
 * result holds a fresh copy of every edge.
 */
export const resolveModel = (model: SceneModel, opts: ResolveOptions = {}): SceneModel => {
  if (opts.dirty) return resolveDirtyCone(model, opts.dirty);
  const { written } = solveLinks(model);
  const edges = cloneEdges(model.edges, written);
  return syncTerrainRegionOutlines({ ...model, edges });
};

/** The flat solve restricted to the dirty cone (the P1-T6 path; unused by the app). */
const resolveDirtyCone = (model: SceneModel, dirty: Id[]): SceneModel => {
  const edges = cloneEdges(model.edges);
  const allLinks = Object.values(model.links);
  const scoped = scopeFromDirty(allLinks, dirty, model.edges).scoped;
  const links = topoOrder(scoped, model.edges);
  const touchedDependents = new Set<Id>();
  const maxPasses = links.length + 8;
  for (let pass = 0; pass < maxPasses; pass++) {
    let mutated = false;
    for (const link of links) {
      const ref = edges[link.referenceEdgeId];
      const dep = edges[link.dependentEdgeId];
      if (!ref || !dep) continue;
      if (link.type === 'vertexOffset') {
        const p = link.dependentEnd === 'start' ? dep.start : dep.end;
        const next = offsetVertexPoint(toSegment(ref), p, linkDistance(model, link), link.side);
        if (!samePoint(p, next)) {
          moveSharedVertex(edges, p, next);
          mutated = true;
        }
        continue;
      }
      const next =
        link.type === 'rigidOffset'
          ? rigidOffsetEdge(toSegment(ref), toSegment(dep), effectiveRigidOffset(model, link))
          : offsetEdge(toSegment(ref), toSegment(dep), linkDistance(model, link), link.side);
      if (!sameSeg(dep, next)) {
        dep.start = next.start;
        dep.end = next.end;
        touchedDependents.add(link.dependentEdgeId);
        mutated = true;
      }
    }
    if (!mutated) break;
  }
  const tempModel: SceneModel = { ...model, edges };
  for (const edgeId of touchedDependents) healCornersForEdge(tempModel, edges, edgeId);
  for (const link of allLinks) {
    if (link.type !== 'vertexOffset') continue;
    const ref = edges[link.referenceEdgeId];
    const dep = edges[link.dependentEdgeId];
    if (!ref || !dep) continue;
    const p = link.dependentEnd === 'start' ? dep.start : dep.end;
    const next = offsetVertexPoint(toSegment(ref), p, linkDistance(model, link), link.side);
    if (!samePoint(p, next)) moveSharedVertex(edges, p, next);
  }
  applyArcParameters(model, edges);
  applyFilletLinks(model, edges);
  return syncTerrainRegionOutlines({ ...model, edges });
};

const sameSeg = (e: Edge, s: Segment, eps = 1e-7): boolean =>
  Math.abs(e.start[0] - s.start[0]) < eps &&
  Math.abs(e.start[1] - s.start[1]) < eps &&
  Math.abs(e.end[0] - s.end[0]) < eps &&
  Math.abs(e.end[1] - s.end[1]) < eps;
