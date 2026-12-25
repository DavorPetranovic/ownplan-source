/**
 * Polygon measurements (area / perimeter / centroid) over a ring of 2D points.
 *
 * Rings are treated as implicitly closed: the last point connects back to the
 * first, so callers pass an *open* loop (no repeated first vertex), matching how
 * the draw / measure commands store their placed points.
 */

import { type Vec2 } from './vec2';

/** Signed area of a polygon ring (shoelace formula; CCW positive). */
export const signedPolygonArea = (ring: Vec2[]): number => {
  const n = ring.length;
  if (n < 3) return 0;
  let a = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  }
  return a / 2;
};

/** Absolute enclosed area of a polygon ring (0 for < 3 points). */
export const polygonArea = (ring: Vec2[]): number => Math.abs(signedPolygonArea(ring));

/** Format a mm² area as a compact "12.34 m²" string for plan / readout labels. */
export const formatArea = (mm2: number): string => `${(mm2 / 1e6).toFixed(2)} m²`;

/** Total perimeter length, including the closing segment back to the first point. */
export const polygonPerimeter = (ring: Vec2[]): number => {
  const n = ring.length;
  if (n < 2) return 0;
  let p = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    p += Math.hypot(ring[i][0] - ring[j][0], ring[i][1] - ring[j][1]);
  }
  return p;
};

/**
 * Cumulative length of an *open* polyline — the sum of its consecutive segments
 * with no closing segment back to the first point. This is the running "tape
 * measure" distance along a clicked path (vs. {@link polygonPerimeter}, which
 * closes the loop).
 */
export const pathLength = (points: Vec2[]): number => {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  }
  return total;
};

/** Whole millimetres with a thousands separator: "9,264", "-1,200", "950". */
export const groupedMm = (mm: number): string => {
  const n = Math.round(mm);
  const digits = String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return n < 0 ? `-${digits}` : digits;
};

/**
 * Format a mm length for plan / readout labels. 'm' (the default): compact
 * metres ("1.23 m") once it's a metre or more, otherwise whole millimetres
 * ("950 mm"). 'mm' (v110, a dimension style's number format): whole
 * millimetres with a thousands separator ("9,264").
 */
export const formatLength = (mm: number, format: 'm' | 'mm' = 'm'): string =>
  format === 'mm' ? groupedMm(mm) : Math.abs(mm) >= 1000 ? `${(mm / 1000).toFixed(2)} m` : `${Math.round(mm)} mm`;

/**
 * Area-weighted centroid of a polygon ring. Falls back to the vertices' average
 * for a degenerate (zero-area) ring, so it stays sensible while a measure is
 * still being drawn (1–2 points, or collinear points).
 */
export const polygonCentroid = (ring: Vec2[]): Vec2 => {
  const n = ring.length;
  if (n === 0) return [0, 0];
  if (n === 1) return [ring[0][0], ring[0][1]];

  const a = signedPolygonArea(ring);
  if (Math.abs(a) < 1e-9) {
    let cx = 0;
    let cy = 0;
    for (const p of ring) {
      cx += p[0];
      cy += p[1];
    }
    return [cx / n, cy / n];
  }

  let cx = 0;
  let cy = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const cross = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    cx += (ring[j][0] + ring[i][0]) * cross;
    cy += (ring[j][1] + ring[i][1]) * cross;
  }
  return [cx / (6 * a), cy / (6 * a)];
};
