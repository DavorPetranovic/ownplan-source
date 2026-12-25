/**
 * The simple plant form shared by the landscape catalog types and the Plant
 * element: an octagonal crown in two tiers over a square trunk, and the colours
 * of both in plan and in 3D.
 */

/** Pale green of a crown in plan. */
export const CROWN_PLAN_FILL = '#e4efd8';
export const TRUNK_COLOR = '#6b4f35';

const r3 = (x: number): number => Math.round(x * 1000) / 1000;

/** An octagon of radius `r` round (0, cy), counter-clockwise. */
export const octagon = (r: number, cy = 0): [number, number][] =>
  Array.from({ length: 8 }, (_, i) => {
    const t = ((i * 45 + 22.5) * Math.PI) / 180;
    return [r3(r * Math.cos(t)), r3(cy + r * Math.sin(t))] as [number, number];
  });

/** Radius of the upper crown tier as a share of the lower one. */
export const UPPER_TIER = 0.65;

/** The heights a tree's crown starts at and steps in at (mm above the ground). */
export const crownTiers = (height: number): { clear: number; split: number } => {
  const clear = Math.round(height * 0.3);
  return { clear, split: Math.round(clear + (height - clear) * 0.6) };
};
