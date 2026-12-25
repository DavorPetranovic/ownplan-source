/**
 * The roof demo (dev, `?demo=roof`): an L-shaped house of six walls under a
 * hip roof with one gable end (the north end of the west wing). Mutates the
 * model; returns the new ids.
 */
import { LEVEL_0_ID, type Id, type SceneModel } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { createWall, makeId } from '../model';
import { createRoof } from './element';

/** Plate line of the demo house (mm), counter-clockwise. Edge 4 runs (6000,10000) -> (0,10000). */
export const ROOF_DEMO_FOOTPRINT: Vec2[] = [
  [0, 0],
  [12000, 0],
  [12000, 6000],
  [6000, 6000],
  [6000, 10000],
  [0, 10000],
];
export const ROOF_DEMO_GABLE_EDGE = 4;
export const ROOF_DEMO_WALL_HEIGHT = 2700;

export const insertRoofDemo = (m: SceneModel, levelId: Id = LEVEL_0_ID): { wallIds: Id[]; roofId: Id } => {
  const fp = ROOF_DEMO_FOOTPRINT;
  const wallIds = fp.map((a, i) => {
    const id = createWall(m, [a, fp[(i + 1) % fp.length]], `Demo wall ${i + 1}`, { levelId, thickness: 200 });
    m.walls[id].height = ROOF_DEMO_WALL_HEIGHT;
    return id;
  });
  const materialId = makeId('mat');
  m.materials[materialId] = { id: materialId, name: 'Roof tiles', color: '#a0522d', roughness: 0.8, metalness: 0 };
  const roofId = createRoof(m, {
    name: 'Demo roof',
    footprint: fp,
    levelId,
    baseOffset: ROOF_DEMO_WALL_HEIGHT,
    edges: fp.map((_, i) => (i === ROOF_DEMO_GABLE_EDGE ? { gable: true } : {})),
    pitch: (25 * Math.PI) / 180,
    overhang: 450,
    vergeOverhang: 300,
    thickness: 250,
    materialId,
  });
  return { wallIds, roofId };
};

/** Plate line of the splayed-bay house (mm): a 16 x 6 m box with a 4 m bay whose sides splay at 30 degrees. */
const BAY = Math.tan((30 * Math.PI) / 180) * 1200;
export const ROOF_SKELETON_DEMO_BAY: Vec2[] = [
  [0, 0],
  [6000, 0],
  [6000 + BAY, -1200],
  [10000 - BAY, -1200],
  [10000, 0],
  [16000, 0],
  [16000, 6000],
  [0, 6000],
];
/** Plate line of the second house (mm), 10 m east of the first: a 10 x 7 m box with a 40 degree front slope. */
export const ROOF_SKELETON_DEMO_PITCHED: Vec2[] = [
  [20000, 0],
  [30000, 0],
  [30000, 7000],
  [20000, 7000],
];

/**
 * The skeleton roof demo (dev, `?demo=roofskeleton`, roof stage 7): two
 * houses of walls. The first has a splayed bay under a hip roof at 25
 * degrees; the second has gable ends, a 40 degree front and a 20 degree back.
 * Both solve with roof-skeleton-2d@1. Mutates the model; returns the roof ids.
 */
export const insertRoofSkeletonDemo = (m: SceneModel, levelId: Id = LEVEL_0_ID): Id[] => {
  const materialId = makeId('mat');
  m.materials[materialId] = { id: materialId, name: 'Roof tiles', color: '#a0522d', roughness: 0.8, metalness: 0 };
  const deg = (d: number) => (d * Math.PI) / 180;
  const house = (fp: Vec2[], name: string) =>
    fp.forEach((a, i) => {
      const id = createWall(m, [a, fp[(i + 1) % fp.length]], `${name} wall ${i + 1}`, { levelId, thickness: 200 });
      m.walls[id].height = ROOF_DEMO_WALL_HEIGHT;
    });
  house(ROOF_SKELETON_DEMO_BAY, 'Bay');
  house(ROOF_SKELETON_DEMO_PITCHED, 'Pitched');
  const common = { levelId, baseOffset: ROOF_DEMO_WALL_HEIGHT, overhang: 450, vergeOverhang: 300, thickness: 250, materialId };
  return [
    createRoof(m, { ...common, name: 'Bay roof', footprint: ROOF_SKELETON_DEMO_BAY, pitch: deg(25) }),
    createRoof(m, {
      ...common,
      name: 'Two-pitch roof',
      footprint: ROOF_SKELETON_DEMO_PITCHED,
      pitch: deg(20),
      edges: [{ pitch: deg(40) }, { gable: true }, {}, { gable: true }],
    }),
  ];
};
