/**
 * The 2D derived consumers of incremental scale stage 8 and their DEV shadow
 * checks (design section 6, "First consumers"):
 *
 * - **extrusion plan region** (planRegion.ts): a {@link DerivedTable} fed by
 *   the ids each step dirtied;
 * - **wall bands** and **wall layers** (wall/junctions.ts): resolved per
 *   storey, a storey kept while its walls' records, order and thickness are
 *   (bands) and their bands, base and top are (layers);
 * - **wall skins** (wall/skins.ts): per wall, kept while its band, record,
 *   type, thickness and skin materials are;
 * - **room boundary** (rooms.ts) over the storey wall union (wall/enclosure.ts):
 *   a union kept while its storey's band pieces are, a room while its record
 *   and union are.
 *
 * Each keeps the old object when a recompute gives an equal value, so the
 * renderers (memoised on these objects) skip unchanged elements.
 *
 * Each shadow check compares the incremental result of every element with a
 * full recompute that reads no cache of the consumer it checks (its inputs
 * from other consumers are checked by their own shadow). Wall bands also
 * compare the Map's key order.
 */
import type { SceneModel } from '../types';
import { sameValue } from '../sameValue';
import { computeResolvedBandsFull, computeWallLayersFull, resolveWallBands, resolveWallLayers } from '../wall/junctions';
import { wallSkinGeometry, wallSkinGeometryFresh } from '../wall/skins';
import { computeRoomBoundary, resolveRoomBoundary } from '../rooms';
import { buildStoreyUnion, type RoomWallPhase } from '../wall/enclosure';
import type { MultiPoly } from '../geometry/polyTypes';
import { registerShadow } from './shadow';
import './planRegion';

const sameMap = <V>(a: Map<string, V>, b: Map<string, V>): string[] => {
  const bad: string[] = [];
  const ka = [...a.keys()];
  const kb = [...b.keys()];
  if (ka.length !== kb.length || ka.some((k, i) => k !== kb[i])) bad.push('(key order)');
  for (const [k, v] of b) if (!sameValue(a.get(k), v)) bad.push(k);
  return bad;
};

registerShadow('wall bands', (m: SceneModel) => sameMap(resolveWallBands(m), computeResolvedBandsFull(m)));

registerShadow('wall layers', (m: SceneModel) => sameMap(resolveWallLayers(m), computeWallLayersFull(m, resolveWallBands(m))));

registerShadow('wall skins', (m: SceneModel) => Object.keys(m.walls).filter((id) => !sameValue(wallSkinGeometry(m, id), wallSkinGeometryFresh(m, id))));

registerShadow('room boundary', (m: SceneModel) => {
  // One fresh union per storey and phase for this check (never the cached one).
  const fresh = new Map<string, MultiPoly | null>();
  const unionOf = (mm: SceneModel, levelId: string, phase: RoomWallPhase): MultiPoly | null => {
    const k = levelId + '|' + phase;
    if (!fresh.has(k)) fresh.set(k, buildStoreyUnion(mm, levelId, phase));
    return fresh.get(k)!;
  };
  return Object.values(m.rooms ?? {})
    .filter((r) => !sameValue(resolveRoomBoundary(m, r), computeRoomBoundary(m, r, unionOf)))
    .map((r) => r.id);
});
