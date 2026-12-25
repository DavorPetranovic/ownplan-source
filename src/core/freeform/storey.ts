/**
 * A free form and its home storey. The vertices are world heights, so unlike a
 * slab or a loft (whose height is the storey's elevation plus an offset) a
 * free form has to be moved when its storey moves. An edit that changes a
 * storey's elevation, removes a storey or re-homes a free form reads the home
 * elevations first and calls {@link followHomeStoreys} after, inside the same
 * commit, so the free form keeps its height above its storey's floor and the
 * whole edit is one undo step.
 */
import { LEVEL_0_ID, type Freeform, type Id, type SceneModel } from '../types';
import { type Vec3 } from '../geometry/vec3';

/** The elevation of the storey a free form is homed on (0 when the storey is missing). */
export const freeformHomeElevation = (m: Pick<SceneModel, 'levels'>, ff: Pick<Freeform, 'levelId'>): number =>
  m.levels[ff.levelId ?? LEVEL_0_ID]?.elevation ?? 0;

/** Every free form's home storey elevation, read before a storey edit. */
export const freeformHomeElevations = (m: Pick<SceneModel, 'levels' | 'freeforms'>): Map<Id, number> => {
  const out = new Map<Id, number>();
  for (const ff of Object.values(m.freeforms ?? {})) out.set(ff.id, freeformHomeElevation(m, ff));
  return out;
};

/** The free form raised by `dz` as a new record (faces reused); itself when `dz` is 0. */
export const raiseFreeform = (ff: Freeform, dz: number): Freeform =>
  dz === 0 ? ff : { ...ff, vertices: ff.vertices.map((v): Vec3 => [v[0], v[1], v[2] + dz]) };

/**
 * After a storey edit: raise or lower every free form by the change in its
 * home storey's elevation since `before` ({@link freeformHomeElevations}).
 * Mutates `m.freeforms`; a moved free form is a new record object.
 */
export const followHomeStoreys = (m: Pick<SceneModel, 'levels' | 'freeforms'>, before: ReadonlyMap<Id, number>): void => {
  for (const ff of Object.values(m.freeforms ?? {})) {
    const was = before.get(ff.id);
    if (was === undefined) continue;
    const dz = freeformHomeElevation(m, ff) - was;
    if (dz !== 0) m.freeforms![ff.id] = raiseFreeform(ff, dz);
  }
};
