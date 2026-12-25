/**
 * Minimal 3D vector helpers. Like `vec2.ts`, vectors are plain [x, y, z] tuples
 * so they serialise cleanly to JSON. Used by terrain (site) geometry, the first
 * model data with genuine per-vertex elevation: XY is the plan position, Z the
 * elevation (mm), matching the 3D camera's +Z-up convention.
 */

import { type Vec2 } from './vec2';

export type Vec3 = [number, number, number];

/** Drop the elevation, returning the plan (XY) position. */
export const xy = (p: Vec3): Vec2 => [p[0], p[1]];

/** Lift a plan point to a 3D point at elevation `z`. */
export const lift = (p: Vec2, z: number): Vec3 => [p[0], p[1], z];
