/**
 * `?demo=wallheights` (dev): wall junctions of different heights (gap G32),
 * side by side on the ground storey. Each pair has a 2700 mm wall and a lower
 * or raised wall: a crossing, a T with the tall wall ending on the low one, a
 * T the other way round, an L corner and a high wall crossing at 1800-2700.
 */
import type { SceneModel, Id } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { createWall } from '../model';

interface DemoWall {
  a: Vec2;
  b: Vec2;
  thickness: number;
  height: number;
  baseOffset?: number;
}

const PAIRS: DemoWall[][] = [
  // Crossing: the low wall is thicker and wins below 900.
  [
    { a: [0, 0], b: [4000, 0], thickness: 100, height: 2700 },
    { a: [2000, -1500], b: [2000, 1500], thickness: 300, height: 900 },
  ],
  // T: the tall wall ends on the low wall.
  [
    { a: [0, -1500], b: [4000, -1500], thickness: 200, height: 900 },
    { a: [2000, -1500], b: [2000, 1500], thickness: 200, height: 2700 },
  ],
  // T: the low wall ends on the tall wall.
  [
    { a: [0, -1500], b: [4000, -1500], thickness: 200, height: 2700 },
    { a: [2000, -1500], b: [2000, 1500], thickness: 300, height: 900 },
  ],
  // L corner.
  [
    { a: [0, -1500], b: [4000, -1500], thickness: 200, height: 2700 },
    { a: [0, -1500], b: [0, 1500], thickness: 200, height: 900 },
  ],
  // A high wall (base offset 1800) crossing a tall wall.
  [
    { a: [0, 0], b: [4000, 0], thickness: 100, height: 2700 },
    { a: [2000, -1500], b: [2000, 1500], thickness: 300, height: 900, baseOffset: 1800 },
  ],
];

/** Adds the demo walls to `m` (pairs 6 m apart along x); returns their ids. */
export const insertWallHeightsDemo = (m: SceneModel): Id[] => {
  const ids: Id[] = [];
  PAIRS.forEach((pair, i) => {
    const dx = i * 6000;
    pair.forEach((w, j) => {
      const id = createWall(m, [[w.a[0] + dx, w.a[1]], [w.b[0] + dx, w.b[1]]], `Wall ${i + 1}${j === 0 ? 'a' : 'b'}`, {
        thickness: w.thickness,
      });
      m.walls[id].height = w.height;
      if (w.baseOffset !== undefined) m.walls[id].baseOffset = w.baseOffset;
      ids.push(id);
    });
  });
  return ids;
};
