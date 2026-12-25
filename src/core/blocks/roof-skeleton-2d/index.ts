/**
 * Block `roof-skeleton-2d` (roof stage 7): the sync slot, with the in-house
 * weighted wavefront as its static production default, and `straightSkeleton`,
 * the only skeleton call the app makes (src/core/roofs/skeleton.ts). The
 * caller turns `!r.ok` into an unsolved roof with the reason.
 */
import { createSyncSlot } from '../slot';
import { PORT, type RoofSkeleton2D, type SkeletonInput } from './port';
import { weightedWavefront } from './wavefront';

export const roofSkeleton2D = createSyncSlot<RoofSkeleton2D>('roof-skeleton-2d', PORT, weightedWavefront);

/** The only straight-skeleton call the app makes. */
export const straightSkeleton = (input: SkeletonInput) => {
  const r = roofSkeleton2D.get().skeleton(input);
  if (!r.ok) roofSkeleton2D.report(r);
  return r;
};
export { PORT as ROOF_SKELETON_2D_PORT } from './port';
export type { RoofSkeleton2D, SkeletonCaps, SkeletonFace, SkeletonInput, SkeletonOutput, SkeletonReason } from './port';
