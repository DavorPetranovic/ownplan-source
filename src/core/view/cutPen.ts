/**
 * Which lines of a cut take the heavy pen. At 1:50 and larger that pen is 0.5 mm wide: the layers of a floor, a roof or
 * a panel, each outlined with it, would close up into solid black. So the heavy pen draws the outer outline of all that
 * is cut, and the line two cut bodies share is a thin one. Smaller drawings keep one weight.
 *
 * Pure module: plane geometry only.
 */
import type { Vec2 } from '../geometry/vec2';
import type { CutRegion } from '../geometry/meshSection';

type Segment = [Vec2, Vec2];

/**
 * Paper-mm weight of what a plan or a section cuts: at 1:50 and larger the heavy pen, so that the cut stands out from
 * the thin lines beyond it; smaller drawings take a lighter one, or a wall would close up.
 */
export const cutLineWeight = (scale: number): number => (scale <= 50 ? 0.5 : 0.35);
/** Paper-mm weight of the line between two cut bodies that touch. */
export const CUT_JOINT_WEIGHT = 0.18;

/** The outline of one cut region: runs in the heavy pen (a ring that is all heavy stays closed), and the lines it shares. */
export interface CutPenLines {
  outer: { points: Vec2[]; closed: boolean }[];
  joints: Segment[];
}

/** A gap narrower than this on paper (mm) reads as a touch. */
const TOUCH = 0.04;
/** Pieces shorter than this on paper (mm) take the pen of their neighbours. */
const LEAST = 0.1;

const whole = (r: CutRegion): CutPenLines => ({ outer: [r.outer, ...r.holes].filter((g) => g.length > 1).map((points) => ({ points, closed: true })), joints: [] });

interface Box { x0: number; y0: number; x1: number; y1: number }
const boxOf = (ring: readonly Vec2[]): Box => {
  const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const [x, y] of ring) {
    b.x0 = Math.min(b.x0, x);
    b.y0 = Math.min(b.y0, y);
    b.x1 = Math.max(b.x1, x);
    b.y1 = Math.max(b.y1, y);
  }
  return b;
};

/** The stretches of p→q (as t) that lie in a region. */
const inside = (p: Vec2, q: Vec2, region: CutRegion, out: [number, number][]): void => {
  const [dx, dy] = [q[0] - p[0], q[1] - p[1]];
  const ts = [0, 1];
  const rings = [region.outer, ...region.holes];
  for (const ring of rings)
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [a, b] = [ring[j], ring[i]];
      const [ex, ey] = [b[0] - a[0], b[1] - a[1]];
      const det = dx * ey - dy * ex;
      if (Math.abs(det) < 1e-9) continue;
      const [x, y] = [a[0] - p[0], a[1] - p[1]];
      const t = (x * ey - y * ex) / det;
      const u = (x * dy - y * dx) / det;
      if (t > 0 && t < 1 && u >= 0 && u <= 1) ts.push(t);
    }
  ts.sort((a, b) => a - b);
  for (let k = 0; k + 1 < ts.length; k++) {
    if (ts[k + 1] - ts[k] < 1e-9) continue;
    const t = (ts[k] + ts[k + 1]) / 2;
    const [mx, my] = [p[0] + dx * t, p[1] + dy * t];
    let hit = false;
    for (const ring of rings)
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++)
        if (ring[i][1] > my !== ring[j][1] > my && mx < ((ring[j][0] - ring[i][0]) * (my - ring[i][1])) / (ring[j][1] - ring[i][1]) + ring[i][0]) hit = !hit;
    if (hit) out.push([ts[k], ts[k + 1]]);
  }
};

/** The outlines of cut regions, region by region in the order given, drawn at 1:`scale`. */
export const cutPenLines = (regions: readonly CutRegion[], scale: number): CutPenLines[] => {
  if (scale > 50 || regions.length < 2) return regions.map(whole);
  const gap = TOUCH * scale;
  const boxes = regions.map((r) => boxOf(r.outer));
  // Regions by columns across the drawing: a line meets only those beside it.
  const x0 = Math.min(...boxes.map((b) => b.x0));
  const x1 = Math.max(...boxes.map((b) => b.x1));
  const n = Math.max(1, Math.min(512, regions.length * 2));
  const column = (x: number): number => Math.max(0, Math.min(n - 1, Math.floor(((x - x0) / (x1 - x0 || 1)) * n)));
  const columns: number[][] = Array.from({ length: n }, () => []);
  boxes.forEach((b, i) => {
    for (let k = column(b.x0 - gap); k <= column(b.x1 + gap); k++) columns[k].push(i);
  });

  return regions.map((region, me) => {
    const near = new Set<number>();
    const own = boxes[me];
    for (let k = column(own.x0 - gap); k <= column(own.x1 + gap); k++)
      for (const i of columns[k]) {
        const b = boxes[i];
        if (i !== me && b.x0 <= own.x1 + gap && b.x1 >= own.x0 - gap && b.y0 <= own.y1 + gap && b.y1 >= own.y0 - gap) near.add(i);
      }
    if (!near.size) return whole(region);
    const out: CutPenLines = { outer: [], joints: [] };
    for (const ring of [region.outer, ...region.holes]) {
      if (ring.length < 2) continue;
      // The ring as stretches, heavy or shared, in order.
      const stretches: { a: Vec2; b: Vec2; heavy: boolean }[] = [];
      ring.forEach((p, i) => {
        const q = ring[(i + 1) % ring.length];
        const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (len < 1e-9) return;
        const runs: [number, number][] = [];
        const [x, y] = [Math.min(p[0], q[0]), Math.min(p[1], q[1])];
        const [X, Y] = [Math.max(p[0], q[0]), Math.max(p[1], q[1])];
        for (const k of near) {
          const b = boxes[k];
          if (b.x0 > X + gap || b.x1 < x - gap || b.y0 > Y + gap || b.y1 < y - gap) continue;
          // Just beside the line and a little further, on either side: the body itself is not among the others.
          for (const d of [0.1, -0.1, gap, -gap]) {
            const [ox, oy] = [(-(q[1] - p[1]) / len) * d, ((q[0] - p[0]) / len) * d];
            inside([p[0] + ox, p[1] + oy], [q[0] + ox, q[1] + oy], regions[k], runs);
          }
        }
        runs.sort((a, b) => a[0] - b[0]);
        const least = (LEAST * scale) / len;
        const joints: [number, number][] = [];
        for (const r of runs) {
          const last = joints[joints.length - 1];
          if (last && r[0] <= last[1] + least) last[1] = Math.max(last[1], r[1]);
          else joints.push([...r]);
        }
        const at = (t: number): Vec2 => (t <= 0 ? p : t >= 1 ? q : [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
        let from = 0;
        for (const [t0, t1] of joints) {
          if (t1 - t0 < Math.min(least, 0.5)) continue;
          const [s, e] = [t0 < least ? 0 : t0, t1 > 1 - least ? 1 : t1];
          if (s > from) stretches.push({ a: at(from), b: at(s), heavy: true });
          stretches.push({ a: at(s), b: at(e), heavy: false });
          from = e;
        }
        if (from < 1) stretches.push({ a: at(from), b: q, heavy: true });
      });
      if (!stretches.length) continue;
      if (stretches.every((s) => s.heavy)) {
        out.outer.push({ points: ring, closed: true });
        continue;
      }
      // Begin after a shared stretch, so that a heavy run is never broken where the ring starts.
      const first = stretches.findIndex((s) => !s.heavy);
      let run: Vec2[] | null = null;
      for (let i = 1; i <= stretches.length; i++) {
        const s = stretches[(first + i) % stretches.length];
        if (s.heavy) {
          if (run) run.push(s.b);
          else run = [s.a, s.b];
        } else {
          if (run) out.outer.push({ points: run, closed: false });
          run = null;
          out.joints.push([s.a, s.b]);
        }
      }
      if (run) out.outer.push({ points: run, closed: false });
    }
    return out;
  });
};
