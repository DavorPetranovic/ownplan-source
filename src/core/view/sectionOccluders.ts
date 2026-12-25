/**
 * What stands in front in a section view: the triangles of the slab-clipped
 * bodies, indexed in a uniform (h, v) grid, for the lines core hides by itself
 * (opening lines, plants). Pure: section frame, no three.js.
 */
import type { Id } from '../types';
import type { SectionScene } from './sectionScene';

/** Grid cells per occluder triangle, about, and the most cells along one axis. */
const CELLS_PER_TRI = 0.5;
const MAX_CELLS_AXIS = 2048;

/**
 * The scene's occluder triangles, flat, with a uniform (h, v) grid over them.
 * Triangle t: corners in th/tv/tw [3t .. 3t+2], its bounds in tb [5t ..]
 * (hMin, hMax, vMin, vMax, wMin), its body in tBody. Body b: id ids[b],
 * bounds in bb [5b ..]. Cell (i, j) lists its triangles in
 * items[start[c] .. start[c + 1]], c = j * nh + i.
 */
export interface OccluderIndex {
  ids: Id[];
  bb: Float64Array;
  th: Float64Array;
  tv: Float64Array;
  tw: Float64Array;
  tb: Float64Array;
  tBody: Int32Array;
  h0: number;
  v0: number;
  ch: number;
  cv: number;
  nh: number;
  nv: number;
  start: Int32Array;
  items: Int32Array;
}

const indexCache = new WeakMap<SectionScene['bodies'], OccluderIndex>();

const clampCell = (x: number, n: number): number => (x < 0 ? 0 : x >= n ? n - 1 : x);

const buildIndex = (scene: Pick<SectionScene, 'bodies'>): OccluderIndex => {
  const ids = scene.bodies.map((b) => b.solidId);
  const bb = new Float64Array(ids.length * 5);
  let nTri = 0;
  for (const { body } of scene.bodies) nTri += Math.floor(body.indices.length / 3);
  const th = new Float64Array(nTri * 3);
  const tv = new Float64Array(nTri * 3);
  const tw = new Float64Array(nTri * 3);
  const tb = new Float64Array(nTri * 5);
  const tBody = new Int32Array(nTri);
  let H0 = Infinity;
  let H1 = -Infinity;
  let V0 = Infinity;
  let V1 = -Infinity;
  let t = 0;
  scene.bodies.forEach(({ body }, b) => {
    const P = body.positions;
    const I = body.indices;
    let hMin = Infinity;
    let hMax = -Infinity;
    let vMin = Infinity;
    let vMax = -Infinity;
    let wMin = Infinity;
    for (let i = 0; i < P.length; i += 3) {
      hMin = Math.min(hMin, P[i]);
      hMax = Math.max(hMax, P[i]);
      vMin = Math.min(vMin, P[i + 1]);
      vMax = Math.max(vMax, P[i + 1]);
      wMin = Math.min(wMin, P[i + 2]);
    }
    bb.set([hMin, hMax, vMin, vMax, wMin], b * 5);
    for (let k = 0; k + 2 < I.length; k += 3, t++) {
      for (let c = 0; c < 3; c++) {
        const p = I[k + c] * 3;
        th[t * 3 + c] = P[p];
        tv[t * 3 + c] = P[p + 1];
        tw[t * 3 + c] = P[p + 2];
      }
      const h = th.subarray(t * 3, t * 3 + 3);
      const v = tv.subarray(t * 3, t * 3 + 3);
      const w = tw.subarray(t * 3, t * 3 + 3);
      tb.set([Math.min(h[0], h[1], h[2]), Math.max(h[0], h[1], h[2]), Math.min(v[0], v[1], v[2]), Math.max(v[0], v[1], v[2]), Math.min(w[0], w[1], w[2])], t * 5);
      tBody[t] = b;
    }
    if (hMin <= hMax) {
      H0 = Math.min(H0, hMin);
      H1 = Math.max(H1, hMax);
      V0 = Math.min(V0, vMin);
      V1 = Math.max(V1, vMax);
    }
  });
  if (!(H0 <= H1)) {
    H0 = H1 = V0 = V1 = 0;
  }
  // Square-ish cells, about CELLS_PER_TRI per triangle.
  const spanH = Math.max(H1 - H0, 1);
  const spanV = Math.max(V1 - V0, 1);
  const cell = Math.sqrt((spanH * spanV) / Math.max(1, nTri * CELLS_PER_TRI));
  const nh = Math.min(MAX_CELLS_AXIS, Math.max(1, Math.ceil(spanH / cell)));
  const nv = Math.min(MAX_CELLS_AXIS, Math.max(1, Math.ceil(spanV / cell)));
  const ch = spanH / nh;
  const cv = spanV / nv;
  const cellRange = (tt: number): [number, number, number, number] => [
    clampCell(Math.floor((tb[tt * 5] - H0) / ch), nh),
    clampCell(Math.floor((tb[tt * 5 + 1] - H0) / ch), nh),
    clampCell(Math.floor((tb[tt * 5 + 2] - V0) / cv), nv),
    clampCell(Math.floor((tb[tt * 5 + 3] - V0) / cv), nv),
  ];
  // Two passes: count, then fill (compressed rows).
  const start = new Int32Array(nh * nv + 1);
  for (let tt = 0; tt < nTri; tt++) {
    const [i0, i1, j0, j1] = cellRange(tt);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) start[j * nh + i + 1]++;
  }
  for (let c = 0; c < nh * nv; c++) start[c + 1] += start[c];
  const items = new Int32Array(start[nh * nv]);
  const fill = start.slice(0, nh * nv);
  for (let tt = 0; tt < nTri; tt++) {
    const [i0, i1, j0, j1] = cellRange(tt);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) items[fill[j * nh + i]++] = tt;
  }
  return { ids, bb, th, tv, tw, tb, tBody, h0: H0, v0: V0, ch, cv, nh, nv, start, items };
};

/** The scene's occluder index (built once per set of bodies). */
export const occluderIndex = (scene: Pick<SectionScene, 'bodies'>): OccluderIndex => {
  let idx = indexCache.get(scene.bodies);
  if (!idx) {
    idx = buildIndex(scene);
    indexCache.set(scene.bodies, idx);
  }
  return idx;
};
