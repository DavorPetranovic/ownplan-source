/**
 * What a section hides behind the earth it cuts: a drawing of what stands beyond the plane (a column, a post, a
 * tree trunk, a pane of glass) stops at the ground line. The earth reaches down from each cut terrain's line without
 * an end, however deep its fill is drawn, less the space the floors of the building clear above them (a basement the
 * plane goes through shows what stands in it). A terrain drawn as a line only hides nothing, and an elevation cuts none:
 * what it hides under its ground line is in elevationEarth.ts.
 *
 * Pure module: no three.js, no React.
 */
import type { Vec2 } from '../geometry/vec2';
import type { MultiPoly } from '../geometry/polyTypes';
import { polyBool } from '../blocks/polygon-boolean-2d';

/** The part of a section cut this reads. */
interface GroundCut {
  chains: Vec2[][];
  open?: boolean;
  /** The cut belongs to a terrain. */
  earth?: boolean;
  groundClip?: MultiPoly;
}
type Segment = [Vec2, Vec2];

/** How far down the earth reaches (mm): under any drawing. */
const DEEP = 1e7;
/** Pieces shorter than this (mm) are left out. */
const LEAST = 0.01;
const COLUMNS = 256;
/** A line this close to the side edge of the earth (mm) lies on it: the terrain ends there, and its own edge is no line of the drawing. */
const SIDE = 0.5;
/** How far inside the earth such a line is tested (mm). */
const INSIDE = 0.01;

interface Edge {
  a: Vec2;
  b: Vec2;
}
/** The earth as rings, and their edges sorted into columns across the drawing, so that a line meets only the edges near it. */
export interface SectionEarth {
  rings: Vec2[][];
  hMin: number;
  hMax: number;
  top: number;
  columns: Edge[][];
  /** Where each cut terrain ends: across, and which way its earth lies. */
  sides: { h: number; into: 1 | -1 }[];
}

const earths = new WeakMap<readonly GroundCut[], SectionEarth | null>();

const columnOf = (e: Pick<SectionEarth, 'hMin' | 'hMax'>, h: number): number =>
  Math.max(0, Math.min(COLUMNS - 1, Math.floor(((h - e.hMin) / (e.hMax - e.hMin || 1)) * COLUMNS)));

/** The earth of a section's cuts, or null when it cuts no ground. Kept per list of cuts. */
export const sectionEarth = (cuts: readonly GroundCut[]): SectionEarth | null => {
  const hit = earths.get(cuts);
  if (hit !== undefined) return hit;
  const rings: Vec2[][] = [];
  const sides: SectionEarth['sides'] = [];
  for (const cut of cuts) {
    if (!cut.earth || cut.open) continue;
    const own = cut.chains
      .filter((c) => c.length > 1 && Math.abs(c[c.length - 1][0] - c[0][0]) > 1e-6)
      .map((c): Vec2[] => [...c, [c[c.length - 1][0], -DEEP], [c[0][0], -DEEP]]);
    if (!own.length) continue;
    // The two last corners of a ring are the ones under the ends of its chain.
    for (const c of own) {
      const [a, b] = [c[c.length - 1][0], c[c.length - 2][0]];
      sides.push({ h: Math.min(a, b), into: 1 }, { h: Math.max(a, b), into: -1 });
    }
    const r = cut.groundClip?.length ? polyBool('difference', own.map((outer) => ({ outer, holes: [] })), cut.groundClip) : null;
    // The clip shapes are open upward, so what is left has no holes; a failed boolean keeps the whole earth.
    if (r?.ok) rings.push(...r.value.map((p) => p.outer.map((q): Vec2 => [q[0], q[1]])));
    else rings.push(...own);
  }
  let out: SectionEarth | null = null;
  if (rings.length) {
    let hMin = Infinity;
    let hMax = -Infinity;
    let top = -Infinity;
    for (const ring of rings)
      for (const [h, v] of ring) {
        hMin = Math.min(hMin, h);
        hMax = Math.max(hMax, h);
        top = Math.max(top, v);
      }
    const columns: Edge[][] = Array.from({ length: COLUMNS }, () => []);
    out = { rings, hMin, hMax, top, columns, sides };
    for (const ring of rings)
      for (let i = 0; i < ring.length; i++) {
        const edge = { a: ring[i], b: ring[(i + 1) % ring.length] };
        const last = columnOf(out, Math.max(edge.a[0], edge.b[0]));
        for (let k = columnOf(out, Math.min(edge.a[0], edge.b[0])); k <= last; k++) columns[k].push(edge);
      }
  }
  earths.set(cuts, out);
  return out;
};

/** Whether a point lies in the earth: an odd number of edges stands over it. */
const inEarth = (e: SectionEarth, [h, v]: Vec2): boolean => {
  if (h < e.hMin || h > e.hMax || v > e.top) return false;
  let inside = false;
  for (const { a, b } of e.columns[columnOf(e, h)])
    if (a[0] > h !== b[0] > h && a[1] + ((b[1] - a[1]) * (h - a[0])) / (b[0] - a[0]) > v) inside = !inside;
  return inside;
};

/** The parts of drawn lines that stand clear of the earth. The same list when there is none. */
export const aboveGround = (segments: Segment[], earth: SectionEarth | null): Segment[] => {
  if (!earth) return segments;
  const out: Segment[] = [];
  for (const s of segments) {
    // A line on the side edge of the earth is tested just inside it: on the edge itself it is neither in nor out.
    const side = earth.sides.find((e) => Math.abs(s[0][0] - e.h) < SIDE && Math.abs(s[1][0] - e.h) < SIDE);
    const [p, q]: Segment = side ? [[side.h + side.into * INSIDE, s[0][1]], [side.h + side.into * INSIDE, s[1][1]]] : s;
    if (Math.min(p[1], q[1]) > earth.top || Math.max(p[0], q[0]) < earth.hMin || Math.min(p[0], q[0]) > earth.hMax) {
      out.push(s);
      continue;
    }
    const dx = q[0] - p[0];
    const dy = q[1] - p[1];
    const len = Math.hypot(dx, dy);
    const ts = [0, 1];
    const last = columnOf(earth, Math.max(p[0], q[0]));
    // An edge that lies in two columns is met twice: the piece between the two equal points is empty.
    for (let k = columnOf(earth, Math.min(p[0], q[0])); k <= last; k++)
      for (const { a, b } of earth.columns[k]) {
        const ex = b[0] - a[0];
        const ey = b[1] - a[1];
        const det = dx * ey - dy * ex;
        if (Math.abs(det) < 1e-9) continue;
        const x = a[0] - p[0];
        const y = a[1] - p[1];
        const t = (x * ey - y * ex) / det;
        const u = (x * dy - y * dx) / det;
        if (t > 0 && t < 1 && u >= 0 && u <= 1) ts.push(t);
      }
    ts.sort((a, b) => a - b);
    const at = (t: number): Vec2 => [p[0] + dx * t, p[1] + dy * t];
    const drawn = (t: number): Vec2 => (t === 0 ? s[0] : t === 1 ? s[1] : [s[0][0] + (s[1][0] - s[0][0]) * t, s[0][1] + (s[1][1] - s[0][1]) * t]);
    // Neighbouring open pieces stay one line.
    let from = -1;
    const close = (to: number): void => {
      if (from === 0 && to === 1) out.push(s);
      else if (from >= 0 && (to - from) * len > LEAST) out.push([drawn(from), drawn(to)]);
      from = -1;
    };
    for (let i = 0; i + 1 < ts.length; i++) {
      if (ts[i + 1] - ts[i] < 1e-12) continue;
      if (inEarth(earth, at((ts[i] + ts[i + 1]) / 2))) close(ts[i]);
      else if (from < 0) from = ts[i];
    }
    close(1);
  }
  return out;
};

/** A filled region less the earth; the region itself where the earth does not reach it. */
export const regionAboveGround = (region: MultiPoly, earth: SectionEarth | null): MultiPoly => {
  if (!earth || !region.some((p) => p.outer.some((q) => q[1] < earth.top && q[0] >= earth.hMin && q[0] <= earth.hMax))) return region;
  const r = polyBool('difference', region, earth.rings.map((outer) => ({ outer, holes: [] })));
  return r.ok ? r.value : region;
};
