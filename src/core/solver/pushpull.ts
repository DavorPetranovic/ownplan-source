/**
 * Push-pull command (core).
 *
 * Moves an edge perpendicular to its own direction. When the edge is one of
 * several collinear segments (e.g. a split wall face), pushing it detaches it
 * from its in-line siblings and a perpendicular **connector** edge is inserted
 * to keep the profile closed — the boundary jogs out and back. Where the edge
 * instead meets a real corner, the corner simply follows (shared-vertex move),
 * so no connector is needed there.
 *
 * Dependent profiles follow: re-resolving moves each linked face to the offset,
 * and the jog connector is mirrored onto the dependent profile. When the two
 * faces the connector bridges share the same offset link (same parameter +
 * side) — the normal wall case — the dependent connector is created as a
 * **linked offset** of the outer connector, inheriting that parameter, so the
 * return wall has proper thickness and miters via the existing corner healing.
 * When they don't share one, the dependent connector is left flat (collinear)
 * and reported as `pending` for the caller to resolve interactively.
 *
 * All connectors are concrete topology created here (not in the geometry
 * solver), so the resolver stays geometry-only and ids stay stable.
 */

import {
  type SceneModel,
  type Edge,
  type Id,
  type ParallelOffsetLink,
  type OffsetSide,
  LEVEL_0_ID,
} from '../types';
import { wallNodeEnds } from '../wall/segments';
import {
  type Vec2,
  sub,
  add,
  scale,
  normalize,
  normalLeft,
  cross,
  equals,
  clone,
} from '../geometry/vec2';
import { lineFromPoints, lineIntersection } from '../geometry/line';
import { makeId, coincidentEndpoints, linkDistance } from '../model';
import { resolveModel } from './resolve';

/** Tolerance (mm) below which a joint counts as closed (no gap to bridge). */
const GAP_EPS = 1e-4;

const dirOf = (e: Edge): Vec2 => sub(e.end, e.start);

/** A jog connector the caller may need to resolve (link to a parameter). */
export interface JogConnector {
  /** The unlinked inner (dependent) connector edge awaiting a parameter. */
  innerConnectorId: Id;
  /** The outer connector it should offset from. */
  outerConnectorId: Id;
  /** Side of the outer→inner offset (toward the bay interior). */
  side: OffsetSide;
}

export interface PushPullResult {
  model: SceneModel;
  /** Jog connectors whose neighbours share no common link — need a user choice. */
  pending: JogConnector[];
}

/** True when two edges sharing a vertex continue the same straight line. */
const collinear = (a: Edge, b: Edge, eps = 1e-6): boolean => {
  const da = dirOf(a);
  const db = dirOf(b);
  const la = Math.hypot(da[0], da[1]);
  const lb = Math.hypot(db[0], db[1]);
  if (la === 0 || lb === 0) return false;
  return Math.abs(cross(da, db)) / (la * lb) < eps;
};

/**
 * The **parallel-offset** link whose reference edge is `edgeId`, if any. The
 * push-pull jog/notch logic only understands parallel wall offsets, so rigid
 * links are ignored here (a rigidly-linked face just flat-bridges).
 */
const referenceLink = (m: SceneModel, edgeId: Id): ParallelOffsetLink | undefined =>
  Object.values(m.links).find(
    (l): l is ParallelOffsetLink => l.type === 'parallelOffset' && l.referenceEdgeId === edgeId,
  );

/** True when two offset links share the same side and effective distance/param. */
const sameOffset = (m: SceneModel, a: ParallelOffsetLink, b: ParallelOffsetLink): boolean => {
  if (a.side !== b.side) return false;
  const pa = a.distanceParameterId ?? null;
  const pb = b.distanceParameterId ?? null;
  if (pa !== pb) return false;
  if (pa) return true; // same parameter
  return Math.abs(linkDistance(m, a) - linkDistance(m, b)) < 1e-6;
};

interface OuterJog {
  connectorId: Id;
  /** Reference edges the connector bridges, in loop order (refA → conn → refB). */
  refA: Id;
  refB: Id;
}

interface LoopContext {
  prev: Edge | null;
  next: Edge | null;
  profileId: Id | null;
}

/** Previous/next edges of `edge` within its closed profile loop. */
const loopContext = (m: SceneModel, edge: Edge): LoopContext => {
  if (!edge.profileId) return { prev: null, next: null, profileId: null };
  const profile = m.profiles[edge.profileId];
  if (!profile) return { prev: null, next: null, profileId: null };
  const ids = profile.edgeIds;
  const i = ids.indexOf(edge.id);
  if (i < 0) return { prev: null, next: null, profileId: edge.profileId };
  const n = ids.length;
  return {
    prev: m.edges[ids[(i - 1 + n) % n]] ?? null,
    next: m.edges[ids[(i + 1) % n]] ?? null,
    profileId: edge.profileId,
  };
};

/** Move every edge endpoint coincident with `from` to `to` (shared corner). */
const moveCornerVertex = (m: SceneModel, from: Vec2, to: Vec2): void => {
  for (const ref of coincidentEndpoints(m, from)) {
    m.edges[ref.edgeId][ref.field] = clone(to);
  }
};

/**
 * Translate `edgeId` by `delta`, detaching it from any collinear loop sibling
 * and inserting a connector there. Corner neighbours follow the shared vertex.
 * Returns the connectors created (with the reference edges they bridge).
 * Mutates `m`.
 */
const detachAndMove = (m: SceneModel, edgeId: Id, delta: Vec2): OuterJog[] => {
  const T = m.edges[edgeId];
  if (!T) return [];
  const { prev, next, profileId } = loopContext(m, T);

  const startCollinear = !!prev && collinear(prev, T);
  const endCollinear = !!next && collinear(next, T);

  const oldStart = clone(T.start);
  const oldEnd = clone(T.end);
  // T's offset support line (parallel to T, moved by `delta`). A perpendicular
  // translate is the fallback for free / collinear ends.
  const offStart = add(oldStart, delta);
  const offEnd = add(oldEnd, delta);
  const offLine = lineFromPoints(offStart, offEnd);
  // A **corner** end slides along its neighbour's line rather than translating
  // perpendicular, so the neighbour keeps its direction and only changes length
  // (the endpoint lands where the offset line crosses the neighbour). At a right
  // angle this is identical to the perpendicular move.
  const slideOnto = (neighbour: Edge, fallback: Vec2): Vec2 =>
    lineIntersection(offLine, lineFromPoints(neighbour.start, neighbour.end)) ?? fallback;
  const newStart = prev && !startCollinear ? slideOnto(prev, offStart) : offStart;
  const newEnd = next && !endCollinear ? slideOnto(next, offEnd) : offEnd;

  // Corner ends: drag the shared vertex (and everything meeting it) along.
  // Do this before moving T so its old endpoints still identify the corners.
  if (prev && !startCollinear) moveCornerVertex(m, oldStart, newStart);
  if (next && !endCollinear) moveCornerVertex(m, oldEnd, newEnd);

  T.start = newStart;
  T.end = newEnd;

  if (!profileId) return [];
  const profile = m.profiles[profileId];
  if (!profile) return [];

  // Build connectors for the collinear (now detached) ends and splice them
  // around T in the loop: prev → [startConn] → T → [endConn] → next.
  const jogs: OuterJog[] = [];
  let startConnId: Id | null = null;
  let endConnId: Id | null = null;
  if (startCollinear && prev) {
    startConnId = makeId('edge');
    m.edges[startConnId] = { id: startConnId, start: clone(oldStart), end: clone(newStart), profileId };
    jogs.push({ connectorId: startConnId, refA: prev.id, refB: edgeId });
  }
  if (endCollinear && next) {
    endConnId = makeId('edge');
    m.edges[endConnId] = { id: endConnId, start: clone(newEnd), end: clone(oldEnd), profileId };
    jogs.push({ connectorId: endConnId, refA: edgeId, refB: next.id });
  }
  if (startConnId || endConnId) {
    const out: Id[] = [];
    for (const id of profile.edgeIds) {
      if (id === edgeId) {
        if (startConnId) out.push(startConnId);
        out.push(edgeId);
        if (endConnId) out.push(endConnId);
      } else {
        out.push(id);
      }
    }
    profile.edgeIds = out;
  }
  return jogs;
};

/**
 * Insert a connector edge bridging `aId.end → bId.start` immediately after `aId`
 * in its profile loop. Returns the new connector id (or null if not possible).
 */
const insertConnectorAfter = (m: SceneModel, aId: Id, bId: Id): Id | null => {
  const a = m.edges[aId];
  const b = m.edges[bId];
  if (!a || !b || !a.profileId) return null;
  const profile = m.profiles[a.profileId];
  if (!profile) return null;
  const i = profile.edgeIds.indexOf(aId);
  if (i < 0) return null;
  const id = makeId('edge');
  m.edges[id] = { id, start: clone(a.end), end: clone(b.start), profileId: a.profileId };
  profile.edgeIds = [...profile.edgeIds.slice(0, i + 1), id, ...profile.edgeIds.slice(i + 1)];
  return id;
};

/**
 * Bridge any remaining gaps in closed profiles with flat connector edges. Run
 * as a safety net after the jog connectors are placed; only gaps with no linked
 * counterpart remain. Idempotent. Mutates `m`.
 */
export const closeProfileGaps = (m: SceneModel): SceneModel => {
  for (const profile of Object.values(m.profiles)) {
    if (profile.type !== 'closedProfile') continue;
    const ids = profile.edgeIds;
    if (ids.length < 2) continue;
    const out: Id[] = [];
    for (let i = 0; i < ids.length; i++) {
      const cur = m.edges[ids[i]];
      out.push(ids[i]);
      if (!cur) continue;
      const nxt = m.edges[ids[(i + 1) % ids.length]];
      if (!nxt) continue;
      if (!equals(cur.end, nxt.start, GAP_EPS)) {
        const id = makeId('edge');
        m.edges[id] = { id, start: clone(cur.end), end: clone(nxt.start), profileId: profile.id };
        out.push(id);
      }
    }
    profile.edgeIds = out;
  }
  return m;
};

/**
 * Push-pull `edgeId` perpendicular to its direction by `distance` (signed:
 * positive follows the edge's left normal). Returns a new, resolved model plus
 * any jog connectors that need an interactive parameter choice (see
 * `JogConnector`). Mutates the passed model.
 */
export const pushPullEdge = (m: SceneModel, edgeId: Id, distance: number): PushPullResult => {
  const T = m.edges[edgeId];
  if (!T) return { model: m, pending: [] };
  const dir = normalize(dirOf(T));
  if (dir[0] === 0 && dir[1] === 0) return { model: m, pending: [] };
  const delta = scale(normalLeft(dir), distance);

  const jogs = detachAndMove(m, edgeId, delta);

  // Resolve so linked faces follow the offset before we mirror the jogs.
  let model = resolveModel(m);

  const linkT = referenceLink(model, edgeId);

  // Cull self-intersecting inner notches: a middle push (both ends collinear)
  // whose width can't absorb the offset on both sides would invert the notch.
  const offset = linkT ? linkDistance(model, linkT) : 0;
  const width = Math.hypot(T.end[0] - T.start[0], T.end[1] - T.start[1]);
  const notchInverts = jogs.length === 2 && width <= 2 * offset + GAP_EPS;

  const pending: JogConnector[] = [];

  if (!notchInverts) {
    for (const jog of jogs) {
      const linkA = referenceLink(model, jog.refA);
      const linkB = referenceLink(model, jog.refB);
      if (!linkA || !linkB) continue; // a bridged face has no dependent → flat bridge
      const DA = linkA.dependentEdgeId;
      const DB = linkB.dependentEdgeId;
      const innerId = insertConnectorAfter(model, DA, DB);
      if (!innerId) continue;
      // The interior side is uniform across a consistently-wound loop, so the
      // connector offsets to the same side its neighbouring faces do. The
      // connector is spliced into the loop in traversal order, so this holds at
      // reflex jogs too — unlike a local midpoint test, which can flip there.
      const side = linkA.side;
      if (sameOffset(model, linkA, linkB)) {
        // Auto-link: inner connector becomes a linked offset of the outer one.
        const id = makeId('link');
        model.links[id] = {
          id,
          type: 'parallelOffset',
          referenceEdgeId: jog.connectorId,
          dependentEdgeId: innerId,
          side,
          ...(linkA.distanceParameterId
            ? { distanceParameterId: linkA.distanceParameterId }
            : { distance: linkDistance(model, linkA) }),
        };
      } else {
        // Ambiguous: leave flat, report for an interactive parameter choice.
        pending.push({ innerConnectorId: innerId, outerConnectorId: jog.connectorId, side });
      }
    }
  }

  // Flat-bridge anything still open (corner sides, unlinked faces, culled notch).
  closeProfileGaps(model);
  // Re-resolve to offset + miter the freshly linked inner connectors.
  model = resolveModel(model);
  return { model, pending };
};

/**
 * Push-pull one baseline run of a wall: translate `baseline[segIndex]` and
 * `baseline[segIndex + 1]` perpendicular to the run by `distance` (signed,
 * positive = the run's left normal). Because the two end vertices are shared
 * with the neighbouring runs (of the same wall, or since v77 the walls whose
 * ends sit on them), those runs **stretch** to stay connected (the
 * polyline analogue of an edge push-pull) and the body re-derives. A wall has no
 * loose edges or profile, so none of the `pushPullEdge` connector machinery
 * applies — this is just a vertex move. Mutates `m`; returns it. Glue follows
 * for free (the moved points are `wallVertex` anchors) once `commit` resolves.
 */
/**
 * Push-pull one segment of a terrain's boundary (or of a hole rim, when `hole`
 * names one): the segment slides perpendicular by `distance` and its two
 * endpoints ride along the neighbouring segments' support lines, so the corners
 * stay closed — the closed-ring analogue of {@link pushPullWallSegment}. Each
 * endpoint keeps its own elevation (Z). Mutates `m`; returns it.
 */
export const pushPullTerrainBoundary = (
  m: SceneModel,
  terrainId: Id,
  segIndex: number,
  distance: number,
  hole?: number,
): SceneModel => {
  const t = m.terrains[terrainId];
  const ring = hole !== undefined ? t?.holes?.[hole] : t?.boundary;
  if (!ring || ring.length < 3) return m;
  const n = ring.length;
  const i = segIndex % n;
  const j = (i + 1) % n;
  const a: Vec2 = [ring[i][0], ring[i][1]];
  const b: Vec2 = [ring[j][0], ring[j][1]];
  const dir = normalize(sub(b, a));
  if (dir[0] === 0 && dir[1] === 0) return m;
  const delta = scale(normalLeft(dir), distance);
  const offA = add(a, delta);
  const offB = add(b, delta);
  const offLine = lineFromPoints(offA, offB);
  // Closed ring: both endpoints always have a neighbour segment to slide along
  // (prev: i-1 → i, next: j → j+1); parallel neighbours fall back to the plain
  // perpendicular offset.
  const prev: Vec2 = [ring[(i - 1 + n) % n][0], ring[(i - 1 + n) % n][1]];
  const next: Vec2 = [ring[(j + 1) % n][0], ring[(j + 1) % n][1]];
  const newA = lineIntersection(offLine, lineFromPoints(prev, a)) ?? offA;
  const newB = lineIntersection(offLine, lineFromPoints(b, next)) ?? offB;
  ring[i] = [newA[0], newA[1], ring[i][2]];
  ring[j] = [newB[0], newB[1], ring[j][2]];
  return m;
};

/**
 * A neighbour run carries a pushed node only when it is at least this far off
 * the pushed run's direction (sine of the angle, about 7 degrees): the node
 * moves by distance / sin along it, so at most 8 times the push (the wall
 * resolver's miter limit). A flatter neighbour lets the node offset straight.
 */
const SLIDE_MIN_SIN = 1 / 8;

export const pushPullWallSegment = (
  m: SceneModel,
  wallId: Id,
  segIndex: number,
  distance: number,
): SceneModel => {
  const w = m.walls[wallId];
  if (!w) return m;
  const a = w.baseline[segIndex];
  const b = w.baseline[segIndex + 1];
  if (!a || !b) return m;
  const dir = normalize(sub(b, a));
  if (dir[0] === 0 && dir[1] === 0) return m;
  const delta = scale(normalLeft(dir), distance);
  // The run's offset support line (parallel, moved by `delta`).
  const offA = add(a, delta);
  const offB = add(b, delta);
  const offLine = lineFromPoints(offA, offB);
  // Each shared endpoint slides along its neighbour run — keeping that run's
  // direction, only its length changes — landing where the offset line crosses
  // it. A free end (no neighbour) just offsets perpendicular.
  // Since v77 a neighbour run is usually another wall whose end sits on the
  // node: it slides along that wall the same way, and every wall end on the
  // node follows (the node drag rule), so joined walls stay joined.
  const level = w.levelId ?? LEVEL_0_ID;
  const nodeEnds = (p: Vec2, index: number) =>
    wallNodeEnds(m, p, level).filter((e) => !(e.wallId === wallId && e.index === index));
  const farOf = (e: { wallId: Id; index: number }): Vec2 | null => {
    const ow = m.walls[e.wallId];
    if (!ow) return null;
    const q = ow.baseline[e.index === 0 ? 1 : ow.baseline.length - 2];
    return q ? [q[0], q[1]] : null;
  };
  // Where a neighbour carries the node: on the offset line, along the neighbour.
  // A nearly parallel neighbour cannot: the node would shoot out by
  // distance / sin(angle), so below SLIDE_MIN_SIN it does not count.
  const carry = (far: Vec2, node: Vec2): { hit: Vec2; sin: number } | null => {
    const nd = normalize(sub(node, far));
    const sin = Math.abs(cross(dir, nd));
    if (sin < SLIDE_MIN_SIN) return null;
    const hit = lineIntersection(offLine, lineFromPoints(far, node));
    return hit ? { hit, sin } : null;
  };
  // The neighbour most across the offset line carries the node (with several
  // walls on it, the best-conditioned one, never one nearly in line).
  const slide = (node: Vec2, fallback: Vec2, fars: (Vec2 | null)[]): Vec2 => {
    let best: { hit: Vec2; sin: number } | null = null;
    for (const far of fars) {
      const c = far ? carry(far, node) : null;
      if (c && (!best || c.sin > best.sin)) best = c;
    }
    return best ? best.hit : fallback;
  };
  const prev = segIndex > 0 ? w.baseline[segIndex - 1] : null;
  const next = segIndex + 2 < w.baseline.length ? w.baseline[segIndex + 2] : null;
  const endsA = segIndex === 0 ? nodeEnds(a, segIndex) : [];
  const endsB = segIndex + 2 === w.baseline.length ? nodeEnds(b, segIndex + 1) : [];
  const newA = slide(a, offA, prev ? [[prev[0], prev[1]]] : endsA.map(farOf));
  const newB = slide(b, offB, next ? [[next[0], next[1]]] : endsB.map(farOf));
  w.baseline[segIndex] = [newA[0], newA[1]];
  w.baseline[segIndex + 1] = [newB[0], newB[1]];
  for (const e of endsA) m.walls[e.wallId].baseline[e.index] = [newA[0], newA[1]];
  for (const e of endsB) m.walls[e.wallId].baseline[e.index] = [newB[0], newB[1]];
  return m;
};
