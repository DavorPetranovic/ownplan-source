/**
 * 3D outline of joined walls of the same material and pen (decided
 * 2026-11-13): no line on the seam. Each wall is its own mesh, so its crease
 * outline drew the rim of its mitered end face at every corner of a Wall-tool
 * rectangle (the diagonal across the top and bottom faces) and the vertical
 * line of a straight join. `dropSeamEdges3d` leaves those off where the
 * neighbour meets flush; differing heights and a different look keep them.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createWall,
  resolveWallBands,
  resolvedWallPolys,
  pointInPolys,
  buildWallMesh,
  meshZRange,
  wallSeams3d,
  dropSeamEdges3d,
  wallOpeningGaps3d,
  createOpening,
} from '../src/core/index';
import { buildEdgePoints } from '../src/render/scene3d/solidBody';

type Vec2 = [number, number];
type Pt3 = [number, number, number];
type Model = ReturnType<typeof emptyModel>;
const SMOOTH = 30;

/** Walls exactly as the Wall tool commits a run: one wall per run, a shared chainId. */
const drawChain = (m: Model, pts: Vec2[]): string[] => {
  const ids: string[] = [];
  let chainId: string | undefined;
  for (let i = 0; i + 1 < pts.length; i++) {
    const id = createWall(m, [pts[i], pts[i + 1]], `Wall ${i + 1}`, {});
    if (pts.length > 2) {
      chainId ??= id;
      m.walls[id].chainId = chainId;
    }
    ids.push(id);
  }
  return ids;
};

const rectangle = (m: Model): string[] =>
  drawChain(m, [
    [0, 0],
    [4000, 0],
    [4000, 3000],
    [0, 3000],
    [0, 0],
  ]);

/** Every wall's 3D outline as Walls3D draws it, as segments. */
const outline3d = (m: Model, filter = true): [Pt3, Pt3][] => {
  const bands = resolveWallBands(m);
  const z = new Map<string, { min: number; max: number }>();
  const meshes = new Map(Object.keys(m.walls).map((id) => [id, buildWallMesh(m, id)!]));
  for (const [id, mesh] of meshes) z.set(id, meshZRange(mesh)!);
  const out: [Pt3, Pt3][] = [];
  for (const [id, mesh] of meshes) {
    let pts = buildEdgePoints(mesh, SMOOTH);
    if (filter) pts = dropSeamEdges3d(pts, bands.get(id)!.polys, z.get(id)!, wallSeams3d(bands, id, (w) => z.get(w), (w) => wallOpeningGaps3d(m, w)), SMOOTH);
    for (let i = 0; i + 1 < pts.length; i += 2) out.push([pts[i], pts[i + 1]]);
  }
  return out;
};

const isHorizontal = ([a, b]: [Pt3, Pt3]) => Math.abs(a[2] - b[2]) < 0.5 && Math.hypot(b[0] - a[0], b[1] - a[1]) > 1;
const isVertical = ([a, b]: [Pt3, Pt3]) => Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.5;

/** Horizontal segments whose plan midpoint has wall body on both sides: a seam, never a face rim. */
const seamLines = (m: Model, segs: [Pt3, Pt3][]): [Pt3, Pt3][] => {
  const polys = Object.keys(m.walls).flatMap((id) => resolvedWallPolys(m, id));
  return segs.filter(isHorizontal).filter(([a, b]) => {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const n: Vec2 = [-(b[1] - a[1]) / len, (b[0] - a[0]) / len];
    const side = (s: number): Vec2 => [mid[0] + n[0] * s, mid[1] + n[1] * s];
    return pointInPolys(side(2), polys) && pointInPolys(side(-2), polys);
  });
};

/** Total length of vertical outline at plan point `p`. */
const verticalAt = (segs: [Pt3, Pt3][], p: Vec2): number =>
  segs
    .filter(isVertical)
    .filter(([a]) => Math.hypot(a[0] - p[0], a[1] - p[1]) < 0.5)
    .reduce((s, [a, b]) => s + Math.abs(b[2] - a[2]), 0);

describe('3D wall outline: no line on a same-look seam', () => {
  it('a Wall-tool rectangle draws no miter diagonal on its top and bottom faces', () => {
    const m = emptyModel();
    rectangle(m);
    // The bug: without the filter each corner shows its diagonal, top and bottom.
    expect(seamLines(m, outline3d(m, false)).length).toBeGreaterThanOrEqual(8);
    expect(seamLines(m, outline3d(m))).toEqual([]);
  });

  it('keeps the outer and inner vertical corner edges of the rectangle', () => {
    const m = emptyModel();
    const [w1] = rectangle(m);
    const segs = outline3d(m);
    const ring = resolvedWallPolys(m, w1)[0].outer;
    const z = meshZRange(buildWallMesh(m, w1)!)!;
    const h = z.max - z.min;
    // Every vertex of the first wall's footprint is a corner of the combined solid (outer or inner).
    for (const p of ring) expect(verticalAt(segs, p)).toBeGreaterThanOrEqual(h - 1);
  });

  it('a different material keeps the seam lines', () => {
    const m = emptyModel();
    const ids = rectangle(m);
    m.walls[ids[0]].materialId = 'other-material';
    expect(seamLines(m, outline3d(m)).length).toBeGreaterThanOrEqual(4);
  });

  it('a different pen keeps the seam lines', () => {
    const m = emptyModel();
    const ids = rectangle(m);
    m.walls[ids[1]].penId = 'other-pen';
    expect(seamLines(m, outline3d(m)).length).toBeGreaterThanOrEqual(4);
  });

  it('a lower wall keeps the top edges at its corners; the bottoms stay quiet', () => {
    const m = emptyModel();
    const ids = rectangle(m);
    const full = meshZRange(buildWallMesh(m, ids[0])!)!;
    m.walls[ids[0]].height = (full.max - full.min) / 2;
    const seams = seamLines(m, outline3d(m));
    const low = full.min + (full.max - full.min) / 2;
    // Both corners of the low wall: its own top rim, nothing at the bottom.
    expect(seams.filter(([a]) => Math.abs(a[2] - low) < 1).length).toBeGreaterThanOrEqual(2);
    expect(seams.filter(([a]) => Math.abs(a[2] - full.min) < 1)).toEqual([]);
  });

  it('a raised base offset keeps the bottom edges at its corners', () => {
    const m = emptyModel();
    const ids = rectangle(m);
    m.walls[ids[2]].baseOffset = 300;
    const seams = seamLines(m, outline3d(m));
    expect(seams.filter(([a]) => Math.abs(a[2] - 300) < 1).length).toBeGreaterThanOrEqual(2);
  });

  it('a straight join draws no vertical seam line, only above a lower neighbour', () => {
    const m = emptyModel();
    const [a, b] = drawChain(m, [
      [0, 0],
      [2000, 0],
      [4000, 0],
    ]);
    const ring = resolvedWallPolys(m, a)[0].outer;
    const joint = ring.filter((p) => Math.abs(p[0] - 2000) < 1);
    expect(joint.length).toBe(2);
    // Without the filter both walls draw the joint's vertical lines.
    expect(verticalAt(outline3d(m, false), joint[0])).toBeGreaterThan(0);
    for (const p of joint) expect(verticalAt(outline3d(m), p)).toBe(0);
    expect(seamLines(m, outline3d(m))).toEqual([]);

    const z = meshZRange(buildWallMesh(m, a)!)!;
    m.walls[b].height = (z.max - z.min) / 2;
    const segs = outline3d(m);
    // The taller wall's end face shows above the lower one's top.
    for (const p of joint) expect(verticalAt(segs, p)).toBeCloseTo((z.max - z.min) / 2, 0);
  });

  it('a T junction keeps the concave vertical edges where the stem meets the side', () => {
    const m = emptyModel();
    createWall(m, [[0, 0], [4000, 0]], 'Through', {});
    const stem = createWall(m, [[2000, 0], [2000, 3000]], 'Stem', {});
    const segs = outline3d(m);
    expect(seamLines(m, segs)).toEqual([]);
    const z = meshZRange(buildWallMesh(m, stem)!)!;
    const end = resolvedWallPolys(m, stem)[0].outer.filter((p) => {
      const minY = Math.min(...resolvedWallPolys(m, stem)[0].outer.map((q) => q[1]));
      return Math.abs(p[1] - minY) < 1;
    });
    expect(end.length).toBe(2);
    for (const p of end) expect(verticalAt(segs, p)).toBeGreaterThanOrEqual(z.max - z.min - 1);
  });

  it('an X crossing (the weaker wall cut into pieces) draws no seam line and keeps its corners', () => {
    const m = emptyModel();
    createWall(m, [[0, 0], [4000, 0]], 'A', {});
    const b = createWall(m, [[2000, -2000], [2000, 2000]], 'B', {});
    const segs = outline3d(m);
    expect(seamLines(m, outline3d(m, false)).length).toBeGreaterThan(0);
    expect(seamLines(m, segs)).toEqual([]);
    // Each crossing corner is a concave edge of the combined solid.
    const z = meshZRange(buildWallMesh(m, b)!)!;
    const corners = resolvedWallPolys(m, b).flatMap((poly) => poly.outer.filter((q) => Math.abs(q[1]) < 1000));
    expect(corners.length).toBe(4);
    for (const p of corners) expect(verticalAt(segs, p)).toBeGreaterThanOrEqual(z.max - z.min - 1);
  });
});

describe('3D wall outline: hubs and openings at a seam', () => {
  it('a + hub keeps all four concave vertical corners', () => {
    const m = emptyModel();
    const ids = [
      createWall(m, [[2000, 0], [0, 0]], 'E', {}),
      createWall(m, [[0, 2000], [0, 0]], 'N', {}),
      createWall(m, [[-2000, 0], [0, 0]], 'W', {}),
      createWall(m, [[0, -2000], [0, 0]], 'S', {}),
    ];
    const z = meshZRange(buildWallMesh(m, ids[0])!)!;
    const h = z.max - z.min;
    const segs = outline3d(m);
    expect(seamLines(m, segs)).toEqual([]);
    for (const p of [
      [100, 100],
      [-100, 100],
      [-100, -100],
      [100, -100],
    ] as Vec2[]) {
      expect(verticalAt(segs, p)).toBeGreaterThanOrEqual(h - 1);
    }
  });

  it('a door at the seam of a straight join shows the end face behind it', () => {
    const m = emptyModel();
    const [a, b] = drawChain(m, [
      [0, 0],
      [2000, 0],
      [4000, 0],
    ]);
    expect(createOpening(m, { wallId: b, segIndex: 0, distance: 0, width: 900, kind: 'door', headHeight: 2100 })).not.toBeNull();
    const z = meshZRange(buildWallMesh(m, a)!)!;
    const joint = resolvedWallPolys(m, a)[0].outer.filter((p) => Math.abs(p[0] - 2000) < 1);
    expect(joint.length).toBe(2);
    const segs = outline3d(m);
    // Wall A's end edges show from the floor to the door head; above it the two walls are one solid.
    for (const p of joint) expect(verticalAt(segs, p)).toBeCloseTo(2100, 0);
    // A's bottom edge across its end face is a real edge (the door is open to the floor).
    const bottomAcross = segs
      .filter(isHorizontal)
      .filter(([p, q]) => Math.abs(p[2] - z.min) < 0.5 && Math.abs(p[0] - 2000) < 1 && Math.abs(q[0] - 2000) < 1);
    expect(bottomAcross.length).toBeGreaterThan(0);
    // The top across the joint stays quiet.
    const topAcross = segs
      .filter(isHorizontal)
      .filter(([p, q]) => Math.abs(p[2] - z.max) < 0.5 && Math.abs(p[0] - 2000) < 1 && Math.abs(q[0] - 2000) < 1);
    expect(topAcross).toEqual([]);
  });

  it('a door at an L corner keeps the part of the bottom miter that shows in the door', () => {
    // An L with its corner at the start of wall A; B comes down to (0,0).
    const m2 = emptyModel();
    const [, a2] = drawChain(m2, [
      [0, 3000],
      [0, 0],
      [3000, 0],
    ]);
    expect(createOpening(m2, { wallId: a2, segIndex: 0, distance: 0, width: 900, kind: 'door', headHeight: 2100 })).not.toBeNull();
    const z = meshZRange(buildWallMesh(m2, a2)!)!;
    const segs = outline3d(m2);
    // Bottom edges on the corner's miter line (x = y) that remain.
    const onMiter = segs
      .filter(isHorizontal)
      .filter(([p, q]) => Math.abs(p[2] - z.min) < 0.5 && Math.abs(p[0] - p[1]) < 1 && Math.abs(q[0] - q[1]) < 1);
    const len = onMiter.reduce((s, [p, q]) => s + Math.hypot(q[0] - p[0], q[1] - p[1]), 0);
    // The miter runs (-100,-100) to (100,100); the door (along A from x = 0) exposes the half at x >= 0.
    expect(len).toBeCloseTo(Math.hypot(100, 100), 0);
    for (const [p, q] of onMiter) {
      expect(Math.min(p[0], q[0])).toBeGreaterThan(-1);
    }
    // The top miter stays quiet (the door does not reach the top).
    const topMiter = segs
      .filter(isHorizontal)
      .filter(([p, q]) => Math.abs(p[2] - z.max) < 0.5 && Math.abs(p[0] - p[1]) < 1 && Math.abs(q[0] - q[1]) < 1);
    expect(topMiter).toEqual([]);
  });
});
