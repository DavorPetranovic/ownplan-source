/**
 * The project's true north (v91, gap G20): degrees clockwise from the plan's
 * up direction (+Y) to true north. The sheet north point draws it, and the
 * shadow study (G21) reads the same value, so a site that is not square to
 * the plan only has to be set once.
 */
import type { SceneModel } from '../types';
import type { Vec2 } from '../geometry/vec2';

/** An angle folded into (-180, 180]; null when it is not a finite number. */
export const normalizeTrueNorth = (deg: unknown): number | null => {
  if (typeof deg !== 'number' || !Number.isFinite(deg)) return null;
  let a = deg % 360;
  if (a > 180) a -= 360;
  if (a <= -180) a += 360;
  return Math.round(a * 1e6) / 1e6 + 0; // + 0 turns -0 into 0
};

/** The project's true north in degrees (absent or invalid = 0). */
export const projectTrueNorth = (m: Pick<SceneModel, 'docSettings'>): number => normalizeTrueNorth(m.docSettings?.trueNorth) ?? 0;

/** The unit plan vector (model x, y; y up) that points to true north. */
export const trueNorthVector = (m: Pick<SceneModel, 'docSettings'>): Vec2 => {
  const t = (projectTrueNorth(m) * Math.PI) / 180;
  return [Math.sin(t), Math.cos(t)];
};
