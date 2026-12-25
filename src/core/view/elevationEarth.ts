/**
 * What an elevation hides below its ground line, for a marker with `belowGround: 'hidden'`.
 *
 * At the face the ground line is read on and behind it, every line stops at the ground as built: the finished ground
 * where the site has one, else the natural ground. What stands nearer to the viewer (front steps, a fence, a retaining
 * wall on lower land) goes on down to the ground at its own place. Without a terrain at the face the ground line is
 * only a guess, so nothing is hidden. Terrain surfaces are no exception: their lines below the ground line go too.
 *
 * Pure module: no three.js, no React. Section frame (h, v, w).
 */
import type { Id, SceneModel } from '../types';
import type { Vec2 } from '../geometry/vec2';
import type { SectionBody, SectionPlane } from '../geometry/meshSection';
import { finishedGroundSampler, hasFinishedGround, naturalGroundSampler } from './ground';
import { sampleGroundAlong } from './sectionEnvelope';
import { aboveGround, sectionEarth, type SectionEarth } from './underGround';

type Segment = [Vec2, Vec2];

export interface ElevationEarth {
  /** The earth under the ground line, as one cut. */
  cuts: { chains: Vec2[][]; earth: true }[];
  /** How far into the drawing the ground line is read (mm). */
  w: number;
  /** Edges of what stands nearer, below the ground line but over the ground at their own place. */
  nearer: Segment[];
}

/** Nearer than the face by more than this (mm) counts as standing before it. */
export const BEFORE = 1;
/** Step of the ground read along an edge (mm), and the most steps. */
const STEP = 250;
const MOST = 64;
/** How far a line may lie off an edge and still be it (mm). */
const TOL = 1;

/** Consecutive segments joined into chains. */
const joined = (segments: Segment[]): Vec2[][] => {
  const out: Vec2[][] = [];
  for (const [a, b] of segments) {
    const last = out[out.length - 1]?.at(-1);
    if (last && Math.abs(last[0] - a[0]) < 1e-6 && Math.abs(last[1] - a[1]) < 1e-6) out[out.length - 1].push(b);
    else out.push([a, b]);
  }
  return out;
};

/** The ground as built under a point of a drawing, across and into it: the finished ground where there is one, else the natural. */
export const groundInDrawing = (model: SceneModel, plane: SectionPlane): ((h: number, w: number) => number | null) => {
  const natural = naturalGroundSampler(model);
  const finished = hasFinishedGround(model) ? finishedGroundSampler(model) : null;
  return (h, w) => {
    const p: Vec2 = [plane.origin[0] + plane.h[0] * h + plane.n[0] * w, plane.origin[1] + plane.h[1] * h + plane.n[1] * w];
    return finished?.(p) ?? natural(p);
  };
};

/** The earth of an elevation read at `w` across `[h0, h1]`; null when no terrain stands there. */
export const elevationEarth = (
  model: SceneModel,
  plane: SectionPlane,
  w: number,
  [h0, h1]: [number, number],
  samples: number,
  bodies: readonly { solidId: Id; body: SectionBody }[],
): ElevationEarth | null => {
  const natural = naturalGroundSampler(model);
  const finished = hasFinishedGround(model) ? finishedGroundSampler(model) : null;
  const zAt = (p: Vec2): number | null => finished?.(p) ?? natural(p);
  const chains = joined(sampleGroundAlong(zAt, plane, w, h0, h1, 0, samples));
  if (!chains.length) return null;
  const top = Math.max(...chains.flat().map((p) => p[1]));
  const here = groundInDrawing(model, plane);

  const nearer: Segment[] = [];
  for (const { solidId, body } of bodies) {
    if (model.terrains[solidId]) continue;
    const { positions: p, indices: ix } = body;
    const low = (i: number): boolean => p[i * 3 + 2] < w - BEFORE && p[i * 3 + 1] < top;
    for (let t = 0; t < ix.length; t++) {
      const [i, j] = [ix[t], ix[t % 3 === 2 ? t - 2 : t + 1]];
      if (!low(i) && !low(j)) continue;
      const [a, b] = [i * 3, j * 3].map((k) => [p[k], p[k + 1], p[k + 2]]);
      const at = (k: number): number[] => a.map((x, n) => x + (b[n] - x) * k);
      const n = Math.max(1, Math.min(MOST, Math.ceil(Math.hypot(b[0] - a[0], b[2] - a[2]) / STEP)));
      // Over the ground at its own place (no terrain there hides nothing), and before the face: both positive where it shows.
      const over = (k: number): number => {
        const [h, v, d] = at(k);
        const z = here(h, d);
        return Math.min(z === null ? Infinity : v - z + BEFORE, w - d);
      };
      let from: number | null = null;
      let was = over(0);
      if (was > 0) from = 0;
      const close = (to: number): void => {
        if (from !== null && to > from) {
          const [q, r] = [at(from), at(to)];
          if (Math.min(q[1], r[1]) < top) nearer.push([[q[0], q[1]], [r[0], r[1]]]);
        }
        from = null;
      };
      // A steep edge meets the ground anywhere between two steps: halve the step in which it does.
      for (let s = 1; s <= n; s++) {
        const now = over(s / n);
        if (was > 0 !== now > 0) {
          let [x, y] = [(s - 1) / n, s / n];
          for (let k = 0; k < 24; k++) {
            const mid = (x + y) / 2;
            if (over(mid) > 0 === was > 0) x = mid;
            else y = mid;
          }
          if (was > 0) close(x);
          else from = y;
        }
        was = now;
      }
      close(1);
    }
  }
  return { cuts: [{ chains, earth: true }], w, nearer };
};

const CELL = 500;
const cells = new WeakMap<Segment[], Map<number, Segment[]>>();
const byCell = (list: Segment[]): Map<number, Segment[]> => {
  let grid = cells.get(list);
  if (!grid) {
    cells.set(list, (grid = new Map()));
    for (const s of list) {
      const last = Math.floor((Math.max(s[0][0], s[1][0]) + TOL) / CELL);
      for (let k = Math.floor((Math.min(s[0][0], s[1][0]) - TOL) / CELL); k <= last; k++) {
        const own = grid.get(k);
        if (own) own.push(s);
        else grid.set(k, [s]);
      }
    }
  }
  return grid;
};

/** The earth of an elevation, for what is clipped by it as a region. */
export const earthOfElevation = (e: ElevationEarth): SectionEarth | null => sectionEarth(e.cuts);

/** The drawn lines of an elevation over the ground: at the face and behind it over its ground line, nearer ones over their own ground. */
export const aboveElevationGround = (segments: Segment[], e: ElevationEarth): Segment[] => {
  const earth = earthOfElevation(e);
  if (!earth || !e.nearer.length) return aboveGround(segments, earth);
  const grid = byCell(e.nearer);
  const out: Segment[] = [];
  for (const s of segments) {
    const clear = aboveGround([s], earth);
    if (clear.length === 1 && clear[0] === s) {
      out.push(s);
      continue;
    }
    const [p, q] = s;
    const [dx, dy] = [q[0] - p[0], q[1] - p[1]];
    const len = Math.hypot(dx, dy);
    if (len < 1e-9) continue;
    const along = (x: Vec2): number => ((x[0] - p[0]) * dx + (x[1] - p[1]) * dy) / (len * len);
    const off = (x: Vec2): number => Math.abs((x[0] - p[0]) * dy - (x[1] - p[1]) * dx) / len;
    const runs = clear.map(([a, b]): [number, number] => [along(a), along(b)]);
    const last = Math.floor(Math.max(p[0], q[0]) / CELL);
    for (let k = Math.floor(Math.min(p[0], q[0]) / CELL); k <= last; k++)
      for (const [a, b] of grid.get(k) ?? []) {
        if (off(a) > TOL || off(b) > TOL) continue;
        const [ta, tb] = [along(a), along(b)];
        const [t0, t1] = [Math.max(0, Math.min(ta, tb)), Math.min(1, Math.max(ta, tb))];
        if ((t1 - t0) * len > TOL) runs.push([t0, t1]);
      }
    runs.sort((x, y) => x[0] - y[0]);
    const at = (t: number): Vec2 => (t <= 0 ? p : t >= 1 ? q : [p[0] + dx * t, p[1] + dy * t]);
    let open: [number, number] | null = null;
    for (const r of runs) {
      if (open && r[0] <= open[1] + TOL / len) open[1] = Math.max(open[1], r[1]);
      else {
        if (open) out.push([at(open[0]), at(open[1])]);
        open = [...r];
      }
    }
    if (open) out.push([at(open[0]), at(open[1])]);
  }
  return out;
};
