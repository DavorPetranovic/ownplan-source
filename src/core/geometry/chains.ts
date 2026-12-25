/** Segments joined into lines: what a dash runs along, and what a file writes as one polyline. */
import type { Vec2 } from './vec2';

export const near = (a: Vec2, b: Vec2): boolean => Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6;

export interface LineChain {
  pts: Vec2[];
  /** The last point runs on to the first. */
  closed: boolean;
}

/** Join segments that meet end to start into polylines (a run returning to its start closes). */
export const chainSegments = (segs: readonly (readonly [Vec2, Vec2])[]): LineChain[] => {
  const out: LineChain[] = [];
  let cur: Vec2[] | null = null;
  for (const [a, b] of segs) {
    if (cur && near(cur[cur.length - 1], a)) cur.push(b);
    else {
      cur = [a, b];
      out.push({ pts: cur, closed: false });
    }
  }
  for (const c of out) {
    if (c.pts.length > 3 && near(c.pts[0], c.pts[c.pts.length - 1])) {
      c.pts.pop();
      c.closed = true;
    }
  }
  return out;
};
