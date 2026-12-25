/**
 * A planting area as a plan draws it: the outline, and marks that say what
 * grows there (dots for a lawn, tufts for a meadow, the plants themselves as
 * small symbols). One set of lines for the screen and every file format.
 *
 * The marks are the area's own scatter at a lower density, so they stand at
 * fixed places in the world: panning, zooming and moving a far corner leave
 * them where they are. The density falls in halves until {@link MARK_LIMIT}.
 */
import type { PlantingArea, PlantingAreaKind } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { areaRings, toOutline } from './areas';
import { plantingAreaM2, scatterPlants, SCATTER_STRIDE } from './scatter';
import { speciesOr } from './species';

/** About the most marks one area draws. */
export const MARK_LIMIT = 1200;

export const PLANTING_PLAN_FILL: Record<PlantingAreaKind, string> = { lawn: '#b9d596', meadow: '#d3cf8d', plants: '#b5c9a3' };
export const PLANTING_PLAN_OPACITY = 0.45;
export const PLANTING_PLAN_INK = '#6b7d4f';

export interface PlantingAreaPlan {
  /** Outer ring, then holes. */
  rings: Vec2[][];
  outline: [Vec2, Vec2][];
  marks: [Vec2, Vec2][];
}

/** Marks per m2 before thinning. */
const MARKS: Record<'lawn' | 'meadow', number> = { lawn: 0.5, meadow: 0.35 };

/** The share of the ground the plant symbols may cover, so the ones drawn stay apart. */
const SYMBOL_COVER = 0.18;

const thinned = (density: number, m2: number, markM2 = 0): number => {
  let d = density;
  while (d * m2 > MARK_LIMIT || d * markM2 > SYMBOL_COVER) d /= 2;
  return d;
};

/** The plan area of one plant of the mix, averaged over its shares (m2). */
const symbolM2 = (a: PlantingArea): number => {
  const mix = a.mix ?? [];
  const total = mix.reduce((n, e) => n + e.weight, 0);
  return total > 0 ? mix.reduce((n, e) => n + (e.weight / total) * Math.PI * (speciesOr(e.speciesId, 'plant').spread[1] / 2000) ** 2, 0) : 0;
};

const line = (out: [Vec2, Vec2][], x: number, y: number, angle: number, from: number, to: number): void => {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  out.push([[x + c * from, y + s * from], [x + c * to, y + s * to]]);
};

const circle = (out: [Vec2, Vec2][], x: number, y: number, r: number, steps: number): void => {
  const at = (i: number): Vec2 => [x + r * Math.cos((2 * Math.PI * i) / steps), y + r * Math.sin((2 * Math.PI * i) / steps)];
  for (let i = 0; i < steps; i++) out.push([at(i), at((i + 1) % steps)]);
};

const marksOf = (a: PlantingArea): [Vec2, Vec2][] => {
  const out: [Vec2, Vec2][] = [];
  const m2 = plantingAreaM2(a);
  if (!(m2 > 0)) return out;
  const rings = areaRings(a);
  if (a.kind !== 'plants') {
    const density = thinned(MARKS[a.kind], m2);
    // A thinner pattern draws larger, so a wide site still reads as grass.
    const size = Math.min(1200, Math.max(120, 130 / Math.sqrt(density)));
    const at = scatterPlants({ ...a, mix: [{ speciesId: 'generic-grass', weight: 1 }], density, edgeSoftness: 0, barePatches: 0 }, () => 0);
    for (let i = 0; i < at.count; i++) {
      const o = i * SCATTER_STRIDE;
      const [x, y] = [at.data[o], at.data[o + 1]];
      const len = a.kind === 'lawn' ? size * 0.6 : size;
      if (toOutline(rings, x, y) < len) continue;
      if (a.kind === 'lawn') line(out, x, y, Math.PI / 2, 0, len);
      else for (const t of [-0.5, 0, 0.5]) line(out, x, y, Math.PI / 2 + t, 0, size * (t === 0 ? 1 : 0.8));
    }
    return out;
  }
  const at = scatterPlants({ ...a, density: thinned(a.density ?? 0, m2, symbolM2(a)), edgeSoftness: 0, barePatches: 0 }, () => 0);
  for (let i = 0; i < at.count; i++) {
    const o = i * SCATTER_STRIDE;
    const [x, y] = [at.data[o], at.data[o + 1]];
    const s = speciesOr(at.species[at.data[o + 7]], 'plant');
    // A plant at the rim draws no wider than the room it has.
    const r = Math.min((s.spread[1] / 2) * (at.data[o + 3] / s.height[1]), toOutline(rings, x, y));
    if (r < 30) continue;
    const turn = at.data[o + 4];
    if (s.form === 'grass') for (let k = 0; k < 3; k++) line(out, x, y, turn + (k * Math.PI) / 3, -r, r);
    else {
      circle(out, x, y, r, s.form === 'plant' ? 8 : 16);
      if (s.form !== 'plant') line(out, x, y, turn, -r * 0.2, r * 0.2);
    }
  }
  return out;
};

const memo = new WeakMap<PlantingArea, PlantingAreaPlan>();

/** What a plan draws of a committed area (world mm). Kept until the record changes. */
export const plantingAreaPlan = (a: PlantingArea): PlantingAreaPlan => {
  const hit = memo.get(a);
  if (hit) return hit;
  const rings = areaRings(a);
  const outline = rings.flatMap((r) => r.map((p, i): [Vec2, Vec2] => [p, r[(i + 1) % r.length]]));
  const out = { rings, outline, marks: marksOf(a) };
  memo.set(a, out);
  return out;
};
