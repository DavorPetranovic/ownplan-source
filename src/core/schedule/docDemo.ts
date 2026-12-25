/**
 * The schedules demo (dev, `?demo=schedules`, v103): the rooms demo plan with
 * doors and windows on every side (two opening types with frame and glazing,
 * one window overriding its glazing), product data on three materials, two
 * planted garden beds, three sheets with revisions, and the door and window
 * schedule, finishes schedule, drawing index, planting schedule and materials
 * legend beside the plan. Mutates the model; returns the new ids.
 */
import { type Id, type OpeningObjectType, type SceneModel, type ScheduleTable, type Sheet, type WallOpening } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { emptyModel, ensureTerrainRegionProfile, makeId } from '../model';
import { insertRoomsDemo } from '../roomsDemo';
import { createOpening } from '../wall/openings';

const rect = (x: number, y: number, w: number, h: number): Vec2[] => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];

/** A type snapshot with schedule data only (its 3D body is a plain hole). */
const scheduleType = (id: Id, name: string, kind: 'door' | 'window', spec: OpeningObjectType['spec']): OpeningObjectType => ({
  id,
  name,
  kind,
  rev: 'demo',
  spec,
  def: emptyModel(),
});

export const insertSchedulesDemo = (m: SceneModel): { scheduleIds: Id[]; openingIds: Id[] } => {
  const { wallIds } = insertRoomsDemo(m);
  // Drop the rooms demo's own room schedule: the finishes schedule replaces it.
  for (const a of Object.values(m.annotations)) if (a.kind === 'schedule') delete m.annotations[a.id];
  const [south, east, north, west, partition] = wallIds;

  const doorType = 'demo-type-door';
  const winType = 'demo-type-window';
  m.openingTypes = {
    ...(m.openingTypes ?? {}),
    [doorType]: scheduleType(doorType, 'Door - Single Hinged', 'door', { frame: 'Timber, painted' }),
    [winType]: scheduleType(winType, 'Window - Sliding', 'window', {
      frame: 'Aluminium, powder coated',
      glazing: { type: 'Double clear', uValue: 4.3, shgc: 0.57 },
    }),
  };
  const openingIds: Id[] = [];
  const add = (wallId: Id, distance: number, width: number, kind: 'door' | 'window', typeId: Id, extra: Partial<WallOpening> = {}) => {
    const id = createOpening(m, { wallId, segIndex: 0, distance, width, kind, ...(kind === 'window' ? { sillHeight: 900, headHeight: 2100 } : { headHeight: 2100 }) });
    if (!id) return;
    Object.assign(m.openings![id], { typeId, ...extra });
    openingIds.push(id);
  };
  add(south, 1500, 820, 'door', doorType);
  add(south, 3000, 1800, 'window', winType);
  add(north, 1500, 1800, 'window', winType);
  add(east, 2000, 1800, 'window', winType);
  add(west, 1000, 1200, 'window', winType, {
    spec: { glazing: { type: 'Double low-E', uValue: 2.9, shgc: 0.4 } },
    remarks: 'Obscure glass',
  });
  add(partition, 1500, 820, 'door', doorType);

  // Product data on the room finishes' materials.
  const material = (name: string, color: string, product: NonNullable<SceneModel['materials'][Id]['product']>): Id => {
    const id = makeId('mat');
    m.materials[id] = { id, name, color, roughness: 0.8, metalness: 0, product };
    return id;
  };
  material('Timber', '#b98a55', { manufacturer: 'Example Timber Co', product: 'Hardwood flooring 130', colour: 'Natural', code: 'FL-01' });
  material('Carpet', '#9a8f84', { manufacturer: 'Example Flooring Co', product: 'Loop pile', colour: 'Stone', code: 'FL-02' });
  material('Paint', '#efece6', { manufacturer: 'Example Paints', product: 'Interior low sheen', colour: 'Warm White', code: 'PT-01' });
  const bed = material('Garden bed', '#5e7d3a', { manufacturer: '', product: 'Native mulch', colour: '', code: 'LS-01' });
  const lawn = material('Lawn', '#7fa45a', {});

  // A small site with two planted beds and a lawn.
  const terrainId = makeId('terrain');
  const regions: SceneModel['terrains'][Id]['regions'] = {};
  const region = (name: string, outline: Vec2[]) => {
    const id = makeId('region');
    regions[id] = { id, name, outline, materialId: bed, surfaceClass: 'deepSoil' };
  };
  region('Lomandra longifolia', rect(-3000, -3000, 6000, 2000));
  region('Lomandra longifolia', rect(5000, -3000, 4000, 2000));
  region('Westringia fruticosa', rect(-3000, 8000, 13000, 2000));
  m.terrains[terrainId] = {
    id: terrainId,
    name: 'Site',
    boundary: rect(-4000, -4000, 15000, 15000).map(([x, y]) => [x, y, 0] as [number, number, number]),
    points: {},
    contours: {},
    regions,
    materialId: lawn,
  };
  for (const r of Object.values(regions)) ensureTerrainRegionProfile(m, r);

  // Three sheets with revisions and dates for the drawing index.
  const sheet = (number: string, name: string, revision: string, date: string): void => {
    const id = makeId('sheet');
    const s: Sheet = { id, name, size: 'A3', viewports: {}, number, titleBlock: { revision, date } };
    m.sheets[id] = s;
    m.sheetOrder.push(id);
  };
  sheet('A-001', 'Cover and drawing index', 'B', '2026-11-21');
  sheet('A-101', 'Ground floor plan', 'C', '2026-11-21');
  sheet('A-501', 'Door and window schedule', 'A', '2026-11-14');

  const scheduleIds = (
    [
      ['openings', [12000, 7000]],
      ['finishes', [12000, -1500]],
      ['drawings', [-14000, 7000]],
      ['planting', [-14000, 2000]],
      ['materials', [-14000, -2000]],
    ] as [ScheduleTable, Vec2][]
  ).map(([table, position]) => {
    const id = makeId('sched');
    m.annotations[id] = { id, kind: 'schedule', position, table };
    return id;
  });
  return { scheduleIds, openingIds };
};
