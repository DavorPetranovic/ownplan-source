/**
 * Rooms (gap G10): the enclosed region around a point, bounded by the walls'
 * inner faces (core/wall/enclosure.ts).
 */
import { describe, it, expect } from 'vitest';
import { emptyModel, createWall, LEVEL_0_ID, enclosedRegionAt } from '../src/core/index';

type Vec2 = [number, number];

const ringArea = (r: Vec2[]): number => {
  let a = 0;
  for (let i = 0; i < r.length; i++) {
    const p = r[i];
    const q = r[(i + 1) % r.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
};

const box = (r: Vec2[]) => {
  const xs = r.map((p) => p[0]);
  const ys = r.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map((v) => Math.round(v * 1000) / 1000);
};

/** A closed rectangle of four 200 mm centre-line walls. */
const rectWalls = (m: ReturnType<typeof emptyModel>, x0: number, y0: number, x1: number, y1: number, levelId?: Id) => {
  const c: Vec2[] = [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
  for (let i = 0; i < 4; i++) createWall(m, [c[i], c[(i + 1) % 4]], `W${i}`, { thickness: 200, ...(levelId ? { levelId } : {}) });
};
type Id = string;

describe('enclosedRegionAt', () => {
  it('finds a rectangular room from the inner faces', () => {
    const m = emptyModel();
    rectWalls(m, 0, 0, 4000, 3000);
    const r = enclosedRegionAt(m, LEVEL_0_ID, [2000, 1500]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(box(r.outer)).toEqual([100, 100, 3900, 2900]);
    expect(ringArea(r.outer)).toBeCloseTo(3800 * 2800, 0); // CCW
    expect(r.holes).toEqual([]);
  });

  it('finds an L-shaped room', () => {
    const m = emptyModel();
    const pts: Vec2[] = [
      [0, 0],
      [6000, 0],
      [6000, 3000],
      [3000, 3000],
      [3000, 6000],
      [0, 6000],
    ];
    for (let i = 0; i < pts.length; i++) createWall(m, [pts[i], pts[(i + 1) % pts.length]], `W${i}`, { thickness: 200 });
    const r = enclosedRegionAt(m, LEVEL_0_ID, [1000, 1000]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.outer.length).toBe(6);
    // L of 6 x 6 m minus a 3 x 3 m notch, shrunk by the 100 mm half walls.
    const expected = 5800 * 2800 + 2800 * (5900 - 2900);
    expect(ringArea(r.outer)).toBeCloseTo(expected, 0);
  });

  it('runs around a wall stub joined to the enclosing walls', () => {
    const m = emptyModel();
    rectWalls(m, 0, 0, 4000, 3000);
    createWall(m, [[2000, 0], [2000, 1200]], 'stub', { thickness: 100 });
    const r = enclosedRegionAt(m, LEVEL_0_ID, [1000, 2000]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // The stub (100 x 1100 inside the room) is notched out of the outline.
    expect(ringArea(r.outer)).toBeCloseTo(3800 * 2800 - 100 * 1100, 0);
    expect(r.outer.length).toBe(8);
    expect(r.holes).toEqual([]);
  });

  it('cuts a free-standing wall out of the room as a hole', () => {
    const m = emptyModel();
    rectWalls(m, 0, 0, 4000, 3000);
    createWall(m, [[1500, 1500], [2500, 1500]], 'island', { thickness: 200 });
    const r = enclosedRegionAt(m, LEVEL_0_ID, [500, 500]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.holes.length).toBe(1);
    expect(Math.abs(ringArea(r.holes[0]))).toBeCloseTo(1000 * 200, 0);
    expect(ringArea(r.holes[0])).toBeLessThan(0); // CW
  });

  it('picks the room the point is in when walls divide the plan', () => {
    const m = emptyModel();
    rectWalls(m, 0, 0, 6000, 3000);
    createWall(m, [[3000, 0], [3000, 3000]], 'divider', { thickness: 200 });
    const left = enclosedRegionAt(m, LEVEL_0_ID, [1000, 1500]);
    const right = enclosedRegionAt(m, LEVEL_0_ID, [5000, 1500]);
    expect(left.ok && right.ok).toBe(true);
    if (!left.ok || !right.ok) return;
    expect(box(left.outer)).toEqual([100, 100, 2900, 2900]);
    expect(box(right.outer)).toEqual([3100, 100, 5900, 2900]);
  });

  it('refuses an open plan where the point is not enclosed', () => {
    const m = emptyModel();
    // Three sides only: open to the north.
    createWall(m, [[0, 3000], [0, 0]], 'W', { thickness: 200 });
    createWall(m, [[0, 0], [4000, 0]], 'S', { thickness: 200 });
    createWall(m, [[4000, 0], [4000, 3000]], 'E', { thickness: 200 });
    expect(enclosedRegionAt(m, LEVEL_0_ID, [2000, 1500])).toEqual({ ok: false, reason: 'not-enclosed' });
  });

  it('refuses a point outside every room, inside a wall, or with no walls', () => {
    // Results are memoized per model (models are replaced on every commit), so each case builds its own.
    expect(enclosedRegionAt(emptyModel(), LEVEL_0_ID, [0, 0])).toEqual({ ok: false, reason: 'no-walls' });
    const m = emptyModel();
    rectWalls(m, 0, 0, 4000, 3000);
    expect(enclosedRegionAt(m, LEVEL_0_ID, [-2000, 0])).toEqual({ ok: false, reason: 'not-enclosed' });
    expect(enclosedRegionAt(m, LEVEL_0_ID, [0, 1500])).toEqual({ ok: false, reason: 'inside-wall' });
  });

  it('reads only the walls shown on the storey', () => {
    const m = emptyModel();
    m.levels['level-1'] = { ...m.levels[LEVEL_0_ID], id: 'level-1', name: 'L1', elevation: 3000 };
    rectWalls(m, 0, 0, 4000, 3000, 'level-1');
    expect(enclosedRegionAt(m, LEVEL_0_ID, [2000, 1500])).toEqual({ ok: false, reason: 'no-walls' });
    expect(enclosedRegionAt(m, 'level-1', [2000, 1500]).ok).toBe(true);
  });
});
