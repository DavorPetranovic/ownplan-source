/**
 * Gap G32: wall junctions are height-aware within a storey. Where a 900 mm
 * wall meets a 2700 mm wall, the junction clean-up applies only over the
 * heights both share; above the short wall the tall wall keeps its own full
 * section (no slot, its end face and corner kept). Checked on the 3D mesh, on
 * the plan cut (which slices that mesh) and on a vertical section cut.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createWall,
  buildWallMesh,
  resolveWallBands,
  resolveWallLayers,
  planCutMesh,
  cutOutlineMinusSpans,
  meshZRange,
  wallSeamSpans,
  seamSpansAtCut,
  meshSectionCut,
  insertWallHeightsDemo,
  type MeshData,
} from '../src/core/index';

type Vec2 = [number, number];
type Model = ReturnType<typeof emptyModel>;

const wall = (m: Model, a: Vec2, b: Vec2, thickness: number, height: number, baseOffset?: number): string => {
  const id = createWall(m, [a, b], 'W', { thickness });
  m.walls[id].height = height;
  if (baseOffset !== undefined) m.walls[id].baseOffset = baseOffset;
  return id;
};

const key = (mesh: MeshData, i: number): string =>
  `${Math.round(mesh.positions[i * 3] * 100)},${Math.round(mesh.positions[i * 3 + 1] * 100)},${Math.round(mesh.positions[i * 3 + 2] * 100)}`;

/** Undirected edges not shared by exactly two oppositely wound triangles (welded by position). */
const openEdges = (mesh: MeshData): number => {
  const count = new Map<string, number>();
  for (let t = 0; t < mesh.indices.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const a = key(mesh, mesh.indices[t + e]);
      const b = key(mesh, mesh.indices[t + ((e + 1) % 3)]);
      if (a === b) continue;
      const [k, sign] = a < b ? [`${a}|${b}`, 1] : [`${b}|${a}`, -1];
      count.set(k, (count.get(k) ?? 0) + sign + 1000);
    }
  }
  let bad = 0;
  for (const v of count.values()) if (v !== 2000) bad++;
  return bad;
};

const volume = (mesh: MeshData): number => {
  const p = mesh.positions;
  let v = 0;
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const [a, b, c] = [mesh.indices[t] * 3, mesh.indices[t + 1] * 3, mesh.indices[t + 2] * 3];
    v +=
      (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) -
        p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
        p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) /
      6;
  }
  return v;
};

/** The x (or y) extents of each plan-cut region of a wall at `z`. */
const cutExtents = (m: Model, id: string, z: number, axis: 0 | 1): [number, number][] =>
  planCutMesh(buildWallMesh(m, id)!, z)
    .regions.map((r) => {
      const v = r.outer.map((p) => p[axis]);
      return [Math.min(...v), Math.max(...v)] as [number, number];
    })
    .sort((a, b) => a[0] - b[0]);

/** A wall's plan-cut outline at `z` with its seams left out, as PlanCut2D draws it. */
const cutOutline = (m: Model, id: string, z: number): [Vec2, Vec2][] => {
  const bands = resolveWallBands(m);
  const zOf = (w: string) => meshZRange(buildWallMesh(m, w)!) ?? undefined;
  const seams = seamSpansAtCut(wallSeamSpans(bands.get(id), zOf), z);
  const flat = cutOutlineMinusSpans(planCutMesh(buildWallMesh(m, id)!, z).regions, seams);
  const out: [Vec2, Vec2][] = [];
  for (let i = 0; i < flat.length; i += 4) out.push([[flat[i], flat[i + 1]], [flat[i + 2], flat[i + 3]]]);
  return out;
};

/** Vertical extents (z) of a wall's section cut by the plane x = `x`. */
const sectionZ = (mesh: MeshData, x: number): [number, number][] =>
  meshSectionCut(mesh, { origin: [x, 0], n: [1, 0], h: [0, -1] })
    .loops.map((l) => {
      const v = l.map((p) => p[1]);
      return [Math.min(...v), Math.max(...v)] as [number, number];
    })
    .sort((a, b) => a[0] - b[0]);

describe('height-aware wall junctions (G32)', () => {
  it('walls of one height keep a single layer equal to the 2D resolution', () => {
    const m = emptyModel();
    const a = wall(m, [0, 0], [4000, 0], 200, 2700);
    const b = wall(m, [0, 0], [0, 3000], 200, 2700);
    const layers = resolveWallLayers(m);
    for (const id of [a, b]) {
      expect(layers.get(id)).toHaveLength(1);
      expect(layers.get(id)![0].polys).toBe(resolveWallBands(m).get(id)!.polys);
    }
  });

  it('a short thick wall crossing a tall wall cuts it only up to 900: no slot above', () => {
    const m = emptyModel();
    const tall = wall(m, [0, 0], [4000, 0], 100, 2700);
    const low = wall(m, [2000, -1500], [2000, 1500], 300, 900);
    const mesh = buildWallMesh(m, tall)!;
    expect(openEdges(mesh)).toBe(0);
    expect(volume(mesh)).toBeCloseTo(4000 * 100 * 2700 - 300 * 100 * 900, -3);
    // Below 900: two pieces either side of the crossing; above: one piece, end to end.
    expect(cutExtents(m, tall, 600, 0)).toEqual([
      [0, expect.closeTo(1850, 3)],
      [expect.closeTo(2150, 3), 4000],
    ]);
    expect(cutExtents(m, tall, 1200, 0)).toEqual([[0, 4000]]);
    // The short wall is unchanged: it wins the crossing over its whole height.
    expect(resolveWallLayers(m).get(low)).toHaveLength(1);
    expect(volume(buildWallMesh(m, low)!)).toBeCloseTo(3000 * 300 * 900, -3);
  });

  it('the plan cut at 1200 draws the tall wall continuous, with both long faces whole', () => {
    const m = emptyModel();
    const tall = wall(m, [0, 0], [4000, 0], 100, 2700);
    wall(m, [2000, -1500], [2000, 1500], 300, 900);
    const segs = cutOutline(m, tall, 1200);
    const along = (y: number) =>
      segs
        .filter(([a, b]) => Math.abs(a[1] - y) < 0.5 && Math.abs(b[1] - y) < 0.5)
        .reduce((s, [a, b]) => s + Math.abs(b[0] - a[0]), 0);
    expect(along(50)).toBeCloseTo(4000, 0);
    expect(along(-50)).toBeCloseTo(4000, 0);
    // Nothing crosses the wall at the short wall's faces.
    expect(segs.filter(([a, b]) => Math.abs(a[0] - b[0]) < 0.5 && a[0] > 1000 && a[0] < 3000)).toEqual([]);
  });

  it('a section through the crossing shows the tall wall above the short one and nothing missing', () => {
    const m = emptyModel();
    const tall = wall(m, [0, 0], [4000, 0], 100, 2700);
    const low = wall(m, [2000, -1500], [2000, 1500], 300, 900);
    const t = sectionZ(buildWallMesh(m, tall)!, 2000);
    const l = sectionZ(buildWallMesh(m, low)!, 2000);
    expect(t).toHaveLength(1);
    expect(t[0][0]).toBeCloseTo(900, 3);
    expect(t[0][1]).toBeCloseTo(2700, 3);
    expect(l).toHaveLength(1);
    expect(l[0][0]).toBeCloseTo(0, 3);
    expect(l[0][1]).toBeCloseTo(900, 3);
    // Off the crossing the tall wall stands full height.
    expect(sectionZ(buildWallMesh(m, tall)!, 1000)).toEqual([[expect.closeTo(0, 3), expect.closeTo(2700, 3)]]);
  });

  it('a tall wall ending on a short wall (T) keeps its own end above 900', () => {
    const m = emptyModel();
    const host = wall(m, [0, 0], [4000, 0], 200, 900);
    const stem = wall(m, [2000, 0], [2000, 3000], 200, 2700);
    const mesh = buildWallMesh(m, stem)!;
    expect(openEdges(mesh)).toBe(0);
    // Below 900 the stem stops at the host's face; above, it runs to its own end.
    expect(cutExtents(m, stem, 600, 1)).toEqual([[expect.closeTo(100, 3), 3000]]);
    expect(cutExtents(m, stem, 1200, 1)).toEqual([[expect.closeTo(0, 3), 3000]]);
    expect(volume(mesh)).toBeCloseTo(2900 * 200 * 900 + 3000 * 200 * 1800, -3);
    // The host is untouched.
    expect(volume(buildWallMesh(m, host)!)).toBeCloseTo(4000 * 200 * 900, -3);
  });

  it('a short wall ending on a tall wall (T) leaves the tall wall whole', () => {
    const m = emptyModel();
    const host = wall(m, [0, 0], [4000, 0], 200, 2700);
    wall(m, [2000, 0], [2000, 3000], 300, 900);
    expect(resolveWallLayers(m).get(host)).toHaveLength(1);
    expect(volume(buildWallMesh(m, host)!)).toBeCloseTo(4000 * 200 * 2700, -3);
  });

  it('an L corner of different heights: miter below 900, the tall wall square above', () => {
    const m = emptyModel();
    const tall = wall(m, [0, 0], [4000, 0], 200, 2700);
    const low = wall(m, [0, 0], [0, 3000], 200, 900);
    const mesh = buildWallMesh(m, tall)!;
    expect(openEdges(mesh)).toBe(0);
    expect(resolveWallLayers(m).get(tall)).toHaveLength(2);
    // Below: the miter reaches the outer corner (-100, -100); above: square at x = 0.
    expect(cutExtents(m, tall, 600, 0)).toEqual([[expect.closeTo(-100, 3), 4000]]);
    expect(cutExtents(m, tall, 1200, 0)).toEqual([[expect.closeTo(0, 3), 4000]]);
    // The miter trapezoid (4100 outer, 3900 inner) has the area of the square-ended band.
    expect(volume(mesh)).toBeCloseTo(4000 * 200 * 2700, -3);
    // The short wall keeps its miter (one layer, the 2D resolution).
    expect(resolveWallLayers(m).get(low)).toHaveLength(1);
    expect(resolveWallLayers(m).get(low)![0].polys).toBe(resolveWallBands(m).get(low)!.polys);
  });

  it('a high wall (base offset) cuts the tall wall only over its own heights', () => {
    const m = emptyModel();
    const tall = wall(m, [0, 0], [4000, 0], 100, 2700);
    const bulkhead = wall(m, [2000, -1500], [2000, 1500], 300, 900, 1800);
    const layers = resolveWallLayers(m).get(tall)!;
    expect(layers.map((l) => [l.z0, l.z1])).toEqual([
      [0, 1800],
      [1800, 2700],
    ]);
    expect(cutExtents(m, tall, 1200, 0)).toEqual([[0, 4000]]);
    expect(cutExtents(m, tall, 2200, 0)).toHaveLength(2);
    expect(openEdges(buildWallMesh(m, tall)!)).toBe(0);
    const b = sectionZ(buildWallMesh(m, bulkhead)!, 2000);
    expect(b).toEqual([[expect.closeTo(1800, 3), expect.closeTo(2700, 3)]]);
  });
});

describe('?demo=wallheights', () => {
  it('builds five pairs whose tall walls all get height layers or stay whole, every mesh closed', () => {
    const m = emptyModel();
    const ids = insertWallHeightsDemo(m);
    expect(ids).toHaveLength(10);
    for (const id of ids) expect(openEdges(buildWallMesh(m, id)!)).toBe(0);
    const layered = ids.filter((id) => (resolveWallLayers(m).get(id) ?? []).length > 1);
    // Crossing, tall stem on the low T, L corner, raised crossing: four tall walls take layers.
    expect(layered).toHaveLength(4);
  });
});
