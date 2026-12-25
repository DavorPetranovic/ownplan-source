/**
 * Rooms (v85, gap G10): create, edit, derive the outline, tag text and the
 * room schedule rows. React-free; the store, renderers, picking and both print
 * emitters read rooms through these helpers only.
 *
 * Boundary rule: a room with a `seed` is wall-bound. Its outline is derived on
 * read: the region the storey's walls enclose around the seed
 * (`enclosedRegionAt`, memoized per model), so it follows every wall edit with
 * no stored state to refresh. When the walls no longer enclose the seed (a wall
 * deleted, the seed now inside a wall) the room falls back to its stored
 * `boundary` and reports `source: 'kept'`; a wall edit near the room stores the
 * outline its walls enclosed before the edit there ({@link keepRoomOutlinesW}),
 * so it is the last one the walls enclosed. A room without a seed is drawn: its
 * stored outline is the outline. Demolished walls bound only demolished rooms
 * (`roomWallPhase`).
 */
import { readSnapshot } from './cloneData';
import { LEVEL_0_ID, type Id, type Room, type RoomFinishes, type SceneModel, type RenovationStatus, type Wall } from './types';
import type { Vec2 } from './geometry/vec2';
import { pointInPolygon } from './geometry/pointInPolygon';
import { polygonCentroid, signedPolygonArea } from './geometry/polygon';
import { makeId, orderedLevels, wallThickness } from './model';
import { wallOutline } from './wall/outline';
import { sameModelData } from './changeSet';
import type { Writes } from './modelWriter';
import { enclosedRegionAt, roomWallPhase, storeyWallUnion, storeyWalls, type RoomWallPhase } from './wall/enclosure';
import { isSealedTable } from './deps/depsIndex';
import { sameValue } from './sameValue';
import { freezeShared, registerPrune } from './derived/cacheCare';
import { resolveWallBands, type ResolvedBand } from './wall/junctions';
import { boundsIntersect, boundsOfPoints, expandBounds, type Bounds } from './spatial/grid';

/** Smallest room outline area accepted (mm2): 0.01 m2. */
export const MIN_ROOM_AREA = 1e4;

/** Where a room's outline came from on this read. */
export type RoomBoundarySource = 'walls' | 'drawn' | 'kept';

export interface ResolvedRoomBoundary {
  outer: Vec2[];
  holes: Vec2[][];
  source: RoomBoundarySource;
}

export const roomsOf = (m: Pick<SceneModel, 'rooms'>): Room[] => Object.values(m.rooms ?? {});

/** The storey a room belongs to (absent = the ground level). */
export const roomLevelId = (r: Pick<Room, 'levelId'>): Id => r.levelId ?? LEVEL_0_ID;

const copyRing = (ring: Vec2[]): Vec2[] => ring.map((p): Vec2 => [p[0], p[1]]);

const cache = new WeakMap<SceneModel, Map<Id, { rec: Room; out: ResolvedRoomBoundary }>>();

/** The room's outline on this model (see the module doc), memoized per model. */
export const resolveRoomBoundary = (m: SceneModel, r: Room): ResolvedRoomBoundary => {
  let per = cache.get(m);
  if (!per) {
    per = new Map();
    cache.set(m, per);
  }
  const hit = per.get(r.id);
  if (hit && hit.rec === r) return hit.out;
  const own = m.rooms?.[r.id] === r;
  const out = own && isSealedTable(m.rooms) && isSealedTable(m.walls) ? boundaryAcrossModels(m, r) : computeRoomBoundary(m, r);
  if (own) per.set(r.id, { rec: r, out });
  return out;
};

/** A room's outline from the model; the oracle passes `unionOf` building the storey union afresh. */
export const computeRoomBoundary = (m: SceneModel, r: Room, unionOf?: Parameters<typeof enclosedRegionAt>[4]): ResolvedRoomBoundary => {
  if (r.seed) {
    const found = enclosedRegionAt(m, roomLevelId(r), r.seed, roomWallPhase(r.renovation), unionOf);
    return found.ok
      ? { outer: found.outer, holes: found.holes, source: 'walls' }
      : { outer: r.boundary, holes: r.holes ?? [], source: 'kept' };
  }
  return { outer: r.boundary, holes: r.holes ?? [], source: 'drawn' };
};

/**
 * Across models (incremental scale, stage 8): a room's outline reads its own
 * record and, when wall-bound, its storey's wall union (enclosure.ts, kept
 * across models while the storey's bands are). Both compare by identity, so
 * a commit that touches neither keeps the outline object; an equal recompute
 * keeps the old object too. Only for sealed rooms and walls tables.
 */
const roomCache = new Map<Id, { rec: Room; union: unknown; out: ResolvedRoomBoundary }>();

// Drop the rooms a new rooms table no longer has (derived/cacheCare.ts).
registerPrune({
  name: 'room boundaries',
  table: (m) => m.rooms,
  sweep: (m) => {
    for (const id of [...roomCache.keys()]) if (!m.rooms || !Object.prototype.hasOwnProperty.call(m.rooms, id)) roomCache.delete(id);
  },
});

/** Room outlines computed and reused across models (tests, probes). */
export const roomStats = { computed: 0, reused: 0 };

/** Rooms held by the room cache (tests). */
export const roomCacheKeys = (): Id[] => [...roomCache.keys()];

/** Forget the cross-model room cache (tests; a cold derive). */
export const clearRoomCache = (): void => {
  roomCache.clear();
  roomStats.computed = roomStats.reused = 0;
};

const boundaryAcrossModels = (m: SceneModel, r: Room): ResolvedRoomBoundary => {
  const union = r.seed ? storeyWallUnion(m, roomLevelId(r), roomWallPhase(r.renovation)) : undefined;
  const hit = roomCache.get(r.id);
  if (hit && hit.rec === r && hit.union === union) {
    roomStats.reused++;
    return hit.out;
  }
  let out = computeRoomBoundary(m, r);
  if (hit && sameValue(hit.out, out)) out = hit.out;
  else freezeShared(out);
  roomCache.set(r.id, { rec: r, union, out });
  roomStats.computed++;
  return out;
};

/** Room area (mm2): outline minus holes. */
export const roomAreaMm2 = (m: SceneModel, r: Room): number => {
  const b = resolveRoomBoundary(m, r);
  return Math.max(0, Math.abs(signedPolygonArea(b.outer)) - b.holes.reduce((s, h) => s + Math.abs(signedPolygonArea(h)), 0));
};

/** Why a room's area needs a look: its walls are open, or another room stands in the same region. */
export type RoomConflict = 'not enclosed' | 'shared region';

/** Wall-bound rooms by storey and wall phase, in table order. */
const boundRooms = (m: SceneModel): Map<string, Room[]> => {
  const table = m.rooms ?? {};
  const hit = boundCache.get(table);
  if (hit) return hit;
  const out = new Map<string, Room[]>();
  for (const r of Object.values(table)) {
    if (!r.seed) continue;
    const key = boundKey(r);
    const list = out.get(key);
    if (list) list.push(r);
    else out.set(key, [r]);
  }
  if (isSealedTable(table)) boundCache.set(table, out);
  return out;
};
const boundCache = new WeakMap<object, Map<string, Room[]>>();
const boundKey = (r: Room): string => `${roomLevelId(r)}|${roomWallPhase(r.renovation)}`;

/**
 * The other wall-bound rooms standing in `r`'s region: each one's seed inside
 * the other's outline. With the wall between two rooms gone, both resolve to
 * the one region.
 */
const roomsSharingRegion = (m: SceneModel, r: Room): Room[] => {
  if (!r.seed) return [];
  const list = boundRooms(m).get(boundKey(r)) ?? [];
  const box = boundsOfPoints(resolveRoomBoundary(m, r).outer);
  return list.filter((o) => {
    if (o.id === r.id) return false;
    if (!boundsIntersect(boundsOfPoints([o.seed!]), box)) return false;
    return pointInRoom(m, r, o.seed!) && pointInRoom(m, o, r.seed!);
  });
};

/** A room's conflict, and whether its area counts (rooms sharing a region count it once, on the first). */
interface RoomStanding {
  conflict: RoomConflict | null;
  counted: boolean;
}
const CLEAR: RoomStanding = { conflict: null, counted: true };

/** Memoized per published model (a tag and a schedule row ask for the same room). */
const standingCache = new WeakMap<SceneModel, Map<Id, RoomStanding>>();

const roomStanding = (m: SceneModel, r: Room): RoomStanding => {
  if (!r.seed) return CLEAR;
  const memo = m.rooms?.[r.id] === r && isSealedTable(m.rooms) && isSealedTable(m.walls);
  let per = memo ? standingCache.get(m) : undefined;
  const hit = per?.get(r.id);
  if (hit) return hit;
  const out = computeStanding(m, r);
  if (memo) {
    if (!per) standingCache.set(m, (per = new Map()));
    per.set(r.id, out);
  }
  return out;
};

const computeStanding = (m: SceneModel, r: Room): RoomStanding => {
  const shared = roomsSharingRegion(m, r);
  if (shared.length) {
    const list = boundRooms(m).get(boundKey(r)) ?? [];
    const at = list.findIndex((o) => o.id === r.id);
    const first = !shared.some((o) => list.indexOf(o) < at);
    if (!first) return { conflict: 'shared region', counted: false };
  }
  if (resolveRoomBoundary(m, r).source === 'kept') return { conflict: 'not enclosed', counted: true };
  return shared.length ? { conflict: 'shared region', counted: true } : CLEAR;
};

/** A room's conflict as its tag and schedule row show it, or null. */
export const roomConflict = (m: SceneModel, r: Room): RoomConflict | null => roomStanding(m, r).conflict;

/** A room's area as its tag and schedule row show it: empty where another room counts the same region. */
export const roomAreaText = (m: SceneModel, r: Room): string => (roomStanding(m, r).counted ? formatRoomArea(roomAreaMm2(m, r)) : '');

/** Room area as shown on the tag and in the schedule: m2 to two decimals. */
export const formatRoomArea = (mm2: number): string => `${(mm2 / 1e6).toFixed(2)} m2`;

/** True when `p` is inside the room's outline and outside its holes. */
export const pointInRoom = (m: SceneModel, r: Room, p: Vec2): boolean => {
  const b = resolveRoomBoundary(m, r);
  return pointInPolygon(p, b.outer) && !b.holes.some((h) => pointInPolygon(p, h));
};

/** Where the room tag sits: the seed while it is inside the room, else the outline centroid. */
export const roomTagPoint = (m: SceneModel, r: Room): Vec2 => {
  if (r.seed && pointInRoom(m, r, r.seed)) return [r.seed[0], r.seed[1]];
  return polygonCentroid(resolveRoomBoundary(m, r).outer);
};

/** The tag lines, top to bottom: name, number, area, and the conflict if there is one. Empty lines are left out. */
export const roomTagLines = (m: SceneModel, r: Room): string[] =>
  [r.name.trim(), r.number.trim(), roomAreaText(m, r), roomConflict(m, r) ?? ''].filter((s) => s.length > 0);

/** The next free room number: one more than the largest plain number in use. */
export const nextRoomNumber = (m: Pick<SceneModel, 'rooms'>): string => {
  let max = 0;
  for (const r of roomsOf(m)) {
    const n = Number(r.number);
    if (Number.isInteger(n) && n > max) max = n;
  }
  return String(max + 1);
};

export interface RoomSpec {
  boundary: Vec2[];
  holes?: Vec2[][];
  seed?: Vec2;
  name?: string;
  number?: string;
  levelId?: Id;
  layerId?: Id;
  finishes?: RoomFinishes;
  renovation?: RenovationStatus;
}

const cleanFinishes = (f: RoomFinishes | undefined): RoomFinishes | undefined => {
  if (!f) return undefined;
  const out: RoomFinishes = {};
  for (const k of ['floor', 'walls', 'ceiling'] as const) {
    const v = f[k];
    if (typeof v === 'string' && v.trim()) out[k] = v.trim();
  }
  return Object.keys(out).length ? out : undefined;
};

/** Add a room to `m` (mutates). Throws on an outline under {@link MIN_ROOM_AREA}. */
export const createRoom = (m: SceneModel, spec: RoomSpec): Id => {
  if (spec.boundary.length < 3 || Math.abs(signedPolygonArea(spec.boundary)) < MIN_ROOM_AREA)
    throw new Error('createRoom: the outline encloses no area');
  const id = makeId('room');
  const outer = copyRing(spec.boundary);
  if (signedPolygonArea(outer) < 0) outer.reverse();
  const holes = (spec.holes ?? []).filter((h) => h.length >= 3).map((h) => {
    const ring = copyRing(h);
    return signedPolygonArea(ring) > 0 ? ring.reverse() : ring;
  });
  const finishes = cleanFinishes(spec.finishes);
  const rec: Room = {
    id,
    name: spec.name === undefined ? 'Room' : spec.name.trim(),
    number: spec.number?.trim() || nextRoomNumber(m),
    ...(spec.levelId ? { levelId: spec.levelId } : {}),
    boundary: outer,
    ...(holes.length ? { holes } : {}),
    ...(spec.seed ? { seed: [spec.seed[0], spec.seed[1]] as Vec2 } : {}),
    ...(finishes ? { finishes } : {}),
    ...(spec.layerId ? { layerId: spec.layerId } : {}),
    ...(spec.renovation && spec.renovation !== 'existing' ? { renovation: spec.renovation } : {}),
  };
  if (!m.rooms) m.rooms = {};
  m.rooms[id] = rec;
  return id;
};

/** An edit of a room. `null` on an optional key clears it. */
export interface RoomPatch {
  name?: string;
  number?: string;
  finishes?: RoomFinishes;
  fill?: boolean;
  layerId?: Id | null;
  renovation?: RenovationStatus;
  boundary?: Vec2[];
  /** `null` detaches the room from its walls: the outline in use is stored and kept. */
  seed?: Vec2 | null;
}

/** The room after `patch`, or null when the patch would leave it invalid. */
export const patchedRoom = (m: SceneModel, r: Room, patch: RoomPatch): Room | null => {
  const next: Room = { ...r };
  if (typeof patch.name === 'string') next.name = patch.name.trim();
  if (typeof patch.number === 'string') next.number = patch.number.trim();
  if ('finishes' in patch) {
    const f = cleanFinishes({ ...r.finishes, ...patch.finishes });
    if (f) next.finishes = f;
    else delete next.finishes;
  }
  if (typeof patch.fill === 'boolean') {
    if (patch.fill) delete next.fill;
    else next.fill = false;
  }
  if ('layerId' in patch) {
    if (patch.layerId && m.layers[patch.layerId]) next.layerId = patch.layerId;
    else delete next.layerId;
  }
  if (patch.renovation) {
    if (patch.renovation === 'existing') delete next.renovation;
    else next.renovation = patch.renovation;
  }
  if (patch.boundary) {
    if (patch.boundary.length < 3 || Math.abs(signedPolygonArea(patch.boundary)) < MIN_ROOM_AREA) return null;
    const outer = copyRing(patch.boundary);
    next.boundary = signedPolygonArea(outer) < 0 ? outer.reverse() : outer;
    // A hand-edited outline is a drawn room.
    delete next.seed;
    delete next.holes;
  }
  if (patch.seed === null && r.seed) {
    const b = resolveRoomBoundary(m, r);
    next.boundary = copyRing(b.outer);
    if (b.holes.length) next.holes = b.holes.map(copyRing);
    else delete next.holes;
    delete next.seed;
  } else if (patch.seed) next.seed = [patch.seed[0], patch.seed[1]];
  return next;
};

/** Room schedule columns, screen and print: header and left edge in paper mm. */
export const ROOM_SCHEDULE_COLUMNS: readonly { label: string; at: number }[] = [
  { label: 'No.', at: 0 },
  { label: 'Name', at: 12 },
  { label: 'Level', at: 44 },
  { label: 'Area', at: 64 },
  { label: 'Floor', at: 84 },
  { label: 'Walls', at: 108 },
  { label: 'Ceiling', at: 132 },
];

/** Printed width of the room schedule (paper mm). */
export const ROOM_SCHEDULE_WIDTH = 156;

/** The column that names conflicts, shown only while a row has one. */
const ROOM_NOTE_COLUMN = { label: 'Note', at: ROOM_SCHEDULE_WIDTH };
const ROOM_NOTE_WIDTH = 24;

/** The columns the room schedule shows for `rows`. */
export const roomScheduleColumns = (rows: readonly RoomScheduleRow[]): readonly { label: string; at: number }[] =>
  rows.some((r) => r.note) ? [...ROOM_SCHEDULE_COLUMNS, ROOM_NOTE_COLUMN] : ROOM_SCHEDULE_COLUMNS;

/** The printed width of the room schedule for `rows` (paper mm). */
export const roomScheduleWidth = (rows: readonly RoomScheduleRow[]): number =>
  ROOM_SCHEDULE_WIDTH + (rows.some((r) => r.note) ? ROOM_NOTE_WIDTH : 0);

/** One row of the room schedule. */
export interface RoomScheduleRow {
  id: Id;
  number: string;
  name: string;
  level: string;
  /** The area this row adds to a total: 0 where another room counts the same region. */
  areaMm2: number;
  /** The area as shown; empty where another room counts the same region. */
  area: string;
  floor: string;
  walls: string;
  ceiling: string;
  /** The room's conflict, or empty. */
  note: string;
}

const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Room schedule rows, live: by storey (bottom up), then by number. */
export const roomScheduleRows = (m: SceneModel): RoomScheduleRow[] => {
  const order = new Map(orderedLevels(m).map((l, i) => [l.id, i] as const));
  return roomsOf(m)
    .map((r) => ({ r, li: order.get(roomLevelId(r)) ?? Number.MAX_SAFE_INTEGER }))
    .sort((a, b) => a.li - b.li || natural.compare(a.r.number, b.r.number) || natural.compare(a.r.name, b.r.name))
    .map(({ r }) => {
      const { conflict, counted } = roomStanding(m, r);
      const areaMm2 = counted ? roomAreaMm2(m, r) : 0;
      return {
        id: r.id,
        number: r.number,
        name: r.name,
        level: m.levels[roomLevelId(r)]?.name ?? '',
        areaMm2,
        area: counted ? formatRoomArea(areaMm2) : '',
        floor: r.finishes?.floor ?? '',
        walls: r.finishes?.walls ?? '',
        ceiling: r.finishes?.ceiling ?? '',
        note: conflict ?? '',
      };
    });
};

/**
 * The wall fields a room's enclosure reads (the junction resolver's `wallGeom`
 * and the storey filter of `storeyWalls`), with the thickness. A wall whose
 * shape is unchanged (renamed, restyled) changes no room outline.
 */
const wallShape = (m: SceneModel, x: Wall | undefined): unknown[] | undefined =>
  x && [x.baseline, x.baselineArcs, x.justification, x.chainId, x.levelId, x.levelSpan, x.allLevels, x.renovation, wallThickness(m, x)];

/**
 * Commit pass: an edit that changes the shape of a wall near a wall-bound room
 * stores, on the room, the outline its walls enclosed before the edit (when it
 * differs from the stored one). A room the edit opens so keeps its last
 * outline (not the one it was placed with); while the walls enclose the room,
 * the stored outline is not read. A room the edit wrote itself (moved,
 * patched) is left alone.
 *
 * Reads only `before` (the published model, whose outlines and wall bands are
 * cached) and the changed walls' raw outlines: nothing is resolved on the
 * edit's model, so the cost does not grow with the storey. Near = the room's
 * box meets a changed wall's box (before or after the edit), grown by the
 * wall's thickness.
 */
export const keepRoomOutlinesW = (before: SceneModel, w: Writes): void => {
  const after = w.model;
  if (!before.rooms || !after.rooms) return;
  const sameThickness = before.wallTypes === after.wallTypes && before.parameters === after.parameters;
  if (before.walls === after.walls && sameThickness) return;
  let bands: Map<Id, ResolvedBand> | null = null;
  const changed: Bounds[] = [];
  const near = (pts: Vec2[], by: number): void => {
    if (pts.length) changed.push(expandBounds(boundsOfPoints(pts), by));
  };
  for (const id of Object.keys({ ...before.walls, ...after.walls })) {
    const was = before.walls[id];
    const now = after.walls[id];
    if ((was === now && sameThickness) || sameValue(wallShape(before, was), wallShape(after, now))) continue;
    if (was) {
      bands ??= resolveWallBands(before);
      near((bands.get(id)?.polys ?? []).flatMap((p) => p.outer), wallThickness(before, was));
    }
    if (now) near(wallOutline(after, now), wallThickness(after, now));
  }
  if (!changed.length) return;
  for (const r of Object.values(before.rooms)) {
    if (!r.seed || !sameModelData(after.rooms[r.id], r)) continue;
    const b = resolveRoomBoundary(before, r);
    if (b.source !== 'walls' || (sameValue(b.outer, r.boundary) && sameValue(b.holes, r.holes ?? []))) continue;
    const box = boundsOfPoints(b.outer);
    if (!changed.some((c) => boundsIntersect(c, box))) continue;
    const rec = w.edit('rooms', r.id)!;
    rec.boundary = copyRing(b.outer);
    if (b.holes.length) rec.holes = b.holes.map(copyRing);
    else delete rec.holes;
  }
};

/**
 * The room shifted by (dx, dy): seed, stored outline and holes. A wall-bound
 * room then re-binds to the walls around its moved seed (or keeps the moved
 * outline where none enclose it).
 */
export const roomMovedBy = (r: Room, dx: number, dy: number): Room => {
  const shift = (ring: Vec2[]): Vec2[] => ring.map((p): Vec2 => [p[0] + dx, p[1] + dy]);
  return {
    ...r,
    boundary: shift(r.boundary),
    ...(r.holes ? { holes: r.holes.map(shift) } : {}),
    ...(r.seed ? { seed: [r.seed[0] + dx, r.seed[1] + dy] as Vec2 } : {}),
  };
};

/** Distance from `p` to the closed ring `ring`'s edges. */
const ringDistance = (p: Vec2, ring: readonly (readonly number[])[]): number => {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
    best = Math.min(best, Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy)));
  }
  return best;
};

/** Room outline corners closer than this (mm) to a wall body count as bounded by that wall. */
const BOUND_TOL = 1;

/**
 * The wall-bound rooms whose every bounding wall is in `movedWallIds`: the
 * rooms a transform of those walls carries along (seed, outline and holes
 * travel with the walls). A room some unmoved wall also bounds stays put and
 * re-derives its outline from the walls where they now stand.
 *
 * Reads a shallow copy of `m`, so the per-model caches of the walls' bodies
 * are never filled for `m` itself (a caller may mutate `m` right after).
 */
export const roomsCarriedByWalls = (m: SceneModel, movedWallIds: ReadonlySet<Id>): Id[] => {
  if (movedWallIds.size === 0 || !m.rooms) return [];
  // A plain snapshot when m is a commit draft (readSnapshot): the band and room geometry below
  // reads every wall of the storey, several times slower through draft Proxies.
  const snap: SceneModel = { ...readSnapshot(m) };
  const bands = resolveWallBands(snap);
  const out: Id[] = [];
  // Stage 13: a room is carried only when a moved wall bounds it, so the
  // moved walls are tested first and a storey with none of them is skipped
  // before its rooms' outlines are found (the result is unchanged: such a
  // room counts no moved wall). The storey wall lists are built once per call.
  const storeys = new Map<string, { walls: Wall[]; moved: Wall[] }>();
  const storeyOf = (level: Id, phase: RoomWallPhase) => {
    const key = `${level}|${phase}`;
    let s = storeys.get(key);
    if (!s) {
      const walls = storeyWalls(snap, level, phase);
      storeys.set(key, (s = { walls, moved: walls.filter((w) => movedWallIds.has(w.id)) }));
    }
    return s;
  };
  for (const r of roomsOf(snap)) {
    if (!r.seed) continue;
    const phase = roomWallPhase(r.renovation);
    const level = roomLevelId(r);
    const storey = storeyOf(level, phase);
    if (storey.moved.length === 0) continue;
    const found = enclosedRegionAt(snap, level, r.seed, phase);
    if (!found.ok) continue;
    const corners = [...found.outer, ...found.holes.flat()];
    const touches = (w: Wall) => {
      const polys = bands.get(w.id)?.polys ?? [];
      return corners.some((c) =>
        polys.some((p) => ringDistance(c, p.outer) < BOUND_TOL || p.holes.some((h) => ringDistance(c, h) < BOUND_TOL)),
      );
    };
    if (!storey.moved.some(touches)) continue;
    if (storey.walls.some((w) => !movedWallIds.has(w.id) && touches(w))) continue;
    out.push(r.id);
  }
  return out;
};
