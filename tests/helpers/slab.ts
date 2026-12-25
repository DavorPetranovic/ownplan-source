/** A slab as the Slab tool draws one: its top flush with its storey unless `patch` says otherwise. */
import { createPolygonProfile, type Extrusion, type SceneModel } from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';

export const addSlab = (m: SceneModel, id: string, ring: Vec2[], patch: Partial<Extrusion> = {}, holes: Vec2[][] = []): SceneModel => {
  m.extrusions[id] = {
    id,
    name: id,
    type: 'extrudeRegion',
    outerProfileId: createPolygonProfile(m, ring, id),
    holeProfileIds: holes.map((h, i) => createPolygonProfile(m, h, `${id} hole ${i}`)),
    height: 200,
    baseOffset: -200,
    ...patch,
  };
  return m;
};
