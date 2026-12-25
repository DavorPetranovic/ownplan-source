/**
 * Roof solver stage 1 (src/core/roofs/solve.ts): hand-computed rectangle,
 * square, gable, skillion and overhang roofs; L, T, U and stepped plans
 * against a brute-force L-infinity oracle; closed outward meshes; rotation and
 * orientation invariance; every refusal path.
 */
import { describe, it, expect } from 'vitest';
import { solveRoof, type RoofSolveInput, type SolvedRoof, type RoofLineKind } from '@core/roofs';
import type { Vec2 } from '@core/geometry/vec2';

const DEG = Math.PI / 180;
const P30 = 30 * DEG;
const T30 = Math.tan(P30);

const solve = (over: Partial<RoofSolveInput> & { footprint: Vec2[] }): SolvedRoof => {
  const r = solveRoof({ pitch: P30, plateZ: 0, overhang: 0, thickness: 200, ...over });
  if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
  return r.value;
};
const count = (s: SolvedRoof, k: RoofLineKind) => s.lines.filter((l) => l.kind === k).length;
const len2d = (l: { a: number[]; b: number[] }) => Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1]);
const totalArea = (s: SolvedRoof) => s.faces.reduce((a, f) => a + f.area, 0);
const ringArea = (r: Vec2[]) => {
  let s = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += r[j][0] * r[i][1] - r[i][0] * r[j][1];
  return Math.abs(s / 2);
};

/** Half the side of the largest axis-aligned square centred at p inside an axis-aligned ring. */
const linf = (ring: Vec2[], p: Vec2): number => {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    if (Math.abs(a[1] - b[1]) < 1e-6) {
      const dx = Math.max(0, Math.min(a[0], b[0]) - p[0], p[0] - Math.max(a[0], b[0]));
      best = Math.min(best, Math.max(dx, Math.abs(p[1] - a[1])));
    } else {
      const dy = Math.max(0, Math.min(a[1], b[1]) - p[1], p[1] - Math.max(a[1], b[1]));
      best = Math.min(best, Math.max(dy, Math.abs(p[0] - a[0])));
    }
  }
  return best;
};
const inRing = (r: Vec2[], p: Vec2) => {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++)
    if (r[i][1] > p[1] !== r[j][1] > p[1] && p[0] < ((r[j][0] - r[i][0]) * (p[1] - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0])
      c = !c;
  return c;
};

/** Every top triangle of every part lies on the envelope; the envelope matches the oracle on a grid. */
const checkAgainstOracle = (s: SolvedRoof, ring: Vec2[], t: number, base = 0) => {
  const xs = ring.map((p) => p[0]);
  const ys = ring.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  let n = 0;
  for (let i = 1; i < 40; i++)
    for (let j = 1; j < 40; j++) {
      const p: Vec2 = [x0 + ((x1 - x0) * (i + 0.37)) / 40, y0 + ((y1 - y0) * (j + 0.61)) / 40];
      if (!inRing(ring, p)) continue;
      expect(s.heightAt(p)).toBeCloseTo(base + t * linf(ring, p), 6);
      n++;
    }
  expect(n).toBeGreaterThan(50);
  for (const part of s.parts) {
    const nv = part.positions.length / 6;
    for (let k = 0; k < nv; k++) {
      const p: Vec2 = [part.positions[3 * k], part.positions[3 * k + 1]];
      expect(part.positions[3 * k + 2]).toBeCloseTo(s.heightAt(p)!, 6);
    }
  }
};

/** Closed, consistently oriented, outward: every directed edge once, opposite once; volume = area x vertical thickness. */
const checkClosed = (s: SolvedRoof, thickness: number, pitch: number) => {
  let vol = 0;
  for (const part of s.parts) {
    const P = part.positions;
    const I = part.indices;
    const seen = new Map<string, number>();
    for (let k = 0; k < I.length; k += 3) {
      const tri = [I[k], I[k + 1], I[k + 2]];
      for (let e = 0; e < 3; e++) {
        const key = `${tri[e]}>${tri[(e + 1) % 3]}`;
        seen.set(key, (seen.get(key) ?? 0) + 1);
      }
      const [a, b, c] = tri.map((i) => [P[3 * i], P[3 * i + 1], P[3 * i + 2]]);
      vol +=
        (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    }
    for (const [key, n] of seen) {
      expect(n).toBe(1);
      const [a, b] = key.split('>');
      expect(seen.get(`${b}>${a}`)).toBe(1);
    }
  }
  expect(vol).toBeCloseTo((totalArea(s) * thickness) / Math.cos(pitch), -3);
};

const RECT: Vec2[] = [
  [0, 0],
  [10000, 0],
  [10000, 6000],
  [0, 6000],
];
const L: Vec2[] = [
  [0, 0],
  [12000, 0],
  [12000, 5000],
  [5000, 5000],
  [5000, 11000],
  [0, 11000],
];
const T: Vec2[] = [
  [0, 6000],
  [4000, 6000],
  [4000, 0],
  [9000, 0],
  [9000, 6000],
  [14000, 6000],
  [14000, 11000],
  [0, 11000],
];
const U: Vec2[] = [
  [0, 0],
  [5000, 0],
  [5000, 6000],
  [9000, 6000],
  [9000, 0],
  [14000, 0],
  [14000, 11000],
  [0, 11000],
];
const STEPPED: Vec2[] = [
  [0, 0],
  [6000, 0],
  [6000, 3000],
  [11000, 3000],
  [11000, 8000],
  [16000, 8000],
  [16000, 13000],
  [3000, 13000],
  [3000, 6000],
  [0, 6000],
];

describe('roof solver: hand-computed roofs', () => {
  it('rectangle hip: 4 planes, ridge L - W at W/2 tan p, 4 hips', () => {
    const s = solve({ footprint: RECT });
    expect(s.faces).toHaveLength(4);
    expect(new Set(s.faces.map((f) => f.edge))).toEqual(new Set([0, 1, 2, 3]));
    expect(s.ridgeZ).toBeCloseTo(3000 * T30, 6);
    expect(s.eaveZ).toBe(0);
    expect(count(s, 'ridge')).toBe(1);
    expect(len2d(s.lines.find((l) => l.kind === 'ridge')!)).toBeCloseTo(4000, 6);
    expect(count(s, 'hip')).toBe(4);
    expect(count(s, 'eave')).toBe(4);
    expect(count(s, 'valley')).toBe(0);
    expect(totalArea(s)).toBeCloseTo(60e6, 0);
    for (const l of s.lines.filter((x) => x.kind === 'eave')) {
      expect(l.a[2]).toBeCloseTo(0, 9);
      expect(l.b[2]).toBeCloseTo(0, 9);
    }
    checkAgainstOracle(s, RECT, T30);
    checkClosed(s, 200, P30);
  });

  it('square: pyramid, four hips meet at the apex, no ridge', () => {
    const sq: Vec2[] = [
      [0, 0],
      [6000, 0],
      [6000, 6000],
      [0, 6000],
    ];
    const s = solve({ footprint: sq });
    expect(s.faces).toHaveLength(4);
    expect(count(s, 'ridge')).toBe(0);
    expect(count(s, 'hip')).toBe(4);
    expect(s.ridgeZ).toBeCloseTo(3000 * T30, 6);
    expect(s.heightAt([3000, 3000])).toBeCloseTo(3000 * T30, 6);
  });

  it('gable at both short ends: two planes, full-length ridge, two verges', () => {
    const s = solve({ footprint: RECT, gable: [false, true, false, true] });
    expect(s.faces).toHaveLength(2);
    expect(new Set(s.faces.map((f) => f.edge))).toEqual(new Set([0, 2]));
    expect(count(s, 'hip')).toBe(0);
    expect(count(s, 'ridge')).toBe(1);
    expect(len2d(s.lines.find((l) => l.kind === 'ridge')!)).toBeCloseTo(10000, 6);
    expect(count(s, 'verge')).toBe(4); // each verge runs eave-ridge-eave in two pieces
    expect(s.heightAt([0, 3000])).toBeCloseTo(3000 * T30, 6);
    checkClosed(s, 200, P30);
  });

  it('one gable end: hip at one end, gable at the other', () => {
    const s = solve({ footprint: RECT, gable: [false, true, false, false] });
    expect(s.faces).toHaveLength(3);
    expect(count(s, 'hip')).toBe(2);
    expect(len2d(s.lines.find((l) => l.kind === 'ridge')!)).toBeCloseTo(7000, 6);
  });

  it('skillion: one plane rising from the pitched edge to the far edge', () => {
    const s = solve({ footprint: RECT, gable: [false, true, true, true] });
    expect(s.faces).toHaveLength(1);
    expect(s.faces[0].edge).toBe(0);
    expect(s.ridgeZ).toBeCloseTo(6000 * T30, 6);
    expect(count(s, 'ridge') + count(s, 'hip') + count(s, 'valley')).toBe(0);
    expect(s.faces[0].fall[0]).toBeCloseTo(0, 9);
    expect(s.faces[0].fall[1]).toBeCloseTo(-1, 9);
    checkClosed(s, 200, P30);
  });

  it('overhang: eave outline grows, eaves drop by overhang tan p, ridge stays at the plate roof', () => {
    const s = solve({ footprint: RECT, overhang: 600, plateZ: 2700 });
    expect(ringArea(s.eaveOutline)).toBeCloseTo(11200 * 7200, 0);
    expect(s.eaveZ).toBeCloseTo(2700 - 600 * T30, 9);
    expect(s.ridgeZ).toBeCloseTo(2700 + 3000 * T30, 6);
    expect(s.heightAt([0, 3000])).toBeCloseTo(2700, 6); // the plate line
  });

  it('verge overhang extends the ridge past the gable wall', () => {
    const s = solve({ footprint: RECT, gable: [false, true, false, true], overhang: 450, vergeOverhang: 300 });
    expect(len2d(s.lines.find((l) => l.kind === 'ridge')!)).toBeCloseTo(10600, 6);
    expect(ringArea(s.eaveOutline)).toBeCloseTo(10600 * 6900, 0);
  });
});

describe('roof solver: valleys on L, T, U and stepped plans', () => {
  it.each([
    ['L', L, 1],
    ['T', T, 2],
    ['U', U, 2],
    // Three inside corners; two of their valleys meet at a peak on x + y = 9000 and stay two lines.
    ['stepped', STEPPED, 3],
  ] as const)('%s plan matches the L-infinity oracle', (_n, ring, valleys) => {
    const s = solve({ footprint: [...ring] });
    expect(count(s, 'valley')).toBe(valleys);
    expect(totalArea(s)).toBeCloseTo(ringArea([...ring]), -1);
    checkAgainstOracle(s, [...ring], T30);
    checkClosed(s, 200, P30);
    for (const f of s.faces) expect(f.edge).toBeGreaterThanOrEqual(0);
    for (const l of s.lines.filter((x) => x.kind === 'valley')) expect(l.a[2]).not.toBeCloseTo(l.b[2], 3);
  });

  it('L with a gable on the wing end', () => {
    // Edge 4 is the wing end (5000,11000) -> (0,11000).
    const s = solve({ footprint: L, gable: [false, false, false, false, true, false] });
    expect(count(s, 'valley')).toBe(1);
    expect(count(s, 'verge')).toBeGreaterThan(0);
    expect(s.heightAt([2500, 11000])).toBeCloseTo(2500 * T30, 6);
  });
});

describe('roof solver: frame independence', () => {
  it('a rotated, translated L gives the same roof', () => {
    const a = 30 * DEG;
    const rot = (p: Vec2): Vec2 => [
      5000 + p[0] * Math.cos(a) - p[1] * Math.sin(a),
      -2000 + p[0] * Math.sin(a) + p[1] * Math.cos(a),
    ];
    const s0 = solve({ footprint: L });
    const s1 = solve({ footprint: L.map(rot) });
    expect(s1.ridgeZ).toBeCloseTo(s0.ridgeZ, 6);
    expect(totalArea(s1)).toBeCloseTo(totalArea(s0), 0);
    for (const k of ['ridge', 'hip', 'valley', 'eave'] as const) expect(count(s1, k)).toBe(count(s0, k));
    expect(s1.heightAt(rot([2500, 2500]))).toBeCloseTo(s0.heightAt([2500, 2500])!, 6);
  });

  it('a clockwise footprint keeps its edge numbering for gables', () => {
    // [0,6000],[10000,6000],[10000,0],[0,0]: edges 1 and 3 are the east and west ends.
    const cw: Vec2[] = [...RECT].reverse();
    const s = solve({ footprint: cw, gable: [false, true, false, true] });
    expect(s.faces).toHaveLength(2);
    expect(new Set(s.faces.map((f) => f.edge))).toEqual(new Set([0, 2]));
  });

  it('collinear and repeated points are merged', () => {
    const s = solve({
      footprint: [
        [0, 0],
        [5000, 0],
        [10000, 0],
        [10000, 0],
        [10000, 6000],
        [0, 6000],
      ],
    });
    expect(s.faces).toHaveLength(4);
    expect(s.ridgeZ).toBeCloseTo(3000 * T30, 6);
  });
});

describe('roof solver: refusals', () => {
  const r = (over: Partial<RoofSolveInput>) =>
    solveRoof({ footprint: RECT, pitch: P30, plateZ: 0, overhang: 0, thickness: 200, ...over });
  it.each([
    ['splayed edge (rect-envelope named)', { footprint: [[0, 0], [10000, 0], [9000, 6000], [0, 6000]] as Vec2[], solver: 'rect-envelope@1' }, 'not-orthogonal'],
    ['all gables', { gable: [true, true, true, true] }, 'no-pitched-edge'],
    ['zero pitch', { pitch: 0 }, 'invalid-input'],
    ['steep pitch', { pitch: 85 * DEG }, 'invalid-input'],
    ['negative overhang', { overhang: -1 }, 'invalid-input'],
    ['zero thickness', { thickness: 0 }, 'invalid-input'],
    ['NaN corner', { footprint: [[0, 0], [NaN, 0], [10000, 6000], [0, 6000]] as Vec2[] }, 'invalid-input'],
    ['triangle (rect-envelope named)', { footprint: [[0, 0], [10000, 0], [0, 6000]] as Vec2[], solver: 'rect-envelope@1' }, 'invalid-input'],
    [
      'self-crossing',
      { footprint: [[0, 0], [6000, 0], [6000, 4000], [2000, 4000], [2000, -2000], [0, -2000]] as Vec2[] },
      'invalid-input',
    ],
    [
      'overhang swallowing a recess',
      {
        footprint: [[0, 0], [4000, 0], [4000, 3000], [4400, 3000], [4400, 0], [9000, 0], [9000, 6000], [0, 6000]] as Vec2[],
        overhang: 300,
      },
      'invalid-input',
    ],
  ])('%s', (_n, over, reason) => {
    const res = r(over);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toBe(reason);
      expect(res.detail).toBeTruthy();
    }
  });

  it('random staircase outlines: every hip roof solves to the oracle; random gables solve or are refused, never throw', () => {
    for (let seed = 1; seed <= 100; seed++) {
      let x = seed * 7919;
      const rnd = () => ((x = (x * 48271) % 2147483647) / 2147483647);
      // A random staircase outline: monotone steps up the right side, square left side.
      const steps = 1 + Math.floor(rnd() * 4);
      const ring: Vec2[] = [[0, 0]];
      let cx = 3000 + Math.round(rnd() * 6000);
      let cy = 0;
      ring.push([cx, cy]);
      for (let k = 0; k < steps; k++) {
        cy += 2000 + Math.round(rnd() * 4000);
        ring.push([cx, cy]);
        cx += 1000 + Math.round(rnd() * 4000);
        ring.push([cx, cy]);
      }
      cy += 2000 + Math.round(rnd() * 4000);
      ring.push([cx, cy], [0, cy]);
      const pitch = (15 + rnd() * 30) * DEG;
      const hip = solveRoof({ footprint: ring, pitch, plateZ: 0, overhang: 450, thickness: 200 });
      expect(hip.ok, JSON.stringify(ring)).toBe(true);
      if (hip.ok) checkAgainstOracle(hip.value, hip.value.eaveOutline, Math.tan(pitch), hip.value.eaveZ);

      const gable = ring.map(() => rnd() < 0.25);
      const res = solveRoof({ footprint: ring, gable, pitch, plateZ: 0, overhang: 450, thickness: 200 });
      if (res.ok) {
        expect(res.value.faces.length).toBeGreaterThan(0);
        expect(totalArea(res.value)).toBeCloseTo(ringArea(res.value.eaveOutline), -2);
      } else
        expect(['unsupported', 'no-pitched-edge'], `${res.reason}: ${res.detail} ${JSON.stringify({ ring, gable })}`).toContain(
          res.reason,
        );
    }
  });
});

describe('roof solver: review findings (2026-11-21)', () => {
  it('collinear eaves each own their faces (U prongs, comb teeth)', () => {
    expect(new Set(solve({ footprint: U }).faces.map((f) => f.edge))).toEqual(new Set([0, 1, 2, 3, 4, 5, 6, 7]));
    const comb: Vec2[] = [
      [0, 0], [3000, 0], [3000, 5000], [6000, 5000], [6000, 0], [9000, 0], [9000, 5000],
      [12000, 5000], [12000, 0], [15000, 0], [15000, 10000], [0, 10000],
    ];
    const s = solve({ footprint: comb });
    for (const tip of [0, 4, 8]) expect(s.faces.some((f) => f.edge === tip)).toBe(true);
    const cw = solve({ footprint: [...comb].reverse() });
    // Reversed: edge k of the reversed ring is edge 10 - k of the original (mod 12).
    for (const tip of [10, 6, 2]) expect(cw.faces.some((f) => f.edge === tip)).toBe(true);
  });

  it('a gable flag on part of a wing side is refused, never ignored', () => {
    const r = solveRoof({ footprint: T, gable: [true], pitch: P30, plateZ: 0, overhang: 0, thickness: 200 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('unsupported');
  });

  it('a valid hip staircase with a deep overhang solves (union fallback)', () => {
    const stairs: Vec2[] = [
      [0, 0], [2000, 0], [2000, 600], [2600, 600], [2600, 1297], [3253, 1297], [3253, 2091],
      [3959, 2091], [3959, 2982], [4718, 2982], [4718, 3970], [5530, 3970], [5530, 6970], [0, 6970],
    ];
    const s = solve({ footprint: stairs, overhang: 600 });
    checkAgainstOracle(s, s.eaveOutline, T30, s.eaveZ);
  });

  it('a 1 mm deep strip solves', () => {
    const s = solve({ footprint: [[0, 0], [10000, 0], [10000, 1], [0, 1]] });
    expect(s.ridgeZ).toBeCloseTo(0.5 * T30, 9);
  });
});

describe('roof solver: common gable layouts', () => {
  const G25 = 25 * DEG;
  it.each([
    ['L, both wing ends', L, [1, 4], { faces: 4, valley: 1, hip: 1, ridge: 2 }],
    ['L, long end only', L, [1], { faces: 5, valley: 1, hip: 3, ridge: 2 }],
    ['T, three ends', T, [2, 5, 7], { faces: 5, valley: 2, hip: 0, ridge: 3 }],
    ['T, bar ends', T, [5, 7], { faces: 6, valley: 2, hip: 2, ridge: 3 }],
    ['U, prong ends', U, [0, 4], { faces: 6, valley: 2, hip: 2, ridge: 3 }],
  ] as const)('%s', (_n, ring, g, want) => {
    const s = solve({
      footprint: [...ring],
      gable: ring.map((_, i) => (g as readonly number[]).includes(i)),
      pitch: G25,
      overhang: 450,
      vergeOverhang: 200,
    });
    expect(s.faces).toHaveLength(want.faces);
    expect(count(s, 'valley')).toBe(want.valley);
    expect(count(s, 'hip')).toBe(want.hip);
    expect(count(s, 'ridge')).toBe(want.ridge);
    // Every gable end stands vertical: its verge peaks at the ridge height of its wing.
    for (const l of s.lines.filter((x) => x.kind === 'verge')) expect(Math.max(l.a[2], l.b[2])).toBeGreaterThan(s.eaveZ);
    checkClosed(s, 200, G25);
  });
});
