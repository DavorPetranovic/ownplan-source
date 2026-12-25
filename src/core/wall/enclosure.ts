/**
 * Enclosed regions of a storey's walls (rooms, gap G10). The walls' resolved
 * bodies (junction cleanup applied, `resolveWallBands`) are unioned through the
 * `polygon-boolean-2d` slot; a room is a HOLE of that union: the area the
 * walls' inner faces close around. A wall standing free inside the hole (a
 * column or a short island) is cut out of it as a hole of the room; a stub
 * joined to the enclosing walls is part of the union, so the room outline
 * simply runs around it.
 *
 * Renovation: rooms describe a state of the building. A room that is being
 * demolished is bounded by the walls before the works (every wall except the
 * proposed ones); every other room by the walls after the works (every wall
 * except the demolished ones). See {@link roomWallPhase}.
 *
 * Pure and memoized per model (models are replaced on every commit; a storey's
 * union is also kept across models while its band pieces are, stage 8), so the
 * derived room boundary can be read on every render.
 */
import { LEVEL_0_ID, type Id, type RenovationStatus, type SceneModel, type Wall } from '../types';
import type { Vec2 } from '../geometry/vec2';
import type { MultiPoly, PolyWithHoles } from '../geometry/polyTypes';
import { pointInPolygon } from '../geometry/pointInPolygon';
import { signedPolygonArea } from '../geometry/polygon';
import { polyBool } from '../blocks/polygon-boolean-2d';
import { buildLevelIndex, isShownOnLevel } from '../model';
import { resolveWallBands } from './junctions';
import { isSealedTable } from '../deps/depsIndex';
import { freezeShared, registerPrune } from '../derived/cacheCare';

/** Why no enclosed region was found around a point. */
export type EnclosureReason = 'no-walls' | 'inside-wall' | 'not-enclosed' | 'engine-error';

export type EnclosureResult =
  | { ok: true; outer: Vec2[]; holes: Vec2[][] }
  | { ok: false; reason: EnclosureReason };

/** A short sentence for each refusal, for the status line. */
export const ENCLOSURE_REASON_TEXT: Record<EnclosureReason, string> = {
  'no-walls': 'No walls on this storey.',
  'inside-wall': 'The point is inside a wall.',
  'not-enclosed': 'The walls do not enclose this point.',
  'engine-error': 'The wall outlines could not be combined.',
};

/**
 * Which state of the building bounds a room: 'before' the works (existing and
 * demolished walls) or 'after' them (existing and proposed walls).
 */
export type RoomWallPhase = 'before' | 'after';

/** The phase a room of renovation status `status` is bounded in: demolished rooms 'before', the rest 'after'. */
export const roomWallPhase = (status: RenovationStatus | undefined): RoomWallPhase =>
  status === 'demolition' ? 'before' : 'after';

/** True when a wall of renovation status `status` stands in `phase`. */
const standsIn = (status: RenovationStatus | undefined, phase: RoomWallPhase): boolean =>
  phase === 'after' ? status !== 'demolition' : status !== 'proposed';

/**
 * The walls a room on `levelId` is bounded by: every wall shown on that
 * storey's plan that stands in `phase` (default 'after': demolished walls
 * bound nothing).
 */
export const storeyWalls = (model: SceneModel, levelId: Id, phase: RoomWallPhase = 'after'): Wall[] => {
  const index = buildLevelIndex(model);
  return Object.values(model.walls).filter((w) => isShownOnLevel(w, levelId, index) && standsIn(w.renovation, phase));
};

const cache = new WeakMap<SceneModel, Map<string, MultiPoly | null>>();

/**
 * The union of the resolved bodies of the walls on `levelId` standing in
 * `phase` (memoized per model). `[]` = no walls; `null` = the boolean engine failed.
 */
export const storeyWallUnion = (model: SceneModel, levelId: Id, phase: RoomWallPhase = 'after'): MultiPoly | null => {
  let perLevel = cache.get(model);
  if (!perLevel) {
    perLevel = new Map();
    cache.set(model, perLevel);
  }
  const key = `${levelId}|${phase}`;
  if (perLevel.has(key)) return perLevel.get(key)!;
  const out = unionAcrossModels(model, levelId, phase, key);
  perLevel.set(key, out);
  return out;
};

/**
 * Across models (incremental scale, stage 8): a storey's union is kept with
 * the ordered list of its walls' band pieces it was built from. The pieces
 * keep their identity while a wall's band is unchanged (junctions.ts keeps
 * unchanged bands), so a commit that leaves every band of the storey alone
 * reuses the union, and the rooms bounded by it keep their outlines. Only
 * for a sealed walls table; otherwise built as before.
 */
const unionCache = new Map<string, { sig: unknown[]; out: MultiPoly | null }>();

// Drop the storeys a new walls table no longer has walls on (derived/cacheCare.ts).
// A storey a wall shows on but is not hosted by keeps its entry while its level exists.
registerPrune({
  name: 'storey wall unions',
  table: (m) => m.walls,
  sweep: (m) => {
    const live = new Set<Id>([LEVEL_0_ID, ...Object.keys(m.levels ?? {})]);
    for (const key of [...unionCache.keys()]) if (!live.has(key.slice(0, key.lastIndexOf('|')))) unionCache.delete(key);
    for (const key of [...clusterCache.keys()]) if (!live.has(key.slice(0, key.lastIndexOf('|')))) clusterCache.delete(key);
  },
});

/** Storey unions built and reused across models (tests, probes). */
export const unionStats = { built: 0, reused: 0, clustersBuilt: 0, clustersReused: 0 };

/** Storey and phase keys held by the union cache (tests). */
export const unionCacheKeys = (): string[] => [...unionCache.keys()];

/** Forget the cross-model union cache (tests; a cold derive). */
export const clearUnionCache = (): void => {
  unionCache.clear();
  clusterCache.clear();
  unionStats.built = unionStats.reused = unionStats.clustersBuilt = unionStats.clustersReused = 0;
};

/**
 * A storey's wall pieces split into clusters (stage 17): pieces whose boxes
 * overlap or touch, transitively. Two clusters' boxes are apart, so no piece
 * of one meets a piece of another and the storey union is the clusters'
 * unions side by side. A free-standing wall inside a room lies inside the
 * box of the walls around it, so islands stay with their room's cluster.
 * Clusters come in the order of their first wall; pieces keep the storey's
 * wall order inside a cluster.
 */
interface Cluster {
  /** Wall id and band pieces, in storey order. */
  sig: unknown[];
  pieces: PolyWithHoles[];
}

const storeyClusters = (model: SceneModel, levelId: Id, phase: RoomWallPhase): Cluster[] => {
  const bands = resolveWallBands(model);
  const walls: { id: Id; polys: PolyWithHoles[] | undefined; box: [number, number, number, number] | null }[] = [];
  for (const w of storeyWalls(model, levelId, phase)) {
    const polys = bands.get(w.id)?.polys;
    let box: [number, number, number, number] | null = null;
    for (const p of polys ?? []) {
      if (p.outer.length < 3) continue;
      for (const q of p.outer) {
        if (!box) box = [q[0], q[1], q[0], q[1]];
        else {
          if (q[0] < box[0]) box[0] = q[0];
          if (q[1] < box[1]) box[1] = q[1];
          if (q[0] > box[2]) box[2] = q[0];
          if (q[1] > box[3]) box[3] = q[1];
        }
      }
    }
    walls.push({ id: w.id, polys, box });
  }
  // Union-find over overlapping boxes (sweep along x).
  const parent = walls.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  const EPS = 1e-6;
  const order = walls.map((_, i) => i).filter((i) => walls[i].box).sort((a, b) => walls[a].box![0] - walls[b].box![0]);
  for (let a = 0; a < order.length; a++) {
    const A = walls[order[a]].box!;
    for (let b = a + 1; b < order.length; b++) {
      const B = walls[order[b]].box!;
      if (B[0] > A[2] + EPS) break;
      if (B[1] <= A[3] + EPS && A[1] <= B[3] + EPS) {
        const ra = find(order[a]);
        const rb = find(order[b]);
        if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
      }
    }
  }
  const byRoot = new Map<number, Cluster>();
  const out: Cluster[] = [];
  walls.forEach((w, i) => {
    if (!w.box) return;
    const r = find(i);
    let c = byRoot.get(r);
    if (!c) {
      c = { sig: [], pieces: [] };
      byRoot.set(r, c);
      out.push(c);
    }
    c.sig.push(w.id, w.polys);
    for (const p of w.polys!) if (p.outer.length >= 3) c.pieces.push(p);
  });
  return out;
};

/** The union of one cluster's pieces, folded in order as the storey union always was. Null: the engine failed. */
const unionPieces = (pieces: PolyWithHoles[]): MultiPoly | null => {
  let acc: MultiPoly = [];
  for (const p of pieces) {
    if (acc.length === 0) {
      acc = [{ outer: p.outer.map((q): Vec2 => [q[0], q[1]]), holes: p.holes.map((h) => h.map((q): Vec2 => [q[0], q[1]])) }];
      continue;
    }
    const r = polyBool('union', acc, [p]);
    if (!r.ok) return null;
    acc = r.value;
  }
  return acc;
};

/** Cluster unions kept across models, per storey key and cluster signature (stage 17). */
const clusterCache = new Map<string, Map<string, { sig: unknown[]; out: MultiPoly | null }>>();

const unionAcrossModels = (model: SceneModel, levelId: Id, phase: RoomWallPhase, key: string): MultiPoly | null => {
  if (!isSealedTable(model.walls)) return buildStoreyUnion(model, levelId, phase);
  const bands = resolveWallBands(model);
  const sig: unknown[] = [];
  for (const w of storeyWalls(model, levelId, phase)) sig.push(w.id, bands.get(w.id)?.polys);
  const hit = unionCache.get(key);
  if (hit && hit.sig.length === sig.length && hit.sig.every((x, i) => x === sig[i])) {
    unionStats.reused++;
    return hit.out;
  }
  // Rebuild only the clusters whose walls or pieces changed; reuse the rest.
  const prev = clusterCache.get(key) ?? new Map<string, { sig: unknown[]; out: MultiPoly | null }>();
  const next = new Map<string, { sig: unknown[]; out: MultiPoly | null }>();
  const parts: MultiPoly = [];
  let failed = false;
  for (const c of storeyClusters(model, levelId, phase)) {
    const ck = c.sig.filter((_, i) => i % 2 === 0).join('|');
    const had = prev.get(ck);
    let out: MultiPoly | null;
    if (had && had.sig.length === c.sig.length && had.sig.every((x, i) => x === c.sig[i])) {
      out = had.out;
      unionStats.clustersReused++;
    } else {
      out = freezeShared(unionPieces(c.pieces));
      unionStats.clustersBuilt++;
    }
    next.set(ck, { sig: c.sig, out });
    if (out === null) failed = true;
    else parts.push(...out);
  }
  clusterCache.set(key, next);
  const out = failed ? null : freezeShared(parts);
  unionCache.set(key, { sig, out });
  unionStats.built++;
  return out;
};

/**
 * The union built afresh (the oracle; also the path for an unsealed walls
 * table): each cluster folded on its own, the clusters side by side.
 */
export const buildStoreyUnion = (model: SceneModel, levelId: Id, phase: RoomWallPhase = 'after'): MultiPoly | null => {
  const out: MultiPoly = [];
  for (const c of storeyClusters(model, levelId, phase)) {
    const u = unionPieces(c.pieces);
    if (u === null) return null;
    out.push(...u);
  }
  return out;
};

/**
 * The storey union as it was built before stage 17: every piece of the storey
 * folded into one accumulator in wall order (quadratic in the storey's walls).
 * Kept as the reference the clustered union is tested against.
 */
export const buildStoreyUnionSequential = (model: SceneModel, levelId: Id, phase: RoomWallPhase = 'after'): MultiPoly | null => {
  const bands = resolveWallBands(model);
  const pieces: PolyWithHoles[] = [];
  for (const w of storeyWalls(model, levelId, phase)) for (const p of bands.get(w.id)?.polys ?? []) if (p.outer.length >= 3) pieces.push(p);
  return unionPieces(pieces);
};

const area = (ring: Vec2[]): number => Math.abs(signedPolygonArea(ring));

/** Ring with the requested winding (CCW = true). */
const wound = (ring: Vec2[], ccw: boolean): Vec2[] => {
  const r = ring.map((p): Vec2 => [p[0], p[1]]);
  return signedPolygonArea(r) > 0 === ccw ? r : r.reverse();
};

const inPiece = (p: Vec2, piece: PolyWithHoles): boolean =>
  pointInPolygon(p, piece.outer) && !piece.holes.some((h) => pointInPolygon(p, h));

/**
 * The region the walls of storey `levelId` enclose around `point`, bounded by
 * the walls' inner faces: outer ring CCW, holes (free-standing walls inside
 * the room) CW. Only the walls standing in `phase` bound it. Refuses with a reason when the point is inside a wall, or the
 * walls leave it open to the outside.
 */
export const enclosedRegionAt = (
  model: SceneModel,
  levelId: Id,
  point: Vec2,
  phase: RoomWallPhase = 'after',
  /** The storey union to use (default: the cached one; the oracle passes a fresh build). */
  unionOf: (model: SceneModel, levelId: Id, phase: RoomWallPhase) => MultiPoly | null = storeyWallUnion,
): EnclosureResult => {
  const union = unionOf(model, levelId, phase);
  if (union === null) return { ok: false, reason: 'engine-error' };
  if (union.length === 0) return { ok: false, reason: 'no-walls' };
  if (union.some((piece) => inPiece(point, piece))) return { ok: false, reason: 'inside-wall' };

  // The smallest union hole around the point: the walls' inner faces. (A
  // larger hole around it belongs to an outer ring of walls; the walls in
  // between form their own union piece inside that hole.)
  let hole: Vec2[] | null = null;
  let holeArea = Infinity;
  for (const piece of union) {
    for (const h of piece.holes) {
      if (!pointInPolygon(point, h)) continue;
      const a = area(h);
      if (a < holeArea) {
        hole = h;
        holeArea = a;
      }
    }
  }
  if (!hole) return { ok: false, reason: 'not-enclosed' };

  // Union pieces standing inside the hole (free walls, columns of wall) are
  // islands: the room runs around them.
  const islands = union.filter((piece) => {
    const a = area(piece.outer);
    return a < holeArea && piece.outer.every((q) => pointInPolygon(q, hole!));
  });
  if (islands.length === 0) return { ok: true, outer: wound(hole, true), holes: [] };
  const r = polyBool('difference', [{ outer: hole, holes: [] }], islands.map((i) => ({ outer: i.outer, holes: [] })));
  if (!r.ok) return { ok: false, reason: 'engine-error' };
  const piece = r.value.find((q) => inPiece(point, q));
  if (!piece) return { ok: false, reason: 'not-enclosed' };
  return { ok: true, outer: wound(piece.outer, true), holes: piece.holes.map((h) => wound(h, false)) };
};
