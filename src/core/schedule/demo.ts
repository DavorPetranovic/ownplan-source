/**
 * The site surfaces demo (dev, `?demo=surfaces`, v88): the roof demo house on
 * a site sloping 1 in 20 to the east, with a ground slab, a pool, a driveway, a
 * paved side path and a deep soil zone, and the three schedules beside it.
 * Mutates the model; returns the new ids.
 */
import { LEVEL_0_ID, type Id, type SceneModel, type SurfaceClass, type TerrainRegion } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { createPolygonProfile, ensureTerrainRegionProfile, makeId } from '../model';
import { insertRoofDemo, ROOF_DEMO_FOOTPRINT } from '../roofs/demo';

const rect = (x: number, y: number, w: number, h: number): Vec2[] => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];

/** Site boundary (mm) and its fall: Z = (x - SITE_X0) / 20. */
export const SURFACES_DEMO_SITE: Vec2[] = rect(-10000, -8000, 32000, 30000);
const SITE_X0 = -10000;
const groundZ = (x: number): number => (x - SITE_X0) / 20;

export const insertSurfacesDemo = (m: SceneModel): { terrainId: Id; scheduleIds: Id[] } => {
  insertRoofDemo(m);

  const terrainId = makeId('terrain');
  const grass = makeId('mat');
  const paving = makeId('mat');
  const deep = makeId('mat');
  m.materials[grass] = { id: grass, name: 'Lawn', color: '#7fa45a', roughness: 0.9, metalness: 0 };
  m.materials[paving] = { id: paving, name: 'Paving', color: '#b8b2a7', roughness: 0.8, metalness: 0 };
  m.materials[deep] = { id: deep, name: 'Garden bed', color: '#5e7d3a', roughness: 0.95, metalness: 0 };
  const regions: Record<Id, TerrainRegion> = {};
  const region = (name: string, outline: Vec2[], materialId: Id, surfaceClass: SurfaceClass, finishedLevel?: number) => {
    const id = makeId('region');
    regions[id] = {
      id,
      name,
      outline,
      materialId,
      ...(surfaceClass === 'landscaped' ? {} : { surfaceClass }),
      ...(finishedLevel === undefined ? {} : { finishedLevel }),
    };
  };
  region('Driveway', rect(12500, -8000, 4000, 12000), paving, 'driveway', 1300);
  region('Side path', rect(-3000, 0, 2500, 10000), paving, 'impervious');
  region('Deep soil', rect(-9000, 12000, 14000, 9000), deep, 'deepSoil');
  m.terrains[terrainId] = {
    id: terrainId,
    name: 'Site',
    boundary: SURFACES_DEMO_SITE.map(([x, y]) => [x, y, groundZ(x)] as [number, number, number]),
    points: {},
    contours: {},
    regions,
    materialId: grass,
  };
  for (const r of Object.values(regions)) ensureTerrainRegionProfile(m, r);

  const solid = (name: string, ring: Vec2[], height: number, baseOffset: number, surfaceClass: SurfaceClass) => {
    const id = makeId('extrusion');
    m.extrusions[id] = {
      id,
      name,
      type: 'extrudeRegion',
      outerProfileId: createPolygonProfile(m, ring, `${name} outline`),
      holeProfileIds: [],
      height,
      levelId: LEVEL_0_ID,
      baseOffset,
      surfaceClass,
    };
  };
  solid('Ground slab', ROOF_DEMO_FOOTPRINT, 300, 400, 'building');
  solid('Pool', rect(14000, 12000, 4000, 8000), 1500, 0, 'pool');

  const scheduleIds = (
    [
      ['Area schedule', 'area', [24000, 21000]],
      ['Roof catchment', 'roofCatchment', [24000, 6000]],
      ['Cut and fill', 'cutFill', [24000, 0]],
    ] as const
  ).map(([title, table, position]) => {
    const id = makeId('sched');
    m.annotations[id] = {
      id,
      kind: 'schedule',
      position: [position[0], position[1]],
      title,
      ...(table === 'area' ? {} : { table }),
    };
    return id;
  });
  return { terrainId, scheduleIds };
};
