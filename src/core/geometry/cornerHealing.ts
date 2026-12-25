/**
 * Basic corner healing for profiles (closed outlines AND polylines).
 *
 * After a dependent edge moves (e.g. from an offset update), its shared
 * endpoints with adjacent edges no longer line up. We heal corners by
 * extending/trimming adjacent edges to where their supports meet, keeping the
 * profile connected. Straight edges use their support **line**; an arc edge
 * (`sweep`) uses its support **circle** — so a line–arc joint solves a
 * line/circle intersection and an arc–arc joint a circle/circle one, choosing
 * the solution nearest the drifted corner. Trimming an arc keeps its circle
 * (centre/radius) fixed and only re-spans its sweep. Complex/self-intersecting
 * cases are out of scope for the MVP. An open polyline's free ends stay free —
 * only interior joints (and the wrap joint of a closed loop) heal.
 *
 * A degenerate (zero-length) neighbour has no direction to intersect against —
 * `healJoint` recovers it by snapping its shared endpoint onto the OTHER,
 * healthy edge's support instead, so a corner collapsed by a driven edge
 * passing through an invalid value (e.g. a link distance of 0) un-collapses
 * the moment that edge moves back to a valid position, rather than staying
 * frozen forever.
 */

import { type Vec2, add, clone, dot, normalize, scale, sub } from './vec2';
import { lineFromPoints, lineIntersection } from './line';
import {
  isArc,
  arcFromChord,
  lineCircleIntersections,
  circleCircleIntersections,
  sweepOnCircle,
} from './arc';
import type { Edge, SceneModel } from '../types';
import type { Writes } from '../modelWriter';

export const healCornersForEdge = (
  model: SceneModel,
  edges: Record<string, Edge>,
  movedEdgeId: string,
): Set<string> => {
  const changed = new Set<string>();
  const moved = edges[movedEdgeId];
  if (!moved || !moved.profileId) return changed;

  const profile = model.profiles[moved.profileId];
  if (!profile) return changed;
  const wraps = profile.type === 'closedProfile' || profile.closed === true;

  const ordered = profile.edgeIds;
  const idx = ordered.indexOf(movedEdgeId);
  if (idx === -1) return changed;

  const prevId = idx > 0 ? ordered[idx - 1] : wraps ? ordered[ordered.length - 1] : null;
  const nextId = idx < ordered.length - 1 ? ordered[idx + 1] : wraps ? ordered[0] : null;

  // Heal the shared vertex between `prev` and `moved` (moved.start).
  if (prevId) healJoint(edges, prevId, movedEdgeId, 'end', 'start', changed);
  // Heal the shared vertex between `moved` and `next` (moved.end).
  if (nextId) healJoint(edges, movedEdgeId, nextId, 'end', 'start', changed);

  return changed;
};

/**
 * {@link healCornersForEdge} through a writer (the commit's glue pass,
 * incremental scale stage 4). Healing writes only the moved edge and its two
 * profile neighbours, so those three are taken through `w.edit` first and the
 * in-place healer then runs on the writer's own copies.
 */
export const healCornersForEdgeW = (w: Writes, movedEdgeId: string): Set<string> => {
  const m = w.model;
  const moved = m.edges[movedEdgeId];
  if (!moved || !moved.profileId) return new Set();
  const profile = m.profiles[moved.profileId];
  if (!profile) return new Set();
  const wraps = profile.type === 'closedProfile' || profile.closed === true;
  const ordered = profile.edgeIds;
  const idx = ordered.indexOf(movedEdgeId);
  if (idx === -1) return new Set();
  const prevId = idx > 0 ? ordered[idx - 1] : wraps ? ordered[ordered.length - 1] : null;
  const nextId = idx < ordered.length - 1 ? ordered[idx + 1] : wraps ? ordered[0] : null;
  for (const id of [prevId, movedEdgeId, nextId]) if (id) w.edit('edges', id);
  return healCornersForEdge(w.model, w.model.edges, movedEdgeId);
};

/** Support geometry of an edge for intersection: its line, or its arc circle. */
type Support =
  | { kind: 'line'; p: Vec2; dir: Vec2 }
  | { kind: 'circle'; center: Vec2; radius: number };

const supportOf = (e: Edge): Support | null => {
  if (isArc(e.sweep)) {
    const g = arcFromChord(e.start, e.end, e.sweep);
    if (g) return { kind: 'circle', center: g.center, radius: g.radius };
  }
  const dir = normalize(sub(e.end, e.start));
  if (dir[0] === 0 && dir[1] === 0) return null; // degenerate (zero-length)
  return { kind: 'line', p: [e.start[0], e.start[1]], dir };
};

/** Nearest point on a support (its infinite line, or its full circle) to `p`. */
const projectOntoSupport = (sup: Support, p: Vec2): Vec2 => {
  if (sup.kind === 'line') {
    const rel = sub(p, sup.p);
    const t = dot(rel, sup.dir);
    return add(sup.p, scale(sup.dir, t));
  }
  const rel = sub(p, sup.center);
  const len = Math.hypot(rel[0], rel[1]);
  if (len < 1e-9) return [sup.center[0] + sup.radius, sup.center[1]]; // p sits at the centre — pick any point
  return add(sup.center, scale(rel, sup.radius / len));
};

/** Candidate corner points where two supports meet. */
const supportIntersections = (a: Support, b: Support): Vec2[] => {
  if (a.kind === 'line' && b.kind === 'line') {
    const hit = lineIntersection(lineFromPoints(a.p, [a.p[0] + a.dir[0], a.p[1] + a.dir[1]]), lineFromPoints(b.p, [b.p[0] + b.dir[0], b.p[1] + b.dir[1]]));
    return hit ? [hit] : [];
  }
  if (a.kind === 'line' && b.kind === 'circle') return lineCircleIntersections(a.p, a.dir, b.center, b.radius);
  if (a.kind === 'circle' && b.kind === 'line') return lineCircleIntersections(b.p, b.dir, a.center, a.radius);
  if (a.kind === 'circle' && b.kind === 'circle') return circleCircleIntersections(a.center, a.radius, b.center, b.radius);
  return [];
};

/**
 * Reconnect two edges that share a vertex by meeting their supports. `aField`/
 * `bField` name the endpoints that should coincide at the corner. Preserves the
 * exact line–line behaviour; arc-involving joints pick the intersection nearest
 * the drifted corner and re-span any trimmed arc on its fixed circle.
 */
const healJoint = (
  edges: Record<string, Edge>,
  aId: string,
  bId: string,
  aField: 'start' | 'end',
  bField: 'start' | 'end',
  changed: Set<string>,
): void => {
  const a = edges[aId];
  const b = edges[bId];
  if (!a || !b || aId === bId) return;

  const supA = supportOf(a);
  const supB = supportOf(b);

  // Both degenerate — no support to anchor a corner to; leave as-is.
  if (!supA && !supB) return;

  // Exactly one side is degenerate (zero-length): a normal line/line or
  // line/circle intersection is undefined without a direction on that side, so
  // the earlier code just bailed here — permanently, since a degenerate edge's
  // OWN direction can never recover on its own. That left a driven edge's
  // collapsed neighbours (e.g. a rectangle's top/bottom edges after its
  // trunk-radius link was driven through 0) frozen forever, even once the link
  // moved back to a valid, non-degenerate position (dev-note bug, 2026-07-14:
  // "setting a valid value does not reinstate correct geometry"). Recover by
  // snapping the degenerate edge's shared endpoint onto the HEALTHY side's
  // support — the healthy edge is authoritative, so this is the nearest valid
  // corner. Only the degenerate edge's named endpoint moves; the healthy edge
  // (already positioned by the link/offset that triggered this heal) is left
  // untouched. This is exactly enough to make it well-formed again — its OTHER
  // joint (this same edge, healed from its other neighbour) restores the rest.
  if (!supA || !supB) {
    const healthy = (supA ?? supB) as Support;
    const degenerate = supA ? { edge: b, field: bField } : { edge: a, field: aField };
    const corner = projectOntoSupport(healthy, degenerate.edge[degenerate.field]);
    setEndpoint(degenerate.edge, degenerate.field, corner);
    changed.add(degenerate.edge === a ? aId : bId);
    return;
  }

  const candidates = supportIntersections(supA, supB);
  if (candidates.length === 0) return; // parallel / non-intersecting — leave as-is

  // Pick the solution nearest where the corner currently sits (the two drifted
  // endpoints' midpoint) — the robust choice among 0/1/2 arc intersections.
  const ref: Vec2 = [(a[aField][0] + b[bField][0]) / 2, (a[aField][1] + b[bField][1]) / 2];
  let corner = candidates[0];
  let bestD = Infinity;
  for (const c of candidates) {
    const d = (c[0] - ref[0]) ** 2 + (c[1] - ref[1]) ** 2;
    if (d < bestD) {
      bestD = d;
      corner = c;
    }
  }

  setEndpoint(a, aField, corner);
  setEndpoint(b, bField, corner);
  changed.add(aId);
  changed.add(bId);
};

/**
 * Move an edge's endpoint to `corner`. For an arc, the corner lies on its
 * circle, so keep the circle fixed and re-span the sweep (radius/centre exact);
 * a straight edge just moves the endpoint.
 */
const setEndpoint = (e: Edge, field: 'start' | 'end', corner: Vec2): void => {
  if (isArc(e.sweep)) {
    const g = arcFromChord(e.start, e.end, e.sweep);
    e[field] = clone(corner);
    if (g) {
      const s = sweepOnCircle(g.center, e.start, e.end, e.sweep);
      if (isArc(s)) e.sweep = s;
      else delete e.sweep; // collapsed to a straight/degenerate span
    }
    return;
  }
  e[field] = clone(corner);
};
