/**
 * Block `terrain-tin-cdt` (design section 3.6, D19): the sync slot, with
 * cdt2d as its static production default, and `triangulateCdt`, the only CDT
 * call the app makes. Callers keep their own failure behaviour on `!r.ok` and
 * on a non-empty `added` (design 3.1 rule 6), and read the active adapter's
 * caps to decide whether they conform edges (`requiresConformedEdges`) and
 * filter hole interiors (`!dropsHoleInteriors`) themselves.
 */
import { createSyncSlot } from '../slot';
import { PORT, type Cdt2DInput, type ConstrainedDelaunay2D } from './port';
import { cdt2dAdapter } from './cdt2d';

export const terrainTinCdt = createSyncSlot<ConstrainedDelaunay2D>('terrain-tin-cdt', PORT, cdt2dAdapter);

/** The only CDT call the app makes. */
export const triangulateCdt = (input: Cdt2DInput) => {
  const r = terrainTinCdt.get().triangulate(input);
  if (!r.ok) terrainTinCdt.report(r);
  return r;
};
export { PORT as TERRAIN_TIN_CDT_PORT, EXTERIOR_MODES } from './port';
export type { Cdt2DCaps, Cdt2DInput, Cdt2DOutput, CdtReason, ConstrainedDelaunay2D } from './port';
