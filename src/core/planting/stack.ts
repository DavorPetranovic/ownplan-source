/**
 * Planting areas drawn over one another on the same surface: the smaller lies
 * on top, and the larger gives way to it. A bed on a roof lies over nothing on
 * the terrain below it, so the lawn down there stays whole.
 */
import type { PlantingArea } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { areaRings, insidePlantingArea, toOutline } from './areas';
import { areaGround, type GroundReader } from './ground';
import { plantingFootprint } from './lawn';
import { plantingAreaM2 } from './scatter';

/** Two surfaces this close are one (mm). */
const SAME = 1;
/** Areas that share less than this are neighbours along a line, neither lies on the other (mm). */
const LAP = 50;

type Box = [minX: number, minY: number, maxX: number, maxY: number];

const boxOf = (ring: readonly Vec2[]): Box => {
  const b: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of ring) {
    b[0] = Math.min(b[0], x);
    b[1] = Math.min(b[1], y);
    b[2] = Math.max(b[2], x);
    b[3] = Math.max(b[3], y);
  }
  return b;
};

const boxesMeet = (a: Box, b: Box): boolean => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
const padded = ([x0, y0, x1, y1]: Box, by: number): Box => [x0 - by, y0 - by, x1 + by, y1 + by];
/** The gap between two boxes, below 0 where they meet. */
const gap = (a: Box, b: Box): number => Math.max(b[0] - a[2], a[0] - b[2], b[1] - a[3], a[1] - b[3]);
const sharedBox = (a: Box, b: Box): Box => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];

/** Where the outlines of two areas cross, within the box they share. */
const crossings = (a: PlantingArea, b: PlantingArea, box: Box): Vec2[] => {
  const out: Vec2[] = [];
  const near = padded(box, SAME);
  for (const ra of areaRings(a)) {
    for (let i = 0; i < ra.length; i++) {
      const [p, q] = [ra[i], ra[(i + 1) % ra.length]];
      if (!boxesMeet(boxOf([p, q]), near)) continue;
      const [dx, dy] = [q[0] - p[0], q[1] - p[1]];
      for (const rb of areaRings(b)) {
        for (let j = 0; j < rb.length; j++) {
          const [s, t] = [rb[j], rb[(j + 1) % rb.length]];
          const [ex, ey] = [t[0] - s[0], t[1] - s[1]];
          const den = dx * ey - dy * ex;
          if (den === 0) continue;
          const u = ((s[0] - p[0]) * ey - (s[1] - p[1]) * ex) / den;
          const v = ((s[0] - p[0]) * dy - (s[1] - p[1]) * dx) / den;
          if (u >= 0 && u <= 1 && v >= 0 && v <= 1) out.push([p[0] + u * dx, p[1] + u * dy]);
        }
      }
    }
  }
  return out;
};

/** Rows and columns of points read within the part two areas share. */
const GRID = 8;

/** Points of the part two areas share: its corners, the middles between them, and a grid inside it. */
const sharedPoints = (a: PlantingArea, b: PlantingArea, boxA: Box, boxB: Box): Vec2[] => {
  const shared = sharedBox(boxA, boxB);
  const inBoth = (p: Vec2): boolean => insidePlantingArea(a, p) && insidePlantingArea(b, p);
  const corners = [
    ...areaRings(b).flat().filter((p) => insidePlantingArea(a, p)),
    ...areaRings(a).flat().filter((p) => insidePlantingArea(b, p)),
    ...crossings(a, b, shared),
  ];
  const inner = corners.map((p, i): Vec2 => [(p[0] + corners[(i + 1) % corners.length][0]) / 2, (p[1] + corners[(i + 1) % corners.length][1]) / 2]);
  const [x0, y0, x1, y1] = shared;
  for (let i = 0; i < GRID * GRID; i++) inner.push([x0 + ((x1 - x0) * ((i % GRID) + 0.5)) / GRID, y0 + ((y1 - y0) * (Math.floor(i / GRID) + 0.5)) / GRID]);
  return [...corners, ...inner.filter(inBoth)];
};

interface Sized {
  source: PlantingArea;
  area: PlantingArea;
  box: Box;
  m2: number;
  /** What it lies on, and its storey's height where that reads null. */
  ground: GroundReader;
  z: number;
}

/** One ground for both: the same terrain, or the slabs of one storey. */
const sameGround = (a: GroundReader, b: GroundReader): boolean => a === b || (!!a.slabs && a.slabs.storey === b.slabs?.storey);

/** Whether `a` and `b` lie on one surface where they meet: the same terrain, or floors at one height. */
const sameSurface = (a: Sized, b: Sized): boolean => {
  const oneGround = sameGround(a.ground, b.ground);
  if (oneGround && Math.abs(a.z - b.z) < SAME) return true;
  const meets = ([x, y]: Vec2): boolean => Math.abs((a.ground(x, y) ?? a.z) - (b.ground(x, y) ?? b.z)) < SAME;
  const shared = sharedPoints(a.area, b.area, a.box, b.box);
  // Two areas on the terrain share it wherever it lies under them; a floor is the terrain only when flush with it all over.
  return oneGround ? shared.some(meets) : shared.length > 0 && shared.every(meets);
};

/** How far the rim of an area frays over its outline when it states no softness, and at most (mm). */
const RIM = 900;
const RIM_MOST = 1800;
const rimOf = (a: PlantingArea): number => {
  const width = a.kind !== 'plants' ? a.edgeDropoff ?? Math.abs(a.edgeSoftness ?? RIM) : a.edgeSoftness ?? RIM;
  return Math.min(RIM_MOST, 200 + 1.1 * width);
};

/** What an outline alone says, kept while the record stays. */
interface Outline {
  m2: number;
  box: Box;
  /** The boxes of its edges. */
  edges: Box[];
}
const outlines = new WeakMap<PlantingArea, Outline>();
const outlineOf = (a: PlantingArea): Outline => {
  let o = outlines.get(a);
  if (!o) {
    const edges = areaRings(a).flatMap((ring) => ring.map((p, i) => boxOf([p, ring[(i + 1) % ring.length]])));
    outlines.set(a, (o = { m2: plantingAreaM2(a), box: boxOf(a.boundary), edges }));
  }
  return o;
};

/** Whether two outlines come within `by` of one another. Told by the boxes of their edges, so sometimes a little early. */
const rimsMeet = (a: PlantingArea, b: PlantingArea, by: number): boolean => {
  const [oa, ob] = [outlineOf(a), outlineOf(b)];
  const [x0, y0, x1, y1] = sharedBox(padded(oa.box, by), padded(ob.box, by));
  const near = (e: Box): boolean => e[0] < x1 && e[2] > x0 && e[1] < y1 && e[3] > y0;
  const these = oa.edges.filter(near);
  return these.length > 0 && ob.edges.some((e) => near(e) && these.some((n) => n[0] - by < e[2] && e[0] < n[2] + by && n[1] - by < e[3] && e[1] < n[3] + by));
};

/** Whether two areas lie over one another, and do not only touch. */
const lap = (a: PlantingArea, b: PlantingArea): boolean => {
  const [boxA, boxB] = [outlineOf(a).box, outlineOf(b).box];
  const [x0, y0, x1, y1] = sharedBox(boxA, boxB);
  if (Math.min(x1 - x0, y1 - y0) < LAP) return false;
  // Outlines that never come near one another: apart, or one within the other.
  if (!rimsMeet(a, b, SAME)) return insidePlantingArea(a, b.boundary[0]) || insidePlantingArea(b, a.boundary[0]);
  const deep = (of: PlantingArea, [x, y]: Vec2): boolean => toOutline(areaRings(of), x, y) > LAP;
  // A corner well inside the other tells it at once, for most that do; every eighth is tried first.
  const reaches = (from: PlantingArea, into: PlantingArea, first: boolean): boolean =>
    from.boundary.some((p, i) => (i % 8 === 0) === first && p[0] > x0 && p[0] < x1 && p[1] > y0 && p[1] < y1 && insidePlantingArea(into, p) && deep(into, p));
  return [true, false].some((first) => reaches(b, a, first) || reaches(a, b, first)) || sharedPoints(a, b, boxA, boxB).some((p) => deep(a, p) || deep(b, p));
};

/** What two areas are to one another, kept while their records stay, so an edit works out only the pairs of what it changed. */
interface Pair {
  rims?: boolean;
  laps?: boolean;
  /** Whether they lie on one surface, for the ground and the heights it was read with. */
  surface?: { same: boolean; grounds: readonly (readonly object[])[]; za: number; zb: number };
}
const pairs = new WeakMap<PlantingArea, WeakMap<PlantingArea, Pair>>();
const pairOf = (a: PlantingArea, b: PlantingArea): Pair => {
  let of = pairs.get(a);
  if (!of) pairs.set(a, (of = new WeakMap()));
  let pair = of.get(b);
  if (!pair) of.set(b, (pair = {}));
  return pair;
};
const sameList = (a: readonly unknown[], b: readonly unknown[]): boolean => a === b || (a.length === b.length && a.every((v, i) => v === b[i]));

const keptSurface = (a: Sized, b: Sized): boolean => {
  const pair = pairOf(a.area, b.area);
  const was = pair.surface;
  if (was && was.za === a.z && was.zb === b.z && sameList(was.grounds[0], a.ground.parts) && sameList(was.grounds[1], b.ground.parts)) return was.same;
  const same = sameSurface(a, b);
  pair.surface = { same, grounds: [a.ground.parts, b.ground.parts], za: a.z, zb: b.z };
  return same;
};

/** Whether an area draws ground of its own: plants alone may stand on what is there. */
export const drawsGround = (a: PlantingArea): boolean => a.kind !== 'plants' || (a.ground ?? 'bed') !== 'none';

interface Rim {
  area: PlantingArea;
  layer: number;
  width: number;
}

export interface Stacked {
  /** Render footprint, which can extend beyond the drawn lawn or meadow. */
  area: PlantingArea;
  above: readonly PlantingArea[];
  /**
   * Its place among the areas it meets, 0 = lowest: higher than every one it
   * lies on, with a part of it too, and another than those it only borders.
   * Areas elsewhere do not count.
   */
  layer: number;
  /** The areas it meets, with their places: their frayed rims, `width` mm wide at most, run over its edge. */
  rims: readonly Rim[];
}

/** The last stack that began with an area: a change of the planting asks for it more than once. */
const stacks = new WeakMap<PlantingArea, { of: readonly Sized[]; stack: Stacked[] }>();
const sameStack = (a: readonly Sized[], b: readonly Sized[]): boolean =>
  a.length === b.length && a.every((v, i) => v.area === b[i].area && v.z === b[i].z && sameList(v.ground.parts, b[i].ground.parts));

/**
 * `areas` from the largest to the smallest, each with the ones that lie on top
 * of it and are cut out of it: those that draw ground. `levelZ` is the height
 * of an area's storey.
 */
export const stackAreas = (areas: readonly PlantingArea[], levelZ: (a: PlantingArea) => number, ground: GroundReader): readonly Stacked[] => {
  const sorted = areas
    .map((source): Sized => {
      const area = plantingFootprint(source);
      return { source, area, m2: outlineOf(source).m2, box: outlineOf(area).box, ground: areaGround(source, ground), z: levelZ(source) };
    })
    .sort((a, b) => b.m2 - a.m2 || (a.area.id < b.area.id ? -1 : 1));
  if (!sorted.length) return [];
  const kept = stacks.get(sorted[0].area);
  if (kept && sameStack(kept.of, sorted)) return kept.stack;
  const draws = sorted.map(({ area }) => drawsGround(area));
  const widths = sorted.map(({ area }) => rimOf(area));
  const above: PlantingArea[][] = sorted.map(() => []);
  const rims: Rim[][] = sorted.map(() => []);
  const layers: number[] = [];
  // From the largest on: what lies below an area has its place already.
  sorted.forEach((b, j) => {
    let lowest = 0;
    const taken = new Set<number>();
    const met: number[] = [];
    for (let i = 0; draws[j] && i < j; i++) {
      const a = sorted[i];
      const apart = gap(a.box, b.box);
      const on = apart < 0 && keptSurface(a, b);
      // Where only the spill overlaps, keep both grasses alive across the seam.
      // Beds and genuinely overlapping drawn areas retain the usual cutout.
      const blend = on && a.area.kind !== 'plants' && b.area.kind !== 'plants'
        && (a.area !== a.source || b.area !== b.source)
        && !(pairOf(a.source, b.source).laps ??= lap(a.source, b.source));
      if (on && !blend) above[i].push(b.area);
      if (!draws[i]) continue;
      const by = widths[i] + widths[j];
      if (!on && apart >= by) continue;
      const pair = pairOf(a.area, b.area);
      if (on && !blend && (pair.laps ??= lap(a.area, b.area))) lowest = Math.max(lowest, layers[i] + 1);
      else if (on || (pair.rims ??= rimsMeet(a.area, b.area, by))) taken.add(layers[i]);
      else continue;
      met.push(i);
    }
    while (taken.has(lowest)) lowest++;
    layers.push(lowest);
    for (const i of met) {
      rims[i].push({ area: b.area, layer: lowest, width: widths[j] });
      rims[j].push({ area: sorted[i].area, layer: layers[i], width: widths[i] });
    }
  });
  const stack = sorted.map(({ area }, i) => ({ area, above: above[i], layer: layers[i], rims: rims[i] }));
  stacks.set(sorted[0].area, { of: sorted, stack });
  return stack;
};
