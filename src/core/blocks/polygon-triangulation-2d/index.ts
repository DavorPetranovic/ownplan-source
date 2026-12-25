/**
 * Block `polygon-triangulation-2d` (design section 3.6): the sync slot, with
 * earcut as its static production default, and `triangulateFlat`, the
 * drop-in for `earcut(flat, holeStarts, 2)` at every app call site.
 */
import { createSyncSlot } from '../slot';
import { PORT, type PolygonTriangulation2D } from './port';
import { earcutAdapter } from './earcut';

export const polygonTriangulation2D = createSyncSlot<PolygonTriangulation2D>('polygon-triangulation-2d', PORT, earcutAdapter);

/** Drop-in for `earcut(flat, holeStarts, 2)`. A library throw still propagates (today's behaviour). */
export const triangulateFlat = (flat: ArrayLike<number>, holeStarts: readonly number[]): ArrayLike<number> => {
  const r = polygonTriangulation2D.get().triangulate(flat, holeStarts);
  if (r.ok) return r.value;
  polygonTriangulation2D.report(r);
  throw new Error(r.detail ?? r.reason);
};
export { PORT as POLYGON_TRIANGULATION_2D_PORT } from './port';
export type { PolygonTriangulation2D, Triangulation2DCaps } from './port';
