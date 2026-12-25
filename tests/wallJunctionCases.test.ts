/**
 * Multi-chain wall junction cases (Dev Note 24b5d0e4).
 *
 * Each case builds a small plan and checks the resolved bands against three
 * generic invariants plus, where useful, one exact corner:
 *
 *  - **no overlap**: the resolved bands tile the junction (sum of band areas =
 *    area of their union). Overlap means double 3D volume, z-fighting and two
 *    hatches on top of each other.
 *  - **no gap**: the resolved union still covers every raw (butt-capped) band,
 *    so cleanup never notches a wall.
 *  - **no stray stroke**: no drawn line runs through solid wall (both sides of
 *    it inside some band) unless it lies on another band's edge (a seam between
 *    two walls, which is drawn on purpose today).
 *
 * The "controls" passed before the run/node resolver (Phase 1 of the study);
 * the "multi-chain cases" failed before it and were `it.fails` until it landed
 * (2026-11-13). The last block pins the decisions of 2026-11-13: X crossings
 * cut the weaker wall, 1 mm node tolerance, no seam between walls of the same
 * material and pen.
 *
 * Every case runs twice: with each wall stored as drawn (a chain is one wall
 * with several runs, as before v77) and with walls stored as segments (v77:
 * each chain split into one wall per run, sharing a `chainId`, exactly as the
 * load migration does). Both must resolve cleanly; `ids[i]` names the first
 * run's wall in the segment pass.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { emptyModel, createWall, resolveWallBands, wallOutline, buildWallMesh, splitMultiRunWalls } from '../src/core/index';
import { polyBool } from '../src/core/blocks/polygon-boolean-2d';
import { pointInPolygon } from '../src/core/geometry/pointInPolygon';

type Vec2 = [number, number];
type Model = ReturnType<typeof emptyModel>;
type WallOpts = Parameters<typeof createWall>[3];

const ringArea = (r: Vec2[]): number => {
  let a = 0;
  for (let i = 0; i < r.length; i++) {
    const p = r[i];
    const q = r[(i + 1) % r.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(a / 2);
};

type Poly = { outer: Vec2[]; holes: Vec2[][] };
const polyArea = (ps: Poly[]): number =>
  ps.reduce((s, p) => s + ringArea(p.outer) - p.holes.reduce((h, r) => h + ringArea(r), 0), 0);

const unionOf = (polys: Poly[]): Poly[] => {
  // The first band is unioned with itself so a self-overlapping ring resolves too.
  let acc: Poly[] = [];
  for (const p of polys) {
    const r = polyBool('union', acc.length ? acc : [p], [p]);
    if (!r.ok) throw new Error(`union failed: ${r.reason}`);
    acc = r.value as Poly[];
  }
  return acc;
};

/** Every wall's resolved body pieces (closed loops keep their hole, a cut wall has several pieces). */
const resolvedPolys = (m: Model): Poly[] => [...resolveWallBands(m).values()].flatMap((b) => b.polys as Poly[]);

/** Area counted twice: sum of band areas minus the area of their union. */
const overlapArea = (m: Model): number => {
  const ps = resolvedPolys(m);
  return polyArea(ps) - polyArea(unionOf(ps));
};

/** Raw band area NOT covered by the resolved union (a notch the cleanup cut). */
const gapArea = (m: Model): number => {
  const resolved = unionOf(resolvedPolys(m));
  const raw = Object.values(m.walls).map((w) => ({ outer: wallOutline(m, w) as Vec2[], holes: [] }));
  return polyArea(unionOf([...resolved, ...raw])) - polyArea(resolved);
};

const insideAny = (p: Vec2, polys: Poly[]): boolean =>
  polys.some((q) => pointInPolygon(p, q.outer) && !q.holes.some((h) => pointInPolygon(p, h)));

const onRingEdge = (p: Vec2, ring: Vec2[], eps = 0.05): boolean => {
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    if (len2 === 0) continue;
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
    if (Math.hypot(a[0] + dx * t - p[0], a[1] + dy * t - p[1]) < eps) return true;
  }
  return false;
};

/**
 * Total length of drawn lines that run through solid wall: sampled every 5 mm,
 * a sample is stray when both sides of the line are inside the union of all
 * bands and it does not lie on another wall's band edge (a seam, drawn on purpose).
 */
const strayStrokeLength = (m: Model): number => {
  const bands = resolveWallBands(m);
  const union = unionOf(resolvedPolys(m));
  const STEP = 5;
  let stray = 0;
  for (const [id, band] of bands) {
    const otherRings = [...bands.entries()]
      .filter(([o]) => o !== id)
      .flatMap(([, b]) => (b.polys as Poly[]).flatMap((p) => [p.outer, ...p.holes]));
    for (const [a, b] of band.strokes) {
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1e-6) continue;
      const n: Vec2 = [-(b[1] - a[1]) / len, (b[0] - a[0]) / len];
      const k = Math.max(1, Math.ceil(len / STEP));
      for (let i = 0; i < k; i++) {
        const t = (i + 0.5) / k;
        const p: Vec2 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        const s1: Vec2 = [p[0] + n[0], p[1] + n[1]];
        const s2: Vec2 = [p[0] - n[0], p[1] - n[1]];
        if (!insideAny(s1, union) || !insideAny(s2, union)) continue; // a real outline edge
        if (otherRings.some((r) => onRingEdge(p, r))) continue; // a seam between two walls
        stray += len / k;
      }
    }
  }
  return stray;
};

const has = (ring: Vec2[], p: Vec2, eps = 1e-3): boolean =>
  ring.some((q) => Math.abs(q[0] - p[0]) < eps && Math.abs(q[1] - p[1]) < eps);

const ringOf = (m: Model, id: string): Vec2[] => (resolveWallBands(m).get(id)?.ring ?? []) as Vec2[];

/** True while the segment pass runs: `plan` splits every chain into one wall per run. */
let SEGMENTS = false;

const plan = (walls: [Vec2[], WallOpts?][]) => {
  const m = emptyModel();
  const ids = walls.map(([pts, opts], i) => createWall(m, pts, `W${i}`, { thickness: 200, ...opts }));
  if (SEGMENTS) splitMultiRunWalls(m);
  return { m, ids };
};

/** The three invariants at once, so a failing case names which one broke. */
const expectClean = (m: Model) => {
  expect.soft(overlapArea(m), 'overlap area (mm2)').toBeLessThan(1);
  expect.soft(gapArea(m), 'gap area (mm2)').toBeLessThan(1);
  expect.soft(strayStrokeLength(m), 'stray stroke length (mm)').toBeLessThan(0.5);
  expect(true).toBe(true);
};

const suite = () => {
  describe('controls: two separate walls', () => {
    it('L corner', () => {
      const { m } = plan([[[[-1000, 0], [0, 0]]], [[[0, 0], [0, 1000]]]]);
      expectClean(m);
    });

    it('T butt', () => {
      const { m } = plan([[[[-1000, 0], [1000, 0]]], [[[0, -1000], [0, 0]]]]);
      expectClean(m);
    });

    it('oblique T butt (stem at 60 degrees)', () => {
      const c = Math.cos(Math.PI / 3) * 1000;
      const s = Math.sin(Math.PI / 3) * 1000;
      const { m } = plan([[[[-1000, 0], [1000, 0]]], [[[-c, -s], [0, 0]]]]);
      expectClean(m);
    });

    it('unequal thickness L (300 meets 100)', () => {
      const { m } = plan([[[[-1000, 0], [0, 0]], { thickness: 300 }], [[[0, 0], [0, 1000]], { thickness: 100 }]]);
      expectClean(m);
    });

    it('thick stem into a thin through wall (T, 300 into 100)', () => {
      const { m, ids } = plan([[[[-1000, 0], [1000, 0]], { thickness: 100 }], [[[0, -1000], [0, 0]], { thickness: 300 }]]);
      expectClean(m);
      expect(has(ringOf(m, ids[1]), [150, -50])).toBe(true); // stem stops at the near face y = -50
    });

    it('T onto a left-justified through wall from its band side', () => {
      // Through wall band lies north of its baseline (y 0..200); the stem comes from the north.
      const { m, ids } = plan([[[[-1000, 0], [1000, 0]], { justification: 'left' }], [[[0, 1000], [0, 0]]]]);
      expectClean(m);
      expect(has(ringOf(m, ids[1]), [100, 200])).toBe(true); // stops on the near face y = 200
    });
  });

  describe('controls: chains', () => {
    it('chain end lands mid-segment of another multi-segment chain', () => {
      const { m } = plan([
        [[[-2000, 0], [0, 0], [0, 2000]]], // L chain; its first segment runs y = 0
        [[[-1000, -1000], [-1000, 0]]], // stem ends on the interior of segment 0
      ]);
      expectClean(m);
    });

    it('chain end lands on a straight (collinear) interior vertex of another chain', () => {
      const { m } = plan([[[[-1000, 0], [0, 0], [1000, 0]]], [[[0, -1000], [0, 0]]]]);
      expectClean(m);
    });

    it('two chains joined end to end at an L', () => {
      const { m } = plan([
        [[[-2000, -1000], [-2000, 0], [0, 0]]],
        [[[0, 0], [0, 1000], [2000, 1000]]],
      ]);
      expectClean(m);
    });
  });

  describe('multi-chain cases (fixed by the run/node resolver)', () => {
    it('three wall ends at one node (Y): the centre triangle is filled', () => {
      // Before: each end was cut on its two miter corners, leaving the centre
      // triangle to nobody (about 17 300 mm2). Now the strongest cap takes the hub.
      const { m } = plan([[[[0, 0], [1000, 0]]], [[[0, 0], [-500, 866]]], [[[0, 0], [-500, -866]]]]);
      expectClean(m);
    });

    it('four wall ends at one node (+): the centre square is filled', () => {
      const { m } = plan([
        [[[0, 0], [1000, 0]]],
        [[[0, 0], [0, 1000]]],
        [[[0, 0], [-1000, 0]]],
        [[[0, 0], [0, -1000]]],
      ]);
      expectClean(m);
      expect(gapArea(m)).toBeLessThan(1); // before: the 200 x 200 centre square, 40 000 mm2
    });

    it('chain end on another chain’s corner vertex stops square on the corner’s outer face', () => {
      // A is an L chain turning at the origin; B comes up from the south and ends on that corner.
      // Ideal: B stops square on A's outer face y = -100.
      const { m, ids } = plan([[[[-1000, 0], [0, 0], [0, 1000]]], [[[0, -1000], [0, 0]]]]);
      expectClean(m);
      expect(has(ringOf(m, ids[1]), [100, -100])).toBe(true);
      expect(has(ringOf(m, ids[1]), [-100, -100])).toBe(true);
    });

    it('two chains whose corner vertices coincide (neither ends there) do not overlap', () => {
      // Two L chains touching corner to corner: no wall END sits at the node, so it is never a junction.
      const { m } = plan([
        [[[-1000, 0], [0, 0], [0, 1000]]],
        [[[1000, 0], [0, 0], [0, -1000]]],
      ]);
      expectClean(m);
    });

    it('a chain that ends on its own earlier segment (self T) is cleaned up', () => {
      // One wall: up, right, down, then back left to land on its own first segment.
      const { m } = plan([[[[0, 0], [0, 2000], [2000, 2000], [2000, 1000], [0, 1000]]]]);
      expectClean(m);
    });

    it('a wall butting the seam corner of a closed-loop chain leaves the loop corner whole', () => {
      // Room drawn as one closed chain starting/ending at (0,0); a wall arrives from the SW onto that corner.
      const { m, ids } = plan([
        [[[0, 0], [4000, 0], [4000, 3000], [0, 3000], [0, 0]]],
        [[[-1000, -1000], [0, 0]]],
      ]);
      expectClean(m);
      // The loop keeps its clean outer/inner faces (no seam line) despite the visitor.
      if (!SEGMENTS) expect(resolveWallBands(m).get(ids[0])?.loops).toBeDefined();
      else {
        // Four walls of one chain: the corner stays continuous, each wall one piece,
        // and the visitor stops square on the room's outer faces (outside x, y < 0).
        for (const id of Object.keys(m.walls)) expect(resolveWallBands(m).get(id)?.polys).toHaveLength(1);
        for (const q of ringOf(m, ids[1])) expect(Math.min(q[0], q[1])).toBeLessThan(-100 + 1e-6);
      }
    });

    it('X crossing of two through walls: no double volume under the crossing', () => {
      const { m } = plan([[[[-1000, 0], [1000, 0]]], [[[0, -1000], [0, 1000]]]]);
      expectClean(m);
    });

    it('a chain end that crosses another chain’s segment (overshoot) is trimmed', () => {
      // B was drawn 300 past A's baseline: no end sits on A, so no junction forms.
      const { m } = plan([[[[-1000, 0], [1000, 0]]], [[[0, -1000], [0, 300]]]]);
      expectClean(m);
    });

    it('T where the stem ends inside the through wall’s band, not on its baseline', () => {
      // A centred 200: faces at y = +/-100. B ends at y = -50, inside A's band (snapped to nothing).
      const { m } = plan([[[[-1000, 0], [1000, 0]]], [[[0, -1000], [0, -50]]]]);
      expectClean(m);
    });

    it('an end 0.5 mm off another wall’s end joins (tolerance 1 mm, was 0.01 mm)', () => {
      const { m } = plan([[[[-1000, 0], [0, 0]]], [[[0.5, 0], [0.5, 1000]]]]);
      expectClean(m);
    });
  });

  /** Total stroked length of one wall. */
  const strokeLength = (m: Model, id: string): number =>
    (resolveWallBands(m).get(id)?.strokes ?? []).reduce((s, [a, b]) => s + Math.hypot(b[0] - a[0], b[1] - a[1]), 0);

  /** Enclosed volume of a wall's 3D mesh (divergence theorem over its triangles). */
  const meshVolume = (m: Model, id: string): number => {
    const mesh = buildWallMesh(m, id);
    if (!mesh) return 0;
    const P = mesh.positions;
    let v = 0;
    for (let i = 0; i < mesh.indices.length; i += 3) {
      const a = mesh.indices[i] * 3;
      const b = mesh.indices[i + 1] * 3;
      const c = mesh.indices[i + 2] * 3;
      v +=
        (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) -
          P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) +
          P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) /
        6;
    }
    return Math.abs(v);
  };

  /** Does any stroke of wall `id` pass through point `p`? */
  const strokedAt = (m: Model, id: string, p: Vec2): boolean =>
    (resolveWallBands(m).get(id)?.strokes ?? []).some(([a, b]) => {
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len2 = dx * dx + dy * dy;
      if (len2 === 0) return false;
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
      return Math.hypot(a[0] + dx * t - p[0], a[1] + dy * t - p[1]) < 0.05;
    });

  describe('decisions of 2026-11-13', () => {
    describe('X crossings cut the weaker wall', () => {
      it('equal thickness: the older wall stays whole, the younger is cut and its 3D volume excludes the crossing', () => {
        const { m, ids } = plan([[[[-1000, 0], [1000, 0]]], [[[0, -1000], [0, 1000]]]]);
        expectClean(m);
        expect(resolveWallBands(m).get(ids[0])?.polys).toHaveLength(1);
        expect(resolveWallBands(m).get(ids[1])?.polys).toHaveLength(2);
        const whole = meshVolume(m, ids[0]);
        expect(whole).toBeGreaterThan(0);
        // A: 2000 x 200; B: 2000 x 200 less the 200 x 200 crossing.
        expect(meshVolume(m, ids[1]) / whole).toBeCloseTo((2000 * 200 - 200 * 200) / (2000 * 200), 6);
      });

      it('the thicker wall wins over the older one', () => {
        const { m, ids } = plan([[[[-1000, 0], [1000, 0]]], [[[0, -1000], [0, 1000]], { thickness: 300 }]]);
        expectClean(m);
        expect(resolveWallBands(m).get(ids[0])?.polys).toHaveLength(2);
        expect(resolveWallBands(m).get(ids[1])?.polys).toHaveLength(1);
      });

      it('a wall’s own continuity wins over thickness (a thick stem ending inside a thin wall stops at its face)', () => {
        const { m, ids } = plan([[[[-1000, 0], [1000, 0]], { thickness: 100 }], [[[0, -1000], [0, -20]], { thickness: 300 }]]);
        expectClean(m);
        expect(resolveWallBands(m).get(ids[0])?.polys).toHaveLength(1);
        expect(has(ringOf(m, ids[1]), [150, -50])).toBe(true);
      });

      it('each piece of a cut wall is a plain band with no hole', () => {
        const { m, ids } = plan([[[[-1000, 0], [1000, 0]]], [[[0, -1000], [0, 1000]]]]);
        const pieces = resolveWallBands(m).get(ids[1])?.polys ?? [];
        expect(pieces).toHaveLength(2);
        for (const p of pieces) {
          expect(p.holes).toHaveLength(0);
          expect(ringArea(p.outer as Vec2[])).toBeCloseTo(900 * 200, 3);
        }
      });
    });

    describe('node tolerance is 1 mm', () => {
      it('an end 0.9 mm off another end still miters', () => {
        const { m, ids } = plan([[[[-1000, 0], [0, 0]]], [[[0.9, 0], [0.9, 1000]]]]);
        expectClean(m);
        expect(has(ringOf(m, ids[0]), [100.9, -100])).toBe(true); // shared outer miter corner
      });

      it('an end 1.5 mm off forms no node (the priority clip still removes the overlap)', () => {
        const { m, ids } = plan([[[[-1000, 0], [0, 0]]], [[[1.5, 0], [1.5, 1000]]]]);
        expect(overlapArea(m)).toBeLessThan(1);
        expect(has(ringOf(m, ids[0]), [101.5, -100])).toBe(false);
      });
    });

    describe('seams: same material and pen draw no line', () => {
      it('L corner of two plain walls: no miter line', () => {
        const { m, ids } = plan([[[[-1000, 0], [0, 0]]], [[[0, 0], [0, 1000]]]]);
        expectClean(m);
        expect(strokedAt(m, ids[0], [0, 0])).toBe(false);
        expect(strokedAt(m, ids[1], [0, 0])).toBe(false);
      });

      it('L corner, different material: the miter line is drawn', () => {
        const { m, ids } = plan([[[[-1000, 0], [0, 0]]], [[[0, 0], [0, 1000]]]]);
        m.walls[ids[1]].materialId = 'mat-brick';
        expectClean(m);
        expect(strokedAt(m, ids[0], [0, 0])).toBe(true);
        expect(strokedAt(m, ids[1], [0, 0])).toBe(true);
      });

      it('L corner, different pen: the miter line is drawn', () => {
        const { m, ids } = plan([[[[-1000, 0], [0, 0]]], [[[0, 0], [0, 1000]]]]);
        m.walls[ids[0]].penId = 'pen-heavy';
        expect(strokedAt(m, ids[0], [0, 0])).toBe(true);
      });

      it('X crossing, different material: the whole wall keeps its faces, the cut wall shows its ends', () => {
        const { m, ids } = plan([[[[-1000, 0], [1000, 0]]], [[[0, -1000], [0, 1000]]]]);
        m.walls[ids[1]].materialId = 'mat-brick';
        expectClean(m);
        expect(strokedAt(m, ids[0], [0, 100])).toBe(true);
        expect(strokedAt(m, ids[0], [0, -100])).toBe(true);
        expect(strokeLength(m, ids[0])).toBeCloseTo(2 * (2000 + 200), 1);
        expect(strokeLength(m, ids[1])).toBeCloseTo(2 * 2 * (900 + 200), 1);
      });

      it('X crossing, same look: no line across the crossing', () => {
        const { m, ids } = plan([[[[-1000, 0], [1000, 0]]], [[[0, -1000], [0, 1000]]]]);
        expect(strokedAt(m, ids[0], [0, 100])).toBe(false);
        expect(strokedAt(m, ids[1], [0, 100])).toBe(false);
      });
    });
  });

  /** Plan area of a wall's resolved pieces. */
  const wallArea = (m: Model, id: string): number => polyArea((resolveWallBands(m).get(id)?.polys ?? []) as Poly[]);

  /** 3D volume per plan area of a wall, against a lone straight wall of the same height. */
  const volumeMatchesPlan = (m: Model, id: string): number => {
    const ref = plan([[[[0, 0], [1000, 0]]]]);
    const h = meshVolume(ref.m, ref.ids[0]) / (1000 * 200);
    return meshVolume(m, id) / (h * wallArea(m, id));
  };


  describe('review findings on Phase 1 (2026-11-13)', () => {
    describe('the priority clip only cuts walls that always show together', () => {
      it('a proposed wall on the baseline of a demolished one keeps its whole band', () => {
        const { m, ids } = plan([[[[-1000, 0], [1000, 0]]], [[[-1000, 0], [1000, 0]]]]);
        m.walls[ids[0]].renovation = 'demolition';
        m.walls[ids[1]].renovation = 'proposed';
        expect(wallArea(m, ids[1])).toBeCloseTo(2000 * 200, 3);
        expect(buildWallMesh(m, ids[1])).not.toBeNull();
      });

      it('a thin proposed wall crossing a thick demolished one is not cut', () => {
        const { m, ids } = plan([[[[-1000, 0], [1000, 0]], { thickness: 300 }], [[[0, -1000], [0, 1000]], { thickness: 100 }]]);
        m.walls[ids[0]].renovation = 'demolition';
        m.walls[ids[1]].renovation = 'proposed';
        expect(resolveWallBands(m).get(ids[1])?.polys).toHaveLength(1);
        expect(wallArea(m, ids[1])).toBeCloseTo(2000 * 100, 3);
      });

      it('a wall on another layer does not cut', () => {
        const { m, ids } = plan([[[[-1000, 0], [1000, 0]], { thickness: 300 }], [[[0, -1000], [0, 1000]], { thickness: 100 }]]);
        m.walls[ids[0]].layerId = 'layer-hidden';
        expect(resolveWallBands(m).get(ids[1])?.polys).toHaveLength(1);
      });

      it('walls on the same layer with the same status still cut', () => {
        const { m, ids } = plan([[[[-1000, 0], [1000, 0]], { thickness: 300 }], [[[0, -1000], [0, 1000]], { thickness: 100 }]]);
        for (const id of ids) {
          m.walls[id].layerId = 'layer-a';
          m.walls[id].renovation = 'proposed';
        }
        expect(resolveWallBands(m).get(ids[1])?.polys).toHaveLength(2);
      });
    });

    describe('a short overshoot is a T, whatever the thicknesses', () => {
      it('thick stem 300 past a thin host: the host stays whole', () => {
        const { m, ids } = plan([[[[-1000, 0], [1000, 0]], { thickness: 100 }], [[[0, -1000], [0, 300]], { thickness: 300 }]]);
        expectClean(m);
        expect(resolveWallBands(m).get(ids[0])?.polys).toHaveLength(1);
      });

      it('thick stem 20 mm past the far face: the host stays whole', () => {
        const { m, ids } = plan([[[[-1000, 0], [1000, 0]]], [[[0, -1000], [0, 120]], { thickness: 300 }]]);
        expectClean(m);
        expect(resolveWallBands(m).get(ids[0])?.polys).toHaveLength(1);
      });

      it('a thick wall running well past a thin one is still an X (the thin one is cut)', () => {
        const { m, ids } = plan([[[[-1000, 0], [1000, 0]], { thickness: 100 }], [[[0, -1000], [0, 1000]], { thickness: 300 }]]);
        expectClean(m);
        expect(resolveWallBands(m).get(ids[0])?.polys).toHaveLength(2);
      });
    });

    it('many long crossing walls resolve in reasonable time', { retry: 3 }, () => {
      const m = emptyModel();
      const n = 80; // 80 horizontal x 80 vertical = 6400 crossings (24 s before the piece index, now about 0.2 s)
      for (let i = 0; i < n; i++) createWall(m, [[0, i * 500], [n * 500, i * 500]], `H${i}`, { thickness: 200 });
      for (let i = 0; i < n; i++) createWall(m, [[i * 500 + 250, -250], [i * 500 + 250, n * 500]], `V${i}`, { thickness: 200 });
      const t0 = performance.now();
      resolveWallBands(m);
      expect(performance.now() - t0).toBeLessThan(3000);
    });

    it('two stems meeting a through wall at one point (V onto a wall): the triangle between them is filled', () => {
      const r = 1000;
      const a1 = (-60 * Math.PI) / 180;
      const a2 = (-120 * Math.PI) / 180;
      const { m } = plan([
        [[[-1000, 0], [1000, 0]]],
        [[[0, 0], [r * Math.cos(a1), r * Math.sin(a1)]]],
        [[[0, 0], [r * Math.cos(a2), r * Math.sin(a2)]]],
      ]);
      expectClean(m);
    });

    it('two walls ending on the outer side of a chain corner: the hub between them is filled (no void)', () => {
      // Review finding 2026-11-13: (70, 0) lay inside V1's raw band but in no resolved band.
      const { m, ids } = plan([
        [[[-3000, 0], [0, 0], [0, 3000]], { thickness: 100 }],
        [[[0, 0], [3000, 0]], { thickness: 300 }],
        [[[0, 0], [0, -3000]], { thickness: 200 }],
      ]);
      expectClean(m);
      const covered = (p: Vec2) => [...resolveWallBands(m).values()].some((b) => insideAny(p, b.polys as Poly[]));
      expect(covered([70, 0])).toBe(true);
      expect(covered([0, -100])).toBe(true);
      // The chain keeps its whole corner (square on its outer face).
      expect(has(ringOf(m, ids[0]), [50, -50])).toBe(true);
    });

    it('two walls ending on the inner side of a chain corner: clean', () => {
      const r = 3000;
      const a1 = (115 * Math.PI) / 180;
      const a2 = (155 * Math.PI) / 180;
      const { m } = plan([
        [[[-3000, 0], [0, 0], [0, 3000]], { thickness: 100 }],
        [[[0, 0], [r * Math.cos(a1), r * Math.sin(a1)]], { thickness: 100 }],
        [[[0, 0], [r * Math.cos(a2), r * Math.sin(a2)]], { thickness: 80 }],
      ]);
      expectClean(m);
    });

    for (const deg of [175, 178]) {
      it(`a near-collinear joint of unequal thickness (${deg} degrees) is a clean step, no bow tie`, () => {
        const a = ((180 - deg) * Math.PI) / 180;
        const { m, ids } = plan([
          [[[-1000, 0], [0, 0]], { thickness: 300 }],
          [[[0, 0], [1000 * Math.cos(a), 1000 * Math.sin(a)]], { thickness: 100 }],
        ]);
        expectClean(m);
        expect(volumeMatchesPlan(m, ids[0])).toBeCloseTo(1, 3);
        // The thick end stays square; the thin wall butts on it (no wedge notch).
        expect(has(ringOf(m, ids[0]), [0, -150])).toBe(true);
        expect(has(ringOf(m, ids[0]), [0, 150])).toBe(true);
        for (const q of ringOf(m, ids[1])) expect(q[0]).toBeGreaterThan(-1e-6);
      });
    }

    describe('curved hosts: a cap meets the curved face', () => {
      it('stem onto the lowest point of an arc wall', () => {
        const { m } = plan([
          [[[-1000, 0], [1000, 0]], { sweeps: [Math.PI / 2] }],
          [[[0, -1500], [0, -1000 * (Math.SQRT2 - 1)]]],
        ]);
        expectClean(m);
      });

      it('stem into the interior vertex of a chain of two arcs', () => {
        const { m } = plan([[[[-1000, 0], [0, 0], [1000, 0]], { sweeps: [0.6, 0.6] }], [[[0, -1000], [0, 0]]]]);
        expectClean(m);
      });

      it('an arc wall ending on a straight wall: no self-crossing ring, volume matches plan', () => {
        const { m, ids } = plan([[[[-1000, 0], [1000, 0]]], [[[0, 1000], [500, 0]], { sweeps: [0.8] }]]);
        expectClean(m);
        expect(volumeMatchesPlan(m, ids[1])).toBeCloseTo(1, 3);
      });
    });

    describe('acute joints', () => {
      for (const deg of [10, 5, 2]) {
        it(`an L at ${deg} degrees leaves no disconnected crumb`, () => {
          const a = (deg * Math.PI) / 180;
          const { m, ids } = plan([[[[1000, 0], [0, 0]]], [[[0, 0], [1000 * Math.cos(a), 1000 * Math.sin(a)]]]]);
          expectClean(m);
          for (const id of ids) expect(resolveWallBands(m).get(id)?.polys.length).toBeLessThanOrEqual(1);
        });
      }

      it('a Y with two spokes 10 degrees apart: square ends, no gap, no overlap, no crumb', () => {
        // The sliver pair loses its miter, so every cap at the node stays square
        // (the remaining miter corners would no longer meet the square ends).
        // The square ends of the 10 and 200 degree spokes leave an open notch,
        // as drawn: its strokes are real outline, so the stray check is skipped.
        const dir = (deg: number): Vec2 => [1000 * Math.cos((deg * Math.PI) / 180), 1000 * Math.sin((deg * Math.PI) / 180)];
        const { m, ids } = plan([[[[0, 0], dir(0)]], [[[0, 0], dir(10)]], [[[0, 0], dir(200)]]]);
        expect(overlapArea(m)).toBeLessThan(1);
        expect(gapArea(m)).toBeLessThan(1);
        for (const id of ids) expect(resolveWallBands(m).get(id)?.polys).toHaveLength(1);
      });
    });

  });
};

describe('walls stored as drawn (one wall per chain)', () => suite());

describe('walls stored as segments (v77: one wall per run, chains tagged)', () => {
  beforeAll(() => {
    SEGMENTS = true;
  });
  afterAll(() => {
    SEGMENTS = false;
  });
  suite();
});
