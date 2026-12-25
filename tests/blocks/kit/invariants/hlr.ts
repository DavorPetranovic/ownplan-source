/**
 * hidden-line-projection invariants (design section 5.5), against the
 * custom:exact-hlr@1 oracle (oracles/exactHlr.ts). Plan mode, stride 4.
 *
 * must
 * - `stride`, `finite`: the output is whole plan segments of finite numbers;
 * - `no-zero-length`: no segment shorter than 1e-6 mm (the port drops them);
 * - `in-view`: every endpoint inside the plan box of the input, grown by tol;
 * - `on-mesh-edge`: every sampled output point lies within tol of the plan of
 *   a mesh edge or of a triangle-triangle intersection segment (provenance);
 * - `sound-visibility`: no sampled output point is surely hidden (every
 *   possible feature edge through it is hidden there with margin);
 * - `sound-features`: at most 0.5 % of the sampled output length lies only on
 *   edges that are surely not feature edges (a drawn triangulation diagonal);
 * - `complete`: at least 99.5 % of the surely visible length of the surely
 *   featured edges is covered by the output within tol;
 * - `heights` (stride 6, the plan3d modes): every sampled output point's height
 *   matches a feature edge that explains it (within tol, plus the edge's
 *   slope times tol);
 * contract (only when the caller passes `hidden`: caps.hiddenEdges and a request for it)
 * - `hidden:*`: the hidden segments are whole and finite, lie on mesh edges,
 *   no sample of them is surely visible (`hidden:sound-visibility`), at most
 *   0.5 % of their length lies only on surely non-feature edges, and they cover
 *   at least 99.5 % of the surely hidden length of the surely featured edges
 *   (`hidden:complete`); with heights for stride 6;
 * report
 * - `overlap-ratio`: output length drawn twice or more (two collinear segments
 *   within tol), the catalog's duplicate ratio;
 * - counts and the oracle's own numbers.
 *
 * The plan3d modes are judged on their plan coordinates as plan mode is, plus
 * `heights`; plan3d-below is judged by the caller on the model turned 180 deg
 * about X (specs/hiddenLine.ts), which is the view from below.
 *
 * Samples are stratified along segments and intervals, spread in proportion to
 * length under a fixed budget, each at a seeded random point of its stratum
 * (`jitter`): midpoints alone never see a gap or an overshoot shorter than
 * half a stratum, so an engine that leaves every line 5 % short at both ends
 * would pass `complete` on scenes with many short edges. Every measure is in
 * the oracle's local frame.
 */
import type { MeshData } from '@core/mesh/extrude';
import type { InvariantResult } from '../port-spec';
import { mulberry32, type Rng } from '../prng';
import { buildScene, complement, hiddenIntervals, inIntervals, TriGrid, type HlrScene, type Interval, type SceneEdge } from '../oracles/exactHlr';

export interface HlrCheckInput {
  meshes: readonly MeshData[];
  visible: Float32Array;
  stride: number;
  /** The stride the mode asks for: 4 plan (default), 6 the plan3d modes (segments with heights). */
  want?: 4 | 6;
  tol: number;
  caps: { creaseAngleDeg?: number; intersectionEdges?: boolean };
  /** Output samples and completeness samples, each. */
  samples: number;
  /** Hidden segments to judge (contract level): pass them only when the adapter claims hiddenEdges and was asked. */
  hidden?: Float32Array;
}

/** Plan segments (stride 4) and, for stride 6, the two endpoint heights per segment. */
const splitStride = (a: Float32Array, stride: number): { plan: Float32Array; z: Float32Array | null } => {
  if (stride !== 6) return { plan: a, z: null };
  const n = Math.floor(a.length / 6);
  const plan = new Float32Array(4 * n);
  const z = new Float32Array(2 * n);
  for (let i = 0; i < n; i++) {
    plan.set([a[6 * i], a[6 * i + 1], a[6 * i + 3], a[6 * i + 4]], 4 * i);
    z[2 * i] = a[6 * i + 2];
    z[2 * i + 1] = a[6 * i + 5];
  }
  return { plan, z };
};

/** 2D segments with a grid, for nearest queries. */
export class SegIndex {
  readonly grid: TriGrid;
  constructor(
    readonly seg: Float64Array, // x0 y0 x1 y1 per segment, local frame
    box: { minX: number; minY: number; maxX: number; maxY: number },
    pad: number,
  ) {
    const n = seg.length / 4;
    this.grid = new TriGrid(box.minX - pad, box.minY - pad, box.maxX + pad, box.maxY + pad, Math.max(1, n));
    for (let i = 0; i < n; i++) {
      const [a, b, c, d] = [seg[4 * i], seg[4 * i + 1], seg[4 * i + 2], seg[4 * i + 3]];
      this.grid.insert(i, Math.min(a, c) - pad, Math.min(b, d) - pad, Math.max(a, c) + pad, Math.max(b, d) + pad);
    }
  }
  /** Each segment index within r of p, with its parameter (0..1) and distance. */
  near(px: number, py: number, r: number, cb: (i: number, t: number, d: number) => void): void {
    const seen = new Set<number>();
    this.grid.query(px - r, py - r, px + r, py + r, (i) => {
      if (seen.has(i)) return;
      seen.add(i);
      const s = this.seg;
      const ax = s[4 * i], ay = s[4 * i + 1], dx = s[4 * i + 2] - ax, dy = s[4 * i + 3] - ay;
      const l2 = dx * dx + dy * dy;
      let t = l2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
      if (d <= r) cb(i, t, d);
    });
  }
}

const segLen = (s: Float64Array, i: number): number => Math.hypot(s[4 * i + 2] - s[4 * i], s[4 * i + 3] - s[4 * i + 1]);

/** Interior sample points along pieces of total length L under a budget: each piece gets max(1, round(len / step)). */
const samplesAlong = (lengths: readonly number[], budget: number): number[] => {
  const total = lengths.reduce((a, b) => a + b, 0);
  const step = total / Math.max(1, budget);
  return lengths.map((l) => (l <= 0 ? 0 : Math.max(1, Math.min(64, Math.round(l / Math.max(step, 1e-300))))));
};

/** Position of sample j of k along a piece: a seeded point inside stratum j (never exactly at an end). */
const jitter = (rnd: Rng, j: number, k: number): number => (j + Math.min(1 - 1e-6, Math.max(1e-6, rnd()))) / k;

export interface HlrCheckResult {
  invariants: InvariantResult[];
  scene: HlrScene;
}

export const checkHlr = (x: HlrCheckInput): HlrCheckResult => {
  const res: InvariantResult[] = [];
  const tol = x.tol;
  const scene = buildScene(x.meshes, { creaseAngleDeg: x.caps.creaseAngleDeg ?? 50, intersectionEdges: x.caps.intersectionEdges !== false, tol });
  const [ox, oy, oz] = scene.origin;
  const want = x.want ?? 4;

  // ---- structure ----
  res.push({ name: 'stride', level: 'must', ok: x.stride === want && x.visible.length % want === 0, measured: `${x.stride}/${x.visible.length}`, limit: `stride ${want}, whole segments` });
  let nonFinite = 0;
  for (let i = 0; i < x.visible.length; i++) if (!Number.isFinite(x.visible[i])) nonFinite++;
  res.push({ name: 'finite', level: 'must', ok: nonFinite === 0, measured: nonFinite, limit: 0 });
  if (x.stride !== want) return { invariants: res, scene };
  const { plan: v, z: heights } = splitStride(x.visible, want);
  const n = Math.floor(v.length / 4);
  const seg = new Float64Array(4 * n);
  for (let i = 0; i < 4 * n; i++) seg[i] = v[i] - (i % 2 === 0 ? ox : oy);
  let zeroLen = 0;
  let outside = 0;
  const b = scene.bbox;
  for (let i = 0; i < n; i++) {
    if (!(segLen(seg, i) >= 1e-6)) zeroLen++;
    for (const k of [0, 2]) {
      const px = seg[4 * i + k], py = seg[4 * i + k + 1];
      if (!(px >= b.minX - tol && px <= b.maxX + tol && py >= b.minY - tol && py <= b.maxY + tol)) outside++;
    }
  }
  res.push({ name: 'no-zero-length', level: 'must', ok: zeroLen === 0, measured: zeroLen, limit: '0 segments < 1e-6 mm' });
  res.push({ name: 'in-view', level: 'must', ok: outside === 0, measured: outside, limit: '0 endpoints outside the input plan box + tol' });
  if (nonFinite) return { invariants: res, scene };

  // ---- indices over the oracle's edges ----
  const pad = 2 * tol;
  const meshSeg = new Float64Array(4 * scene.meshEdges.length);
  scene.meshEdges.forEach(([p, q], i) => {
    meshSeg.set([scene.P[3 * p], scene.P[3 * p + 1], scene.P[3 * q], scene.P[3 * q + 1]], 4 * i);
  });
  const intersections = scene.edges.filter((e) => e.kind === 'intersection');
  const meshIdx = new SegIndex(meshSeg, b, pad);
  const featureEdges = scene.edges; // every edge kept by buildScene is a possible feature
  const featSeg = new Float64Array(4 * featureEdges.length);
  featureEdges.forEach((e, i) => featSeg.set([e.A[0], e.A[1], e.B[0], e.B[1]], 4 * i));
  const featIdx = new SegIndex(featSeg, b, pad);
  const interSeg = new Float64Array(4 * intersections.length);
  intersections.forEach((e, i) => interSeg.set([e.A[0], e.A[1], e.B[0], e.B[1]], 4 * i));
  const interIdx = new SegIndex(interSeg, b, pad);

  // Lazily computed occlusion per feature edge and reading.
  const T = scene.tri.length / 3;
  const stamp = new Int32Array(T).fill(-1);
  let mark = 0;
  const cache = new Map<string, Interval[]>();
  const hiddenOf = (k: number, variant: 'sure' | 'maybe'): Interval[] => {
    const key = `${variant}${k}`;
    let h = cache.get(key);
    if (!h) cache.set(key, (h = hiddenIntervals(scene, featureEdges[k], variant, stamp, mark++)));
    return h;
  };
  /** Does local height zl match feature edge k at parameter t? Tol plus the edge's slope times tol, both doubled. */
  const heightMatches = (k: number, t: number, zl: number): boolean => {
    const e = featureEdges[k];
    const dz = e.B[2] - e.A[2];
    const lp = Math.hypot(e.B[0] - e.A[0], e.B[1] - e.A[1]);
    return Math.abs(e.A[2] + t * dz - zl) <= 2 * tol + (2 * tol * Math.abs(dz)) / Math.max(lp, tol);
  };

  // ---- soundness and provenance: samples on the output ----
  const outLens = Array.from({ length: n }, (_, i) => segLen(seg, i));
  const perSeg = samplesAlong(outLens, x.samples);
  let sampled = 0;
  let offEdge = 0;
  let hiddenSamples = 0;
  let nonFeatureLen = 0;
  let sampledLen = 0;
  let overlapLen = 0;
  let badHeights = 0;
  const firstBad: { off?: string; hidden?: string; nonFeature?: string; height?: string } = {};
  const fmt = (px: number, py: number) => `(${(px + ox).toFixed(3)}, ${(py + oy).toFixed(3)})`;
  const outIdx = new SegIndex(seg, b, pad);
  const rndOut = mulberry32(0x41c64e6d); // own streams: output samples and completeness samples never shift each other
  for (let i = 0; i < n; i++) {
    const k = perSeg[i];
    if (!k) continue;
    const ax = seg[4 * i], ay = seg[4 * i + 1], dx = seg[4 * i + 2] - ax, dy = seg[4 * i + 3] - ay;
    const w = outLens[i] / k;
    const dirx = dx / (outLens[i] || 1), diry = dy / (outLens[i] || 1);
    for (let j = 0; j < k; j++) {
      const f = jitter(rndOut, j, k);
      const px = ax + f * dx, py = ay + f * dy;
      sampled++;
      sampledLen += w;
      // Feature explanation: some possible feature edge through p, not surely hidden there (at p's height, stride 6).
      let nearFeature = false;
      let explained = false;
      const zl = heights ? heights[2 * i] + f * (heights[2 * i + 1] - heights[2 * i]) - oz : 0;
      let zOk = !heights;
      featIdx.near(px, py, tol, (e, t) => {
        if (explained && zOk) return;
        nearFeature = true;
        if (inIntervals(hiddenOf(e, 'sure'), t)) return;
        explained = true;
        if (!zOk && heightMatches(e, t, zl)) zOk = true;
      });
      if (explained && !zOk) {
        badHeights++;
        firstBad.height ??= `segment ${i} at ${fmt(px, py)}, height ${(zl + oz).toFixed(3)}`;
      }
      if (!explained && !nearFeature) {
        let onMesh = false;
        meshIdx.near(px, py, tol, () => (onMesh = true));
        if (!onMesh) interIdx.near(px, py, tol, () => (onMesh = true));
        if (!onMesh) {
          offEdge++;
          firstBad.off ??= `segment ${i} at ${fmt(px, py)}`;
        } else {
          nonFeatureLen += w;
          firstBad.nonFeature ??= `segment ${i} at ${fmt(px, py)}`;
        }
      } else if (!explained) {
        hiddenSamples++;
        firstBad.hidden ??= `segment ${i} at ${fmt(px, py)}`;
      }
      // Overlap: another output segment, parallel, within tol of p.
      let twice = false;
      outIdx.near(px, py, tol, (o) => {
        if (o === i || twice) return;
        const L = segLen(seg, o) || 1;
        const ux = (seg[4 * o + 2] - seg[4 * o]) / L, uy = (seg[4 * o + 3] - seg[4 * o + 1]) / L;
        if (Math.abs(ux * diry - uy * dirx) < 1e-3) twice = true;
      });
      if (twice) overlapLen += w;
    }
  }
  res.push({ name: 'on-mesh-edge', level: 'must', ok: offEdge === 0, measured: offEdge, limit: `0 of ${sampled} samples off every mesh edge`, ...(firstBad.off ? { detail: firstBad.off } : {}) });
  res.push({ name: 'sound-visibility', level: 'must', ok: hiddenSamples === 0, measured: hiddenSamples, limit: `0 of ${sampled} samples surely hidden`, ...(firstBad.hidden ? { detail: firstBad.hidden } : {}) });
  const nfRatio = sampledLen > 0 ? nonFeatureLen / sampledLen : 0;
  res.push({ name: 'sound-features', level: 'must', ok: nfRatio <= 0.005, measured: Number(nfRatio.toFixed(6)), limit: 0.005, ...(firstBad.nonFeature ? { detail: firstBad.nonFeature } : {}) });
  if (heights) res.push({ name: 'heights', level: 'must', ok: badHeights === 0, measured: badHeights, limit: `0 of ${sampled} samples off the height of every edge that explains them`, ...(firstBad.height ? { detail: firstBad.height } : {}) });
  res.push({ name: 'overlap-ratio', level: 'report', ok: true, measured: Number((sampledLen > 0 ? overlapLen / sampledLen : 0).toFixed(6)) });

  // ---- completeness: samples on the surely visible parts of surely featured edges ----
  const sure: { e: SceneEdge; k: number; vis: Interval[]; len: number }[] = [];
  featureEdges.forEach((e, k) => {
    if (!e.sure) return;
    if (e.kind === 'intersection' && x.caps.intersectionEdges === false) return;
    const L2 = Math.hypot(e.B[0] - e.A[0], e.B[1] - e.A[1]);
    if (L2 < 4 * tol) return;
    const vis = complement(hiddenOf(k, 'maybe'));
    const len = vis.reduce((s, [a, c]) => s + (c - a) * L2, 0);
    if (len > 0) sure.push({ e, k, vis, len });
  });
  const totalVisible = sure.reduce((s, q) => s + q.len, 0);
  const budget = samplesAlong(
    sure.flatMap((q) => q.vis.map(([a, c]) => (c - a) * Math.hypot(q.e.B[0] - q.e.A[0], q.e.B[1] - q.e.A[1]))),
    x.samples,
  );
  let bi = 0;
  let covered = 0;
  let checkedLen = 0;
  let firstMiss: string | undefined;
  const rndComp = mulberry32(0x3039);
  // A whole line left out is wrong however small its share of the drawing (a 12 mm ring segment of a 256-slice
  // lathe is 0.39 %, inside the 0.5 % budget): each surely visible stretch of at least lineMin must be drawn at one
  // of its quartile points at least (an engine whose occlusion ends differ within tolerance still covers the middle).
  const lineMin = Math.max(1, 64 * tol);
  let linesJudged = 0;
  let linesMissed = 0;
  let firstLine: string | undefined;
  for (const q of sure) {
    const dx = q.e.B[0] - q.e.A[0], dy = q.e.B[1] - q.e.A[1];
    const L2 = Math.hypot(dx, dy);
    for (const [a, c] of q.vis) {
      const k = budget[bi++];
      if ((c - a) * L2 >= lineMin) {
        linesJudged++;
        let any = false;
        for (const f of [0.25, 0.5, 0.75]) if (!any) outIdx.near(q.e.A[0] + (a + f * (c - a)) * dx, q.e.A[1] + (a + f * (c - a)) * dy, tol, () => (any = true));
        if (!any) {
          linesMissed++;
          firstLine ??= `${q.e.kind} edge ${fmt(q.e.A[0] + a * dx, q.e.A[1] + a * dy)} to ${fmt(q.e.A[0] + c * dx, q.e.A[1] + c * dy)}, ${((c - a) * L2).toFixed(3)} mm`;
        }
      }
      if (!k) continue;
      const w = ((c - a) * L2) / k;
      for (let j = 0; j < k; j++) {
        const s = a + jitter(rndComp, j, k) * (c - a);
        const px = q.e.A[0] + s * dx, py = q.e.A[1] + s * dy;
        let hit = false;
        outIdx.near(px, py, tol, () => (hit = true));
        checkedLen += w;
        if (hit) covered += w;
        else firstMiss ??= `${q.e.kind} edge at ${fmt(px, py)}`;
      }
    }
  }
  const ratio = checkedLen > 0 ? covered / checkedLen : 1;
  res.push({ name: 'complete', level: 'must', ok: ratio >= 0.995, measured: Number(ratio.toFixed(6)), limit: 0.995, ...(firstMiss ? { detail: firstMiss } : {}) });
  res.push({ name: 'complete-lines', level: 'must', ok: linesMissed === 0, measured: linesMissed, limit: `0 of ${linesJudged} surely visible stretches >= ${lineMin.toPrecision(3)} mm left out`, ...(firstLine ? { detail: firstLine } : {}) });

  // ---- hidden segments (contract: the caller passes them only when hiddenEdges is claimed and was asked for) ----
  if (x.hidden) {
    const h = x.hidden;
    const contract = (name: string, ok: boolean, measured: number | string, limit: number | string, detail?: string): InvariantResult => ({ name, level: 'contract', ok, measured, limit, ...(detail ? { detail } : {}) });
    let hNonFinite = 0;
    for (let i = 0; i < h.length; i++) if (!Number.isFinite(h[i])) hNonFinite++;
    const whole = h.length % want === 0;
    res.push(contract('hidden:stride', whole, `${want}/${h.length}`, `stride ${want}, whole segments`));
    res.push(contract('hidden:finite', hNonFinite === 0, hNonFinite, 0));
    if (whole && !hNonFinite) {
      const { plan: hp, z: hz } = splitStride(h, want);
      const hn = hp.length / 4;
      const hs = new Float64Array(4 * hn);
      for (let i = 0; i < 4 * hn; i++) hs[i] = hp[i] - (i % 2 === 0 ? ox : oy);
      let hZero = 0;
      let hOut = 0;
      for (let i = 0; i < hn; i++) {
        if (!(segLen(hs, i) >= 1e-6)) hZero++;
        for (const k of [0, 2]) {
          const px = hs[4 * i + k], py = hs[4 * i + k + 1];
          if (!(px >= b.minX - tol && px <= b.maxX + tol && py >= b.minY - tol && py <= b.maxY + tol)) hOut++;
        }
      }
      res.push(contract('hidden:no-zero-length', hZero === 0, hZero, '0 segments < 1e-6 mm'));
      res.push(contract('hidden:in-view', hOut === 0, hOut, '0 endpoints outside the input plan box + tol'));
      // Soundness: a hidden sample must lie on a possible feature edge that may be hidden there (not surely visible).
      const hLens = Array.from({ length: hn }, (_, i) => segLen(hs, i));
      const hPer = samplesAlong(hLens, x.samples);
      const rndHid = mulberry32(0x2545f491);
      let hSampled = 0, hOff = 0, hVisible = 0, hBadZ = 0, hNonFeat = 0, hLen = 0;
      const hBad: { off?: string; visible?: string; nonFeature?: string; height?: string } = {};
      for (let i = 0; i < hn; i++) {
        const k = hPer[i];
        if (!k) continue;
        const ax = hs[4 * i], ay = hs[4 * i + 1], dx = hs[4 * i + 2] - ax, dy = hs[4 * i + 3] - ay;
        const w = hLens[i] / k;
        for (let j = 0; j < k; j++) {
          const f = jitter(rndHid, j, k);
          const px = ax + f * dx, py = ay + f * dy;
          hSampled++;
          hLen += w;
          const zl = hz ? hz[2 * i] + f * (hz[2 * i + 1] - hz[2 * i]) - oz : 0;
          let nearFeature = false;
          let explained = false;
          let zOk = !hz;
          featIdx.near(px, py, tol, (e, t) => {
            if (explained && zOk) return;
            nearFeature = true;
            if (!inIntervals(hiddenOf(e, 'maybe'), t)) return;
            explained = true;
            if (!zOk && heightMatches(e, t, zl)) zOk = true;
          });
          if (!nearFeature) {
            let onMesh = false;
            meshIdx.near(px, py, tol, () => (onMesh = true));
            if (!onMesh) interIdx.near(px, py, tol, () => (onMesh = true));
            if (!onMesh) {
              hOff++;
              hBad.off ??= `segment ${i} at ${fmt(px, py)}`;
            } else {
              hNonFeat += w;
              hBad.nonFeature ??= `segment ${i} at ${fmt(px, py)}`;
            }
          } else if (!explained) {
            hVisible++;
            hBad.visible ??= `segment ${i} at ${fmt(px, py)}`;
          } else if (!zOk) {
            hBadZ++;
            hBad.height ??= `segment ${i} at ${fmt(px, py)}, height ${(zl + oz).toFixed(3)}`;
          }
        }
      }
      res.push(contract('hidden:on-mesh-edge', hOff === 0, hOff, `0 of ${hSampled} samples off every mesh edge`, hBad.off));
      res.push(contract('hidden:sound-visibility', hVisible === 0, hVisible, `0 of ${hSampled} samples surely visible`, hBad.visible));
      const hNf = hLen > 0 ? hNonFeat / hLen : 0;
      res.push(contract('hidden:sound-features', hNf <= 0.005, Number(hNf.toFixed(6)), 0.005, hBad.nonFeature));
      if (hz) res.push(contract('hidden:heights', hBadZ === 0, hBadZ, `0 of ${hSampled} samples off the height of every edge that explains them`, hBad.height));
      // Completeness: the surely hidden parts of the surely featured edges are covered.
      const hIdx = new SegIndex(hs, b, pad);
      const sureHidden: { e: SceneEdge; iv: Interval[] }[] = [];
      featureEdges.forEach((e, k) => {
        if (!e.sure) return;
        if (e.kind === 'intersection' && x.caps.intersectionEdges === false) return;
        if (Math.hypot(e.B[0] - e.A[0], e.B[1] - e.A[1]) < 4 * tol) return;
        const iv = hiddenOf(k, 'sure');
        if (iv.some(([a, c]) => c > a)) sureHidden.push({ e, iv });
      });
      const hBudget = samplesAlong(
        sureHidden.flatMap((q) => q.iv.map(([a, c]) => (c - a) * Math.hypot(q.e.B[0] - q.e.A[0], q.e.B[1] - q.e.A[1]))),
        x.samples,
      );
      const rndHidComp = mulberry32(0x6c078965);
      let hbi = 0, hCovered = 0, hChecked = 0;
      let hMiss: string | undefined;
      for (const q of sureHidden) {
        const dx = q.e.B[0] - q.e.A[0], dy = q.e.B[1] - q.e.A[1];
        const L2 = Math.hypot(dx, dy);
        for (const [a, c] of q.iv) {
          const k = hBudget[hbi++];
          if (!k) continue;
          const w = ((c - a) * L2) / k;
          for (let j = 0; j < k; j++) {
            const s = a + jitter(rndHidComp, j, k) * (c - a);
            const px = q.e.A[0] + s * dx, py = q.e.A[1] + s * dy;
            let hit = false;
            hIdx.near(px, py, tol, () => (hit = true));
            hChecked += w;
            if (hit) hCovered += w;
            else hMiss ??= `${q.e.kind} edge at ${fmt(px, py)}`;
          }
        }
      }
      const hRatio = hChecked > 0 ? hCovered / hChecked : 1;
      res.push(contract('hidden:complete', hRatio >= 0.995, Number(hRatio.toFixed(6)), 0.995, hMiss));
      res.push({ name: 'hidden:oracle', level: 'report', ok: true, measured: `${hn} hidden segments; ${sureHidden.length} sure-hidden edges, ${hChecked.toFixed(3)} mm sure-hidden length judged` });
    }
  }

  res.push({
    name: 'oracle',
    level: 'report',
    ok: true,
    measured: `${n} segments; ${scene.stats.triangles} tris (${scene.stats.degenerate} degenerate), ${featureEdges.length} possible feature edges (${intersections.length} intersections), ${sure.length} sure-visible, ${totalVisible.toFixed(3)} mm sure-visible length`,
  });
  return { invariants: res, scene };
};
