/**
 * The plants of a planting area, worked out from its recipe and never stored.
 *
 * A plant is a pure function of its world tile, its index in the tile and the
 * area's seed. The index is also its rank: the first n of a tile are an even
 * sample, so a lower density drops plants and leaves the others where they
 * are, moving an outline corner changes the plants at that edge alone, and two
 * areas with one seed and one recipe join without a seam.
 */
import type { PlantingArea, PlantingMix, SceneModel } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { areaGround, groundReader, plantLevelZ, type GroundReader } from './ground';
import { speciesOr } from './species';

/** Floats per plant of {@link ScatterResult.data}. */
export const SCATTER_STRIDE = 8;
/** Largest number of plants one area draws; a denser recipe is thinned evenly to it. */
export const SCATTER_LIMIT = 200_000;

export interface ScatterResult {
  /**
   * {@link SCATTER_STRIDE} floats per plant: x, y, z (mm, ground point), height
   * (mm), yaw (radians), seed 0..1, tint -1..1, index into `species`. A 3D
   * view that draws pictures of a known height replaces float 3 by its scale.
   */
  data: Float32Array;
  count: number;
  /** Species ids, in mix order. */
  species: string[];
  /** Plants per entry of `species`. */
  perSpecies: number[];
  /** The recipe asked for more than {@link SCATTER_LIMIT} plants. */
  limited: boolean;
}

/** Tile side (mm). One size for every density, so a density edit never reshuffles. */
const TILE = 16_000;
/** Steps of the plane-filling R2 sequence as 32-bit fractions. */
const R2_X = 3242174889;
const R2_Y = 2447445414;

/** Three hashes of three integers (pcg3d), unsigned 32 bit. Writes into `out`. */
const pcg3 = (x: number, y: number, z: number, out: Uint32Array): void => {
  let a = (Math.imul(x, 1664525) + 1013904223) | 0;
  let b = (Math.imul(y, 1664525) + 1013904223) | 0;
  let c = (Math.imul(z, 1664525) + 1013904223) | 0;
  a = (a + Math.imul(b, c)) | 0;
  b = (b + Math.imul(c, a)) | 0;
  c = (c + Math.imul(a, b)) | 0;
  a ^= a >>> 16;
  b ^= b >>> 16;
  c ^= c >>> 16;
  a = (a + Math.imul(b, c)) | 0;
  b = (b + Math.imul(c, a)) | 0;
  c = (c + Math.imul(a, b)) | 0;
  out[0] = a;
  out[1] = b;
  out[2] = c;
};

const unit = (v: number): number => ((v >>> 0) >>> 8) / 16777216;
const fract = (v: number): number => v - Math.floor(v);

const inRing = (x: number, y: number, r: readonly Vec2[]): boolean => {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i];
    const [xj, yj] = r[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

const edgeDistance2 = (x: number, y: number, a: Vec2, b: Vec2): number => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / l2)) : 0;
  const ex = x - a[0] - dx * t;
  const ey = y - a[1] - dy * t;
  return ex * ex + ey * ey;
};

/** Smooth noise 0..1 with features about `size` mm wide. */
const noise = (x: number, y: number, size: number, seed: number, h: Uint32Array): number => {
  const gx = Math.floor(x / size);
  const gy = Math.floor(y / size);
  const fx = x / size - gx;
  const fy = y / size - gy;
  const at = (i: number, j: number): number => {
    pcg3(gx + i, gy + j, seed, h);
    return unit(h[0]);
  };
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const top = at(0, 0) * (1 - sx) + at(1, 0) * sx;
  const bottom = at(0, 1) * (1 - sx) + at(1, 1) * sx;
  return top * (1 - sy) + bottom * sy;
};

/** The value that share `p` of {@link noise} lies below. */
const noiseLevel = (p: number): number => (p <= 0 ? -1 : p >= 1 ? 2 : 0.5 + 0.12 * Math.log(p / (1 - p)));

const netArea = (a: Pick<PlantingArea, 'boundary' | 'holes'>): number => {
  const ring = (r: readonly Vec2[]): number => {
    let s = 0;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += r[j][0] * r[i][1] - r[i][0] * r[j][1];
    return Math.abs(s) / 2;
  };
  return Math.max(0, ring(a.boundary) - (a.holes ?? []).reduce((n, h) => n + ring(h), 0));
};

/** The planted area (m2), holes taken out. */
export const plantingAreaM2 = (a: Pick<PlantingArea, 'boundary' | 'holes'>): number => netArea(a) / 1e6;

const heightRange = (e: PlantingMix): { min: number; mid: number; max: number } => {
  if (e.height) return { min: e.height[0], mid: (e.height[0] + e.height[1]) / 2, max: e.height[1] };
  const [min, mid, max] = speciesOr(e.speciesId, 'plant').height;
  return { min, mid, max };
};

const NONE: ScatterResult = { data: new Float32Array(0), count: 0, species: [], perSpecies: [], limited: false };

/** Place the plants of `area`; `ground` gives the z of a plan point. Pure. */
export const scatterPlants = (area: PlantingArea, ground: (x: number, y: number) => number): ScatterResult => {
  const mix = (area.mix ?? []).filter((e) => e.weight > 0);
  const asked = area.density ?? 0;
  if (mix.length === 0 || !(asked > 0) || area.boundary.length < 3) return NONE;
  const total = asked * plantingAreaM2(area);
  const limited = total > SCATTER_LIMIT;
  const density = limited ? (asked * SCATTER_LIMIT) / total : asked;
  const perTile = (density * TILE * TILE) / 1e6;
  const seed = area.seed | 0;
  const rings = [area.boundary, ...(area.holes ?? [])];
  const edges: [Vec2, Vec2][] = rings.flatMap((r) => r.map((p, i): [Vec2, Vec2] => [p, r[(i + 1) % r.length]]));
  const soft = Math.max(0, area.edgeSoftness ?? 0);
  const ranges = mix.map(heightRange);
  const drifts = mix.some((e) => (e.clump ?? 0) > 0);
  const shares = new Float64Array(mix.length);
  const bare = noiseLevel(area.barePatches ?? 0);

  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of area.boundary) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  const data = new Float32Array(Math.min(SCATTER_LIMIT, Math.ceil(total * 1.25) + 64) * SCATTER_STRIDE);
  let buffer = data;
  const perSpecies = mix.map(() => 0);
  const h = new Uint32Array(3);
  const g = new Uint32Array(3);
  const n3 = new Uint32Array(3);
  let count = 0;

  fill: for (let ty = Math.floor(y0 / TILE); ty <= Math.floor(y1 / TILE); ty++) {
    for (let tx = Math.floor(x0 / TILE); tx <= Math.floor(x1 / TILE); tx++) {
      pcg3(tx, ty, seed, h);
      const [ox, oy] = [h[0], h[1]];
      const n = Math.floor(perTile + unit(h[2]));
      if (n === 0) continue;
      const left = tx * TILE;
      const low = ty * TILE;
      // Edges that can touch a plant of this tile; with none, one test settles the whole tile.
      const near = edges.filter(
        ([a, b]) =>
          Math.max(a[0], b[0]) >= left - soft && Math.min(a[0], b[0]) <= left + TILE + soft &&
          Math.max(a[1], b[1]) >= low - soft && Math.min(a[1], b[1]) <= low + TILE + soft,
      );
      const inside = (x: number, y: number): boolean => inRing(x, y, area.boundary) && !(area.holes ?? []).some((r) => inRing(x, y, r));
      if (near.length === 0 && !inside(left + TILE / 2, low + TILE / 2)) continue;
      for (let i = 0; i < n; i++) {
        pcg3(tx, ty, (i + 1 + Math.imul(seed, 65537)) | 0, h);
        const spacing = 0.6 / Math.sqrt(i + 1);
        const x = left + TILE * fract(unit(ox + Math.imul(i, R2_X)) + (unit(h[0]) - 0.5) * spacing);
        const y = low + TILE * fract(unit(oy + Math.imul(i, R2_Y)) + (unit(h[1]) - 0.5) * spacing);
        if (near.length > 0 && !inside(x, y)) continue;
        pcg3(h[0], h[1], h[2], g);
        if (bare > 0 && noise(x, y, 2600, seed ^ 0x51ed270b, n3) < bare) continue;
        let rim = 1;
        if (soft > 0 && near.length > 0) {
          let d2 = Infinity;
          for (const [a, b] of near) d2 = Math.min(d2, edgeDistance2(x, y, a, b));
          rim = Math.min(1, Math.sqrt(d2) / soft);
          if (unit(g[0]) > rim) continue;
        }
        let sum = 0;
        for (let k = 0; k < mix.length; k++) {
          const clump = Math.min(1, Math.max(0, mix[k].clump ?? 0));
          // Drifts: each species rises and falls over a few metres on a field of its own.
          const field = drifts && clump > 0 ? Math.max(0, (noise(x, y, 3500, seed ^ Math.imul(k + 1, 0x9e3779b1), n3) - 0.35) * 2.2) ** 2 : 1;
          sum += shares[k] = mix[k].weight * (1 - clump + clump * field);
        }
        let k = 0;
        if (sum > 0) {
          let pick = unit(h[2]) * sum;
          while (k < mix.length - 1 && pick >= shares[k]) pick -= shares[k++];
        } else k = Math.min(mix.length - 1, Math.floor(unit(h[2]) * mix.length));
        const r = ranges[k];
        const t = (unit(g[1]) + unit(Math.imul(g[1], 0x5bd1e995))) / 2; // most plants near the typical height
        const height = (t < 0.5 ? r.min + (r.mid - r.min) * t * 2 : r.mid + (r.max - r.mid) * (t - 0.5) * 2) * (0.6 + 0.4 * rim);
        if (count >= SCATTER_LIMIT) break fill;
        if ((count + 1) * SCATTER_STRIDE > buffer.length) {
          const bigger = new Float32Array(Math.min(SCATTER_LIMIT * SCATTER_STRIDE, buffer.length * 2));
          bigger.set(buffer);
          buffer = bigger;
        }
        const o = count * SCATTER_STRIDE;
        buffer[o] = x;
        buffer[o + 1] = y;
        buffer[o + 2] = ground(x, y);
        buffer[o + 3] = height;
        buffer[o + 4] = unit(g[2]) * Math.PI * 2;
        buffer[o + 5] = unit(Math.imul(g[2], 0x27d4eb2d));
        buffer[o + 6] = unit(Math.imul(g[0], 0x27d4eb2d)) * 2 - 1;
        buffer[o + 7] = k;
        perSpecies[k]++;
        count++;
      }
    }
  }
  return { data: buffer.slice(0, count * SCATTER_STRIDE), count, species: mix.map((e) => e.speciesId), perSpecies, limited };
};

interface Kept {
  parts: readonly object[];
  z: number;
  result: ScatterResult;
}
const memo = new WeakMap<PlantingArea, Kept>();

/** The plants of a committed area on the model's ground, kept until the area or the ground below changes. */
export const areaPlants = (model: SceneModel, area: PlantingArea, terrain: GroundReader = groundReader(model)): ScatterResult => {
  const reader = areaGround(area, terrain);
  const z = plantLevelZ(model, area.levelId);
  const hit = memo.get(area);
  if (hit && hit.z === z && hit.parts.length === reader.parts.length && hit.parts.every((p, i) => p === reader.parts[i])) return hit.result;
  const result = scatterPlants(area, (x, y) => reader(x, y) ?? z);
  memo.set(area, { parts: reader.parts, z, result });
  return result;
};
