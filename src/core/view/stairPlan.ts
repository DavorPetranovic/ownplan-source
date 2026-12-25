/**
 * Where a stair's plan symbol breaks: the world height the break line is taken
 * at, for the storey the stair is drawn on.
 *
 * Home storey: the cut of the plan being looked at (the view's own cut height,
 * else the storey's). Storey above: the HOME storey's own cut, with no view
 * override, so the break line lands on the same plan position on both plans.
 * A stair whose top ends below the storey above is seen whole from there
 * (Archicad draws it as on a storey above its relevant ones): no break.
 */
import { LEVEL_0_ID, type Id, type SceneModel, type StairStoreyRole } from '../types';
import { stairHomeLevel, stairSite, type StairHeightFields } from '../stairs/resolve';
import { levelViewRange } from './planCut';

/** World height of the break for a stair drawn on `viewedLevelId` in `role`. */
export const stairBreakCutZ = (
  m: SceneModel,
  s: StairHeightFields,
  role: StairStoreyRole,
  viewedLevelId: Id,
  viewCutHeight?: number,
): number => {
  if (role === 'home') return levelViewRange(m, viewedLevelId, viewCutHeight).cutZ;
  // Ends more than 1 mm below the floor it is drawn on: a cut above the flight, so it draws whole.
  const { baseZ, storeyRise } = stairSite(m, s);
  const floor = m.levels[viewedLevelId]?.elevation;
  if (storeyRise !== null && floor !== undefined && baseZ + storeyRise < floor - 1) return Number.POSITIVE_INFINITY;
  // The level the stair stands on, as `stairSite` reads it.
  return levelViewRange(m, stairHomeLevel(m, s)?.id ?? LEVEL_0_ID).cutZ;
};
