/**
 * Block `polygon-boolean-2d` (design section 3.4): the sync slot, with
 * polygon-clipping as its static production default, and `polyBool`, the only
 * 2D boolean call the app makes. Callers keep their own failure behaviour on
 * `!r.ok` (design 3.1 rule 6).
 */
import { createSyncSlot } from '../slot';
import { PORT, type BoolOp, type PolygonBoolean2D } from './port';
import { polygonClipping } from './polygonClipping';
import type { MultiPoly } from '../../geometry/polyTypes';

export const polygonBoolean2D = createSyncSlot<PolygonBoolean2D>('polygon-boolean-2d', PORT, polygonClipping);

/** The only 2D boolean call the app makes. */
export const polyBool = (op: BoolOp, subject: MultiPoly, clip: MultiPoly) => {
  const r = polygonBoolean2D.get().apply(op, subject, clip);
  if (!r.ok) polygonBoolean2D.report(r);
  return r;
};
export { PORT as POLYGON_BOOLEAN_2D_PORT, BOOL_OPS } from './port';
export type { BoolOp, PolygonBoolean2D, PolygonBoolean2DCaps } from './port';
