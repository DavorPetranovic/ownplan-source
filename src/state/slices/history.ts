/**
 * Undo/redo history primitives shared across slices (P0-T4). A slice that
 * manages history manually (e.g. push-pull, which resolves internally) imports
 * `MAX_HISTORY` from here rather than reaching back into the store factory.
 */
import type { SceneModel } from '@core/index';

export interface History {
  past: SceneModel[];
  future: SceneModel[];
}

/** Maximum undo/redo depth kept per Space. */
export const MAX_HISTORY = 50;
