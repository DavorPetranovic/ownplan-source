/**
 * Roof stage 5 review fixes (PR #80): a linked wall on another storey than its
 * roof keeps its own top (storey change, paste onto another floor); partitions
 * under the roof are only cut down; a head-less opening stops at the wall's own
 * top in the mesh as in its frame; a wall crossing the eave outline draws no
 * false seam where its inside and outside parts meet.
 */
import { describe, expect, it } from 'vitest';
import {
  buildWallMesh,
  cloneInto,
  collectClipboard,
  createRoof,
  createWall,
  emptyModel,
  insertRoofDemo,
  projectWallElevation,
  resolveRoof,
  roofPitch,
  trimWallsToRoof,
  wallLoopOuterBoundary,
  wallTrimActive,
  LEVEL_0_ID,
  ROOF_DEMO_GABLE_EDGE,
  ROOF_DEMO_WALL_HEIGHT,
  type SceneModel,
  type SelectionRefs,
} from '../src/core/index';
import { openingHostFrame } from '../src/core/openingObjects/hostFrame';
import type { MeshData } from '../src/core/mesh/extrude';
import type { Vec2 } from '../src/core/geometry/vec2';

const bounds = (m: MeshData) => {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m.positions.length; i += 3)
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], m.positions[i + k]);
      hi[k] = Math.max(hi[k], m.positions[i + k]);
    }
  return { lo, hi };
};

/** Edges used by an odd number of triangles (a closed solid has none). */
const openEdges = (m: MeshData): number => {
  const key = (i: number): string =>
    `${Math.round(m.positions[i * 3] * 100)},${Math.round(m.positions[i * 3 + 1] * 100)},${Math.round(m.positions[i * 3 + 2] * 100)}`;
  const count = new Map<string, number>();
  for (let t = 0; t < m.indices.length; t += 3) {
    const v = [m.indices[t], m.indices[t + 1], m.indices[t + 2]].map(key);
    for (const [a, b] of [[v[0], v[1]], [v[1], v[2]], [v[2], v[0]]]) {
      if (a === b) continue;
      const k = a < b ? `${a}|${b}` : `${b}|${a}`;
      count.set(k, (count.get(k) ?? 0) + 1);
    }
  }
  return [...count.values()].filter((n) => n % 2 === 1).length;
};

const undersideOf = (m: SceneModel, roofId: string) => {
  const roof = m.roofs![roofId];
  const r = resolveRoof(m, roof);
  if (r.status !== 'solved') throw new Error('demo roof unsolved');
  const depth = roof.thickness / Math.cos(roofPitch(m, roof));
  return (p: Vec2): number => {
    const h = r.heightAt(p);
    if (h === null) throw new Error('outside the roof');
    return h - depth;
  };
};

const withUpperFloor = (): SceneModel => {
  const m = emptyModel();
  m.levels.L1 = { id: 'L1', name: 'Level 1', elevation: 3000 };
  return m;
};

const refs = (wallIds: string[]): SelectionRefs => ({
  edgeIds: [], extrusionIds: [], revolveIds: [], wallIds, terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [],
});

describe('linked walls on another storey than the roof keep their own top', () => {
  it('a roof moved to another storey leaves its walls flat, and moving it back re-trims them', () => {
    const m = withUpperFloor();
    const { roofId, wallIds } = insertRoofDemo(m, 'L1');
    trimWallsToRoof(m, roofId);
    const gable = wallIds[ROOF_DEMO_GABLE_EDGE];
    const peak = bounds(buildWallMesh(m, gable)!).hi[2];
    expect(peak).toBeGreaterThan(3000 + ROOF_DEMO_WALL_HEIGHT + 500);
    // The Properties Storey field (and a storey delete's fallback) does this.
    m.roofs![roofId].levelId = LEVEL_0_ID;
    for (const id of wallIds) {
      expect(wallTrimActive(m, id)).toBe(false);
      const b = bounds(buildWallMesh(m, id)!);
      expect(b.lo[2]).toBeCloseTo(3000, 3);
      expect(b.hi[2]).toBeCloseTo(3000 + ROOF_DEMO_WALL_HEIGHT, 3);
    }
    m.roofs![roofId].levelId = 'L1';
    expect(bounds(buildWallMesh(m, gable)!).hi[2]).toBeCloseTo(peak, 3);
  });

  it('a plate line at or below the wall base leaves the wall flat', () => {
    const m = emptyModel();
    const { roofId, wallIds } = insertRoofDemo(m);
    trimWallsToRoof(m, roofId);
    m.roofs![roofId].baseOffset = 0;
    for (const id of wallIds) expect(bounds(buildWallMesh(m, id)!).hi[2]).toBeCloseTo(ROOF_DEMO_WALL_HEIGHT, 3);
  });

  it('paste onto the floor above drops the link; paste on the same storey keeps it', () => {
    const m = withUpperFloor();
    const { roofId, wallIds } = insertRoofDemo(m);
    trimWallsToRoof(m, roofId);
    const data = collectClipboard(m, refs(wallIds), LEVEL_0_ID);
    const up = cloneInto(m, data, 'L1');
    expect(up.wallIds).toHaveLength(6);
    for (const id of up.wallIds) {
      expect(m.walls[id].topRoofId).toBeUndefined();
      const b = bounds(buildWallMesh(m, id)!);
      expect(b.lo[2]).toBeCloseTo(3000, 3);
      expect(b.hi[2]).toBeCloseTo(3000 + ROOF_DEMO_WALL_HEIGHT, 3);
    }
    const same = cloneInto(m, data, LEVEL_0_ID);
    for (const id of same.wallIds) expect(m.walls[id].topRoofId).toBe(roofId);
  });
});

describe('partitions under the roof are only cut down', () => {
  it('a partition under the ridge keeps its own top', () => {
    const m = emptyModel();
    const { roofId } = insertRoofDemo(m);
    const id = createWall(m, [[3000, 500], [3000, 5500]], 'Partition', { thickness: 100 });
    m.walls[id].height = ROOF_DEMO_WALL_HEIGHT;
    trimWallsToRoof(m, roofId);
    expect(m.walls[id].topRoofId).toBe(roofId);
    const mesh = buildWallMesh(m, id)!;
    expect(bounds(mesh).hi[2]).toBeCloseTo(ROOF_DEMO_WALL_HEIGHT, 3);
    expect(openEdges(mesh)).toBe(0);
  });

  it('a partition drawn into the roof space is cut to the underside', () => {
    const m = emptyModel();
    const { roofId } = insertRoofDemo(m);
    const id = createWall(m, [[1000, 3000], [11000, 3000]], 'Partition', { thickness: 100 });
    m.walls[id].height = 6000;
    trimWallsToRoof(m, roofId);
    const mesh = buildWallMesh(m, id)!;
    const under = undersideOf(m, roofId);
    expect(bounds(mesh).hi[2]).toBeLessThan(6000);
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const z = mesh.positions[i + 2];
      expect(z).toBeLessThanOrEqual(Math.min(6000, under([mesh.positions[i], mesh.positions[i + 1]])) + 1);
    }
    expect(openEdges(mesh)).toBe(0);
  });
});

describe('trimmed bodies stay closed', () => {
  it('every demo wall, and the gable with a window, has no open edge', () => {
    const m = emptyModel();
    const { roofId, wallIds } = insertRoofDemo(m);
    m.openings = {
      o1: { id: 'o1', wallId: wallIds[ROOF_DEMO_GABLE_EDGE], segIndex: 0, distance: 2500, width: 1000, sillHeight: 900, headHeight: 2100 } as never,
    };
    trimWallsToRoof(m, roofId);
    for (const id of wallIds) expect(openEdges(buildWallMesh(m, id)!)).toBe(0);
  });
});

describe('a head-less opening on a trimmed wall', () => {
  it('stops at the wall top in the mesh as in its frame', () => {
    const m = emptyModel();
    const { roofId, wallIds } = insertRoofDemo(m);
    const gable = wallIds[ROOF_DEMO_GABLE_EDGE];
    m.openings = { o1: { id: 'o1', wallId: gable, segIndex: 0, distance: 2500, width: 1000, sillHeight: 0 } as never };
    trimWallsToRoof(m, roofId);
    const frame = openingHostFrame(m, m.openings.o1)!;
    const frameTop = frame.sillZ + frame.height;
    expect(frameTop).toBeCloseTo(ROOF_DEMO_WALL_HEIGHT, 3);
    // The gable wall runs from x = 6000 to x = 0 along y = 10000: the span is x 2500..3500.
    const mesh = buildWallMesh(m, gable)!;
    let holeTop = Infinity;
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const x = mesh.positions[i];
      if (x > 2500 + 1 && x < 3500 - 1) holeTop = Math.min(holeTop, mesh.positions[i + 2]);
    }
    expect(holeTop).toBeCloseTo(frameTop, 3);
    expect(openEdges(mesh)).toBe(0);
  });
});

describe('a trimmed wall crossing the eave outline', () => {
  /** Vertical elevation segments at plan position `h` (axis y), as [zLo, zHi]. */
  const verticalAt = (segs: [Vec2, Vec2][], h: number): [number, number][] =>
    segs
      .filter((s) => Math.abs(s[0][0] - h) < 1 && Math.abs(s[1][0] - h) < 1 && Math.abs(s[0][1] - s[1][1]) > 1)
      .map((s) => [Math.min(s[0][1], s[1][1]), Math.max(s[0][1], s[1][1])]);
  const VERGE_Y = 10300; // the gable edge (y = 10000) plus its 300 mm verge

  it('draws no seam where its top is the same either side', () => {
    const m = emptyModel();
    const { roofId } = insertRoofDemo(m);
    const id = createWall(m, [[3000, 3000], [3000, 9000]], 'Wall', { thickness: 100 });
    m.walls[id].height = ROOF_DEMO_WALL_HEIGHT;
    trimWallsToRoof(m, roofId);
    m.walls[id] = { ...m.walls[id], baseline: [[3000, 6000], [3000, 13000]] };
    expect(verticalAt(projectWallElevation(m, id, 'y'), VERGE_Y)).toEqual([]);
    expect(openEdges(buildWallMesh(m, id)!)).toBe(0);
  });

  it('draws only the real step where the tops differ', () => {
    const m = emptyModel();
    const { roofId } = insertRoofDemo(m);
    const id = createWall(m, [[3000, 3000], [3000, 9000]], 'Wall', { thickness: 100 });
    m.walls[id].height = 6000;
    trimWallsToRoof(m, roofId);
    m.walls[id] = { ...m.walls[id], baseline: [[3000, 6000], [3000, 13000]] };
    const under = Math.min(undersideOf(m, roofId)([2950, VERGE_Y - 1]), undersideOf(m, roofId)([3050, VERGE_Y - 1]));
    const segs = verticalAt(projectWallElevation(m, id, 'y'), VERGE_Y);
    expect(segs.length).toBeGreaterThan(0);
    for (const [lo] of segs) expect(lo).toBeGreaterThan(under - 5);
    expect(Math.max(...segs.map((s) => s[1]))).toBeCloseTo(6000, 1);
    expect(openEdges(buildWallMesh(m, id)!)).toBe(0);
  });
});

describe('Trim walls to roof takes every wall of the loop', () => {
  const DEG = Math.PI / 180;
  const NAMES = ['Front', 'Right', 'Back', 'Left'];
  const loop = (justification: 'left' | 'center' | 'right', thickness = 230) => {
    const m = emptyModel();
    const pts: Vec2[] = [[0, 0], [6000, 0], [6000, 4000], [0, 4000]];
    pts.forEach((p, i) => {
      const id = createWall(m, [p, pts[(i + 1) % 4]], NAMES[i], { thickness, justification });
      m.walls[id].height = 2700;
    });
    return { m, pts };
  };
  const trim = (m: SceneModel, footprint: Vec2[], overhang: number) => {
    const edges = footprint.map((p, i) => {
      const q = footprint[(i + 1) % footprint.length];
      return Math.hypot(q[0] - p[0], q[1] - p[1]) < 5000 ? { gable: true } : {}; // the two short ends
    });
    const roof = createRoof(m, { footprint, baseOffset: 2700, pitch: 30 * DEG, overhang, thickness: 200, edges });
    return trimWallsToRoof(m, roof).map((id) => m.walls[id].name).sort();
  };
  const tops = (m: SceneModel) =>
    Object.fromEntries(Object.values(m.walls).map((w) => [w.name, Math.round(bounds(buildWallMesh(m, w.id)!).hi[2])]));

  for (const justification of ['left', 'center', 'right'] as const)
    it(`roof over ${justification}-justified walls, no verge overhang`, () => {
      const { m } = loop(justification);
      const outer = wallLoopOuterBoundary(m, [3000, 2000], LEVEL_0_ID)!;
      expect(trim(m, outer, 600)).toEqual([...NAMES].sort());
      const t = tops(m);
      expect(t.Left).toBe(t.Right);
      expect(t.Left).toBeGreaterThan(3500);
    });

  for (const justification of ['left', 'center', 'right'] as const)
    it(`roof drawn on the wall lines of ${justification}-justified walls`, () => {
      const { m, pts } = loop(justification);
      expect(trim(m, pts, 0)).toEqual([...NAMES].sort());
      const t = tops(m);
      expect(t.Left).toBe(t.Right);
    });

  it('a wall beside the outline stays out', () => {
    const { m, pts } = loop('center');
    const id = createWall(m, [[500, -50], [5500, -50]], 'Beside', { thickness: 100 });
    trim(m, pts, 0);
    expect(m.walls[id].topRoofId).toBeUndefined();
  });
});
