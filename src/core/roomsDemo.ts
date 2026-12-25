/**
 * The rooms demo (dev, `?demo=rooms`): a 10 x 7 m plan of walls with three
 * spaces, two of them placed as rooms with finishes, the third (the east room
 * with a wardrobe stub) left for the Room tool, and a room schedule beside the
 * plan. Mutates the model; returns the new ids.
 */
import { LEVEL_0_ID, type Id, type SceneModel } from './types';
import type { Vec2 } from './geometry/vec2';
import { createWall, makeId } from './model';
import { createRoom } from './rooms';
import { enclosedRegionAt } from './wall/enclosure';

/** A point inside the room the demo leaves unplaced (the east room). */
export const ROOMS_DEMO_FREE_POINT: Vec2 = [8000, 3000];

export const insertRoomsDemo = (m: SceneModel, levelId: Id = LEVEL_0_ID): { wallIds: Id[]; roomIds: Id[]; scheduleId: Id } => {
  const wall = (a: Vec2, b: Vec2, name: string, thickness = 200): Id => createWall(m, [a, b], name, { levelId, thickness });
  const wallIds = [
    wall([0, 0], [10000, 0], 'Demo wall S'),
    wall([10000, 0], [10000, 7000], 'Demo wall E'),
    wall([10000, 7000], [0, 7000], 'Demo wall N'),
    wall([0, 7000], [0, 0], 'Demo wall W'),
    wall([6000, 0], [6000, 7000], 'Demo partition', 100),
    wall([0, 4000], [6000, 4000], 'Demo partition 2', 100),
    wall([8000, 7000], [8000, 5600], 'Demo wardrobe', 100),
  ];
  const place = (seed: Vec2, name: string, finishes: { floor: string; walls: string; ceiling: string }): Id => {
    const r = enclosedRegionAt(m, levelId, seed);
    if (!r.ok) throw new Error(`insertRoomsDemo: ${r.reason}`);
    return createRoom(m, { boundary: r.outer, holes: r.holes, seed, name, levelId, finishes });
  };
  const roomIds = [
    place([3000, 2000], 'Living', { floor: 'Timber', walls: 'Paint', ceiling: 'Plasterboard' }),
    place([3000, 5500], 'Bedroom', { floor: 'Carpet', walls: 'Paint', ceiling: 'Plasterboard' }),
  ];
  const scheduleId = makeId('sched');
  m.annotations[scheduleId] = { id: scheduleId, kind: 'schedule', position: [11000, 7000], title: 'Room schedule', table: 'rooms' };
  return { wallIds, roomIds, scheduleId };
};
