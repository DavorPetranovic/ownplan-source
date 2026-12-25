/**
 * The wall types demo (dev, `?demo=wallTypes`): an 8 x 6 m plan whose outer
 * walls are brick veneer (one wall flipped so every veneer faces out), a stud
 * partition butting into the south wall, a window and a door, and the wall
 * type schedule beside the plan. Mutates the model; returns the new ids.
 */
import { LEVEL_0_ID, type Id, type SceneModel } from './types';
import type { Vec2 } from './geometry/vec2';
import { createWall, makeId, wallThickness } from './model';
import { createOpening } from './wall/openings';
import { WALL_TYPE_PRESETS, nextWallTypeMark, wallTypeFromPreset } from './wall/wallTypes';

export const insertWallTypesDemo = (
  m: SceneModel,
  levelId: Id = LEVEL_0_ID,
): { typeIds: Id[]; wallIds: Id[]; scheduleId: Id } => {
  if (!m.wallTypes) m.wallTypes = {};
  const typeIds = [0, 2].map((preset) => {
    const id = makeId('wt');
    m.wallTypes![id] = wallTypeFromPreset(id, nextWallTypeMark(m), WALL_TYPE_PRESETS[preset]);
    return id;
  });
  const [veneer, stud] = typeIds;
  const wall = (a: Vec2, b: Vec2, name: string, typeId: Id, flipped = false): Id => {
    const id = createWall(m, [a, b], name, { levelId });
    const w = m.walls[id];
    w.wallTypeId = typeId;
    if (flipped) w.typeFlipped = true;
    w.thickness = wallThickness(m, w);
    return id;
  };
  // Drawn counter-clockwise, so each wall's left face is inside: the outer walls
  // are flipped to put the brick (the type's first skin) outside.
  const chain = makeId('chain');
  const outer = [
    wall([0, 0], [8000, 0], 'Wall S', veneer, true),
    wall([8000, 0], [8000, 6000], 'Wall E', veneer, true),
    wall([8000, 6000], [0, 6000], 'Wall N', veneer, true),
    wall([0, 6000], [0, 0], 'Wall W', veneer, true),
  ];
  for (const id of outer) m.walls[id].chainId = chain;
  const partition = wall([4500, 0], [4500, 6000], 'Partition', stud);
  createOpening(m, { wallId: outer[0], segIndex: 0, distance: 1200, width: 1800, kind: 'window' });
  createOpening(m, { wallId: partition, segIndex: 0, distance: 2500, width: 820, kind: 'door' });
  const scheduleId = makeId('sched');
  m.annotations[scheduleId] = { id: scheduleId, kind: 'schedule', position: [9500, 6000], title: 'Wall type schedule', table: 'wallTypes' };
  return { typeIds, wallIds: [...outer, partition], scheduleId };
};
