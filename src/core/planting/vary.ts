/**
 * How a copied plant differs from the plant it was copied from, so a row of
 * copies does not read as one plant stamped out. The draw comes from the copy's
 * own id: the same record always varies the same way.
 */
import type { Plant } from '../types';
import { fnv1a } from '../hash';

/** 'none' copies exactly; 'turn' gives a new picture and heading; 'size' also changes the height a little. */
export type PlantVary = 'none' | 'turn' | 'size';

export const PLANT_VARY: readonly PlantVary[] = ['none', 'turn', 'size'];

/** The most a copy's height differs from its source, as a share of it. */
export const VARY_HEIGHT = 0.1;

const draw = (id: string, what: string): number => {
  const h = fnv1a();
  h.str(id);
  h.str(what);
  return parseInt(h.digest(), 36) >>> 0;
};

/** A seed for the plant `id`. */
export const plantSeed = (id: string): number => draw(id, 'seed');

/** A heading for the plant `id` (radians). */
export const plantTurn = (id: string): number => ((draw(id, 'turn') % 3600) / 3600) * 2 * Math.PI;

/** `p` (which already carries its own id) varied from the plant it copies. */
export const varyPlant = (p: Plant, vary: PlantVary): Plant => {
  if (vary === 'none') return p;
  const out: Plant = { ...p, seed: plantSeed(p.id), rotation: plantTurn(p.id) };
  if (vary === 'size') {
    const share = (draw(p.id, 'height') % 2001) / 1000 - 1;
    out.height = Math.max(1, Math.round((p.height * (1 + share * VARY_HEIGHT)) / 10) * 10);
  }
  return out;
};
