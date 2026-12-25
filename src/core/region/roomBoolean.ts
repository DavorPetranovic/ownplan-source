/**
 * Apply a 2D region boolean (Add area / Subtract area) to a room (v85).
 *
 * Only a drawn room (no `seed`: drawn by outline, or detached from its walls)
 * can be reshaped: its stored `boundary` + `holes` ARE its outline. A wall-bound
 * room's outline is derived from its walls on read (core/rooms.ts), so an edit
 * would be overwritten; it is refused here (`degenerate`) and the palette offers
 * the buttons disabled with "Detach the room first".
 *
 * The result replaces the outline **in place** (same id, name, number, finishes,
 * storey). Holes are kept, so a cut fully inside makes one (as for a slab). A
 * result that splits into pieces cannot stay one room and is refused (`oneRing`);
 * a result under {@link MIN_ROOM_AREA} is refused as `empty`. The record is
 * replaced, never mutated, so the per-record boundary cache sees the change.
 */
import { type SceneModel, type Id } from '../types';
import { type Vec2 } from '../geometry/vec2';
import { signedPolygonArea } from '../geometry/polygon';
import { unionRegion, subtractRegion, regionArea, type Ring } from '../geometry/regionBoolean';
import { MIN_ROOM_AREA } from '../rooms';
import { type RegionBooleanOp, type RegionBooleanOutcome } from './types';

const ring = (r: Ring, ccw: boolean): Vec2[] => {
  const out = r.map((p): Vec2 => [p[0], p[1]]);
  return signedPolygonArea(out) > 0 === ccw ? out : out.reverse();
};

export const applyRoomBoolean = (m: SceneModel, roomId: Id, op: RegionBooleanOp, cutter: Ring): RegionBooleanOutcome => {
  const room = m.rooms?.[roomId];
  if (!room || room.seed || room.boundary.length < 3) return { ok: false, reason: 'degenerate', createdIds: [] };
  const base = [{ outer: room.boundary, holes: room.holes ?? [] }];
  const res = op === 'add' ? unionRegion(base, cutter) : subtractRegion(base, cutter);
  if (!res.ok) return { ok: false, reason: res.reason, createdIds: [] };
  if (res.pieces.length !== 1) return { ok: false, reason: 'oneRing', createdIds: [] };
  if (regionArea(res.pieces) < MIN_ROOM_AREA) return { ok: false, reason: 'empty', createdIds: [] };
  const [piece] = res.pieces;
  const holes = piece.holes.filter((h) => h.length >= 3).map((h) => ring(h, false));
  const next = { ...room, boundary: ring(piece.outer, true) };
  if (holes.length) next.holes = holes;
  else delete next.holes;
  m.rooms![roomId] = next;
  return { ok: true, createdIds: [] };
};
