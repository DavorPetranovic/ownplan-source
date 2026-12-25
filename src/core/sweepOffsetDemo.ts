/**
 * `?demo=sweep` (dev; G34): a sweep, a loft, an L polyline with an arc, a
 * curved wall and two overlapping fills, laid out apart on one storey, to try
 * the sweep / loft pick and palette, Offset and the region booleans.
 */
import { type SceneModel } from './types';
import { type Vec2 } from './geometry/vec2';
import { createFilledRegion, createOpenPathProfile, createPolygonProfile, createSweep, createLoft, createWall } from './model';

const square = (x: number, y: number, w: number): Vec2[] => [
  [x, y],
  [x + w, y],
  [x + w, y + w],
  [x, y + w],
];

export const insertSweepOffsetDemo = (m: SceneModel): void => {
  // A handrail-like sweep: a 300 x 400 section along an L rail with a rounded corner.
  const section = createFilledRegion(m, [[8000, 8000], [8300, 8000], [8300, 8400], [8000, 8400]], 'Sweep section');
  const rail = createOpenPathProfile(m, [[0, 0], [3000, 0], [4000, 1000], [4000, 3000]], 'Sweep rail', undefined, undefined, false, [0, Math.PI / 2, 0]);
  createSweep(m, m.filledRegions[section].outerProfileId, rail, { name: 'Sweep' });
  // A tapering loft: a 1.2 m square base to a 600 mm square top.
  const base = createPolygonProfile(m, square(6000, 0, 1200), 'Loft base');
  const top = createPolygonProfile(m, square(6300, 300, 600), 'Loft top');
  createLoft(m, [base, top], { sectionHeights: [0, 1500], name: 'Loft' });
  // Offset targets: an L polyline ending in an arc, and a curved wall.
  createOpenPathProfile(m, [[0, 5000], [2000, 5000], [2000, 7000], [3000, 8000]], 'L polyline', undefined, undefined, false, [0, 0, -Math.PI / 2]);
  createWall(m, [[0, 10000], [3000, 10000], [5000, 12000]], 'Wall', { thickness: 200, sweeps: [0, Math.PI / 4] });
  // Region booleans: two overlapping fills.
  createFilledRegion(m, square(6000, 5000, 1500), 'Fill A');
  createFilledRegion(m, square(6750, 5750, 1500), 'Fill B');
};
