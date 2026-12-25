/**
 * FROZEN ORACLE COPY (incremental scale, stage 3). Do not edit.
 *
 * Verbatim copy of src/core/solver/resolve.ts at stream/scale f1af428d (behaviour identical to
 * origin/main 4e3d05cd), imports rewritten (the link, fillet and variable value
 * functions come from the frozen ./values, ./variables and ./expr since the
 * stage 3 review fix; only types and pure geometry stay live); the only addition is
 * `frozenResolveStats` (the link loop's pass count of the last call), which
 * the slow-convergence fixtures read. The solver kernel that
 * replaces resolveModel (stages 4, 10, 12, 13) must keep matching this copy on
 * the fixtures and stress models (tests/oracle/frozenResolve.test.ts), so the
 * two cannot share a bug. A deliberate behaviour change (stage 12) updates the
 * expectations in its own tests, never this file. Its content hash is pinned
 * by tests/oracle/frozenResolve.test.ts.
 */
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
} from '../../../src/core/types';
import { linkDistance, effectiveRigidOffset, filletRadius, syncTerrainRegionOutlines } from './values';
import { offsetEdge, rigidOffsetEdge, offsetVertexPoint, signedOffset, type Segment } from './offset';
import { healCornersForEdge } from './cornerHealing';
import { clone, distance } from '../../../src/core/geometry/vec2';
import { isArc, sweepForRadius } from '../../../src/core/geometry/arc';
import { refilletArc } from './fillet';
import { arcVariableIndex, effectiveVariableValue } from './variables';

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
 * Equal-value write guards (incremental scale, stage 2): the solver's late
 * passes write a value only when it differs bit for bit (Object.is), so
 * skipping the write is exactly equivalent to making it, and a settled edge is
 * left untouched. A sweep that is no arc removes the key, as before.
 *
 * Inert until stage 10: resolveModel runs them on `cloneEdges` copies, so today
 * every edge is a new object whatever they do. They take effect when the solver
 * writes shared edge records (solver cells). Exported for their unit test
 * (tests/identitySpine.test.ts), which is the only check that sees them.
 */
export const setSweep = (e: Edge, sweep: number): void => {
  if (isArc(sweep)) {
    if (!Object.is(e.sweep, sweep)) e.sweep = sweep;
  } else if (Object.prototype.hasOwnProperty.call(e, 'sweep')) delete e.sweep;
};

export const setEnd = (e: Edge, end: 'start' | 'end', p: readonly [number, number] | number[]): void => {
  const cur = e[end];
  if (cur && cur.length === p.length && Object.is(cur[0], p[0]) && Object.is(cur[1], p[1])) return;
  e[end] = clone(p as [number, number]);
};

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

const cloneEdges = (edges: Record<Id, Edge>): Record<Id, Edge> => {
  const out: Record<Id, Edge> = {};
  for (const [id, e] of Object.entries(edges)) {
    out[id] = { ...e, start: clone(e.start), end: clone(e.end) };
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
 */
export const linkViolations = (model: SceneModel, tol = 0.5): LinkViolation[] => {
  const out: LinkViolation[] = [];
  for (const link of Object.values(model.links)) {
    const ref = model.edges[link.referenceEdgeId];
    const dep = model.edges[link.dependentEdgeId];
    if (!ref || !dep) continue;
    let error = 0;
    if (link.type === 'rigidOffset') {
      // Constraint: the dependent's support line passes through refMid+offset
      // (the dependent may slide along itself legitimately).
      const o = effectiveRigidOffset(model, link);
      const target: [number, number] = [
        (ref.start[0] + ref.end[0]) / 2 + o[0],
        (ref.start[1] + ref.end[1]) / 2 + o[1],
      ];
      error = Math.abs(signedOffset(toSegment(dep), target));
    } else {
      const prescribed = (link.side === 'left' ? 1 : -1) * linkDistance(model, link);
      const at: [number, number] =
        link.type === 'vertexOffset'
          ? link.dependentEnd === 'start'
            ? dep.start
            : dep.end
          : [(dep.start[0] + dep.end[0]) / 2, (dep.start[1] + dep.end[1]) / 2];
      error = Math.abs(signedOffset(toSegment(ref), at) - prescribed);
    }
    if (error > tol) out.push({ linkId: link.id, error });
  }
  return out;
};

/** Oracle-only instrumentation: passes the link loop ran in the last call, and its cap. */
export const frozenResolveStats = { passes: 0, maxPasses: 0 };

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

/**
 * Recompute dependent edges from their references, then heal the affected
 * profiles. Iterating to a fixed point lets chains (A->B->C) settle. Without
 * `opts.dirty` this re-evaluates **every** link (the original full solve);
 * with it, only the dirty cone — producing an identical result when the input
 * was already resolved (see {@link ResolveOptions.dirty}).
 */
export const resolveModel = (model: SceneModel, opts: ResolveOptions = {}): SceneModel => {
  const edges = cloneEdges(model.edges);
  const allLinks = Object.values(model.links);
  // Incremental: restrict to the dirty cone; full: every link. Either way,
  // resolve in TOPOLOGICAL order (producers before consumers) so chains
  // settle in one pass and the result is independent of creation order.
  const scoped = opts.dirty ? scopeFromDirty(allLinks, opts.dirty, model.edges).scoped : allLinks;
  const links = topoOrder(scoped, model.edges);
  const touchedDependents = new Set<Id>();

  // Topo order settles an acyclic chain in one pass; the headroom covers
  // interacting constraints (e.g. a driven edge whose corner is also pinned)
  // that converge by alternating projections.
  const maxPasses = links.length + 8;
  frozenResolveStats.maxPasses = maxPasses;
  frozenResolveStats.passes = 0;
  for (let pass = 0; pass < maxPasses; pass++) {
    let mutated = false;
    frozenResolveStats.passes = pass + 1;

    for (const link of links) {
      const ref = edges[link.referenceEdgeId];
      const dep = edges[link.dependentEdgeId];
      if (!ref || !dep) continue;

      if (link.type === 'vertexOffset') {
        // A driven corner: slide the shared vertex to the prescribed offset
        // from the reference line. Coincident endpoints travel together, so
        // no corner healing is needed for this constraint.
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

  // Heal corners around every dependent edge that moved.
  const tempModel: SceneModel = { ...model, edges };
  for (const edgeId of touchedDependents) {
    healCornersForEdge(tempModel, edges, edgeId);
  }

  // Corner healing meets adjacent supports at their intersection — which can
  // drag a vertex-PINNED corner off its constraint. Pinned corners are
  // authoritative: re-assert every vertex link after healing (moving all
  // coincident endpoints together, so nothing tears). If a pin genuinely
  // conflicts with an edge link, the pin wins deterministically and the
  // conflict is surfaced by `linkViolations`.
  for (const link of allLinks) {
    if (link.type !== 'vertexOffset') continue;
    const ref = edges[link.referenceEdgeId];
    const dep = edges[link.dependentEdgeId];
    if (!ref || !dep) continue;
    const p = link.dependentEnd === 'start' ? dep.start : dep.end;
    const next = offsetVertexPoint(toSegment(ref), p, linkDistance(model, link), link.side);
    if (!samePoint(p, next)) moveSharedVertex(edges, p, next);
  }

  // Parameter-driven arcs: recompute bound edges' sweep from the settled chords.
  applyArcParameters(model, edges);

  // Constructive fillets: re-derive live rounded corners against the settled
  // neighbour lines (source of truth for a fillet arc — runs after healing +
  // arc parameters so nothing clobbers it).
  applyFilletLinks(model, edges);

  // Terrain material regions mirror their outline polygon from their outline
  // profile's edges — refresh the mirror here so EVERY path that moves edges
  // (this solver, edge moves, push-pull) reshapes the owning region too.
  // Immutable-when-changed, so an untouched model passes through as-is.
  return syncTerrainRegionOutlines({ ...model, edges });
};

const sameSeg = (e: Edge, s: Segment, eps = 1e-7): boolean =>
  Math.abs(e.start[0] - s.start[0]) < eps &&
  Math.abs(e.start[1] - s.start[1]) < eps &&
  Math.abs(e.end[0] - s.end[0]) < eps &&
  Math.abs(e.end[1] - s.end[1]) < eps;
