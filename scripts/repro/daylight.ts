/**
 * A model to judge the light of 3D views by: two slabs on steel columns with
 * glass walls, a plain block, a row of posts and a low wall on a site 200 m
 * wide, and one saved 3D view per time of day.
 *
 *   npx vite-node scripts/repro/daylight.ts
 *
 * Writes the next dev save (`dev-saves/save-NNNN.json`), which the dev server opens.
 */
import { makeId, type Id, type SceneModel, type StyleLight3D, type ViewCamera3D } from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import { authorRegion, newModel, rect, singleSpaceProject, writeDevSave } from './kit';

const m: SceneModel = newModel();

const material = (name: string, color: string, roughness: number, metalness: number, opacity?: number): Id => {
  const id = makeId('material');
  m.materials[id] = { id, name, color, roughness, metalness, ...(opacity !== undefined ? { opacity } : {}) };
  return id;
};
const white = material('White steel', '#f2f1ec', 0.5, 0);
const stone = material('Stone', '#d9d0bf', 0.6, 0);
const concrete = material('Concrete', '#a8a59c', 0.85, 0);
const timber = material('Timber', '#9a6a3f', 0.6, 0);
const glass = material('Glass', '#cfe0dc', 0.05, 0, 0.25);
const grass = material('Grass', '#6f7f45', 0.95, 0);

const solid = (name: string, ring: Vec2[], z: number, height: number, materialId: Id): void => {
  const id = authorRegion(m, ring, name, { height });
  Object.assign(m.extrusions[id], { baseOffset: z, materialId });
};

// The ground: 200 x 160 m, a slow fall and a few swells.
const site = makeId('terrain');
const height = (x: number, y: number): number => Math.round(450 * Math.sin(x / 26000) + 350 * Math.cos(y / 19000) + y / 130 - 900);
const at = (x: number, y: number): [number, number, number] => [x, y, height(x, y)];
const flat = (x: number, y: number): number => (Math.abs(x - 12000) < 24000 && Math.abs(y - 4500) < 18000 ? 0 : height(x, y));
const boundary: [number, number, number][] = [];
for (let i = 0; i < 20; i++) boundary.push(at(-100000 + i * 10000, -80000));
for (let i = 0; i < 16; i++) boundary.push(at(100000, -80000 + i * 10000));
for (let i = 0; i < 20; i++) boundary.push(at(100000 - i * 10000, 80000));
for (let i = 0; i < 16; i++) boundary.push(at(-100000, 80000 - i * 10000));
m.terrains[site] = { id: site, name: 'Site', boundary, points: {}, contours: {}, regions: {}, materialId: grass };
for (let x = -96000; x <= 96000; x += 8000) {
  for (let y = -76000; y <= 76000; y += 8000) {
    const id = makeId('tp');
    m.terrains[site].points[id] = { id, position: [x, y, flat(x, y)] } as SceneModel['terrains'][string]['points'][string];
  }
}

// The pavilion: floor and roof slabs, 200 mm columns outside them, glass, a timber core.
solid('Floor', rect(0, 0, 24000, 9000), 1200, 400, stone);
solid('Roof', rect(0, 0, 24000, 9000), 4600, 400, white);
solid('Terrace', rect(-9000, -4500, 17000, 4300), 500, 250, stone);
for (let i = 0; i < 4; i++) {
  const x = 900 + i * 7333;
  solid(`Column S${i}`, rect(x, -210, 200, 200), 0, 5000, white);
  solid(`Column N${i}`, rect(x, 9010, 200, 200), 0, 5000, white);
}
solid('Glass S', rect(6000, 300, 17700, 12), 1600, 3000, glass);
solid('Glass N', rect(6000, 8688, 17700, 12), 1600, 3000, glass);
solid('Glass E', rect(23688, 312, 12, 8376), 1600, 3000, glass);
solid('Glass W', rect(6000, 312, 12, 8376), 1600, 3000, glass);
for (let x = 8950; x < 23000; x += 2950) solid('Mullion', rect(x, 280, 50, 60), 1600, 3000, white);
solid('Core', rect(10000, 3500, 7000, 2600), 1600, 2400, timber);
solid('Step', rect(-3500, -5000, 2600, 500), 0, 170, stone);
solid('Table', rect(18500, 2400, 2200, 1000), 2300, 40, timber);
for (const [x, y] of [[18560, 2460], [20590, 2460], [18560, 3290], [20590, 3290]]) solid('Leg', rect(x, y, 50, 50), 1600, 700, white);

// Plain objects near and far.
solid('Block', rect(34000, 12000, 8000, 8000), -200, 6200, concrete);
solid('Low wall', rect(-14000, -15000, 30000, 250), -2500, 3400, concrete);
for (let i = 0; i < 10; i++) solid('Post', rect(-60000 + i * 6000, 45000, 120, 120), -1600, 3600, timber);

const when = (hour: number): StyleLight3D => ({
  on: true,
  source: 'sky',
  when: { date: { year: 2026, month: 12, day: 13 }, hour },
  clouds: 0.5,
  effects: 'ao',
  bloom: 0.3,
});
const eye = (position: ViewCamera3D['position'], target: ViewCamera3D['target'], lens: Partial<ViewCamera3D> = {}): ViewCamera3D => ({ position, target, ...lens });
const CAMERAS: Record<string, ViewCamera3D> = {
  lawn: eye([-17000, -24000, 1700], [9000, 2500, 2900], { fov: 40 }),
  close: eye([-2500, -6500, 1700], [4500, 1500, 2300]),
  inside: eye([21500, 7000, 3200], [9000, -2000, 2600], { fov: 55 }),
  above: eye([-70000, -90000, 60000], [8000, 5000, 0]),
};
const HOURS: [string, number][] = [
  ['09:00', 9],
  ['13:00', 13],
  ['18:30', 18.5],
  ['Dusk', 19.2],
];
for (const [hourName, hour] of HOURS) {
  const style = makeId('style3d');
  m.styles3d[style] = { id: style, name: hourName, faceStyle: 'by-material', shadows: true, light: when(hour) };
  for (const [camName, camera3d] of Object.entries(CAMERAS)) {
    const id = `view_${camName}_${hour}`;
    m.views[id] = { id, name: `${camName} ${hourName}`, kind: '3d', scale: 100, camera3d, style3dId: style };
  }
}

console.log(writeDevSave(singleSpaceProject(m, 'Daylight')));
