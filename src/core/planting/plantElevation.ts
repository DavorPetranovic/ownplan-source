/**
 * How a plant is drawn from the side, in sections and elevations: one light
 * outline of its crown and trunk, with the plant's height and spread, in the
 * habit of its species. A tree has a round, spreading, upright or conical
 * crown over a clear trunk, or several stems; a shrub and a low plant are a
 * dome on the ground; a grass is a tuft, as its plan symbol is.
 *
 * The outline is lobed like the plan symbol's. Its small irregularities come
 * from the plant's own seed, so the same plant always draws the same way and
 * two beside each other differ.
 */
import type { Plant } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { crownTiers } from './crown';
import { plantTrunk } from './plantBody';
import { speciesOr } from './species';

/** Upright picture of a plant: x across from the trunk, y up from the ground (mm), as open runs. */
export type PlantElevation = Vec2[][];

export type PlantShape = 'round' | 'spreading' | 'upright' | 'conical' | 'shrub' | 'low' | 'tuft';

/** Trees that usually grow from the ground with several stems. */
const MULTI_STEM: ReadonlySet<string> = new Set(['acer-palmatum', 'cercis-canadensis', 'lagerstroemia-indica', 'rhus-typhina']);

export const plantShape = (p: Pick<Plant, 'form' | 'speciesId'>): PlantShape => {
  if (p.form === 'grass') return 'tuft';
  if (p.form === 'plant') return 'low';
  if (p.form === 'shrub') return 'shrub';
  const { habit } = speciesOr(p.speciesId, p.form);
  return habit === 'cone' ? 'conical' : habit === 'column' ? 'upright' : habit === 'spreading' ? 'spreading' : 'round';
};

export const isMultiStem = (p: Pick<Plant, 'form' | 'speciesId'>): boolean => p.form === 'tree' && MULTI_STEM.has(p.speciesId);

/** The height a crown starts at (mm above the ground): its clear trunk. */
export const crownBase = (p: Pick<Plant, 'form' | 'speciesId' | 'height'>): number => {
  if (p.form !== 'tree') return 0;
  const shape = plantShape(p);
  return shape === 'conical' ? p.height * 0.08 : shape === 'upright' ? p.height * 0.18 : crownTiers(p.height).clear;
};

/** Half the width of a crown at share `s` of its height, as a share of half the spread. */
const WIDTH: Record<Exclude<PlantShape, 'tuft'>, (s: number) => number> = {
  round: (s) => Math.sqrt(Math.max(0, 1 - Math.abs(2 * s - 0.9) ** 2.3 / (s > 0.45 ? 1.1 ** 2.3 : 0.9 ** 2.3))),
  spreading: (s) => (s < 0.38 ? Math.sqrt(Math.max(0, 1 - ((0.38 - s) / 0.38) ** 3)) : Math.sqrt(Math.max(0, 1 - ((s - 0.38) / 0.62) ** 2.2))),
  upright: (s) => Math.max(0, 1 - Math.abs(2 * s - 0.8) ** 2.6 / (s > 0.4 ? 1.2 ** 2.6 : 0.8 ** 2.6)) ** 0.6,
  conical: (s) => (s < 0.06 ? 0.75 + (0.25 * s) / 0.06 : (1 - s) / 0.94),
  shrub: (s) => (s < 0.3 ? 0.84 + (0.16 * s) / 0.3 : Math.sqrt(Math.max(0, 1 - ((s - 0.3) / 0.7) ** 2.2))),
  low: (s) => (s < 0.3 ? 0.8 + (0.2 * s) / 0.3 : Math.sqrt(Math.max(0, 1 - ((s - 0.3) / 0.7) ** 2))),
};

/** Lobes on each side of the crown, and how far each bulges out (share of its length). */
const LOBES: Record<Exclude<PlantShape, 'tuft'>, { side: number; bulge: number }> = {
  round: { side: 6, bulge: 0.2 },
  spreading: { side: 7, bulge: 0.2 },
  upright: { side: 7, bulge: 0.17 },
  conical: { side: 6, bulge: 0.1 },
  shrub: { side: 4, bulge: 0.2 },
  low: { side: 3, bulge: 0.22 },
};

/** Points along each lobe. */
const LOBE_STEPS = 8;
/** Points along each side of the envelope the lobes sit on. */
const SIDE_STEPS = 48;

/** Numbers in 0..1 from a seed, always the same run. */
const draws = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/** `n` + 1 points along a run, the steps between them uneven by the plant's draw. */
const uneven = (run: Vec2[], n: number, rnd: () => number): Vec2[] => {
  const at = [0];
  for (let i = 1; i < run.length; i++) at.push(at[i - 1] + Math.hypot(run[i][0] - run[i - 1][0], run[i][1] - run[i - 1][1]));
  const steps = Array.from({ length: n }, () => 0.75 + 0.5 * rnd());
  const total = steps.reduce((a, b) => a + b, 0);
  const out: Vec2[] = [run[0]];
  let sum = 0;
  let k = 1;
  for (let i = 0; i < n - 1; i++) {
    sum += steps[i];
    const d = (sum / total) * at[at.length - 1];
    while (k < run.length - 1 && at[k] < d) k++;
    const t = (d - at[k - 1]) / (at[k] - at[k - 1] || 1);
    out.push([run[k - 1][0] + t * (run[k][0] - run[k - 1][0]), run[k - 1][1] + t * (run[k][1] - run[k - 1][1])]);
  }
  out.push(run[run.length - 1]);
  return out;
};

/** The crown's outline, fitted to the spread and to its heights: from the ground (or under the crown) up its right side and down its left. */
const crownOutline = (p: Plant, shape: Exclude<PlantShape, 'tuft'>, rnd: () => number): Vec2[] => {
  const r = p.spread / 2;
  const lo = crownBase(p);
  const tall = p.height - lo;
  const width = WIDTH[shape];
  const onGround = p.form !== 'tree';
  const side = (): Vec2[] => {
    const run: Vec2[] = onGround ? [] : [[0, 0]];
    for (let i = 0; i <= SIDE_STEPS; i++) {
      // Denser at both ends, where the outline turns.
      const s = (1 - Math.cos((Math.PI * i) / SIDE_STEPS)) / 2;
      run.push([r * width(s), tall * s]);
    }
    return run;
  };
  const { side: n, bulge } = LOBES[shape];
  const right = uneven(side(), n, rnd);
  const left = uneven(side(), n, rnd).map(([x, y]): Vec2 => [-x, y]).reverse();
  // Every corner between two lobes sits a little inside the envelope, the top and the ends on it.
  const corners = [...right, ...left.slice(1)].map(([x, y], i, all): Vec2 => {
    if (i === 0 || i === all.length - 1 || i === n) return [x, y];
    const k = 1 - 0.07 * rnd();
    return [x * k, tall * 0.45 + (y - tall * 0.45) * k];
  });
  // A round top has a lobe over it, a cone its point.
  if (shape !== 'conical') corners.splice(n, 1);
  const out: Vec2[] = [corners[0]];
  for (let i = 0; i + 1 < corners.length; i++) {
    const [a, b] = [corners[i], corners[i + 1]];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const h = bulge * (0.8 + 0.4 * rnd()) * 4;
    for (let k = 1; k <= LOBE_STEPS; k++) {
      const t = k / LOBE_STEPS;
      const o = h * t * (1 - t);
      out.push([a[0] + dx * t + dy * o, a[1] + dy * t - dx * o]);
    }
  }
  // Exactly as wide as the spread and as tall as the plant.
  let [x0, x1, y0, y1] = [0, 0, Infinity, -Infinity];
  for (const [x, y] of out) {
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  if (onGround) y0 = 0;
  return out.map(([x, y]): Vec2 => [x > 0 ? (x * r) / (x1 || 1) : (x * r) / (-x0 || 1), lo + (Math.max(0, y - y0) / (y1 - y0 || 1)) * tall]);
};

/** The lowest point of a closed outline over `x`; null clear of it. */
const undersideAt = (ring: readonly Vec2[], x: number): number | null => {
  let best: number | null = null;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [a, b] = [ring[j], ring[i]];
    if (a[0] > x === b[0] > x) continue;
    const y = a[1] + ((x - a[0]) / (b[0] - a[0])) * (b[1] - a[1]);
    if (best === null || y < best) best = y;
  }
  return best;
};

/** Where a stem side from `a` towards `b` meets the crown. */
const stemSide = (crown: readonly Vec2[], a: Vec2, b: Vec2): Vec2[] => {
  let end = b;
  // Two steps settle it: the underside over the side's own end.
  for (let i = 0; i < 2; i++) {
    const y = undersideAt(crown, end[0]);
    if (y === null || !(b[1] > a[1])) break;
    const t = (y - a[1]) / (b[1] - a[1]);
    end = [a[0] + (b[0] - a[0]) * t, y];
  }
  return [a, end];
};

const trunkRuns = (p: Plant, crown: readonly Vec2[], rnd: () => number): Vec2[][] => {
  const t = plantTrunk(p) / 2;
  const top = Math.max(crownBase(p), 1);
  if (!isMultiStem(p)) return [-1, 1].map((s) => stemSide(crown, [s * t * 1.15, 0], [s * t * 0.85, top]));
  const out: Vec2[][] = [];
  const w = t * 0.55;
  for (const k of [-1, 0, 1]) {
    const foot = k * t * 1.1;
    const reach = (k + 0.3 * (rnd() - 0.5)) * Math.min(p.spread * 0.2, top * 0.6);
    for (const s of [-1, 1]) out.push(stemSide(crown, [foot + s * w, 0], [reach + s * w * 0.8, top]));
  }
  return out;
};

/** A tuft: blades from one foot, arching out to the spread, the middle ones reaching the height. */
const tuft = (p: Plant, rnd: () => number): Vec2[][] => {
  const n = 7;
  const r = p.spread / 2;
  return Array.from({ length: n }, (_, i) => {
    const k = (2 * i) / (n - 1) - 1;
    const end = i === 0 || i === n - 1;
    const foot: Vec2 = [k * r * 0.12, 0];
    const tip: Vec2 = [end ? k * r : k * r * (0.85 + 0.2 * rnd()), i === (n - 1) / 2 ? p.height : p.height * (1 - 0.42 * k * k - 0.08 * rnd())];
    // Each blade leaves the ground steeply and bends over.
    const mid: Vec2 = [foot[0] + (tip[0] - foot[0]) * 0.3, tip[1] * 0.75];
    return Array.from({ length: 5 }, (_, j): Vec2 => {
      const t = j / 4;
      const [a, b, c] = [(1 - t) * (1 - t), 2 * t * (1 - t), t * t];
      return [a * foot[0] + b * mid[0] + c * tip[0], a * foot[1] + b * mid[1] + c * tip[1]];
    });
  });
};

const memo = new WeakMap<Plant, PlantElevation>();

/** The side view of a plant, upright at the origin. Kept per record; shared and read-only. */
export const plantElevation = (p: Plant): PlantElevation => {
  const hit = memo.get(p);
  if (hit) return hit;
  const rnd = draws(p.seed);
  const shape = plantShape(p);
  let out: PlantElevation;
  if (shape === 'tuft') out = tuft(p, rnd);
  else {
    const crown = crownOutline(p, shape, rnd);
    out = p.form === 'tree' ? [crown, ...trunkRuns(p, crown, rnd)] : [crown];
  }
  memo.set(p, out);
  return out;
};
