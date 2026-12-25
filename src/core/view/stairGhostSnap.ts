/**
 * Snap of a stair editor handle to the ghost context (stairContext.ts). A
 * handle travels along one line, so the snap is 1-D: every candidate is a
 * travel value along the handle's `dir`.
 *
 * Two kinds of candidate, both needed:
 * - edge: a ghost segment crossing the travel line (a slab running through the
 *   whole window has no vertex inside it);
 * - vertex: a ghost vertex beside the travel line, projected onto it (a
 *   vertical slab edge next to a handle that travels in x).
 *
 * Points outside the ghost window are ignored: the ghost keeps whole cut
 * outlines and only the window is drawn. The caller passes the snapped travel
 * to `editor.drag` with `exact`, which keeps the clamp and skips the grid.
 *
 * Pure module: no React, no DOM.
 */
import { type Vec2 } from '../geometry/vec2';
import { type StairGhost, type StairGhostBox } from './stairContext';

export interface StairGhostSnap {
  /** Travel along `dir` (mm) that puts the handle on the target. */
  travel: number;
  kind: 'edge' | 'vertex';
  /** The target in section mm: the crossing on the travel line, or the ghost vertex. */
  point: Vec2;
}

/** A vertex farther than this from the travel line (mm, square to it) is not a target. */
export const STAIR_SNAP_VERTEX_REACH = 1500;

/** Two candidates this close in travel (mm) are a tie. */
const TIE = 1e-6;
/** A target this close to the handle's starting place (mm) is where the handle stands (mesh positions are Float32). */
const HERE = 0.05;

const inside = (p: Vec2, w: StairGhostBox): boolean =>
  p[0] >= w.xMin && p[0] <= w.xMax && p[1] >= w.zMin && p[1] <= w.zMax;

/**
 * The ghost target nearest to the handle's raw position, or null.
 *
 * `at`, `dir`: the handle at pointer-down (section mm, `dir` a unit vector).
 * `travel`: raw travel along `dir` (mm). `tolMm`: reach in mm; `<= 0` = off.
 * Winner: smallest distance in travel; a tie goes to an edge, then to the
 * target nearer to the travel line. A target on the other side of the handle's
 * starting place than the pointer is no candidate: a handle pulled down is
 * never thrown up onto an edge just above it.
 */
export const snapStairHandle = (
  at: Vec2,
  dir: Vec2,
  travel: number,
  ghost: StairGhost,
  tolMm: number,
): StairGhostSnap | null => {
  if (!(tolMm > 0)) return null;
  const len = Math.hypot(dir[0], dir[1]);
  if (!(len > 0)) return null;
  const dx = dir[0] / len, dy = dir[1] / len;
  const win = ghost.window;

  let best: StairGhostSnap | null = null;
  let bestGap = Infinity;
  let bestOff = Infinity;
  const offer = (s: number, kind: 'edge' | 'vertex', point: Vec2, off: number): void => {
    const gap = Math.abs(s - travel);
    if (!(gap <= tolMm)) return;
    // A target behind the handle is not taken while the handle is pulled the other way.
    if (s * travel < 0 && Math.abs(s) > HERE) return;
    if (best) {
      if (gap > bestGap + TIE) return;
      if (gap >= bestGap - TIE) {
        // A tie: an edge beats a vertex, then the smaller distance to the line.
        if (best.kind === 'edge' && kind === 'vertex') return;
        if (best.kind === kind && off >= bestOff) return;
      }
    }
    best = { travel: s, kind, point };
    bestGap = gap;
    bestOff = off;
  };

  const vertex = (v: Vec2): void => {
    if (!inside(v, win)) return;
    const rx = v[0] - at[0], ry = v[1] - at[1];
    const off = Math.abs(rx * dy - ry * dx);
    if (off > STAIR_SNAP_VERTEX_REACH) return;
    offer(rx * dx + ry * dy, 'vertex', v, off);
  };

  const edge = (p: Vec2, q: Vec2): void => {
    const ex = q[0] - p[0], ey = q[1] - p[1];
    const el = Math.hypot(ex, ey);
    if (!(el > 0)) return;
    const denom = dx * ey - dy * ex;
    // Parallel to the travel line: no single crossing (its ends are vertex targets).
    if (Math.abs(denom) <= 1e-9 * el) return;
    const rx = p[0] - at[0], ry = p[1] - at[1];
    const t = (rx * dy - ry * dx) / denom;
    if (t < -1e-9 || t > 1 + 1e-9) return;
    const s = (rx * ey - ry * ex) / denom;
    const point: Vec2 = [at[0] + s * dx, at[1] + s * dy];
    if (!inside(point, win)) return;
    offer(s, 'edge', point, 0);
  };

  const line = (pts: Vec2[], closed: boolean): void => {
    for (const v of pts) vertex(v);
    for (let i = 0; i + 1 < pts.length; i++) edge(pts[i], pts[i + 1]);
    if (closed && pts.length > 2) edge(pts[pts.length - 1], pts[0]);
  };

  for (const solid of ghost.solids) {
    for (const loop of solid.loops) line(loop, true);
    for (const chain of solid.chains) line(chain, false);
  }
  return best;
};
