/**
 * The levels demo (dev, `?demo=levels`, v94): the roof demo house on a site
 * that falls west to east, a project datum of RL 23.500, the four
 * elevations, and one of each level annotation:
 *  - spot levels on the plan: on the site either side of the house and one
 *    inside it, each reading the surface under it (the ground under the
 *    house on the floor plan, the roof on the Roof Plan view it adds);
 *  - on the South elevation: a level marker on the ground storey, one at the
 *    wall plate, and a level dimension from floor to plate;
 *  - on the East elevation: an angular dimension on the 25 degree roof pitch.
 * Mutates the model; returns the new ids.
 */
import { LEVEL_0_ID, type Id, type SceneModel, type SectionLine } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { makeId } from '../model';
import { insertRoofDemo, ROOF_DEMO_WALL_HEIGHT } from '../roofs/demo';
import { addFourElevations, elevationFaceOf } from '../view/elevations';
import { sectionPlaneOf } from '../view/sectionScene';
import { levelDimPointsBetween } from './levels';

/** The demo project datum: model 0 sits at RL 23.500. */
export const LEVELS_DEMO_DATUM = 23500;

/** The demo site: z (mm) at plan x, falling 750 mm over 24 m from west to east, always below the floor. */
export const levelsDemoSiteZ = (x: number): number => -150 - 0.03125 * (x + 6000);

export const insertLevelsDemo = (
  m: SceneModel,
): { roofId: Id; terrainId: Id; southViewId: Id | null; eastViewId: Id | null; annotationIds: Id[] } => {
  const { roofId } = insertRoofDemo(m, LEVEL_0_ID);
  const terrainId = makeId('terrain');
  const corner = (x: number, y: number): [number, number, number] => [x, y, levelsDemoSiteZ(x)];
  m.terrains[terrainId] = {
    id: terrainId,
    name: 'Site',
    boundary: [corner(-6000, -6000), corner(18000, -6000), corner(18000, 16000), corner(-6000, 16000)],
    points: {},
    contours: {},
    regions: {},
  };
  m.docSettings = { ...m.docSettings, datumOffset: LEVELS_DEMO_DATUM };
  addFourElevations(m, { makeId });
  const lineOf = (face: 'south' | 'east'): SectionLine | undefined =>
    Object.values(m.sectionLines).find((l) => elevationFaceOf(l) === face);
  const ids: Id[] = [];
  const add = (a: Record<string, unknown>): void => {
    const id = makeId('anno');
    m.annotations[id] = { ...a, id } as SceneModel['annotations'][Id];
    ids.push(id);
  };
  for (const p of [[-3000, 3000], [15000, 3000], [3000, 3000]] as Vec2[]) add({ kind: 'spotLevel', position: p, levelId: LEVEL_0_ID });
  // A roof plan of the storey: there the spot inside the house reads the roof.
  const roofPlanId = makeId('view');
  m.views[roofPlanId] = { id: roofPlanId, name: 'Roof Plan', kind: 'plan', levelId: LEVEL_0_ID, scale: 100, roofPlan: true };

  const hOn = (line: SectionLine) => {
    const plane = sectionPlaneOf(line)!;
    return (p: Vec2): number => (p[0] - plane.origin[0]) * plane.h[0] + (p[1] - plane.origin[1]) * plane.h[1];
  };
  const south = lineOf('south');
  if (south?.viewId) {
    const h = hOn(south);
    const [left, right] = [h([-1500, 0]), h([13500, 0])].sort((a, b) => a - b);
    add({ kind: 'levelMarker', hostViewId: south.viewId, position: [left - 2500, 0], levelId: LEVEL_0_ID });
    add({ kind: 'levelMarker', hostViewId: south.viewId, position: [left - 2500, ROOF_DEMO_WALL_HEIGHT] });
    add({ kind: 'levelDim', hostViewId: south.viewId, h: right, points: levelDimPointsBetween(m, 0, ROOF_DEMO_WALL_HEIGHT) });
  }
  const east = lineOf('east');
  if (east?.viewId) {
    const h = hOn(east);
    // The south eave of the east wing, seen end on: the roof rises at 25 degrees.
    const eave = h([12000, -450]);
    const inward = h([12000, 1500]);
    const z = ROOF_DEMO_WALL_HEIGHT - 450 * Math.tan((25 * Math.PI) / 180);
    add({
      kind: 'angleDim',
      hostViewId: east.viewId,
      vertex: [eave, z],
      a: [inward, z],
      b: [inward, z + 1950 * Math.tan((25 * Math.PI) / 180)],
    });
  }
  return { roofId, terrainId, southViewId: south?.viewId ?? null, eastViewId: east?.viewId ?? null, annotationIds: ids };
};
