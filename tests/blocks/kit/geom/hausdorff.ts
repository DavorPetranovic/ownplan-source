/**
 * Symmetric Hausdorff distance between the boundaries of two MultiPolys,
 * for the differential report and metamorphic relations (design 5.3, 5.10).
 * Each boundary is sampled at its vertices and edge midpoints and measured
 * against the other's edges; exact for the vertex sets, a close upper-bound
 * proxy along edges. Call in a common local frame.
 */
import type { Vec2 } from '@core/geometry/vec2';
import type { MultiPoly } from '@core/geometry/polyTypes';
import { segmentsOf, pointSegDist, type Seg } from './segments';

const directed = (from: Seg[], to: Seg[]): number => {
  let worst = 0;
  const probe = (p: Vec2) => {
    let best = Infinity;
    for (const t of to) {
      const d = pointSegDist(p, t.a, t.b);
      if (d < best) {
        best = d;
        if (best <= worst) return; // cannot raise the max
      }
    }
    if (best > worst) worst = best;
  };
  for (const s of from) {
    probe(s.a);
    probe([(s.a[0] + s.b[0]) / 2, (s.a[1] + s.b[1]) / 2]);
  }
  return worst;
};

export const hausdorffMulti = (a: MultiPoly, b: MultiPoly): number => {
  const sa = segmentsOf(a);
  const sb = segmentsOf(b);
  if (sa.length === 0 && sb.length === 0) return 0;
  if (sa.length === 0 || sb.length === 0) return Infinity;
  return Math.max(directed(sa, sb), directed(sb, sa));
};
