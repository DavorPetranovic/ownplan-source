/**
 * Free doors and windows (v118, Requests cb9573c0): the pure model side of the
 * verbs that turn a wall's opening free and back, the moves of a free opening,
 * and the free tool's second click. The store commits what these return.
 *
 *  - `detachedOpening`: a hosted opening as a free one with the same world
 *    frame (centre on the band's centre line, the run's direction, the wall's
 *    thickness, storey, layer and renovation), sill and head rebased from the
 *    wall base to the storey floor. Id, type, values, spec and flips stay.
 *  - `hostedOpeningAt`: a free opening cut into the wall run of its storey under
 *    its centre, sill and head rebased to the wall base, its swing and hinge
 *    kept on the same world side. Refused (with the reason) when it does not fit.
 */
import { baseZOfWall, levelOfWall, wallHeight, wallThickness } from '../model';
import { normalLeft, type Vec2 } from '../geometry/vec2';
import { LEVEL_0_ID, type FreeOpening, type HostedOpening, type Id, type OpeningKind, type SceneModel } from '../types';
import { wallOffsets } from './outline';
import { freeOpeningDir, openingPlacementAt, openingSpanPoints, validateOpening, wallSegmentLength } from './openings';

/** An angle in (-PI, PI]. */
const normAngle = (a: number): number => {
  let r = a % (2 * Math.PI);
  if (r <= -Math.PI) r += 2 * Math.PI;
  else if (r > Math.PI) r -= 2 * Math.PI;
  return r;
};

/** The free tool's direction snap: whole multiples of 15 degrees, within 4 degrees. */
const ANGLE_STEP = Math.PI / 12;
const ANGLE_SNAP = (4 * Math.PI) / 180;

/** `a` on the nearest multiple of 15 degrees when within 4 degrees of it, else as given. */
export const snapFreeAngle = (a: number): number => {
  const q = Math.round(a / ANGLE_STEP) * ANGLE_STEP;
  return Math.abs(a - q) <= ANGLE_SNAP ? q : a;
};

/**
 * The free tool's second click at `point`, the centre fixed at `at`. A window
 * runs towards the click. A door opens towards it: its width axis runs across
 * that direction, kept pointing right or up, and `flipSwing` puts the swing on
 * the clicked side. Null when the click is on the centre (no direction yet).
 */
export const freeToolTurn = (kind: OpeningKind, at: Vec2, point: Vec2): { angle: number; flipSwing: boolean } | null => {
  const dx = point[0] - at[0];
  const dy = point[1] - at[1];
  if (Math.hypot(dx, dy) < 1) return null;
  const a = snapFreeAngle(Math.atan2(dy, dx));
  if (kind === 'window') return { angle: normAngle(a), flipSwing: false };
  // The unflipped swing side is the left of the width axis: axis = opening direction - 90 degrees.
  const axis = normAngle(a - Math.PI / 2);
  if (axis > Math.PI / 2 + 1e-9 || axis <= -Math.PI / 2 + 1e-9) return { angle: normAngle(axis + Math.PI), flipSwing: true };
  return { angle: axis, flipSwing: false };
};

/** A free opening moved by `(dx, dy)`; nothing else changes. */
export const freeOpeningMovedBy = (o: FreeOpening, dx: number, dy: number): FreeOpening => ({
  ...o,
  free: { ...o.free, at: [o.free.at[0] + dx, o.free.at[1] + dy] },
});

/** A free opening turned by `rad` (counter-clockwise) about `pivot` (default: its centre). */
export const freeOpeningTurnedBy = (o: FreeOpening, rad: number, pivot: Vec2 = o.free.at): FreeOpening => {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const rx = o.free.at[0] - pivot[0];
  const ry = o.free.at[1] - pivot[1];
  return {
    ...o,
    free: { ...o.free, at: [pivot[0] + rx * c - ry * s, pivot[1] + rx * s + ry * c], angle: normAngle(o.free.angle + rad) },
  };
};

/** The elevation of storey `levelId` (0 when it is gone). */
const elevationOf = (m: SceneModel, levelId: Id): number => m.levels[levelId]?.elevation ?? 0;

/**
 * Opening `o` free of its wall, at the same place in the world (see the file
 * note), or why it cannot be: the run is gone, or its sill would fall below
 * the storey floor (a wall set below its storey).
 */
export const detachedOpening = (m: SceneModel, o: HostedOpening): { opening: FreeOpening } | { reason: string } => {
  const w = m.walls[o.wallId];
  const span = openingSpanPoints(m, o);
  if (!w || !span) return { reason: 'its wall run is not valid' };
  const dx = span.end[0] - span.start[0];
  const dy = span.end[1] - span.start[1];
  const len = Math.hypot(dx, dy);
  if (len === 0) return { reason: 'its wall run is not valid' };
  const dir: Vec2 = [dx / len, dy / len];
  const n = normalLeft(dir);
  const thickness = wallThickness(m, w);
  const { left, right } = wallOffsets(w.justification, thickness);
  // The band's centre line, where the host frame puts the type's origin.
  const c = (left - right) / 2;
  const at: Vec2 = [(span.start[0] + span.end[0]) / 2 + n[0] * c, (span.start[1] + span.end[1]) / 2 + n[1] * c];
  const level = levelOfWall(m, o.wallId);
  const levelId = level?.id ?? LEVEL_0_ID;
  const shift = baseZOfWall(m, o.wallId) - (level?.elevation ?? 0);
  const sill = (o.sillHeight ?? 0) + shift;
  const head = (o.headHeight ?? wallHeight(m, w)) + shift;
  if (sill < 0) return { reason: 'its sill would be below the storey floor' };
  const { wallId: _w, segIndex: _s, distance: _d, sillHeight, headHeight: _h, ...rest } = o;
  const opening: FreeOpening = {
    ...rest,
    free: { at, angle: Math.atan2(dir[1], dir[0]), thickness },
    levelId,
    ...(w.layerId ? { layerId: w.layerId } : {}),
    ...(w.renovation && w.renovation !== 'existing' ? { renovation: w.renovation } : {}),
    ...(sillHeight !== undefined || sill !== 0 ? { sillHeight: sill } : {}),
    headHeight: head,
  };
  const why = validateOpening(m, opening, o.id);
  return why ? { reason: why } : { opening };
};

/**
 * Free opening `o` cut into a wall run of its own storey under its centre
 * (centred there, held inside the run, as the tool places), or why it cannot
 * be: no such wall, no room on the run, or a sill below the wall base.
 * `accepts` narrows the walls further (the ones the plan shows).
 */
export const hostedOpeningAt = (
  m: SceneModel,
  o: FreeOpening,
  accepts?: (wallId: Id) => boolean,
): { opening: HostedOpening } | { reason: string } => {
  const placement = openingPlacementAt(m, o.free.at, o.kind, o.width, {
    ignoreId: o.id,
    accepts: (wallId) => (m.walls[wallId]?.levelId ?? LEVEL_0_ID) === o.levelId && (!accepts || accepts(wallId)),
  });
  if (!placement) return { reason: 'its centre is over no wall of its storey' };
  if (placement.reason) return { reason: placement.reason };
  const { wallId, segIndex, distance } = placement.spec;
  const w = m.walls[wallId];
  const segLen = wallSegmentLength(m, wallId, segIndex);
  if (!w || !segLen) return { reason: 'its centre is over no wall of its storey' };
  const a = w.baseline[segIndex];
  const b = w.baseline[segIndex + 1];
  const segDir: Vec2 = [(b[0] - a[0]) / segLen, (b[1] - a[1]) / segLen];
  const fd = freeOpeningDir(o.free);
  // A run drawn the other way: both flips turn over so the leaf stays where it was.
  const reversed = segDir[0] * fd[0] + segDir[1] * fd[1] < 0;
  const shift = elevationOf(m, o.levelId) - baseZOfWall(m, wallId);
  const sill = (o.sillHeight ?? 0) + shift;
  if (sill < 0) return { reason: 'its sill would be below the wall base' };
  const { free: _f, levelId: _l, layerId: _y, renovation: _r, sillHeight, headHeight, flipHinge, flipSwing, ...rest } = o;
  const hinge = reversed ? !flipHinge : !!flipHinge;
  const swing = reversed ? !flipSwing : !!flipSwing;
  const opening: HostedOpening = {
    ...rest,
    wallId,
    segIndex,
    distance,
    ...(sillHeight !== undefined || sill !== 0 ? { sillHeight: sill } : {}),
    headHeight: headHeight + shift,
    ...(hinge ? { flipHinge: true } : {}),
    ...(swing ? { flipSwing: true } : {}),
  };
  const why = validateOpening(m, opening, o.id);
  return why ? { reason: why } : { opening };
};
