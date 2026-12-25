/**
 * Apply a 2D region boolean (Add area / Subtract area) to a planting area
 * (v124). The largest piece stays on the area (same id, name and recipe);
 * further pieces become areas of their own with the same recipe and seed, so
 * the plants that remain stay where they are. A cut inside leaves a hole.
 */
import { type SceneModel, type Id } from '../types';
import { type Vec2 } from '../geometry/vec2';
import { polygonArea } from '../geometry/polygon';
import { unionRegion, subtractRegion, type Ring } from '../geometry/regionBoolean';
import { makeId } from '../model';
import { withAreaRings } from '../planting/areas';
import { type RegionBooleanOp, type RegionBooleanOutcome } from './types';

const copy = (r: Ring): Vec2[] => r.map((p): Vec2 => [p[0], p[1]]);

export const applyPlantingAreaBoolean = (m: SceneModel, id: Id, op: RegionBooleanOp, cutter: Ring): RegionBooleanOutcome => {
  const area = m.plantingAreas?.[id];
  if (!area || area.boundary.length < 3) return { ok: false, reason: 'degenerate', createdIds: [] };
  const base = [{ outer: area.boundary, holes: area.holes ?? [] }];
  const res = op === 'add' ? unionRegion(base, cutter) : subtractRegion(base, cutter);
  if (!res.ok) return { ok: false, reason: res.reason, createdIds: [] };
  const pieces = [...res.pieces].sort((a, b) => polygonArea(b.outer) - polygonArea(a.outer));
  const createdIds: Id[] = [];
  pieces.forEach((piece, i) => {
    const pid = i === 0 ? id : makeId('plantingArea');
    if (i > 0) createdIds.push(pid);
    m.plantingAreas![pid] = { ...withAreaRings(area, [copy(piece.outer), ...piece.holes.map(copy)]), id: pid };
  });
  return { ok: true, createdIds };
};
