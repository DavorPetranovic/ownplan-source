/**
 * Oracle for the room outline pass (weekly review 2026-11-28, src/core/rooms.ts
 * keepRoomOutlinesW): an edit that changes the shape of a wall near a
 * wall-bound room stores, on that room, the outline its walls enclosed before
 * the edit, so a room the edit opens keeps its last outline. Written plainly:
 * every wall-bound room the edit left as it was is resolved on the before side
 * from a fresh union of its storey (no cache); the outline is written when the
 * walls enclosed the seed, the outline differs from the stored one, and a wall
 * whose shape the edit changed comes near it: its body before (bands of a
 * plain copy) or its raw outline after, grown by its thickness, meets the
 * room's box.
 */
import type { SceneModel, Wall } from '../../src/core/types';
import type { Vec2 } from '../../src/core/geometry/vec2';
import { LEVEL_0_ID } from '../../src/core/types';
import { wallThickness } from '../../src/core/model';
import { wallOutline } from '../../src/core/wall/outline';
import { resolveWallBands } from '../../src/core/wall/junctions';
import { buildStoreyUnion, enclosedRegionAt, roomWallPhase } from '../../src/core/wall/enclosure';
import { sameModelData } from './frozenCommit/changeSet';

type Box = { x0: number; y0: number; x1: number; y1: number };
const boxOf = (pts: Vec2[], by: number): Box | null =>
  pts.length
    ? {
        x0: Math.min(...pts.map((p) => p[0])) - by,
        y0: Math.min(...pts.map((p) => p[1])) - by,
        x1: Math.max(...pts.map((p) => p[0])) + by,
        y1: Math.max(...pts.map((p) => p[1])) + by,
      }
    : null;
const meet = (a: Box, b: Box): boolean => a.x0 <= b.x1 && b.x0 <= a.x1 && a.y0 <= b.y1 && b.y0 <= a.y1;

/** The fields of a wall the enclosure reads, and its thickness. */
const shape = (m: SceneModel, x: Wall | undefined) =>
  x && {
    baseline: x.baseline,
    arcs: x.baselineArcs,
    justification: x.justification,
    chain: x.chainId,
    level: x.levelId,
    span: x.levelSpan,
    all: x.allLevels,
    renovation: x.renovation,
    thickness: wallThickness(m, x),
  };

/** Mutates `after` (the reference pipeline's model), as the frozen passes do. */
export const oracleKeepRoomOutlines = (before: SceneModel, after: SceneModel): void => {
  if (!before.rooms || !after.rooms) return;
  const bands = resolveWallBands({ ...before });
  const near: Box[] = [];
  for (const id of new Set([...Object.keys(before.walls), ...Object.keys(after.walls)])) {
    const was = before.walls[id];
    const now = after.walls[id];
    if (sameModelData(shape(before, was), shape(after, now))) continue;
    const a = was && boxOf((bands.get(id)?.polys ?? []).flatMap((p) => p.outer), wallThickness(before, was));
    const b = now && boxOf(wallOutline(after, now), wallThickness(after, now));
    if (a) near.push(a);
    if (b) near.push(b);
  }
  for (const r of Object.values(before.rooms)) {
    const now = after.rooms[r.id];
    if (!r.seed || !now || !sameModelData(now, r)) continue;
    const level = r.levelId ?? LEVEL_0_ID;
    const phase = roomWallPhase(r.renovation);
    const was = enclosedRegionAt({ ...before }, level, r.seed, phase, buildStoreyUnion);
    if (!was.ok) continue;
    if (sameModelData(was.outer, r.boundary) && sameModelData(was.holes, r.holes ?? [])) continue;
    const box = boxOf(was.outer, 0)!;
    if (!near.some((c) => meet(c, box))) continue;
    const next = { ...now, boundary: was.outer.map((p) => [p[0], p[1]] as [number, number]) };
    if (was.holes.length) next.holes = was.holes.map((h) => h.map((p) => [p[0], p[1]] as [number, number]));
    else delete next.holes;
    after.rooms[r.id] = next;
  }
};
