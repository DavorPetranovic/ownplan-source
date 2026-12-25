/**
 * Plant records and scattered planting as instances of the engine. Each
 * plant gets its own picture among those of its species, size, turn, lean and
 * tint, all from its seed: the same file draws the same trees everywhere.
 */
import { SCATTER_STRIDE, speciesOr, type Plant, type PlantForm, type ScatterResult } from '@core/index';
import { INSTANCE_STRIDE, type PlantAsset } from './engine';
import type { ShadePlant } from './engine/ground/contactShade';

/** Pictures per species id. */
export type SpeciesPictures = ReadonlyMap<string, readonly PlantAsset[]>;

/** Three even numbers 0..1 from one seed. */
export const unitsOf = (seed: number): [number, number, number] => {
  let h = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
  const next = (): number => {
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
    h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0;
    h = (h ^ (h >>> 15)) >>> 0;
    return h / 4294967296;
  };
  return [next(), next(), next()];
};

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** How far a crown may be widened or narrowed before it looks stretched. */
const SPREAD: [number, number] = [0.7, 1.4];
/** Pictures this much worse in size than the best still take their turn (log scale). */
const NEAR_ENOUGH = 0.5;

/** The picture for a plant of `height` and `spread` (mm; spread 0 = free): one of those that fit its size, by `pick` 0..1. */
export const pictureFor = (assets: readonly PlantAsset[], height: number, spread: number, pick: number): PlantAsset => {
  const misfit = assets.map(({ manifest: m }) => {
    const scale = height / m.heightMm;
    return 0.6 * Math.abs(Math.log(scale)) + (spread > 0 ? Math.abs(Math.log(spread / 2 / (m.crownRadiusMm * scale))) : 0);
  });
  const best = Math.min(...misfit);
  const fit = assets.filter((_, i) => misfit[i] <= best + NEAR_ENOUGH);
  return fit[Math.min(fit.length - 1, Math.floor(pick * fit.length))];
};

/** The natural lean of a plant that states none, radians. */
const LEAN: Record<PlantForm, number> = { tree: 0.045, shrub: 0.05, plant: 0.06, grass: 0.06 };

const ramp = (v: number, from: number, to: number): number => {
  const t = clamp((v - from) / (to - from), 0, 1);
  return t * t * (3 - 2 * t);
};

/**
 * Share of its picture's foliage that a tree leaves out, by its size alone. A
 * tall tree about as broad as it is high is an old one that stood free: its
 * leaves sit at the ends of long boughs, with sky between them. `pick` 0..1
 * sets trees of one size apart.
 */
export const crownGapsOf = (form: PlantForm, height: number, spread: number, pick: number): number =>
  form === 'tree' ? (0.05 + 0.4 * ramp(spread / height, 0.72, 1.04)) * ramp(height, 5000, 14000) * (0.8 + 0.4 * pick) : 0;

export interface PlantInstances {
  assets: PlantAsset[];
  data: Float32Array;
  count: number;
}

/** A plant record standing at height `z`. */
export interface StandingPlant {
  plant: Plant;
  z: number;
}

/** Everything that has a picture; the rest is the caller's to draw. */
export const buildInstances = (plants: readonly StandingPlant[], scattered: readonly ScatterResult[], pictures: SpeciesPictures): PlantInstances => {
  const assets: PlantAsset[] = [];
  const indexOf = new Map<PlantAsset, number>();
  const index = (a: PlantAsset): number => {
    let i = indexOf.get(a);
    if (i === undefined) indexOf.set(a, (i = assets.push(a) - 1));
    return i;
  };
  const data = new Float32Array((plants.length + scattered.reduce((n, s) => n + s.count, 0)) * INSTANCE_STRIDE);
  let n = 0;
  for (const { plant: p, z } of plants) {
    const list = pictures.get(p.speciesId);
    if (!list?.length) continue;
    const [a, b, c] = unitsOf(p.seed);
    const [d, e] = unitsOf(p.seed + 1);
    const asset = pictureFor(list, p.height, p.spread, a);
    const scale = p.height / asset.manifest.heightMm;
    const o = n++ * INSTANCE_STRIDE;
    data[o] = p.position[0];
    data[o + 1] = p.position[1];
    data[o + 2] = z;
    data[o + 3] = scale;
    data[o + 4] = (p.rotation ?? 0) + b * Math.PI * 2;
    data[o + 5] = c;
    data[o + 6] = p.tint ?? d * 2 - 1;
    data[o + 7] = index(asset);
    data[o + 8] = clamp(p.spread / 2 / (asset.manifest.crownRadiusMm * scale), ...SPREAD);
    data[o + 9] = p.lean?.angle ?? LEAN[p.form] * e * e;
    data[o + 10] = p.lean?.direction ?? a * Math.PI * 2;
    data[o + 11] = crownGapsOf(p.form, p.height, p.spread, d);
  }
  for (const s of scattered) {
    const lists = s.species.map((id) => pictures.get(id) ?? []);
    const forms = s.species.map((id) => speciesOr(id, 'plant').form);
    for (let i = 0; i < s.count; i++) {
      const q = i * SCATTER_STRIDE;
      const k = s.data[q + 7];
      const list = lists[k];
      if (!list.length) continue;
      const seed = s.data[q + 5];
      const [a, b, c] = unitsOf(Math.floor(seed * 16777216));
      const asset = pictureFor(list, s.data[q + 3], 0, a);
      const o = n++ * INSTANCE_STRIDE;
      data[o] = s.data[q];
      data[o + 1] = s.data[q + 1];
      data[o + 2] = s.data[q + 2];
      data[o + 3] = s.data[q + 3] / asset.manifest.heightMm;
      data[o + 4] = s.data[q + 4];
      data[o + 5] = seed;
      data[o + 6] = s.data[q + 6];
      data[o + 7] = index(asset);
      data[o + 8] = 0.84 + 0.36 * b;
      data[o + 9] = LEAN[forms[k]] * 1.6 * c * c;
      data[o + 10] = a * Math.PI * 2;
    }
  }
  return { assets, data: data.subarray(0, n * INSTANCE_STRIDE), count: n };
};

/** Crown cover for contact shade, 0..1. */
const DENSITY = 0.7;

/** The footprints that shade the ground. Grasses and small plants are left out: the sward hides theirs. */
export const shadePlants = (i: PlantInstances): ShadePlant[] => {
  const out: ShadePlant[] = [];
  for (let k = 0; k < i.count; k++) {
    const o = k * INSTANCE_STRIDE;
    const m = i.assets[i.data[o + 7]].manifest;
    const scale = i.data[o + 3];
    const crownRadiusMm = m.crownRadiusMm * scale * (i.data[o + 8] || 1);
    if (crownRadiusMm < 350 || m.kind === 'grass') continue;
    out.push({ x: i.data[o], y: i.data[o + 1], crownRadiusMm, trunkRadiusMm: m.baseRadiusMm * scale, density: DENSITY * (1 - i.data[o + 11]) });
  }
  return out;
};
