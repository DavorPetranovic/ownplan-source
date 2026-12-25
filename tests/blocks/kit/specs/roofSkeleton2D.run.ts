/**
 * The roof-skeleton-2d port call, and nothing else: lab hosts bundle this file
 * next to a candidate (design 5.9).
 */
import type { Result } from '@core/blocks/port';
import type { RoofSkeleton2D, SkeletonInput, SkeletonOutput } from '@core/blocks/roof-skeleton-2d/port';

export type SkelIn = SkeletonInput;
export type SkelOut = SkeletonOutput;

export const run = (adapter: RoofSkeleton2D, input: SkelIn): Result<SkelOut, string> => adapter.skeleton(input);
