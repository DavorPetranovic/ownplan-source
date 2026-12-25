/**
 * Ceilings (v99, gap G11): a thin horizontal solid hung at a height above its
 * storey, made from a room's boundary or a drawn outline. The ceiling height
 * is the underside, stored as the extrusion's `baseOffset`; `height` is the
 * lining thickness. A ceiling draws on a reflected ceiling plan
 * (`View.partsPlan: 'ceiling'`), never on a floor plan.
 */
import type { Extrusion, Id, SceneModel } from '../types';
import { LEVEL_0_ID } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { resolveRoomBoundary, roomLevelId } from '../rooms';
import { createPartExtrusion, levelElevation, storeyAbove } from './common';

/** Lining thickness of a new ceiling (mm, one sheet of plasterboard). */
export const DEFAULT_CEILING_THICKNESS = 13;
/** Ceiling height when there is no storey above (mm). */
export const DEFAULT_CEILING_HEIGHT = 2400;
/** Space kept between a new ceiling and the storey above for the floor structure (mm). */
export const CEILING_ZONE = 300;
/** The lowest ceiling height the panel accepts (mm). */
export const MIN_CEILING_HEIGHT = 100;

/** The height a new ceiling on `levelId` takes: under the storey above by the ceiling zone, else 2400. */
export const defaultCeilingHeight = (m: Pick<SceneModel, 'levels'>, levelId: Id | undefined): number => {
  const above = storeyAbove(m, levelId);
  if (!above) return DEFAULT_CEILING_HEIGHT;
  const h = above.elevation - levelElevation(m, levelId) - CEILING_ZONE;
  return Math.max(MIN_CEILING_HEIGHT, Math.round(h));
};

/** A ceiling's height above its storey (the underside, mm). */
export const ceilingHeight = (ex: Pick<Extrusion, 'baseOffset'>): number => ex.baseOffset ?? 0;

/** The label a reflected ceiling plan prints for a ceiling. */
export const ceilingLabel = (ex: Pick<Extrusion, 'baseOffset'>): string => `CH ${Math.round(ceilingHeight(ex))}`;

/**
 * How far the ceiling's top sits below the storey above (mm); negative when it
 * reaches into it. Null when there is no storey above.
 */
export const ceilingClearance = (m: Pick<SceneModel, 'levels'>, ex: Pick<Extrusion, 'baseOffset' | 'height' | 'levelId'>): number | null => {
  const above = storeyAbove(m, ex.levelId);
  if (!above) return null;
  return above.elevation - (levelElevation(m, ex.levelId) + ceilingHeight(ex) + ex.height);
};

export interface CeilingSpec {
  outline: Vec2[];
  holes?: Vec2[][];
  levelId?: Id;
  /** Underside above the storey (mm); absent = {@link defaultCeilingHeight}. */
  height?: number;
  thickness?: number;
  name?: string;
}

/** Create a ceiling; returns its id, or null when the outline has fewer than 3 points. */
export const createCeiling = (m: SceneModel, spec: CeilingSpec): Id | null => {
  if (spec.outline.length < 3) return null;
  const levelId = spec.levelId && m.levels[spec.levelId] ? spec.levelId : LEVEL_0_ID;
  const height = spec.height ?? defaultCeilingHeight(m, levelId);
  return createPartExtrusion(m, {
    name: spec.name ?? 'Ceiling',
    outline: spec.outline,
    holes: spec.holes,
    levelId,
    height: Math.max(1, spec.thickness ?? DEFAULT_CEILING_THICKNESS),
    baseOffset: height,
    part: 'ceiling',
  });
};

/** A ceiling over a room's boundary (the room's name is kept in the ceiling's). Null when the room has no outline. */
export const createCeilingFromRoom = (m: SceneModel, roomId: Id, opts: { height?: number; thickness?: number } = {}): Id | null => {
  const r = m.rooms?.[roomId];
  if (!r) return null;
  const b = resolveRoomBoundary(m, r);
  if (b.outer.length < 3) return null;
  return createCeiling(m, {
    outline: b.outer,
    holes: b.holes,
    levelId: roomLevelId(r),
    name: `Ceiling ${r.name}`.trim(),
    ...opts,
  });
};

/** Turn a plain solid into a ceiling at `height` (absent = the default), keeping its outline. */
export const makeCeiling = (m: SceneModel, exId: Id, height?: number): boolean => {
  const ex = m.extrusions[exId];
  if (!ex) return false;
  ex.part = 'ceiling';
  delete ex.ramp;
  delete ex.footing;
  delete ex.tilt;
  delete ex.slabTypeId;
  ex.baseOffset = height ?? defaultCeilingHeight(m, ex.levelId);
  if (!(ex.height > 0) || ex.height > 1000) ex.height = DEFAULT_CEILING_THICKNESS;
  return true;
};
