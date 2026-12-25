/**
 * See-through glass in sections and elevations (v128, `View.seeThroughGlass`).
 *
 * A section draws every body as opaque: the hidden-line pass hides what stands
 * behind a pane, so a glass wall reads as a row of blank panels. With the view
 * option on, the same drawing also shows what stands behind the glass, in
 * lighter and thinner lines, over a faint tint of the glass colour.
 *
 * How it works, in section frame (h, v, w; smaller w is nearer the viewer):
 * 1. The panes: the faces of every see-through body turned to the viewer, less
 *    the nearer panes and less every opaque body in front of them. What is left
 *    is exactly where the drawing looks through glass ({@link SectionGlass.fills}).
 * 2. A second hidden-line input: the opaque bodies that lie behind those panes
 *    ({@link SectionGlass.meshes}), only the faces that reach them. The caller
 *    runs the render layer's engine on it, as it does for the beyond lines.
 * 3. That result cut to the panes ({@link glassLines}): nothing opaque stands
 *    in front of a pane there, so every line left is seen through glass.
 *
 * The first pass is untouched, so a view without the option draws as before,
 * and one with it keeps its full lines as they were. Only one layer is told
 * apart: what is behind two panes is as light as behind one, and the edges of a
 * pane behind another pane are not drawn (its frame is, being opaque).
 *
 * Pure module: no three.js, no React.
 */
import type { Id } from '../types';
import type { Vec2 } from '../geometry/vec2';
import type { MultiPoly } from '../geometry/polyTypes';
import type { MeshData } from '../mesh/extrude';
import type { SectionBody } from '../geometry/meshSection';
import { blendHexColors } from '../appearance/hatch';
import { polyBool } from '../blocks/polygon-boolean-2d';

/** Ink of a line seen through glass: the beyond ink (#475569) half way to paper. */
export const GLASS_LINE = '#a3aab4';
/** Its paper weight (mm); a beyond line is 0.18. */
export const GLASS_LINE_WEIGHT = 0.13;
const PAPER = '#ffffff';
/** Share of the tint colour on paper. */
const TINT = 0.16;
/** Glass on paper: clear glass is near white, so half of every tint is this blue grey. */
const GLASS_TONE = '#8fb4c6';

/** `color` as the faint tint of a pane on paper. */
export const glassTint = (color: string | undefined): string => blendHexColors(PAPER, color ? blendHexColors(color, GLASS_TONE, 0.5) : GLASS_TONE, TINT);
/** An override ink as it draws through glass. */
export const throughGlassInk = (color: string): string => blendHexColors(PAPER, color, 0.5);

/**
 * Whether a material of this opacity reads as glass. Deep water or a smoked
 * panel just short of opaque stays a solid surface in a drawing.
 */
export const isSeeThrough = (opacity: number | undefined): boolean => opacity !== undefined && opacity < 0.7;

/** The key of a view's lines behind glass in a `sectionBeyond` record (its beyond lines are under the view id). */
export const glassKey = (viewId: Id): string => `${viewId}~glass`;

/** A beyond body as the scene holds it. `clear` = its material lets light through. */
export interface GlassBody {
  body: SectionBody;
  clear?: boolean;
  color?: string;
}

export interface SectionGlass {
  /** Where the drawing looks through glass, by tint. */
  fills: { color: string; region: MultiPoly }[];
  /** Hidden-line input: what stands behind the panes (`w` negated, as `sectionBeyondHlrMeshes`). */
  meshes: MeshData[];
}

type Box = [number, number, number, number]; // hMin, vMin, hMax, vMax

/** One flat face of a see-through body turned to the viewer, on the plane w = a·h + b·v + c. */
interface Pane {
  a: number;
  b: number;
  c: number;
  poly: MultiPoly;
  box: Box;
  wMin: number;
  wMax: number;
  color: string;
}

/** How far in front of a pane (mm) a face must be to hide it. */
const FRONT_TOL = 0.5;
/** A face seen on edge (projected mm²) shows nothing. */
const MIN_AREA = 1;

const overlaps = (a: Box, b: Box): boolean => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
const emptyBox = (): Box => [Infinity, Infinity, -Infinity, -Infinity];
const growBox = (b: Box, h: number, v: number): void => {
  if (h < b[0]) b[0] = h;
  if (v < b[1]) b[1] = v;
  if (h > b[2]) b[2] = h;
  if (v > b[3]) b[3] = v;
};
const polyBox = (polys: MultiPoly): Box => {
  const b = emptyBox();
  for (const p of polys) for (const [h, v] of p.outer) growBox(b, h, v);
  return b;
};

/** A body's (h, v) box and depth range; bodies are never written in place. */
const extents = new WeakMap<SectionBody, { box: Box; wMin: number; wMax: number }>();
const extentOf = (body: SectionBody): { box: Box; wMin: number; wMax: number } => {
  let e = extents.get(body);
  if (!e) {
    e = { box: emptyBox(), wMin: Infinity, wMax: -Infinity };
    const p = body.positions;
    for (let i = 0; i < p.length; i += 3) {
      growBox(e.box, p[i], p[i + 1]);
      if (p[i + 2] < e.wMin) e.wMin = p[i + 2];
      if (p[i + 2] > e.wMax) e.wMax = p[i + 2];
    }
    extents.set(body, e);
  }
  return e;
};

/**
 * `subject` less (or joined with) many small shapes. A boolean the library
 * cannot finish is tried again on each half, down to one shape, which is then
 * left out: one bad triangle never loses the pane.
 */
const combine = (op: 'difference' | 'union', subject: MultiPoly, shapes: MultiPoly): MultiPoly => {
  if (shapes.length === 0 || (op === 'difference' && subject.length === 0)) return subject;
  const r = polyBool(op, subject, shapes);
  if (r.ok) return r.value;
  if (shapes.length === 1) return subject;
  const mid = shapes.length >> 1;
  return combine(op, combine(op, subject, shapes.slice(0, mid)), shapes.slice(mid));
};

/**
 * Many overlapping shapes as one region, joined in halves: each join works on
 * shapes already merged, so a curtain of thousands of folded faces costs a few
 * simple joins instead of every face crossing every other.
 */
const merge = (shapes: MultiPoly, lo = 0, hi = shapes.length): MultiPoly => {
  if (hi - lo <= 4) return hi === lo ? [] : combine('union', [shapes[lo]], shapes.slice(lo + 1, hi));
  const mid = (lo + hi) >> 1;
  const a = merge(shapes, lo, mid);
  const b = merge(shapes, mid, hi);
  return a.length === 0 ? b : combine('union', a, b);
};

/** The panes of one see-through body, kept per body (its slice is reused while the element is unchanged). */
const paneCache = new WeakMap<SectionBody, Omit<Pane, 'color'>[]>();
const panesOf = (body: SectionBody): Omit<Pane, 'color'>[] => {
  const hit = paneCache.get(body);
  if (hit) return hit;
  const p = body.positions;
  const ix = body.indices;
  interface Face { a: number; b: number; c: number; sign: number; tris: MultiPoly }
  const faces = new Map<string, Face[]>();
  // The side turned to the viewer is the one whose faces lie nearer on the whole.
  const depth = { 1: [0, 0], [-1]: [0, 0] } as Record<number, [number, number]>;
  for (let t = 0; t < ix.length; t += 3) {
    const [i, j, k] = [ix[t] * 3, ix[t + 1] * 3, ix[t + 2] * 3];
    const [h0, v0, w0] = [p[i], p[i + 1], p[i + 2]];
    const [e1h, e1v, e1w] = [p[j] - h0, p[j + 1] - v0, p[j + 2] - w0];
    const [e2h, e2v, e2w] = [p[k] - h0, p[k + 1] - v0, p[k + 2] - w0];
    const det = e1h * e2v - e1v * e2h;
    const area = Math.abs(det) / 2;
    if (area < MIN_AREA) continue;
    const a = (e1w * e2v - e2w * e1v) / det;
    const b = (e1h * e2w - e2h * e1w) / det;
    const c = w0 - a * h0 - b * v0;
    const sign = det > 0 ? 1 : -1;
    depth[sign][0] += area;
    depth[sign][1] += area * (w0 + (e1w + e2w) / 3);
    const tri = { outer: [[h0, v0], [p[j], p[j + 1]], [p[k], p[k + 1]]] as Vec2[], holes: [] };
    const key = `${sign}|${Math.round(a * 100)}|${Math.round(b * 100)}`;
    const list = faces.get(key) ?? [];
    if (!list.length) faces.set(key, list);
    const same = list.find((f) => [i, j, k].every((q) => Math.abs(f.a * p[q] + f.b * p[q + 1] + f.c - p[q + 2]) < 0.1));
    if (same) same.tris.push(tri);
    else list.push({ a, b, c, sign, tris: [tri] });
  }
  const mean = (s: number): number => (depth[s][0] > 0 ? depth[s][1] / depth[s][0] : Infinity);
  const front = mean(1) <= mean(-1) ? 1 : -1;
  const out: Omit<Pane, 'color'>[] = [];
  for (const list of faces.values())
    for (const f of list) {
      if (f.sign !== front) continue;
      const poly = merge(f.tris);
      let wMin = Infinity;
      let wMax = -Infinity;
      for (const t of f.tris)
        for (const [h, v] of t.outer) {
          const w = f.a * h + f.b * v + f.c;
          wMin = Math.min(wMin, w);
          wMax = Math.max(wMax, w);
        }
      out.push({ a: f.a, b: f.b, c: f.c, poly, box: polyBox(poly), wMin, wMax });
    }
  paneCache.set(body, out);
  return out;
};

/** The outline of a whole body, kept per body: what one that stands wholly in front of a pane hides. */
const outlines = new WeakMap<SectionBody, MultiPoly>();

/** What `body` hides of `pane`: its faces in front of the pane, cut where they pass through it, as one region. */
const hides = (body: SectionBody, pane: Pane): MultiPoly => {
  if (extentOf(body).wMax > pane.wMin - FRONT_TOL) return merge(facesInFront(body, pane));
  let o = outlines.get(body);
  if (!o) outlines.set(body, (o = merge(facesInFront(body, null))));
  return o;
};

/** The faces of `body` (projected) in front of `pane`; every face without one. */
const facesInFront = (body: SectionBody, pane: Pane | null): MultiPoly => {
  const p = body.positions;
  const ix = body.indices;
  const out: MultiPoly = [];
  const [b0, b1, b2, b3] = pane ? pane.box : [-Infinity, -Infinity, Infinity, Infinity];
  for (let t = 0; t < ix.length; t += 3) {
    const at = [ix[t] * 3, ix[t + 1] * 3, ix[t + 2] * 3];
    const h = at.map((q) => p[q]);
    const v = at.map((q) => p[q + 1]);
    if (Math.max(h[0], h[1], h[2]) <= b0 || Math.min(h[0], h[1], h[2]) >= b2) continue;
    if (Math.max(v[0], v[1], v[2]) <= b1 || Math.min(v[0], v[1], v[2]) >= b3) continue;
    if (Math.abs((h[1] - h[0]) * (v[2] - v[0]) - (v[1] - v[0]) * (h[2] - h[0])) < MIN_AREA / 100) continue;
    if (!pane) {
      out.push({ outer: [[h[0], v[0]], [h[1], v[1]], [h[2], v[2]]], holes: [] });
      continue;
    }
    const d = at.map((q, n) => p[q + 2] - (pane.a * h[n] + pane.b * v[n] + pane.c) + FRONT_TOL);
    if (d[0] >= 0 && d[1] >= 0 && d[2] >= 0) continue;
    const ring: Vec2[] = [];
    for (let n = 0; n < 3; n++) {
      const m = (n + 1) % 3;
      if (d[n] < 0) ring.push([h[n], v[n]]);
      if (d[n] < 0 !== d[m] < 0) {
        const s = d[n] / (d[n] - d[m]);
        ring.push([h[n] + s * (h[m] - h[n]), v[n] + s * (v[m] - v[n])]);
      }
    }
    if (ring.length >= 3) out.push({ outer: ring, holes: [] });
  }
  return out;
};

/** The faces of `body` that reach behind one of `panes`, as a hidden-line input mesh; null for none. */
const meshBehind = (body: SectionBody, panes: Pane[]): MeshData | null => {
  const p = body.positions;
  const ix = body.indices;
  const renumber = new Map<number, number>();
  const positions: number[] = [];
  const indices: number[] = [];
  for (let t = 0; t < ix.length; t += 3) {
    const box = emptyBox();
    let w = -Infinity;
    for (let n = 0; n < 3; n++) {
      const q = ix[t + n] * 3;
      growBox(box, p[q], p[q + 1]);
      w = Math.max(w, p[q + 2]);
    }
    // A face on edge has an empty box on one axis: it still gives its line.
    const meets = panes.some((g) => w > g.wMin - FRONT_TOL && box[0] <= g.box[2] && g.box[0] <= box[2] && box[1] <= g.box[3] && g.box[1] <= box[3]);
    if (!meets) continue;
    for (let n = 0; n < 3; n++) {
      const i = ix[t + n];
      let j = renumber.get(i);
      if (j === undefined) {
        renumber.set(i, (j = positions.length / 3));
        positions.push(p[i * 3], p[i * 3 + 1], -p[i * 3 + 2]);
      }
      indices.push(j);
    }
  }
  return indices.length ? { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) } : null;
};

const compute = (clear: GlassBody[], solid: SectionBody[]): SectionGlass => {
  const panes: Pane[] = clear
    .flatMap((g) => panesOf(g.body).map((p) => ({ ...p, color: glassTint(g.color) })))
    .sort((p, q) => p.wMin - q.wMin);
  const seen: Pane[] = [];
  // Frames, posts and walls first: what they leave of a pane far behind is often nothing, and the costly bodies are never asked.
  const simplestFirst = [...solid].sort((p, q) => p.indices.length - q.indices.length);
  for (const pane of panes) {
    let poly = pane.poly;
    for (const s of seen) if (overlaps(s.box, pane.box)) poly = combine('difference', poly, s.poly);
    let box = polyBox(poly);
    for (const body of simplestFirst) {
      if (poly.length === 0) break;
      const e = extentOf(body);
      if (e.wMin >= pane.wMax - FRONT_TOL || !overlaps(e.box, box)) continue;
      poly = combine('difference', poly, hides(body, { ...pane, box }));
      box = polyBox(poly);
    }
    if (poly.length) seen.push({ ...pane, poly, box: polyBox(poly) });
  }
  const byColor = new Map<string, MultiPoly>();
  for (const s of seen) {
    const list = byColor.get(s.color);
    if (list) list.push(...s.poly);
    else byColor.set(s.color, [...s.poly]);
  }
  return {
    fills: [...byColor].map(([color, region]) => ({ color, region })),
    meshes: seen.length ? solid.flatMap((body) => meshBehind(body, seen) ?? []) : [],
  };
};

/** The last results: an edit that leaves the bodies around the glass alone reuses one (bodies keep their identity). */
const recent: { bodies: SectionBody[]; colors: string; value: SectionGlass }[] = [];
/** Glass regions worked out and reused (tests, probes). */
export const sectionGlassStats = { computed: 0, reused: 0 };
const NONE: SectionGlass = { fills: [], meshes: [] };

/** Where a section looks through glass, and what its second hidden-line pass takes in. Empty without glass. */
export const sectionGlass = (bodies: readonly GlassBody[]): SectionGlass => {
  const clear = bodies.filter((b) => b.clear);
  if (clear.length === 0) return NONE;
  const reach = emptyBox();
  for (const { body } of clear) {
    const { box } = extentOf(body);
    growBox(reach, box[0], box[1]);
    growBox(reach, box[2], box[3]);
  }
  const solid = bodies.filter((b) => !b.clear && overlaps(extentOf(b.body).box, reach)).map((b) => b.body);
  const key = [...clear.map((b) => b.body), ...solid];
  const colors = clear.map((b) => b.color ?? '').join('|');
  const at = recent.findIndex((r) => r.colors === colors && r.bodies.length === key.length && r.bodies.every((b, i) => b === key[i]));
  if (at >= 0) {
    sectionGlassStats.reused++;
    const [hit] = recent.splice(at, 1);
    recent.unshift(hit);
    return hit.value;
  }
  sectionGlassStats.computed++;
  const value = compute(clear, solid);
  recent.unshift({ bodies: key, colors, value });
  if (recent.length > 8) recent.pop();
  return value;
};

/**
 * The second hidden-line result (flat `[h0, v0, h1, v1, ...]`) cut to the
 * panes: the lines seen through glass.
 */
export const glassLines = (segments: Float32Array | undefined, glass: Pick<SectionGlass, 'fills'>): [Vec2, Vec2][] => {
  const out: [Vec2, Vec2][] = [];
  if (!segments) return out;
  const polys = glass.fills.flatMap((f) => f.region).map((p) => ({ rings: [p.outer, ...p.holes], box: polyBox([p]) }));
  for (let i = 0; i + 3 < segments.length; i += 4) {
    const [ax, ay, bx, by] = [segments[i], segments[i + 1], segments[i + 2], segments[i + 3]];
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy);
    if (len < 0.5) continue;
    for (const { rings, box } of polys) {
      if (Math.max(ax, bx) < box[0] || Math.min(ax, bx) > box[2] || Math.max(ay, by) < box[1] || Math.min(ay, by) > box[3]) continue;
      const ts = [0, 1];
      for (const ring of rings)
        for (let n = 0, m = ring.length - 1; n < ring.length; m = n++) {
          const ex = ring[n][0] - ring[m][0];
          const ey = ring[n][1] - ring[m][1];
          const den = dx * ey - dy * ex;
          if (Math.abs(den) < 1e-12) continue;
          const qx = ring[m][0] - ax;
          const qy = ring[m][1] - ay;
          const t = (qx * ey - qy * ex) / den;
          const u = (qx * dy - qy * dx) / den;
          if (t > 0 && t < 1 && u >= 0 && u <= 1) ts.push(t);
        }
      ts.sort((p, q) => p - q);
      for (let n = 0; n + 1 < ts.length; n++) {
        if ((ts[n + 1] - ts[n]) * len < 0.5) continue;
        const tm = (ts[n] + ts[n + 1]) / 2;
        const mx = ax + tm * dx;
        const my = ay + tm * dy;
        let inside = false;
        for (const ring of rings)
          for (let k = 0, j = ring.length - 1; k < ring.length; j = k++) {
            const [xi, yi] = ring[k];
            const [xj, yj] = ring[j];
            if (yi > my !== yj > my && mx < ((xj - xi) * (my - yi)) / (yj - yi) + xi) inside = !inside;
          }
        if (inside) out.push([[ax + ts[n] * dx, ay + ts[n] * dy], [ax + ts[n + 1] * dx, ay + ts[n + 1] * dy]]);
      }
    }
  }
  return out;
};
