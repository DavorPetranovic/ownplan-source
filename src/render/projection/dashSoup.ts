/**
 * Dash an HLR segment soup (flat [x0,y0,x1,y1] runs) into clean dashed
 * linework. The projection generator returns an UNORDERED soup with real
 * duplicates (a 2π revolve's seam emits its start/end cross-sections twice),
 * so naive per-segment dashing — even phase-carried in buffer order — unions
 * out-of-phase twins into a near-solid line (dev-note round 3: "solid line
 * with occasional break"). Instead:
 *
 *  1. **Dedupe** coincident segments (unordered endpoint key, 0.01mm grid);
 *  2. **Reconnect** the soup into polyline chains by endpoint adjacency
 *     (occlusion gaps correctly break chains);
 *  3. Dash each chain with a continuous phase (`dashSegmentsAlongChain`, the
 *     same engine the plan's dashed edges use).
 *
 * Returns flat XYZ pairs (z=0) ready for a lineSegments position buffer; the
 * caller fast-paths solid/degenerate patterns.
 */
import { dashSegmentsAlongChain } from '@core/index';

type Pt = [number, number];

/** Quantized point key (0.01mm) — tolerant of float32 vertex noise. */
const pointKey = (x: number, y: number): string => `${Math.round(x * 100)},${Math.round(y * 100)}`;

export const dashSoup = (segments: Float32Array, pattern: number[]): number[] => {
  // 1. Collect + dedupe (drop zero-length and coincident twins).
  const segs: { a: Pt; b: Pt; used: boolean }[] = [];
  const seen = new Set<string>();
  for (let s = 0; s < segments.length / 4; s++) {
    const a: Pt = [segments[s * 4], segments[s * 4 + 1]];
    const b: Pt = [segments[s * 4 + 2], segments[s * 4 + 3]];
    const ka = pointKey(a[0], a[1]);
    const kb = pointKey(b[0], b[1]);
    if (ka === kb) continue; // zero-length
    const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
    if (seen.has(key)) continue;
    seen.add(key);
    segs.push({ a, b, used: false });
  }

  // 2. Endpoint adjacency → greedy chain walks. At a junction (3+ segments
  //    meeting) any continuation is fine — the dash rhythm flows into one of
  //    the branches and the others start fresh chains.
  const adj = new Map<string, number[]>();
  const link = (k: string, i: number) => {
    const bucket = adj.get(k);
    if (bucket) bucket.push(i);
    else adj.set(k, [i]);
  };
  segs.forEach((s, i) => {
    link(pointKey(s.a[0], s.a[1]), i);
    link(pointKey(s.b[0], s.b[1]), i);
  });

  const pts: number[] = [];
  for (let i = 0; i < segs.length; i++) {
    if (segs[i].used) continue;
    segs[i].used = true;
    const chain: Pt[] = [segs[i].a, segs[i].b];
    const extend = (atEnd: boolean) => {
      for (;;) {
        const tip = atEnd ? chain[chain.length - 1] : chain[0];
        const tipKey = pointKey(tip[0], tip[1]);
        const next = (adj.get(tipKey) ?? []).find((ci) => !segs[ci].used);
        if (next === undefined) return;
        const s = segs[next];
        s.used = true;
        const far: Pt = pointKey(s.a[0], s.a[1]) === tipKey ? s.b : s.a;
        if (atEnd) chain.push(far);
        else chain.unshift(far);
      }
    };
    extend(true);
    extend(false);

    // 3. Continuous dash along the reconnected chain.
    for (const [f, t] of dashSegmentsAlongChain(chain, pattern, 4096)) {
      pts.push(f[0], f[1], 0, t[0], t[1], 0);
    }
  }
  return pts;
};
