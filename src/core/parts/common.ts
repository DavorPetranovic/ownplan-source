/**
 * Building parts (v99, gap G11): shared helpers. Ceilings, ramps and footings
 * are extrusions with `Extrusion.part` set, so 3D, sections, elevations,
 * picking and the properties panel treat them as solids. This module only adds
 * what makes each one a part: how it is made, its derived geometry and its
 * plan symbology (plan2d.ts).
 */
import type { Extrusion, Id, Level, SceneModel } from '../types';
import { LEVEL_0_ID } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { createPolygonProfile, makeId } from '../model';

/** A storey's elevation (absent storey = 0). */
export const levelElevation = (m: Pick<SceneModel, 'levels'>, levelId: Id | undefined): number =>
  m.levels[levelId ?? LEVEL_0_ID]?.elevation ?? 0;

/** The storey directly above `levelId` (the lowest higher elevation), or null. */
export const storeyAbove = (m: Pick<SceneModel, 'levels'>, levelId: Id | undefined): Level | null => {
  const z = levelElevation(m, levelId);
  let best: Level | null = null;
  for (const l of Object.values(m.levels)) if (l.elevation > z + 1e-6 && (!best || l.elevation < best.elevation)) best = l;
  return best;
};

/** Every extrusion of one part kind. */
export const partsOf = (m: Pick<SceneModel, 'extrusions'>, part: Extrusion['part']): Extrusion[] =>
  Object.values(m.extrusions).filter((ex) => ex.part === part);

/** Remove a closed profile and its edges. */
export const deleteProfile = (m: SceneModel, profileId: Id): void => {
  const p = m.profiles[profileId];
  if (!p) return;
  for (const e of p.edgeIds) delete m.edges[e];
  delete m.profiles[profileId];
};

/** Remove an extrusion with its profiles. */
export const deleteExtrusionWithProfiles = (m: SceneModel, exId: Id): void => {
  const ex = m.extrusions[exId];
  if (!ex) return;
  deleteProfile(m, ex.outerProfileId);
  for (const h of ex.holeProfileIds) deleteProfile(m, h);
  delete m.extrusions[exId];
};

/** A new extrusion record on `outline` (and `holes`); returns its id. */
export const createPartExtrusion = (
  m: SceneModel,
  spec: { name: string; outline: Vec2[]; holes?: Vec2[][]; levelId: Id; height: number; baseOffset: number } & Partial<Extrusion>,
): Id => {
  const { outline, holes, name, ...rest } = spec;
  const id = makeId('extrusion');
  m.extrusions[id] = {
    ...rest,
    id,
    name,
    type: 'extrudeRegion',
    outerProfileId: createPolygonProfile(m, outline, name),
    holeProfileIds: (holes ?? []).filter((h) => h.length >= 3).map((h, i) => createPolygonProfile(m, h, `${name} hole ${i + 1}`)),
  };
  return id;
};

/** Whether a value is a finite number. */
export const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A plain [x, y] pair, or null. */
export const readVec2 = (v: unknown): Vec2 | null =>
  Array.isArray(v) && v.length === 2 && finite(v[0]) && finite(v[1]) ? [v[0], v[1]] : null;
