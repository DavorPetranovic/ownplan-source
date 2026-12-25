/**
 * Gap G32 review follow-ups: the views that read wall bodies outside the 3D
 * mesh follow the height layers too.
 *  - The lineless elevation (screen, SVG and PDF print through
 *    projectModelElevation) draws a layered wall from its mesh: no full-height
 *    slot at a crossing with a lower wall, no mitre reaching the top at an L.
 *  - The 3D outline drops the mitre line where an L of a 900 and a 2700 wall
 *    is flush at 900 (outside the tall wall's upper section).
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createWall,
  createOpening,
  buildWallMesh,
  meshZRange,
  resolveWallBands,
  resolveWallLayers,
  projectWallElevation,
  wallSeams3d,
  dropSeamEdges3d,
  wallOpeningGaps3d,
} from '../src/core/index';
import { buildEdgePoints } from '../src/render/scene3d/solidBody';

type Vec2 = [number, number];
type Pt3 = [number, number, number];
type Model = ReturnType<typeof emptyModel>;
type Seg = [[number, number], [number, number]];
const SMOOTH = 30;

const wall = (m: Model, a: Vec2, b: Vec2, thickness: number, height: number): string => {
  const id = createWall(m, [a, b], 'W', { thickness });
  m.walls[id].height = height;
  return id;
};

const crossing = (m: Model) => ({
  tall: wall(m, [0, 0], [4000, 0], 100, 2700),
  low: wall(m, [2000, -1500], [2000, 1500], 300, 900),
});

const corner = (m: Model) => ({
  tall: wall(m, [0, 0], [4000, 0], 200, 2700),
  low: wall(m, [0, 0], [0, 3000], 200, 900),
});

const segs = (m: Model, id: string, axis: 'x' | 'y'): Seg[] => projectWallElevation(m, id, axis) as Seg[];
const horizontalsAt = (s: Seg[], z: number): Seg[] => s.filter(([a, b]) => Math.abs(a[1] - z) < 0.5 && Math.abs(b[1] - z) < 0.5 && Math.abs(b[0] - a[0]) > 0.5);
const verticalsAt = (s: Seg[], h: number): Seg[] => s.filter(([a, b]) => Math.abs(a[0] - h) < 0.5 && Math.abs(b[0] - h) < 0.5 && Math.abs(b[1] - a[1]) > 0.5);

/** Union of the horizontal extents of `s`, merged where they touch. */
const cover = (s: Seg[]): [number, number][] => {
  const iv = s.map(([a, b]) => [Math.min(a[0], b[0]), Math.max(a[0], b[0])] as [number, number]).sort((p, q) => p[0] - q[0]);
  const out: [number, number][] = [];
  for (const [lo, hi] of iv) {
    const last = out[out.length - 1];
    if (last && lo <= last[1] + 0.5) last[1] = Math.max(last[1], hi);
    else out.push([lo, hi]);
  }
  return out;
};

describe('lineless elevation of a layered wall', () => {
  it('a crossing with a lower wall shows its slot only up to the lower wall', () => {
    const m = emptyModel();
    const { tall } = crossing(m);
    const s = segs(m, tall, 'x');
    for (const h of [1850, 2150]) {
      const v = verticalsAt(s, h);
      expect(v.length).toBeGreaterThan(0);
      for (const [a, b] of v) expect(Math.max(a[1], b[1])).toBeLessThanOrEqual(900.5);
    }
    // The top line runs through above the crossing.
    expect(cover(horizontalsAt(s, 2700))).toEqual([[expect.closeTo(0, 1), expect.closeTo(4000, 1)]]);
  });

  it('an L corner with a lower wall keeps the mitre below the lower top and a square end above it', () => {
    const m = emptyModel();
    const { tall } = corner(m);
    const s = segs(m, tall, 'x');
    expect(cover(horizontalsAt(s, 2700))).toEqual([[expect.closeTo(0, 1), expect.closeTo(4000, 1)]]);
    expect(Math.min(...horizontalsAt(s, 900).flatMap(([a, b]) => [a[0], b[0]]))).toBeCloseTo(-100, 1);
    expect(verticalsAt(s, 0).some(([a, b]) => Math.max(a[1], b[1]) > 2699)).toBe(true);
  });

  it('openings of a layered wall stay with projectOpeningsElevation', () => {
    const m = emptyModel();
    const { tall } = crossing(m);
    expect(createOpening(m, { wallId: tall, segIndex: 0, distance: 500, width: 900, kind: 'door', headHeight: 2100 })).not.toBeNull();
    const s = segs(m, tall, 'x');
    expect(verticalsAt(s, 500)).toHaveLength(0);
    expect(verticalsAt(s, 1400)).toHaveLength(0);
  });

  it('a wall whose neighbours share its heights keeps the ring projection', () => {
    const m = emptyModel();
    const a = wall(m, [0, 0], [4000, 0], 200, 2700);
    wall(m, [0, 0], [0, 3000], 200, 2700);
    expect(resolveWallLayers(m).get(a)).toHaveLength(1);
    const s = segs(m, a, 'x');
    expect(Math.min(...horizontalsAt(s, 2700).flatMap(([p, q]) => [p[0], q[0]]))).toBeCloseTo(-100, 1);
  });
});

/** Every wall's 3D outline as Walls3D draws it (height layers passed), as segments per wall. */
const outline3d = (m: Model): Map<string, [Pt3, Pt3][]> => {
  const bands = resolveWallBands(m);
  const layers = resolveWallLayers(m);
  const z = new Map<string, { min: number; max: number }>();
  const meshes = new Map(Object.keys(m.walls).map((id) => [id, buildWallMesh(m, id)!]));
  for (const [id, mesh] of meshes) z.set(id, meshZRange(mesh)!);
  const out = new Map<string, [Pt3, Pt3][]>();
  for (const [id, mesh] of meshes) {
    const seams = wallSeams3d(bands, id, (w) => z.get(w), (w) => wallOpeningGaps3d(m, w), () => undefined, (w) => layers.get(w));
    const pts = dropSeamEdges3d(buildEdgePoints(mesh, SMOOTH), bands.get(id)!.polys, z.get(id)!, seams, SMOOTH, layers.get(id));
    const list: [Pt3, Pt3][] = [];
    for (let i = 0; i + 1 < pts.length; i += 2) list.push([pts[i], pts[i + 1]]);
    out.set(id, list);
  }
  return out;
};

/** Horizontal segments at `z` lying on the mitre diagonal y = x, with their plan midpoint's x. */
const onMitre = (list: [Pt3, Pt3][], z: number): number[] =>
  list
    .filter(([a, b]) => Math.abs(a[2] - z) < 0.5 && Math.abs(b[2] - z) < 0.5 && Math.hypot(b[0] - a[0], b[1] - a[1]) > 1)
    .filter(([a, b]) => Math.abs(a[0] - a[1]) < 0.5 && Math.abs(b[0] - b[1]) < 0.5)
    .map(([a, b]) => (a[0] + b[0]) / 2);

describe('3D outline at an L of different heights', () => {
  it('drops the mitre line where both tops are flush at 900 and keeps it where the tall wall goes on up', () => {
    const m = emptyModel();
    const { tall, low } = corner(m);
    const o = outline3d(m);
    // x < 0: outside the tall wall's upper section, both walls end at 900.
    expect(onMitre(o.get(tall)!, 900).filter((x) => x < -1)).toEqual([]);
    expect(onMitre(o.get(low)!, 900).filter((x) => x < -1)).toEqual([]);
    // x > 0: the low wall's top meets the tall wall's side, a real edge.
    expect(onMitre(o.get(low)!, 900).filter((x) => x > 1).length).toBeGreaterThan(0);
  });

  it('a level L still drops its top mitre line', () => {
    const m = emptyModel();
    const a = wall(m, [0, 0], [4000, 0], 200, 2700);
    const b = wall(m, [0, 0], [0, 3000], 200, 2700);
    const o = outline3d(m);
    expect(onMitre(o.get(a)!, 2700)).toEqual([]);
    expect(onMitre(o.get(b)!, 2700)).toEqual([]);
  });
});
