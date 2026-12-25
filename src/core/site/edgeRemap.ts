/**
 * Keep per-edge setbacks on their edges when a terrain boundary is rewritten
 * wholesale (v93, gap G27), as the Add/Subtract region boolean does. The
 * setbacks are keyed by edge index, so a new ring would otherwise shift them
 * onto whichever edges now hold those indices.
 *
 * Each new edge takes the setback of the old edge it lies on: both of its
 * endpoints within `tol` of that old segment (collinear and overlapping). An
 * edge lying on no old edge (the drawn part of the reshape) gets none.
 *
 * Pure and dependency-light so the region boolean can call it without pulling
 * in the section pipeline.
 */
import type { Terrain, SiteEdgeSetback } from '../types';

type P = readonly [number, number] | readonly [number, number, number];

const distToSegment = (p: P, a: P, b: P): number => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const s = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - (a[0] + dx * s), p[1] - (a[1] + dy * s));
};

/**
 * Remap `t.envelope.edges` from `oldBoundary` onto the terrain's current
 * boundary. Call after the boundary is replaced. No-op without setbacks.
 */
export const envelopeAfterBoundaryRewrite = (t: Terrain, oldBoundary: readonly P[], tol = 1): void => {
  const old = t.envelope?.edges;
  if (!t.envelope || !old || !old.some((e) => e)) return;
  const nb = t.boundary;
  const n = oldBoundary.length;
  const next: (SiteEdgeSetback | null)[] = nb.map((a, i) => {
    const b = nb[(i + 1) % nb.length];
    for (let j = 0; j < n; j++) {
      const s = old[j];
      if (!s) continue;
      const oa = oldBoundary[j];
      const ob = oldBoundary[(j + 1) % n];
      if (distToSegment(a, oa, ob) <= tol && distToSegment(b, oa, ob) <= tol) return { ...s };
    }
    return null;
  });
  if (next.some((e) => e)) t.envelope.edges = next;
  else delete t.envelope.edges;
  if (t.envelope.maxHeight == null && !t.envelope.edges) delete t.envelope;
};
