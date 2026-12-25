/**
 * Where blades stand: hash and density curve; tiles.ts cuts them to outlines.
 * The shader (bladeShader.ts) holds the same formulas; tests use this side.
 *
 * A blade is a pure function of its world tile, its index and the seed. Its
 * index is also its rank: the first n blades of a tile are an even sample, so
 * thinning is only a matter of drawing fewer.
 */
import type { Pt } from '../ground/polygon';

/** Steps of the plane-filling R2 sequence as 32-bit fractions. */
export const R2_X = 3242174889;
export const R2_Y = 2447445414;

export function pcg3(x: number, y: number, z: number): [number, number, number] {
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
  return [a >>> 0, b >>> 0, c >>> 0];
}

const unit = (v: number) => (v >>> 8) / 16777216;
const fract = (v: number) => v - Math.floor(v);

/** Root of an evenly placed blade inside its tile, 0..1. Tufted blades add an offset in the shader. */
export function evenRoot(tx: number, ty: number, index: number, seed: number): Pt {
  const t = pcg3(tx, ty, seed);
  const h = pcg3(tx, ty, (index + 1 + Math.imul(seed, 65537)) | 0);
  const spacing = 0.95 / Math.sqrt(index + 1);
  const x = unit((t[0] + Math.imul(index, R2_X)) | 0) + (unit(h[0]) - 0.5) * spacing;
  const y = unit((t[1] + Math.imul(index, R2_Y)) | 0) + (unit(h[1]) - 0.5) * spacing;
  return [fract(x), fract(y)];
}

/** Blades appear over this share of the rank above the density. */
export const SOFT = 0.3;

/** Share of a tile's blades that stand at full size at distance d: all to `near` mm, then (near / d) ^ power. */
export function densityAt(near: number, power: number, d: number, quality = 1): number {
  return quality * (d <= near ? 1 : (near / d) ** power);
}

/** Share of full growth of the blade with this rank (0..1). */
export function growthOf(rank: number, dens: number): number {
  return Math.min(1, Math.max(0, (dens * (1 + SOFT) - rank) / (dens * SOFT)));
}

/** Mean growth over all ranks: the cover left. Blade width is divided by it. */
export function coverOf(dens: number): number {
  const b = dens * (1 + SOFT);
  if (dens >= 1) return 1;
  if (b <= 1) return (dens + b) / 2;
  const s = b - dens;
  return dens + s / 2 - (b - 1) ** 2 / (2 * s);
}

/** Blades of a tile that can be standing at distance d or beyond. */
export function bladesNeeded(full: number, dens: number): number {
  return Math.min(full, Math.ceil(full * dens * (1 + SOFT)));
}
