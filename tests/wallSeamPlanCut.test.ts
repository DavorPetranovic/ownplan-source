/**
 * Joined walls of the same material and pen draw no line between them
 * (decided 2026-11-13), in every 2D path that outlines walls: the symbolic
 * plan's band strokes AND the plan cut, which slices each wall's 3D body on
 * its own. Before the fix the plan cut outlined each wall's cut region whole,
 * so a Wall-tool rectangle (four walls, one chain) showed the diagonal miter
 * line from the outer to the inner corner at all four corners.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createWall,
  resolveWallBands,
  resolvedWallPolys,
  pointInPolys,
  buildWallMesh,
  planCutMesh,
  cutOutlineMinusSpans,
  heightSegsMinusSpans,
  subtractSpans,
  meshZRange,
  wallSeamSpans,
  seamSpansAtCut,
  seamSpansBelowCut,
} from '../src/core/index';

type Vec2 = [number, number];
type Model = ReturnType<typeof emptyModel>;
const CUT_Z = 1000;

/** Walls exactly as the Wall tool commits a run (draw.ts finalizeDrawPoints): one wall per run, a shared chainId. */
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

/** The Wall tool's rectangle method: four corners plus the first again. */
const rectangle = (m: Model): string[] =>
  drawChain(m, [
    [0, 0],
    [4000, 0],
    [4000, 3000],
    [0, 3000],
    [0, 0],
  ]);

/** Each wall's seam spans with its neighbours' height ranges, as PlanCut2D builds them. */
const seamsByWall = (m: Model) => {
  const bands = resolveWallBands(m);
  const z = new Map<string, { min: number; max: number }>();
  for (const id of Object.keys(m.walls)) {
    const r = meshZRange(buildWallMesh(m, id)!);
    if (r) z.set(id, r);
  }
  return { z, seams: (id: string) => wallSeamSpans(bands.get(id), (w) => z.get(w)) };
};

/** One wall's plan-cut outline segments, as drawn by PlanCut2D. */
const wallCutOutline = (m: Model, id: string, seams: ReturnType<typeof seamsByWall>): [Vec2, Vec2][] => {
  const out: [Vec2, Vec2][] = [];
  const mesh = buildWallMesh(m, id);
  if (!mesh) return out;
  const { regions } = planCutMesh(mesh, CUT_Z);
  const flat = cutOutlineMinusSpans(regions, seamSpansAtCut(seams.seams(id), CUT_Z));
  for (let i = 0; i < flat.length; i += 4) out.push([[flat[i], flat[i + 1]], [flat[i + 2], flat[i + 3]]]);
  return out;
};

/** Every plan-cut outline segment of every wall, as drawn by PlanCut2D. */
const planCutOutline = (m: Model): [Vec2, Vec2][] => {
  const seams = seamsByWall(m);
  return Object.keys(m.walls).flatMap((id) => wallCutOutline(m, id, seams));
};

const totalLength = (segs: [Vec2, Vec2][]) => segs.reduce((s, [a, b]) => s + Math.hypot(b[0] - a[0], b[1] - a[1]), 0);

/** A wall's full cut ring perimeter (nothing subtracted). */
const rawCutLength = (m: Model, id: string): number => {
  const flat = cutOutlineMinusSpans(planCutMesh(buildWallMesh(m, id)!, CUT_Z).regions, []);
  let s = 0;
  for (let i = 0; i < flat.length; i += 4) s += Math.hypot(flat[i + 2] - flat[i], flat[i + 3] - flat[i + 1]);
  return s;
};

/** Every symbolic-plan stroke (Walls2D, SVG and PDF export draw these). */
const bandStrokes = (m: Model): [Vec2, Vec2][] =>
  Object.keys(m.walls).flatMap((id) => (resolveWallBands(m).get(id)?.strokes ?? []) as [Vec2, Vec2][]);

/**
 * Segments running through the inside of the walls' union: wall body on both
 * sides of the segment's midpoint (a seam between two bands, never a face).
 */
const interiorSegments = (m: Model, segs: [Vec2, Vec2][]): [Vec2, Vec2][] => {
  const polys = Object.keys(m.walls).flatMap((id) => resolvedWallPolys(m, id));
  return segs.filter(([a, b]) => {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1) return false;
    const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const n: Vec2 = [-(b[1] - a[1]) / len, (b[0] - a[0]) / len];
    const side = (s: number): Vec2 => [mid[0] + n[0] * s, mid[1] + n[1] * s];
    return pointInPolys(side(2), polys) && pointInPolys(side(-2), polys);
  });
};

const bothPaths = (m: Model) => ({ cut: interiorSegments(m, planCutOutline(m)), plan: interiorSegments(m, bandStrokes(m)) });

describe('same material and pen: no seam line between joined walls', () => {
  it('a Wall-tool rectangle draws no miter line at its four corners', () => {
    const m = emptyModel();
    rectangle(m);
    expect(planCutOutline(m).length).toBeGreaterThan(0);
    // The root cause: each wall's raw cut ring carries its miter edge (4 corners x 2 walls, split by the slicer).
    const raw = Object.keys(m.walls).flatMap((id) => {
      const flat = cutOutlineMinusSpans(planCutMesh(buildWallMesh(m, id)!, CUT_Z).regions, []);
      const segs: [Vec2, Vec2][] = [];
      for (let i = 0; i < flat.length; i += 4) segs.push([[flat[i], flat[i + 1]], [flat[i + 2], flat[i + 3]]]);
      return segs;
    });
    expect(interiorSegments(m, raw).length).toBeGreaterThanOrEqual(8);
    const { cut, plan } = bothPaths(m);
    expect(cut).toEqual([]);
    expect(plan).toEqual([]);
    // The faces are all still drawn: 2 × (4200 + 3200) outer + 2 × (3800 + 2800) inner.
    const total = planCutOutline(m).reduce((s, [a, b]) => s + Math.hypot(b[0] - a[0], b[1] - a[1]), 0);
    expect(total).toBeCloseTo(2 * (4200 + 3200) + 2 * (3800 + 2800), 0);
  });

  it('an L corner (two separate walls) draws no seam', () => {
    const m = emptyModel();
    createWall(m, [[-3000, 0], [0, 0]], 'A', {});
    createWall(m, [[0, 0], [0, 3000]], 'B', {});
    expect(bothPaths(m)).toEqual({ cut: [], plan: [] });
  });

  it('a T butt draws no seam across the stem', () => {
    const m = emptyModel();
    createWall(m, [[-3000, 0], [3000, 0]], 'Through', {});
    createWall(m, [[0, -3000], [0, 0]], 'Stem', {});
    expect(bothPaths(m)).toEqual({ cut: [], plan: [] });
  });

  it('a chain after a corner drag (skewed corner) draws no seam', () => {
    const m = emptyModel();
    const ids = rectangle(m);
    // Drag the shared corner (4000,0) of walls 1 and 2, as a node drag moves both ends.
    m.walls[ids[0]].baseline[1] = [4600, -500];
    m.walls[ids[1]].baseline[0] = [4600, -500];
    expect(bothPaths(m)).toEqual({ cut: [], plan: [] });
  });
});

describe('a different material or pen keeps the seam', () => {
  it('a rectangle corner between two materials draws the seam in both paths', () => {
    const m = emptyModel();
    const ids = rectangle(m);
    m.walls[ids[0]].materialId = 'mat-brick';
    const { cut, plan } = bothPaths(m);
    // Wall 1 meets walls 2 and 4 at its two corners: one seam each (drawn by both walls in the cut).
    expect(cut.length).toBeGreaterThanOrEqual(2);
    expect(plan.length).toBeGreaterThanOrEqual(2);
  });

  it('a different pen draws the seam too', () => {
    const m = emptyModel();
    const ids = rectangle(m);
    m.walls[ids[2]].penId = 'pen-heavy';
    expect(bothPaths(m).cut.length).toBeGreaterThanOrEqual(2);
  });
});

/**
 * Review finding 2026-11-13: the 2D resolver is height-blind, so a seam span
 * was also removed where the neighbour is not cut at this height, leaving the
 * cut wall's poché open. A seam span now holds in the cut only where the
 * neighbour is cut too, and below the cut only where the tops are flush.
 */
describe('walls of different heights keep their real cut edges', () => {
  it('L corner, B lower than the cut: A keeps its whole outline (miter end included)', () => {
    const m = emptyModel();
    const a = createWall(m, [[-3000, 0], [0, 0]], 'A', {});
    const b = createWall(m, [[0, 0], [0, 3000]], 'B', {});
    m.walls[a].height = 3000;
    m.walls[b].height = 900;
    const seams = seamsByWall(m);
    expect(totalLength(wallCutOutline(m, a, seams))).toBeCloseTo(rawCutLength(m, a), 0);
    expect(planCutMesh(buildWallMesh(m, b)!, CUT_Z).regions).toEqual([]);
  });

  it('L corner, B raised above the cut by its base offset: A keeps its miter end', () => {
    const m = emptyModel();
    const a = createWall(m, [[-3000, 0], [0, 0]], 'A', {});
    const b = createWall(m, [[0, 0], [0, 3000]], 'B', {});
    m.walls[a].height = 3000;
    m.walls[b].height = 900;
    m.walls[b].baseOffset = 1500;
    expect(totalLength(wallCutOutline(m, a, seamsByWall(m)))).toBeCloseTo(rawCutLength(m, a), 0);
  });

  it('T with a low through wall: the stem keeps its end edge', () => {
    const m = emptyModel();
    const through = createWall(m, [[-3000, 0], [3000, 0]], 'Through', {});
    const stem = createWall(m, [[0, -3000], [0, 0]], 'Stem', {});
    m.walls[through].height = 900;
    m.walls[stem].height = 3000;
    expect(totalLength(wallCutOutline(m, stem, seamsByWall(m)))).toBeCloseTo(rawCutLength(m, stem), 0);
  });

  it('X cross with a low V: H keeps both faces across V', () => {
    const m = emptyModel();
    const h = createWall(m, [[-3000, 0], [3000, 0]], 'H', {});
    const v = createWall(m, [[0, -3000], [0, 3000]], 'V', {});
    m.walls[v].height = 900;
    m.walls[h].height = 3000;
    expect(totalLength(wallCutOutline(m, h, seamsByWall(m)))).toBeCloseTo(rawCutLength(m, h), 0);
  });

  it('both walls cut: the seam is still left out', () => {
    const m = emptyModel();
    const a = createWall(m, [[-3000, 0], [0, 0]], 'A', {});
    const b = createWall(m, [[0, 0], [0, 3000]], 'B', {});
    m.walls[a].height = 3000;
    m.walls[b].height = 2000;
    expect(totalLength(wallCutOutline(m, a, seamsByWall(m)))).toBeLessThan(rawCutLength(m, a) - 100);
    expect(interiorSegments(m, planCutOutline(m))).toEqual([]);
  });

  it('below the cut: a seam is left out only where the tops are flush', () => {
    const span: [Vec2, Vec2] = [[0, 0], [100, 0]];
    const low = { span, zMin: 0, zMax: 900 };
    const lower = { span, zMin: 0, zMax: 600 };
    const tall = { span, zMin: 0, zMax: 3000 };
    // Two low walls of equal height: flush, no line.
    expect(seamSpansBelowCut([low], 900, CUT_Z)).toEqual([span]);
    // Two low walls of different heights: the step edge stays.
    expect(seamSpansBelowCut([lower], 900, CUT_Z)).toEqual([]);
    // Both cut: flush at the cut.
    expect(seamSpansBelowCut([tall], 3000, CUT_Z)).toEqual([span]);
    // Cut: only a neighbour that is cut too.
    expect(seamSpansAtCut([low, tall], CUT_Z)).toEqual([span]);
    expect(seamSpansAtCut([{ span, zMin: 1500, zMax: 2400 }], CUT_Z)).toEqual([]);
  });
});

describe('span subtraction helpers', () => {
  it('subtractSpans removes only collinear overlap', () => {
    const seg: [Vec2, Vec2] = [[0, 0], [100, 0]];
    expect(subtractSpans([seg], [[[20, 0], [40, 0]]])).toEqual([[[0, 0], [20, 0]], [[40, 0], [100, 0]]]);
    expect(subtractSpans([seg], [[[20, 5], [40, 5]]])).toEqual([seg]); // off the line
    expect(subtractSpans([seg], [[[50, -10], [50, 10]]])).toEqual([seg]); // crossing
  });

  it('heightSegsMinusSpans keeps heights along the kept piece (low wall top edges)', () => {
    const segs = Float32Array.from([0, 0, 0, 100, 0, 1000]);
    const out = heightSegsMinusSpans(segs, [[[50, 0], [100, 0]]]);
    expect(Array.from(out)).toEqual([0, 0, 0, 50, 0, 500]);
  });
});
