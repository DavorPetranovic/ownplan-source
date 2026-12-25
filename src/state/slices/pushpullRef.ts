/**
 * Push to distance: a push/pull measured from a reference point (pure parts).
 *
 * While a push/pull runs, a click on a snapped point sets the reference there.
 * The push plane is always square to the push direction `n`, so the reference
 * reduces to its depth along `n` from the push's anchor: `along` (the distance
 * the snap had just locked). The typed distance D is unsigned and lands on the
 * side of the reference the cursor is on (`side`, as Move's typed distance runs
 * along the cursor's direction); a negative D flips it. The commit distance is
 * `along + side * D`. The slice actions live in `pushpull.ts`.
 */
import type { Vec3 } from '@core/geometry/vec3';

/** The reference of a push to distance: the snapped point, its depth along the push direction, and the side D runs to. */
export interface PushPullRef {
  point: Vec3;
  along: number;
  side: 1 | -1;
}

/** The notice when the distance box holds no number. */
export const PUSHPULL_NUMBER_NOTICE = 'Type a distance in mm.';

/** A new reference at `point`, `along` deep: D runs towards where the face stands now (+1 when it stands on the reference). */
export const newPushPullRef = (point: Vec3, along: number): PushPullRef => ({ point, along, side: along > 0 ? -1 : 1 });

/** The reference with its side read from the cursor's distance (unchanged while the cursor stands on it). */
export const followRefSide = (ref: PushPullRef, distance: number): PushPullRef => {
  const d = distance - ref.along;
  if (!Number.isFinite(d) || Math.abs(d) <= 1e-9) return ref;
  const side = d > 0 ? 1 : -1;
  return side === ref.side ? ref : { ...ref, side };
};

/** The pull at a new cursor distance: a reference follows the side the cursor is on. */
export const withCursorDistance = <P extends { distance: number; ref?: PushPullRef }>(pp: P, distance: number): P =>
  pp.ref ? { ...pp, distance, ref: followRefSide(pp.ref, distance) } : { ...pp, distance };

/** The push/pull distance a typed D from the reference gives. */
export const refDistance = (ref: PushPullRef, d: number): number => ref.along + ref.side * d;

/** A cursor distance rounded to the mm: from the reference when there is one, so the D the box shows is the D applied. */
export const roundedCursorDistance = (ref: PushPullRef | undefined, distance: number): number => {
  if (!ref) return Math.round(distance);
  const d = distance - ref.along;
  return ref.along + Math.sign(d) * Math.round(Math.abs(d));
};

/** The pull once the model changed under it (Undo, Redo): the reference measured the old model, so it goes. */
export const withoutStaleRef = <P extends { ref?: PushPullRef; keyboard: boolean; focus?: boolean }>(pp: P | null): P | null => {
  if (!pp?.ref) return pp;
  const { ref: _ref, ...rest } = pp;
  return { ...rest, keyboard: false, focus: false } as P;
};

/** What the distance box shows: the distance from the reference (D), or the plain signed distance. */
export const pushPullBoxValue = (pp: { distance: number; ref?: PushPullRef }): number =>
  pp.ref ? pp.ref.side * (pp.distance - pp.ref.along) + 0 : pp.distance; // + 0: no -0 on the reference
