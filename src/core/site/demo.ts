/**
 * The site plan demo (dev, `?demo=site`, v104): the surfaces demo house on its
 * sloping site, with contours and spot levels on the terrain, a grid A-C by
 * 1-3 over the house, a driveway gradient arrow, stormwater pits, downpipes
 * and pipes, a boundary fence and a retaining wall cut into the slope.
 * Mutates the model; returns the new ids. Trees are placed by the store
 * (they are object catalog types).
 */
import { LEVEL_0_ID, type Id, type SceneModel, type SiteMarkAnno } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { createWall, makeId } from '../model';
import { insertSurfacesDemo } from '../schedule/demo';
import { FENCE_HEIGHT, FENCE_THICKNESS } from './siteMarks';

/** The surfaces demo's ground: Z = (x + 10000) / 20. */
const groundZ = (x: number): number => (x + 10000) / 20;

export interface SiteDemoIds {
  terrainId: Id;
  gridIds: Id[];
  markIds: Id[];
  fenceId: Id;
  retainingId: Id;
}

export const insertSiteDemo = (m: SceneModel): SiteDemoIds => {
  const { terrainId } = insertSurfacesDemo(m);
  const t = m.terrains[terrainId];
  // Contours every 250 mm of fall across the site (north-south lines), and spot levels.
  for (let z = 250; z < groundZ(22000); z += 250) {
    const x = z * 20 - 10000;
    const id = makeId('contour');
    t.contours[id] = { id, points: [[x, -8000, z], [x, 22000, z]] };
  }
  for (const [x, y] of [[-6000, 18000], [20000, -4000], [8000, 16000]] as Vec2[]) {
    const id = makeId('spot');
    t.points[id] = { id, position: [x, y, groundZ(x)] };
  }

  const mark = (spec: Omit<SiteMarkAnno, 'id' | 'kind'>): Id => {
    const id = makeId('site');
    m.annotations[id] = { id, kind: 'siteMark', ...spec };
    return id;
  };
  const gridIds = [
    mark({ mark: 'grid', points: [[0, -2500], [0, 12500]], label: 'A' }),
    mark({ mark: 'grid', points: [[6000, -2500], [6000, 12500]], label: 'B' }),
    mark({ mark: 'grid', points: [[12000, -2500], [12000, 12500]], label: 'C' }),
    mark({ mark: 'grid', points: [[-2500, 0], [14500, 0]], label: '1' }),
    mark({ mark: 'grid', points: [[-2500, 6000], [14500, 6000]], label: '2' }),
    mark({ mark: 'grid', points: [[-2500, 10000], [14500, 10000]], label: '3' }),
  ];
  const lv = { levelId: LEVEL_0_ID };
  const markIds = [
    // Up the driveway from the street (typed RLs) to the apron, then across the fall (read from the terrain).
    mark({ mark: 'gradient', points: [[14500, -7500], [14500, 3500]], levels: [550, 1300], ...lv }),
    mark({ mark: 'gradient', points: [[16000, 3500], [21000, 3500]], ...lv }),
    mark({ mark: 'downpipe', points: [[200, 200]], label: 'DP1', size: 90, ...lv }),
    mark({ mark: 'downpipe', points: [[11800, 200]], label: 'DP2', size: 90, ...lv }),
    mark({ mark: 'pit', points: [[11800, -2000]], label: 'SWP1', size: 450, ...lv }),
    mark({ mark: 'pit', points: [[18000, -6000]], label: 'SWP2', size: 600, ...lv }),
    mark({ mark: 'pipe', points: [[200, 200], [200, -2000], [11800, -2000]], size: 100, grade: 1, ...lv }),
    mark({ mark: 'pipe', points: [[11800, 200], [11800, -2000]], size: 90, grade: 1, ...lv }),
    mark({ mark: 'pipe', points: [[11800, -2000], [18000, -6000]], size: 150, grade: 1, ...lv }),
  ];

  // A fence on the west boundary, and a retaining wall cut across the fall.
  const fenceId = createWall(m, [[-9800, -7800], [-9800, 21800]], 'Fence 1', { levelId: LEVEL_0_ID, thickness: FENCE_THICKNESS });
  m.walls[fenceId].siteKind = 'fence';
  m.walls[fenceId].height = FENCE_HEIGHT;
  m.walls[fenceId].baseOffset = Math.round(groundZ(-9800));
  const retainingId = createWall(m, [[-6000, 14000], [-6000, 21000]], 'Retaining Wall 1', { levelId: LEVEL_0_ID, thickness: 200 });
  const rw = m.walls[retainingId];
  rw.siteKind = 'retaining';
  // The ground falls only 25 mm across it, so it stands 1200 high from just below grade.
  rw.height = 1200;
  rw.baseOffset = Math.round(groundZ(-6000)) - 200;
  return { terrainId, gridIds, markIds, fenceId, retainingId };
};
