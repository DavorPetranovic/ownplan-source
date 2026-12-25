/**
 * The slab demo (dev, `?demo=slabs`): a ground slab and a first floor slab,
 * each with a layer build-up, a stair between them that cuts its stairwell
 * out of the first floor, a drawn hole, and a section through the stair.
 * Mutates the model; returns the new ids.
 */
import { LEVEL_0_ID, type Id, type SceneModel } from './types';
import { createPolygonProfile, makeId } from './model';
import { createStair } from './stair';
import { syncSlabHeights } from './slabs';
import type { Vec2 } from './geometry/vec2';

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

export const insertSlabDemo = (
  m: SceneModel,
  spaceId?: Id,
): { groundId: Id; floorId: Id; stairId: Id; sectionLineId: Id } => {
  // A storey 3000 above the ground floor.
  let upper = Object.values(m.levels).find((l) => l.elevation === 3000);
  if (!upper) {
    const id = makeId('level');
    m.levels[id] = { id, name: 'First floor', elevation: 3000 };
    upper = m.levels[id];
  }
  const mat = (name: string, color: string): Id => {
    const id = makeId('mat');
    m.materials[id] = { id, name, color, roughness: 0.8, metalness: 0 };
    return id;
  };
  const tiles = mat('Tiles', '#c9b79c');
  const screed = mat('Screed', '#bdbdbd');
  const concrete = mat('Concrete', '#8a8f98');
  const timber = mat('Timber', '#b07a45');
  const plaster = mat('Plaster', '#e8e2d6');
  m.slabTypes = m.slabTypes ?? {};
  const groundType = makeId('slabtype');
  m.slabTypes[groundType] = {
    id: groundType,
    name: 'Ground slab 300',
    layers: [
      { name: 'Tiles', materialId: tiles, thickness: 20 },
      { name: 'Screed', materialId: screed, thickness: 50 },
      { name: 'Concrete', materialId: concrete, thickness: 230 },
    ],
  };
  const floorType = makeId('slabtype');
  m.slabTypes[floorType] = {
    id: floorType,
    name: 'Suspended floor 250',
    layers: [
      { name: 'Timber', materialId: timber, thickness: 20 },
      { name: 'Concrete', materialId: concrete, thickness: 200 },
      { name: 'Plaster', materialId: plaster, thickness: 30 },
    ],
  };
  const slab = (name: string, levelId: Id, typeId: Id, baseOffset: number): Id => {
    const id = makeId('extrusion');
    m.extrusions[id] = {
      id,
      name,
      type: 'extrudeRegion',
      outerProfileId: createPolygonProfile(m, rect(0, 0, 8000, 6000), name),
      holeProfileIds: [],
      height: 0,
      levelId,
      baseOffset,
      slabTypeId: typeId,
    };
    return id;
  };
  // Tops at the storey levels: the build-up hangs below.
  const groundId = slab('Ground slab', LEVEL_0_ID, groundType, -300);
  const floorId = slab('First floor slab', upper.id, floorType, -250);
  m.extrusions[floorId].holeProfileIds = [createPolygonProfile(m, rect(6500, 4000, 7300, 4800), 'Hole 1')];
  m.extrusions[floorId].stairwells = true;
  syncSlabHeights(m);
  const stairId = createStair(m, { position: [2000, 1500], rotation: 0, risers: 17, width: 1000, going: 250, levelId: LEVEL_0_ID });
  // A section along the flight, looking north.
  const sectionLineId = makeId('secline');
  const viewId = makeId('view');
  m.views[viewId] = { id: viewId, name: 'Slab section', kind: 'section', scale: 50, ...(spaceId ? { spaceId } : {}), sectionLineId };
  m.sectionLines[sectionLineId] = { id: sectionLineId, name: 'Slab section', a: [-1000, 1500], b: [9000, 1500], side: 1, viewId };
  return { groundId, floorId, stairId, sectionLineId };
};
