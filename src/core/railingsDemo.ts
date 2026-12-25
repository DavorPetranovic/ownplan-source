/**
 * The railings demo (dev, `?demo=railings`): a raised deck with a baluster
 * railing on its edge, a stair with a baluster railing on its left and glass
 * on its right, a solid balustrade, and a free railing whose 150 mm baluster
 * centres fail the 125 mm gap check. Mutates the model; returns the new ids.
 */
import { LEVEL_0_ID, type Id, type SceneModel } from './types';
import { createPolygonProfile, makeId } from './model';
import { createStair } from './stair';
import { createRailing, railingOnSlabSpec, railingOnStairSpec } from './railings';

export const insertRailingsDemo = (m: SceneModel, levelId: Id = LEVEL_0_ID): { stairId: Id; slabId: Id; railingIds: Id[] } => {
  // A deck 800 mm up (200 thick on a 600 mm base offset).
  const profileId = createPolygonProfile(
    m,
    [
      [0, 0],
      [6000, 0],
      [6000, 4000],
      [0, 4000],
    ],
    'Deck',
  );
  const slabId = makeId('extrusion');
  m.extrusions[slabId] = {
    id: slabId,
    name: 'Deck',
    type: 'extrudeRegion',
    outerProfileId: profileId,
    holeProfileIds: [],
    height: 200,
    baseOffset: 600,
    levelId,
  };
  const stairId = createStair(m, { position: [8000, 0], rotation: Math.PI / 2, levelId, width: 1000, going: 250, risers: 15 });
  const railingIds: Id[] = [];
  const slab = railingOnSlabSpec(m, slabId);
  if (slab) railingIds.push(createRailing(m, { ...slab, name: 'Deck railing' }));
  const left = railingOnStairSpec(m, stairId, 'left');
  if (left) railingIds.push(createRailing(m, { ...left, name: 'Stair railing left' }));
  const right = railingOnStairSpec(m, stairId, 'right');
  if (right) railingIds.push(createRailing(m, { ...right, name: 'Stair railing right', type: 'glass' }));
  railingIds.push(
    createRailing(m, {
      name: 'Solid balustrade',
      path: [
        [0, -2000],
        [3000, -2000],
        [3000, -3500],
      ],
      type: 'solid',
      levelId,
    }),
  );
  railingIds.push(
    createRailing(m, {
      name: 'Wide balusters',
      path: [
        [4000, -2000],
        [7000, -2000],
      ],
      balusterSpacing: 150,
      levelId,
    }),
  );
  return { stairId, slabId, railingIds };
};
