/**
 * Roof stage 3:
 * the pure geometry behind the Roof tool, roof picking, Move and the gable
 * pick. No React, no store.
 *
 * The tool: the first click sets a corner. A second click off both axes (more
 * than ROOF_ORTHO_ANGLE from each) gives the rectangle on that diagonal. A
 * second click near an axis starts an outline instead: every further point is
 * locked to the axis nearer its direction from the last point, and the
 * outline closes on its first point, or on a double-click, which adds the one
 * corner that closes it square.
 */
import type { Id, Roof, SceneModel } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { pointInPolygon } from '../geometry/pointInPolygon';
import { ringCrossesItself } from '../geometry/ringCrossing';
import { cleanRing } from '../wall/loop';
import { resolveRoof, roofHomeLevel, type ResolvedRoof } from './resolve';

/** A second click within this angle of an axis starts an outline; further off it gives a rectangle. */
export const ROOF_ORTHO_ANGLE = (4 * Math.PI) / 180;

const dist = (a: Vec2, b: Vec2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** The rectangle on the diagonal a-b, counter-clockwise; null when it has no area. */
export const roofRectFootprint = (a: Vec2, b: Vec2): Vec2[] | null => {
  const x0 = Math.min(a[0], b[0]);
  const x1 = Math.max(a[0], b[0]);
  const y0 = Math.min(a[1], b[1]);
  const y1 = Math.max(a[1], b[1]);
  if (x1 - x0 < 1 || y1 - y0 < 1) return null;
  return [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
};

/** True when b lies off both axes through a (a second click that makes a rectangle). */
export const isRoofDiagonal = (a: Vec2, b: Vec2): boolean => {
  const dx = Math.abs(b[0] - a[0]);
  const dy = Math.abs(b[1] - a[1]);
  if (dx < 1 || dy < 1) return false;
  const ang = Math.atan2(dy, dx);
  return ang > ROOF_ORTHO_ANGLE && ang < Math.PI / 2 - ROOF_ORTHO_ANGLE;
};

/** `p` locked to the axis through `prev` nearer its direction. */
export const roofOrthoPoint = (prev: Vec2, p: Vec2): Vec2 =>
  Math.abs(p[0] - prev[0]) >= Math.abs(p[1] - prev[1]) ? [p[0], prev[1]] : [prev[0], p[1]];

/**
 * Close an axis-locked outline: the points as placed, plus the corner that
 * closes it square when the last point is not on an axis through the first.
 * The corner turns off the last segment's direction. Null when the closed
 * ring has fewer than four corners, no area, crosses itself, or has an edge
 * off the axes.
 */
export const closeRoofOutline = (points: readonly Vec2[]): Vec2[] | null => {
  const pts = points.map((p) => [p[0], p[1]] as Vec2);
  // A trailing repeat (the second click of a double-click, or a click back on the first point) is dropped.
  while (pts.length > 1 && dist(pts[pts.length - 1], pts[pts.length - 2]) < 1) pts.pop();
  if (pts.length > 2 && dist(pts[pts.length - 1], pts[0]) < 1) pts.pop();
  if (pts.length < 2) return null;
  const first = pts[0];
  const last = pts[pts.length - 1];
  const aligned = Math.abs(last[0] - first[0]) < 1 || Math.abs(last[1] - first[1]) < 1;
  if (!aligned) {
    const prev = pts[pts.length - 2];
    // The last segment ran along x: the closing corner turns to run along y, and back.
    const lastAlongX = Math.abs(last[1] - prev[1]) < 1;
    pts.push(lastAlongX ? [last[0], first[1]] : [first[0], last[1]]);
  }
  const ring = cleanRing(pts);
  if (ring.length < 4) return null;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    if (Math.abs(a[0] - b[0]) >= 1 && Math.abs(a[1] - b[1]) >= 1) return null;
  }
  if (ringCrossesItself(ring)) return null;
  return ring;
};

/** The ring a roof shows in plan: its eave outline when solved, else its plate line. */
export const roofPlanRing = (resolved: ResolvedRoof, r: Pick<Roof, 'footprint'>): Vec2[] =>
  resolved.status === 'solved' ? resolved.eaveOutline : Array.isArray(r.footprint) ? r.footprint : [];

/** The roofs whose home storey is `levelId` (null = every roof). */
export const roofsOnLevel = (m: Pick<SceneModel, 'roofs' | 'levels'>, levelId: Id | null): Roof[] =>
  Object.values(m.roofs ?? {}).filter((r) => levelId === null || roofHomeLevel(m, r)?.id === levelId);

/** True when `p` lies inside the ring the roof shows in plan. */
export const roofHit = (m: Pick<SceneModel, 'levels' | 'parameters'>, r: Roof, p: Vec2): boolean => {
  const ring = roofPlanRing(resolveRoof(m, r), r);
  return ring.length >= 3 && pointInPolygon(p, ring);
};

/** A roof record moved in plan by d (footprint, downpipes and skylights; everything else is derived). */
export const roofMovedBy = (r: Roof, d: Vec2): Roof => {
  const shift = (p: Vec2): Vec2 => [p[0] + d[0], p[1] + d[1]];
  return {
    ...r,
    footprint: r.footprint.map(shift),
    // v101: downpipes and skylights travel with the roof.
    ...(r.downpipes ? { downpipes: r.downpipes.map((x) => ({ ...x, at: shift(x.at) })) } : {}),
    ...(r.openings ? { openings: r.openings.map((x) => ({ ...x, at: shift(x.at) })) } : {}),
  };
};

const distToSeg = (p: Vec2, a: Vec2, b: Vec2): number => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
};

/** Index of the footprint edge nearest `p` within `radius` (edge i runs footprint[i] -> [i + 1]); -1 = none. */
export const nearestRoofEdge = (r: Pick<Roof, 'footprint'>, p: Vec2, radius: number): number => {
  const fp = r.footprint;
  let best = -1;
  let bestD = radius;
  for (let i = 0; i < fp.length; i++) {
    const d = distToSeg(p, fp[i], fp[(i + 1) % fp.length]);
    if (d <= bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
};

/** The edge flags of a roof with edge `i`'s gable flag flipped (the stored form `patchRoof` takes). */
export const roofEdgesWithGableToggled = (r: Pick<Roof, 'footprint' | 'edges'>, i: number): { gable?: boolean; pitch?: number }[] =>
  r.footprint.map((_, j) => {
    const on = !!r.edges?.[j]?.gable;
    const pitch = r.edges?.[j]?.pitch;
    return { ...((j === i ? !on : on) ? { gable: true } : {}), ...(pitch !== undefined ? { pitch } : {}) };
  });

/** One line for a roof the solver refused; null when it solved. */
export const roofUnsolvedLine = (resolved: ResolvedRoof): string | null => {
  if (resolved.status === 'solved') return null;
  const why = resolved.detail ?? resolved.reason;
  return `Not solved: ${why.replace(/\bedges? (\d+)(?: and (\d+))?/g, (_w, a: string, b?: string) =>
    b !== undefined ? `edges ${Number(a) + 1} and ${Number(b) + 1}` : `edge ${Number(a) + 1}`,
  )}`;
};
