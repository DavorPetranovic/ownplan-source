/**
 * The bodies beyond a section or an elevation, cut as its lines are: where the drawing hides what lies below the ground
 * (`belowGround: 'hidden'`), a filled surface ends at the ground line too. In an elevation what stands nearer than the
 * face goes on down to the ground at its own place (elevationEarth.ts).
 *
 * Pure module: no three.js, no React. Section frame (h, v, w).
 */
import type { Id, SceneModel, SectionLine } from '../types';
import type { SectionBody } from '../geometry/meshSection';
import { BEFORE, earthOfElevation, groundInDrawing, type ElevationEarth } from './elevationEarth';
import { sectionCropOf, sectionPlaneOf } from './sectionScene';
import { sectionEarth, type SectionEarth } from './underGround';

type P3 = [number, number, number];
type Poly = P3[];

/** The earth between two neighbouring corners: its edges from the lowest up, which no corner interrupts. */
interface Strip {
  h0: number;
  h1: number;
  top: number;
  edges: { at: number; v: number; slope: number }[];
}

const strips = new WeakMap<SectionEarth, Strip[]>();
const stripsOf = (earth: SectionEarth): Strip[] => {
  const hit = strips.get(earth);
  if (hit) return hit;
  const hs = [...new Set(earth.rings.flatMap((r) => r.map((p) => p[0])))].sort((a, b) => a - b);
  const index = new Map(hs.map((h, i) => [h, i]));
  const out: Strip[] = [];
  for (let i = 0; i + 1 < hs.length; i++) out.push({ h0: hs[i], h1: hs[i + 1], top: -Infinity, edges: [] });
  for (const ring of earth.rings)
    ring.forEach((p, i) => {
      const q = ring[(i + 1) % ring.length];
      const [a, b] = p[0] < q[0] ? [p, q] : [q, p];
      if (a[0] === b[0]) return;
      const slope = (b[1] - a[1]) / (b[0] - a[0]);
      for (let k = index.get(a[0])!; k < index.get(b[0])!; k++) {
        const v = a[1] + slope * (out[k].h0 - a[0]);
        out[k].edges.push({ at: out[k].h0, v, slope });
        out[k].top = Math.max(out[k].top, v, v + slope * (out[k].h1 - out[k].h0));
      }
    });
  for (const s of out) {
    const mid = (s.h1 - s.h0) / 2;
    s.edges.sort((a, b) => a.v + a.slope * mid - (b.v + b.slope * mid));
  }
  strips.set(earth, out);
  return out;
};

/** The part of a convex polygon where `f` is not negative. */
const kept = (poly: Poly, f: (p: P3) => number): Poly => {
  const d = poly.map(f);
  if (d.every((x) => x >= 0)) return poly;
  const out: Poly = [];
  poly.forEach((p, i) => {
    const j = (i + 1) % poly.length;
    const q = poly[j];
    if (d[i] >= 0) out.push(p);
    if ((d[i] > 0 && d[j] < 0) || (d[i] < 0 && d[j] > 0)) {
      const t = d[i] / (d[i] - d[j]);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t]);
    }
  });
  return out.length > 2 ? out : [];
};

/** A face narrower than this across the drawing (mm) is seen on its edge: below the top of the earth it is left out, for nothing of it shows. */
const EDGE_ON = 1e-3;

/** A convex polygon over the earth and in it. The polygon itself where the earth does not reach it. */
const split = (poly: Poly, earth: SectionEarth, over: (p: Poly) => void, under?: (p: Poly) => void): void => {
  const give = (to: ((p: Poly) => void) | undefined, p: Poly): void => {
    if (to && p.length) to(p);
  };
  const hs = poly.map((p) => p[0]);
  const [lo, hi, low] = [Math.min(...hs), Math.max(...hs), Math.min(...poly.map((p) => p[1]))];
  if (low >= earth.top) return over(poly);
  if (hi - lo < EDGE_ON) return;
  if (hi <= earth.hMin || lo >= earth.hMax) return over(poly);
  const all = stripsOf(earth);
  // The first strip the polygon reaches.
  let [from, end] = [0, all.length];
  while (from < end) {
    const mid = (from + end) >> 1;
    if (all[mid].h1 <= lo) from = mid + 1;
    else end = mid;
  }
  const between = (p: Poly, a: number, b: number): Poly => kept(a <= lo ? p : kept(p, (q) => q[0] - a), (q) => b - q[0]);
  // Neighbouring strips the polygon passes clear of stay one piece.
  let clear = -Infinity;
  for (let k = from; k < all.length && all[k].h0 < hi; k++) {
    const s = all[k];
    if (low >= s.top) continue;
    if (s.h0 > clear) give(over, between(poly, clear, s.h0));
    clear = s.h1;
    let rest = between(poly, s.h0, s.h1);
    let into = over;
    for (const e of s.edges) {
      if (!rest.length) break;
      const f = (p: P3): number => p[1] - e.v - e.slope * (p[0] - e.at);
      give(into, kept(rest, (p) => -f(p)));
      rest = kept(rest, f);
      into = into === over ? (p) => give(under, p) : over;
    }
    give(into, rest);
  }
  if (clear < hi) give(over, between(poly, clear, Infinity));
};

/** Longest side in plan (mm) over which the ground at its own place is read as a straight line, and the most halvings. */
const STEP = 250;
const MOST = 14;

/** The part of a polygon that stands over the ground at its own place. */
const overOwnGround = (poly: Poly, over: (p: P3) => number, out: (p: Poly) => void): void => {
  const halve = (t: Poly, left: number): void => {
    let [longest, at] = [0, 0];
    t.forEach((p, i) => {
      const q = t[(i + 1) % 3];
      const l = Math.hypot(p[0] - q[0], p[2] - q[2]);
      if (l > longest) [longest, at] = [l, i];
    });
    if (longest > STEP && left > 0) {
      const [a, b, c] = [t[at], t[(at + 1) % 3], t[(at + 2) % 3]];
      const m: P3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
      halve([a, m, c], left - 1);
      halve([m, b, c], left - 1);
      return;
    }
    const p = kept(t, over);
    if (p.length) out(p);
  };
  for (let i = 1; i + 1 < poly.length; i++) halve([poly[0], poly[i], poly[i + 1]], MOST);
};

/** The bodies of a section scene as its own view fills them: the same objects where nothing is hidden. */
export const sectionBodiesShown = (
  model: SceneModel,
  line: SectionLine,
  scene: { cuts: Parameters<typeof sectionEarth>[0]; bodies: readonly { solidId: Id; body: SectionBody }[]; below?: ElevationEarth },
): { solidId: Id; body: SectionBody }[] => {
  const { below } = scene;
  const earth = below ? earthOfElevation(below) : sectionEarth(scene.cuts);
  const plane = sectionPlaneOf(line);
  if (!earth || !plane) return scene.bodies.map(({ solidId, body }) => ({ solidId, body }));
  const ground = below ? groundInDrawing(model, plane) : null;
  const own = (p: P3): number => Math.min(1e4, p[1] - (ground?.(p[0], p[2]) ?? -Infinity) + BEFORE);
  return scene.bodies.map(({ solidId, body }) => {
    const { positions: p, indices: ix } = body;
    let reached = false;
    for (let i = 1; i < p.length && !reached; i += 3) reached = p[i] < earth.top;
    if (!reached) return { solidId, body };
    const face = below && !model.terrains[solidId] ? below.w - BEFORE : -Infinity;
    // A triangle left whole keeps its corners; the pieces of the others come after them.
    const more: number[] = [];
    const indices: number[] = [];
    const add = (poly: Poly): void => {
      const n = (p.length + more.length) / 3;
      for (const q of poly) more.push(q[0], q[1], q[2]);
      for (let i = 1; i + 1 < poly.length; i++) indices.push(n, n + i, n + i + 1);
    };
    for (let t = 0; t < ix.length; t += 3) {
      if (p[ix[t] * 3 + 1] >= earth.top && p[ix[t + 1] * 3 + 1] >= earth.top && p[ix[t + 2] * 3 + 1] >= earth.top) {
        indices.push(ix[t], ix[t + 1], ix[t + 2]);
        continue;
      }
      const tri = [ix[t], ix[t + 1], ix[t + 2]].map((i): P3 => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]]);
      const far = kept(tri, (q) => q[2] - face);
      if (far.length) split(far, earth, add);
      if (far === tri) continue;
      const near = kept(tri, (q) => face - q[2]);
      if (near.length) split(near, earth, add, (q) => overOwnGround(q, own, add));
    }
    const positions = new Float32Array(p.length + more.length);
    positions.set(p);
    positions.set(more, p.length);
    return { solidId, body: { positions, indices: new Uint32Array(indices) } };
  });
};

/** Points read along the drawing to find a terrain. */
const SAMPLES = 160;

/** Why a drawing has nothing to hide below the ground: a few words that fit a field, and the whole sentence. */
export interface NoGroundReason {
  short: string;
  full: string;
}

/**
 * Why a section or an elevation has nothing to hide below the ground, or null when it has: an elevation
 * needs a terrain where its ground line is read, a section one that it cuts and fills.
 */
export const noGroundReason = (model: SceneModel, line: SectionLine): NoGroundReason | null => {
  const plane = sectionPlaneOf(line);
  if (!plane) return null;
  const elevation = line.marker === 'elevation';
  const none: NoGroundReason = {
    short: 'No terrain',
    full: elevation ? 'No terrain where this elevation reads its ground line, so there is nothing to hide' : 'This section cuts no terrain, so there is nothing to hide',
  };
  const all = Object.values(model.terrains);
  const terrains = all.filter((t) => elevation || t.sectionDisplay?.poche !== 'none');
  if (!terrains.length) return all.length ? { short: 'Terrain: line', full: 'The terrain is drawn as a line in sections, without a fill, so it hides nothing' } : none;
  const ground = groundInDrawing(model, plane);
  const across = terrains.flatMap((t) => t.boundary.map(([x, y]) => (x - plane.origin[0]) * plane.h[0] + (y - plane.origin[1]) * plane.h[1]));
  const [h0, h1] = sectionCropOf(line)?.h ?? [Math.min(...across), Math.max(...across)];
  const w = elevation ? line.groundAt ?? 0 : 0;
  for (let i = 0; i <= SAMPLES; i++) if (ground(h0 + ((h1 - h0) * i) / SAMPLES, w) !== null) return null;
  return none;
};
