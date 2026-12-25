import { polyBool } from '../blocks/polygon-boolean-2d';
import type { Vec2 } from '../geometry/vec2';
import type { MultiPoly, Ring } from '../geometry/polyTypes';
import type { PlantingArea } from '../types';

/** Automatic fade follows the magnitude of Soft edge, with the original default for each kind. */
export const grassDropoff = (area: PlantingArea): number =>
  area.edgeDropoff ?? (Math.abs(area.edgeSoftness ?? 0) || (area.kind === 'meadow' ? 700 : 120));

const footprints = new WeakMap<PlantingArea, PlantingArea>();
const outlines = new WeakMap<Ring, { radius: number; outer: Ring; holes: Ring[] }>();

/** Sweep a disc along the outer ring. Union handles narrow notches closing and
 * avoids long spikes at acute corners. Explicit cutouts stay at their drawn size. */
const expanded = (ring: Ring, radius: number) => {
  const cached = outlines.get(ring);
  if (cached?.radius === radius) return cached;
  const parts: MultiPoly = [];
  // Snap generated vertices to a micron so a disc and its tangent strips
  // agree at cardinal points even near the coordinate origin.
  const point = (x: number, y: number): Vec2 => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000];
  const steps = 24;
  for (let i = 0; i < ring.length; i++) {
    const [x, y] = ring[i];
    const [u, v] = ring[(i + 1) % ring.length];
    const length = Math.hypot(u - x, v - y);
    if (!length) continue;
    const dx = ((y - v) / length) * radius;
    const dy = ((u - x) / length) * radius;
    parts.push({ outer: [point(x + dx, y + dy), point(x - dx, y - dy), point(u - dx, v - dy), point(u + dx, v + dy)], holes: [] });
    const disc: Ring = [];
    for (let j = 0; j < steps; j++) {
      const angle = (j * 2 * Math.PI) / steps;
      disc.push(point(x + radius * Math.cos(angle), y + radius * Math.sin(angle)));
    }
    parts.push({ outer: disc, holes: [] });
  }
  const result = polyBool('union', [{ outer: ring, holes: [] }], parts);
  if (!result.ok || result.value.length !== 1) return null;
  const outline = { radius, ...result.value[0] };
  outlines.set(ring, outline);
  return outline;
};

/** Render only. The plan, quantity and stack priority use the original area. */
export const plantingFootprint = (area: PlantingArea): PlantingArea => {
  const radius = -(area.edgeSoftness ?? 0);
  if (area.kind === 'plants' || radius <= 0) return area;
  const cached = footprints.get(area);
  if (cached) return cached;
  const shape = expanded(area.boundary, radius);
  if (!shape) return area;
  const holes = shape.holes.length ? [...(area.holes ?? []), ...shape.holes] : area.holes;
  const footprint = { ...area, boundary: shape.outer, holes };
  footprints.set(area, footprint);
  return footprint;
};
