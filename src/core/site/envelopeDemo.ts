/**
 * The planning envelope demo (dev, `?demo=envelope`): the roof demo house on
 * a skewed lot of sloping natural ground with a 4.0 m height limit and front,
 * side and rear setbacks, a flat finished-ground pad around the house, and
 * the four elevations. The hip ridge rises above the height plane, so each
 * elevation shows the breach. Mutates the model; returns the new ids.
 */
import { LEVEL_0_ID, type Id, type SceneModel, type Terrain } from '../types';
import { makeId } from '../model';
import { insertRoofDemo } from '../roofs/demo';
import { addFourElevations } from '../view/elevations';

/** The lot (mm), counter-clockwise: edge 0 is the street front, edge 2 the rear. */
export const ENVELOPE_DEMO_LOT: [number, number][] = [
  [-6000, -8000],
  [20000, -8000],
  [23000, 18000],
  [-3000, 18000],
];
export const ENVELOPE_DEMO_MAX_HEIGHT = 4000;
/** Natural ground: rising 1 in 25 to the north. */
export const envelopeDemoGround = (y: number): number => 0.04 * y - 400;

export const insertEnvelopeDemo = (m: SceneModel): { roofId: Id; siteId: Id; padId: Id; elevationIds: Id[] } => {
  const { roofId } = insertRoofDemo(m, LEVEL_0_ID);
  const siteId = makeId('terrain');
  const site: Terrain = {
    id: siteId,
    name: 'Site',
    boundary: ENVELOPE_DEMO_LOT.map(([x, y]) => [x, y, envelopeDemoGround(y)]),
    points: {},
    contours: {},
    regions: {},
    envelope: {
      maxHeight: ENVELOPE_DEMO_MAX_HEIGHT,
      edges: [
        { role: 'front', distance: 6000 },
        { role: 'side', distance: 1500 },
        { role: 'rear', distance: 6000 },
        { role: 'side', distance: 1500 },
      ],
    },
  };
  m.terrains[siteId] = site;
  const padId = makeId('terrain');
  m.terrains[padId] = {
    id: padId,
    name: 'Finished ground',
    boundary: [
      [-1500, -1500, 0],
      [13500, -1500, 0],
      [13500, 11500, 0],
      [-1500, 11500, 0],
    ],
    points: {},
    contours: {},
    regions: {},
    ground: 'finished',
  };
  const elevationIds = addFourElevations(m, { makeId });
  return { roofId, siteId, padId, elevationIds };
};
