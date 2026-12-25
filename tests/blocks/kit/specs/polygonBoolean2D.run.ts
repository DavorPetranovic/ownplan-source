/**
 * The polygon-boolean-2d port call, and nothing else: lab hosts bundle this
 * file next to a candidate (design 5.9). One fixture pair (A, B) runs all four
 * ops; each op's Result is kept, so a refused op does not hide a wrong one.
 */
import { ok, type Result } from '@core/blocks/port';
import type { BoolOp, PolygonBoolean2D } from '@core/blocks/polygon-boolean-2d/port';
import type { MultiPoly } from '@core/geometry/polyTypes';

export interface PolyBoolIn {
  subject: MultiPoly;
  clip: MultiPoly;
}
export type PolyBoolOut = { readonly [K in BoolOp]: Result<MultiPoly, string> };

const OPS: readonly BoolOp[] = ['union', 'intersection', 'difference', 'xor'];

export const run = (adapter: PolygonBoolean2D, input: PolyBoolIn): Result<PolyBoolOut, string> => {
  const out = {} as Record<BoolOp, Result<MultiPoly, string>>;
  for (const op of OPS) out[op] = adapter.apply(op, input.subject, input.clip);
  return ok(out);
};
