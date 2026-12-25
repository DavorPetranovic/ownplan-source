/**
 * Plan cut, stairs (v79): the whole flight is projected from above once, all
 * parts as one body, so the treads hide the concrete steps and the tread backs
 * under them. Every stretch of plan line is drawn once (`mergePlanSegments`);
 * the break line splits the result into the solid lower side and the dashed
 * upper side.
 */
import { describe, expect, it } from 'vitest';
import {
  buildStairMesh,
  clipMeshToViewRange,
  clipSegmentsToArea,
  cutAndBelowMeshes,
  createStair,
  emptyModel,
  overheadWireMeshes,
  wireEdgeSegments,
  extrudeOutline,
  resolveStair,
  stairPlanBreak,
  type PlanViewRange,
  type SceneModel,
} from '../src/core/index';
import { flightMeshes, mergePlanSegments } from '../src/core/view/planCut';
import { gatherSectionJobs } from '../src/core/view/sectionScene';
import { hlrPlanSegments } from '../src/render/projection/hlr';
import { stairSymbolShown } from '../src/render/scene2d/stairPlan2d';

const ORIGIN_X = 10_000;
const ORIGIN_Y = 5_000;
const HALF = 450;
const RUN = 16 * 250;

const modelWithStair = (
  params: Record<string, unknown> = {},
  rotation = 0,
  position: [number, number] = [ORIGIN_X, ORIGIN_Y],
): { m: SceneModel; id: string } => {
  const m = emptyModel();
  m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 3_040 };
  const id = createStair(m, { position, rotation, risers: 17, width: 900, going: 250 })!;
  Object.assign(m.stairs![id].params, params);
  return { m, id };
};

const range: PlanViewRange = { cutZ: 1200, bottomZ: 0, topZ: 3040 };

interface Seg { ax: number; ay: number; az: number; bx: number; by: number; bz: number }

const segments = (s: Float32Array): Seg[] => {
  const out: Seg[] = [];
  for (let i = 0; i < s.length; i += 6) out.push({ ax: s[i], ay: s[i + 1], az: s[i + 2], bx: s[i + 3], by: s[i + 4], bz: s[i + 5] });
  return out;
};

/** The flight as the plan cut draws it: projected from above, each plan line once. */
const flightLines = (m: SceneModel, id: string): Float32Array =>
  mergePlanSegments(hlrPlanSegments(flightMeshes(resolveStair(m, m.stairs![id]).meshes(), range), 'h3'));

/** Lines across the flight (constant x): total drawn length per x, rounded to 0.1 mm. */
const acrossByX = (segs: Seg[]): Map<number, number> => {
  const out = new Map<number, number>();
  for (const s of segs) {
    if (Math.abs(s.ax - s.bx) > 1e-2) continue;
    const x = Math.round(s.ax * 10) / 10;
    out.set(x, (out.get(x) ?? 0) + Math.abs(s.ay - s.by));
  }
  return out;
};

/** Plan length two segments share on one line (0 = they do not overlap). */
const sharedLength = (p: Seg, q: Seg): number => {
  const len = Math.hypot(p.bx - p.ax, p.by - p.ay);
  const ux = (p.bx - p.ax) / len;
  const uy = (p.by - p.ay) / len;
  const off = (x: number, y: number): number => Math.abs((x - p.ax) * uy - (y - p.ay) * ux);
  if (off(q.ax, q.ay) > 0.05 || off(q.bx, q.by) > 0.05) return 0;
  const t = (x: number, y: number): number => (x - p.ax) * ux + (y - p.ay) * uy;
  const [q0, q1] = [t(q.ax, q.ay), t(q.bx, q.by)].sort((a, b) => a - b);
  return Math.max(0, Math.min(len, q1) - Math.max(0, q0));
};

const maxOverlap = (segs: Seg[]): number => {
  let worst = 0;
  for (let i = 0; i < segs.length; i++)
    for (let j = i + 1; j < segs.length; j++) worst = Math.max(worst, sharedLength(segs[i], segs[j]));
  return worst;
};

describe('stair flight in the plan cut', () => {
  it('draws every nosing line once and nothing that a tread hides', () => {
    const { m, id } = modelWithStair();
    const segs = segments(flightLines(m, id));
    const across = acrossByX(segs);
    // Riser faces 0..15 and the arrival edge: 17 lines, each the full width, once.
    const want = Array.from({ length: 17 }, (_, i) => ORIGIN_X + i * 250);
    expect([...across.keys()].sort((a, b) => a - b)).toEqual(want);
    for (const len of across.values()) expect(len).toBeCloseTo(900, 3);
    // The two sides, each the run long, once.
    for (const y of [ORIGIN_Y - HALF, ORIGIN_Y + HALF]) {
      const side = segs.filter((s) => Math.abs(s.ay - y) < 1e-2 && Math.abs(s.by - y) < 1e-2);
      expect(side.reduce((n, s) => n + Math.abs(s.ax - s.bx), 0)).toBeCloseTo(RUN, 3);
    }
    // Nothing else, and no stretch drawn twice.
    for (const s of segs) expect(Math.abs(s.ax - s.bx) < 1e-2 || Math.abs(s.ay - s.by) < 1e-2).toBe(true);
    expect(maxOverlap(segs)).toBeLessThan(1e-2);
  });

  it('needs the merge: the raw projection stacks edges on one plan line', () => {
    const { m, id } = modelWithStair();
    const raw = segments(hlrPlanSegments(flightMeshes(resolveStair(m, m.stairs![id]).meshes(), range), 'h3'));
    expect(maxOverlap(raw)).toBeGreaterThan(100);
  });

  it('keeps the highest edge of each line', () => {
    const { m, id } = modelWithStair();
    const segs = segments(flightLines(m, id));
    const rh = 3040 / 17;
    // Riser face i: its top edge is the nosing of tread i, at (i + 1) riser heights.
    for (let i = 0; i < 16; i++) {
      const line = segs.filter((s) => Math.abs(s.ax - (ORIGIN_X + i * 250)) < 1e-2 && Math.abs(s.bx - s.ax) < 1e-2);
      for (const s of line) {
        expect(s.az).toBeCloseTo((i + 1) * rh, 2);
        expect(s.bz).toBeCloseTo((i + 1) * rh, 2);
      }
    }
  });

  it('a nosing moves the lines to the tread fronts and hides the riser faces', () => {
    const { m, id } = modelWithStair({ nosing: 25 });
    const segs = segments(flightLines(m, id));
    const want = [...Array.from({ length: 16 }, (_, i) => ORIGIN_X + i * 250 - 25), ORIGIN_X + RUN];
    expect([...acrossByX(segs).keys()].sort((a, b) => a - b)).toEqual(want);
    expect(maxOverlap(segs)).toBeLessThan(1e-2);
  });

  it('each on/off combination draws the finished step lines once', () => {
    for (const treadOn of [true, false])
      for (const riserOn of [true, false])
        for (const concreteOn of [true, false]) {
          if (!treadOn && !riserOn && !concreteOn) continue;
          const { m, id } = modelWithStair({ treadOn, riserOn, concreteOn });
          const segs = segments(flightLines(m, id));
          const xs = [...acrossByX(segs).keys()];
          // Treads alone end at the next riser face; with risers on they run 20 mm under it.
          const allowed = new Set<number>();
          for (let i = 0; i <= 16; i++) allowed.add(ORIGIN_X + i * 250);
          // Riser plates with nothing over them (treads off) show their 20 mm tops.
          if (riserOn && !treadOn) for (let i = 0; i < 16; i++) allowed.add(ORIGIN_X + i * 250 + 20);
          for (const x of xs) expect(allowed.has(x), `${treadOn} ${riserOn} ${concreteOn} x=${x}`).toBe(true);
          expect(xs.length).toBeGreaterThanOrEqual(16);
          expect(maxOverlap(segs)).toBeLessThan(1e-2);
        }
  });

  it('a turned flight merges the same way', () => {
    const { m, id } = modelWithStair({}, 0.6);
    const segs = segments(flightLines(m, id));
    expect(maxOverlap(segs)).toBeLessThan(1e-2);
    // 17 lines across the width and the two sides.
    const total = segs.reduce((n, s) => n + Math.hypot(s.bx - s.ax, s.by - s.ay), 0);
    expect(total).toBeCloseTo(17 * 900 + 2 * RUN, 0);
  });

  it('a turned flight far from the origin merges the same way', () => {
    // Survey coordinates: the meshes are Float32, whose grid is 0.008 mm at 100 m and 0.03 mm at 500 m.
    const home = modelWithStair({}, 1.1);
    const near = segments(flightLines(home.m, home.id)).length;
    const far: [number, number, number][] = [
      [100_000, 50_000, 1.1],
      [150_000, 120_000, 1.1],
      [200_000, 200_000, 0.6],
      [500_000, 300_000, 0.6],
      [500_000, 300_000, 0],
    ];
    for (const [x, y, rotation] of far) {
      const { m, id } = modelWithStair({}, rotation, [x, y]);
      const segs = segments(flightLines(m, id));
      const total = segs.reduce((n, s) => n + Math.hypot(s.bx - s.ax, s.by - s.ay), 0);
      // 17 lines across the width and the two sides, each stretch once.
      expect(segs.length, `${x} ${y} ${rotation}`).toBe(near);
      expect(Math.abs(total - (17 * 900 + 2 * RUN)), `${x} ${y} ${rotation}`).toBeLessThan(2);
    }
  });

  it('the break line splits the flight: solid below it, dashed beyond it, no line lost', () => {
    const { m, id } = modelWithStair();
    const lines = flightLines(m, id);
    const brk = stairPlanBreak(m, m.stairs![id], range.cutZ)!;
    const lower = segments(clipSegmentsToArea(lines, { id: 'stair', range, outside: [], inside: brk.lower }, 6));
    const upper = segments(clipSegmentsToArea(lines, { id: 'stair', range, outside: [brk.lower] }, 6));
    // rh = 3040/17; xc = (1200/rh - 1) * 250 = 1427.6; the diagonal spans xc +/- 225.
    const xc = ORIGIN_X + (1200 / (3040 / 17) - 1) * 250;
    for (const s of lower) expect(Math.max(s.ax, s.bx)).toBeLessThanOrEqual(xc + 226);
    for (const s of upper) expect(Math.min(s.ax, s.bx)).toBeGreaterThanOrEqual(xc - 226);
    const lowerX = acrossByX(lower);
    const upperX = acrossByX(upper);
    // Risers 0..4 lie wholly below the break, 7..16 wholly beyond it; 5 and 6 cross it.
    for (let i = 0; i <= 16; i++) {
      const x = ORIGIN_X + i * 250;
      expect((lowerX.get(x) ?? 0) + (upperX.get(x) ?? 0)).toBeCloseTo(900, 2);
      if (i <= 4) expect(upperX.has(x)).toBe(false);
      if (i >= 7) expect(lowerX.has(x)).toBe(false);
    }
    expect(lowerX.has(ORIGIN_X + 5 * 250) && upperX.has(ORIGIN_X + 5 * 250)).toBe(true);
    expect(lowerX.has(ORIGIN_X + 6 * 250) && upperX.has(ORIGIN_X + 6 * 250)).toBe(true);
  });

  it('flightMeshes keeps a flight inside the range as it is and drops one outside it', () => {
    const { m, id } = modelWithStair();
    const meshes = resolveStair(m, m.stairs![id]).meshes();
    const kept = flightMeshes(meshes, range);
    expect(kept.length).toBe(3);
    kept.forEach((k, i) => expect(k).toBe(meshes[i]));
    expect(flightMeshes(meshes, { bottomZ: 3100, topZ: 6000 })).toEqual([]);
    // A range that ends inside the flight clips it.
    const cut = flightMeshes(meshes, { bottomZ: 0, topZ: 1500 });
    expect(cut.length).toBe(3);
    for (const c of cut) for (let i = 2; i < c.positions.length; i += 3) expect(c.positions[i]).toBeLessThanOrEqual(1500 + 1e-3);
  });

  it('puts the break line where the nosing line reaches the cut', () => {
    const { m, id } = modelWithStair();
    const st = m.stairs![id];
    const brk = stairPlanBreak(m, st, 1200)!;
    // rh = 3040/17 = 178.82; xc = (1200/rh - 1) * 250 = 1427.6; d = 900/4 = 225.
    const xc = (1200 / (3040 / 17) - 1) * 250;
    expect(brk.line[0][0]).toBeCloseTo(10_000 + xc - 225, 3);
    expect(brk.line[0][1]).toBeCloseTo(4_550, 3);
    expect(brk.line[1][0]).toBeCloseTo(10_000 + xc + 225, 3);
    expect(brk.line[1][1]).toBeCloseTo(5_450, 3);
    // The lower ring holds the foot of the flight, not its head.
    expect(brk.lower.length).toBe(4);
    expect(stairPlanBreak(m, st, 0)).toBeNull();
    expect(stairPlanBreak(m, st, 3_100)).toBeNull();
  });
});

describe('stair plan symbol under the plan cut', () => {
  /** The stair's jobs as the plan cut gathers them (PlanCut2D). */
  const cutJobs = (m: SceneModel, id: string) => gatherSectionJobs(m, {}, { stairParts: false }).filter((j) => j.solidId === id);

  it('a stair with a body leaves its symbol to the cut, except while it is in hand', () => {
    const { m, id } = modelWithStair();
    const resolved = resolveStair(m, m.stairs![id]);
    expect(cutJobs(m, id)).toHaveLength(1);
    expect(stairSymbolShown(true, false, resolved)).toBe(false);
    expect(stairSymbolShown(true, true, resolved)).toBe(true);
    expect(stairSymbolShown(false, false, resolved)).toBe(true);
  });

  it('a stair with every part off keeps its symbol: the cut has nothing to draw for it', () => {
    const { m, id } = modelWithStair({ treadOn: false, riserOn: false, concreteOn: false });
    const resolved = resolveStair(m, m.stairs![id]);
    expect(resolved.source).toBe('seed');
    expect(cutJobs(m, id)).toHaveLength(0);
    // The outline and the tread lines are still there to draw.
    expect(resolved.plan.outlines).toHaveLength(1);
    expect(resolved.plan.treads).toHaveLength(15);
    expect(stairSymbolShown(true, false, resolved)).toBe(true);
  });

  it('the connections stay out of the plan cut: an "Into slab" top and a set-down draw the plain flight', () => {
    const plain = modelWithStair();
    const want = flightLines(plain.m, plain.id);
    const linesOf = (m: SceneModel, id: string, r: PlanViewRange = range): Float32Array =>
      mergePlanSegments(hlrPlanSegments(flightMeshes(cutJobs(m, id)[0].meshes, r), 'h3'));
    const maxOf = (meshes: { positions: Float32Array }[], axis: number): number => {
      let max = -Infinity;
      for (const mesh of meshes) for (let i = axis; i < mesh.positions.length; i += 3) max = Math.max(max, mesh.positions[i]);
      return max;
    };
    /** The plan lines as a sorted list, each from its lower end, to 0.01 mm: the order the projection gives them in is its own. */
    const canon = (flat: Float32Array): string[] =>
      segments(flat)
        .map((g) => {
          const a = [g.ax, g.ay].map((v) => v.toFixed(2)).join(',');
          const b = [g.bx, g.by].map((v) => v.toFixed(2)).join(',');
          return a < b ? `${a} ${b}` : `${b} ${a}`;
        })
        .sort();
    // A default stair is projected from the very meshes the section and 3D use.
    const plainResolved = resolveStair(plain.m, plain.m.stairs![plain.id]);
    expect(plainResolved.planMeshes()).toBe(plainResolved.meshes());
    expect(cutJobs(plain.m, plain.id)[0].meshes).toEqual(plainResolved.meshes());

    for (const over of [{ topType: 'slab' }, { bottomType: 'recess' }, { topType: 'slab', bottomType: 'recess', topDrop: 60, topLength: 900 }]) {
      const { m, id } = modelWithStair(over);
      const resolved = resolveStair(m, m.stairs![id]);
      const name = JSON.stringify(over);
      // The body itself has the connection: the slab piece reaches 400 past the run, up to the arrival level.
      if (over.topType) {
        expect(maxOf(resolved.meshes(), 0), name).toBeGreaterThan(ORIGIN_X + RUN + 300);
        expect(maxOf(resolved.meshes(), 2), name).toBeGreaterThan(3_040 - 61);
      }
      // What the plan cut projects ends at the arrival edge, under the arrival level, like the symbol.
      const job = cutJobs(m, id)[0];
      expect(job.meshes, name).toEqual(resolved.planMeshes());
      expect(resolved.planMeshes(), name).toBe(resolved.planMeshes());
      expect(resolved.planMeshes(), name).not.toBe(resolved.meshes());
      expect(maxOf(job.meshes, 0), name).toBeCloseTo(ORIGIN_X + RUN, 2);
      expect(maxOf(job.meshes, 2), name).toBeLessThan(3_040 - 100);
      expect(Math.max(...resolved.plan.outlines[0].map((p) => p[0])), name).toBeCloseTo(ORIGIN_X + RUN, 6);
      // Line for line the plan of the stair without connections.
      expect(canon(linesOf(m, id)), name).toEqual(canon(want));
      // On the arrival storey no part reaches the view range: nothing to project there, the way
      // the plan cut reads a stair of another storey (the body below the cut, clipped to the range).
      const arrival: PlanViewRange = { cutZ: 4_240, bottomZ: 3_040, topZ: 6_080 };
      const seen = cutAndBelowMeshes(job.meshes, arrival).map((mesh) => clipMeshToViewRange(mesh, arrival)).filter((mesh) => !!mesh);
      expect(seen, name).toEqual([]);
      expect(flightMeshes(job.meshes, arrival), name).toEqual([]);
      // The real body of an "Into slab" stair does reach it (its top face lies on the arrival level).
      if (over.topType && !over.topDrop) {
        const real = cutAndBelowMeshes(resolved.meshes(), arrival).map((mesh) => clipMeshToViewRange(mesh, arrival)).filter((mesh) => !!mesh);
        expect(real.length, name).toBeGreaterThan(0);
      }
      // The symbol rule still reads the real body.
      expect(stairSymbolShown(true, false, resolved), name).toBe(false);
    }
  });

  it('a degenerate flight and a seed this build cannot draw keep their symbol too', () => {
    const { m, id } = modelWithStair({ risers: 1 });
    expect(cutJobs(m, id)).toHaveLength(0);
    expect(stairSymbolShown(true, false, resolveStair(m, m.stairs![id]))).toBe(true);

    m.stairs![id].builder = 'spiral';
    const placeholder = resolveStair(m, m.stairs![id]);
    expect(placeholder.source).toBe('placeholder');
    expect(stairSymbolShown(true, false, placeholder)).toBe(true);
  });

  it('the body is not built when the answer does not need it', () => {
    let built = 0;
    const lazy = { meshes: () => (built++, []) };
    stairSymbolShown(false, false, lazy);
    stairSymbolShown(true, true, lazy);
    expect(built).toBe(0);
    stairSymbolShown(true, false, lazy);
    expect(built).toBe(1);
  });

  it('on the storey above the symbol always draws, and the body is not built for the answer', () => {
    const { m, id } = modelWithStair();
    const resolved = resolveStair(m, m.stairs![id]);
    // The plan cut leaves the stair to its symbol there, in hand or not.
    expect(stairSymbolShown(true, false, resolved, 'above')).toBe(true);
    expect(stairSymbolShown(false, false, resolved, 'above')).toBe(true);
    // The home storey keeps its rule when the role is named.
    expect(stairSymbolShown(true, false, resolved, 'home')).toBe(false);

    let built = 0;
    const lazy = { meshes: () => (built++, []) };
    expect(stairSymbolShown(true, false, lazy, 'above')).toBe(true);
    expect(built).toBe(0);
  });
});

describe('mergePlanSegments', () => {
  const merge = (...s: number[][]): Seg[] => segments(mergePlanSegments(Float32Array.from(s.flat())));

  it('draws two stacked edges once, at the higher one', () => {
    const out = merge([0, 0, 100, 900, 0, 100], [900, 0, 140, 0, 0, 140]);
    expect(out.length).toBe(1);
    expect(Math.abs(out[0].bx - out[0].ax)).toBeCloseTo(900, 6);
    expect(out[0].az).toBe(140);
    expect(out[0].bz).toBe(140);
  });

  it('splits a partial overlap so that each stretch keeps its highest edge', () => {
    const out = merge([0, 0, 100, 600, 0, 100], [400, 0, 50, 1000, 0, 50]).sort((p, q) => p.ax - q.ax);
    expect(out.map((s) => [s.ax, s.bx, s.az])).toEqual([[0, 600, 100], [600, 1000, 50]]);
  });

  it('leaves segments that only touch, or lie on parallel lines, alone', () => {
    expect(merge([0, 0, 0, 500, 0, 0], [500, 0, 0, 900, 0, 0]).length).toBe(2);
    expect(merge([0, 0, 0, 500, 0, 0], [0, 20, 0, 500, 20, 0]).length).toBe(2);
  });

  it('interpolates the height of a sloped edge and drops vertical edges', () => {
    const out = merge([0, 0, 0, 1000, 0, 1000], [200, 0, 2000, 400, 0, 2000], [5, 5, 0, 5, 5, 300]).sort((p, q) => p.ax - q.ax);
    expect(out.map((s) => [s.ax, s.az, s.bx, s.bz])).toEqual([
      [0, 0, 200, 200],
      [200, 2000, 400, 2000],
      [400, 400, 1000, 1000],
    ]);
  });

  it('works on a line at any angle', () => {
    const c = Math.cos(0.6);
    const s = Math.sin(0.6);
    const at = (t: number, h: number): number[] => [10_000 + c * t, 5_000 + s * t, h];
    const out = merge([...at(0, 10), ...at(900, 10)], [...at(900, 50), ...at(0, 50)], [...at(300, 90), ...at(320, 90)]);
    const total = out.reduce((n, g) => n + Math.hypot(g.bx - g.ax, g.by - g.ay), 0);
    expect(total).toBeCloseTo(900, 2);
    expect(Math.max(...out.map((g) => g.az))).toBe(90);
  });
});

describe('overhead wireframe', () => {
  const stairMesh = () => {
    const { m, id } = modelWithStair();
    return buildStairMesh(m, m.stairs![id])!;
  };

  it('holds nothing when the body lies below the cut or the range has no height', () => {
    const mesh = stairMesh();
    expect(overheadWireMeshes([mesh], { cutZ: 3100, bottomZ: 0, topZ: 4000 })).toEqual([]);
    expect(overheadWireMeshes([mesh], { cutZ: 1200, bottomZ: 0, topZ: 1200 })).toEqual([]);
  });

  it('drops the diagonals of flat faces and vertical edges', () => {
    const box = extrudeOutline([[0, 0], [1000, 0], [1000, 500], [0, 500]], [], 0, 2000)!;
    const segs = segments(wireEdgeSegments([box]));
    // A box seen from above: 4 top + 4 bottom edges, no diagonals, no verticals.
    expect(segs.length).toBe(8);
    for (const s of segs) expect(s.ax === s.bx || s.ay === s.by).toBe(true);
  });
});
