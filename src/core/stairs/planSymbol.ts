/**
 * The plan symbol of a stair: its resolved plan and a stair style in, a short
 * list of strokes out. Every surface that draws a stair in plan (the plan
 * symbol, the style preview, print) reads this one list, so they agree on
 * geometry, on what is hidden and on which stroke takes which pen.
 *
 * Strokes carry the style's pen and line type IDS, unresolved and undashed:
 * the consumer resolves them (`resolveStairStroke`) and dashes them at its own
 * scale. Coordinates are world plan mm in plain doubles.
 *
 * Pure core: imports only `../types`, `../geometry/*`, `./types` and `./style`.
 */
import type { StairLine, StairStoreyRole, StairStyle } from '../types';
import type { Vec2 } from '../geometry/vec2';
import type { ResolvedStair, StairPlan, StairPlanBreak } from './types';
import { stairSideLines } from './style';

/** What a stroke of the symbol is: a body part, the break line, the walking line or its head. */
export type StairSymbolRole = 'whole' | 'lower' | 'upper' | 'break' | 'walk' | 'head';

export interface StairSymbolStroke {
  role: StairSymbolRole;
  /** Unresolved pen and line type ids; for `'head'` the line type is always absent (solid). */
  line: StairLine;
  /** World plan mm, undashed. */
  segments: [Vec2, Vec2][];
}

/** A filled arrow head. */
export interface StairSymbolFill {
  role: 'head';
  line: StairLine;
  ring: Vec2[];
}

export interface StairSymbol {
  /** In the order whole, lower, upper, break, walk, head; a stroke with no segments is left out. */
  strokes: StairSymbolStroke[];
  fills: StairSymbolFill[];
}

export interface StairSymbolOptions {
  storey: StairStoreyRole;
  /** World height of the break (`stairBreakCutZ`). */
  cutZ: number;
  /** Sizes the arrow head only (paper mm x plan scale); dashes are the consumer's job. */
  planScale: number;
  /** Default true. False = the arrow alone (plan cut draws the real flight itself). */
  body?: boolean;
}

/** Point-in-ring (ray cast). */
const inRing = (x: number, y: number, ring: Vec2[]): boolean => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

/** Parameters (0..1) where segment a to b crosses the ring's edges. */
const crossings = (ax: number, ay: number, bx: number, by: number, ring: Vec2[], out: number[]): void => {
  const dx = bx - ax;
  const dy = by - ay;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [px, py] = ring[j];
    const ex = ring[i][0] - px;
    const ey = ring[i][1] - py;
    const den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-12) continue;
    const t = ((px - ax) * ey - (py - ay) * ex) / den;
    const u = ((px - ax) * dy - (py - ay) * dx) / den;
    if (t > 0 && t < 1 && u >= 0 && u <= 1) out.push(t);
  }
};

/**
 * Split segments at a ring: each segment is cut where it crosses the ring and
 * every piece goes to `inside` or `outside` by its midpoint. The rule of
 * `clipSegmentsToArea` (core/view/planCut.ts), in doubles. Pieces keep the
 * order of `segs` and run in the direction of their segment; an end that is
 * not a cut keeps its exact coordinates. A ring of fewer than 3 points has no
 * inside.
 */
export const splitSegmentsByRing = (
  segs: [Vec2, Vec2][],
  ring: Vec2[],
): { inside: [Vec2, Vec2][]; outside: [Vec2, Vec2][] } => {
  const inside: [Vec2, Vec2][] = [];
  const outside: [Vec2, Vec2][] = [];
  if (ring.length < 3) {
    for (const [a, b] of segs) outside.push([[a[0], a[1]], [b[0], b[1]]]);
    return { inside, outside };
  }
  const ts: number[] = [];
  for (const [a, b] of segs) {
    const ax = a[0], ay = a[1], bx = b[0], by = b[1];
    ts.length = 0;
    ts.push(0, 1);
    crossings(ax, ay, bx, by, ring, ts);
    ts.sort((p, q) => p - q);
    for (let k = 0; k < ts.length - 1; k++) {
      const t0 = ts[k];
      const t1 = ts[k + 1];
      if (t1 - t0 < 1e-9) continue;
      const tm = (t0 + t1) / 2;
      const p0: Vec2 = t0 === 0 ? [ax, ay] : [ax + t0 * (bx - ax), ay + t0 * (by - ay)];
      const p1: Vec2 = t1 === 1 ? [bx, by] : [ax + t1 * (bx - ax), ay + t1 * (by - ay)];
      (inRing(ax + tm * (bx - ax), ay + tm * (by - ay), ring) ? inside : outside).push([p0, p1]);
    }
  }
  return { inside, outside };
};

const segLength = ([a, b]: [Vec2, Vec2]): number => Math.hypot(b[0] - a[0], b[1] - a[1]);

/** A crossing this close to an end of the break line (as a share of its length) is that end. */
const BREAK_END = 1e-9;

/**
 * The break line as drawn: the builder's diagonal, kept inside the stair's
 * outline. A cut near the foot or the top of a flight puts the centre of the
 * diagonal on the flight and one end past it; that end is cut off at the
 * outline. A diagonal that lies inside comes back as it is, same coordinates.
 * A plan with no outline ring keeps the whole line.
 */
export const stairBreakSegments = (plan: Pick<StairPlan, 'outlines'>, brk: Pick<StairPlanBreak, 'line'>): [Vec2, Vec2][] => {
  const [a, b] = brk.line;
  const ax = a[0], ay = a[1], bx = b[0], by = b[1];
  const rings = plan.outlines.filter((ring) => ring.length >= 3);
  if (rings.length === 0) return [[[ax, ay], [bx, by]]];
  const found: number[] = [];
  for (const ring of rings) crossings(ax, ay, bx, by, ring, found);
  const ts = [0, ...found.filter((t) => t > BREAK_END && t < 1 - BREAK_END).sort((p, q) => p - q), 1];
  const at = (t: number): Vec2 => (t === 0 ? [ax, ay] : t === 1 ? [bx, by] : [ax + t * (bx - ax), ay + t * (by - ay)]);
  const out: [Vec2, Vec2][] = [];
  let open: number | null = null;
  for (let k = 0; k + 1 < ts.length; k++) {
    const t0 = ts[k];
    const t1 = ts[k + 1];
    if (t1 - t0 < BREAK_END) continue;
    const tm = (t0 + t1) / 2;
    const mx = ax + tm * (bx - ax);
    const my = ay + tm * (by - ay);
    const inside = rings.some((ring) => inRing(mx, my, ring));
    // Pieces that follow each other inside are one stroke.
    if (inside && open === null) open = t0;
    if (!inside && open !== null) {
      out.push([at(open), at(t0)]);
      open = null;
    }
  }
  if (open !== null) out.push([at(open), at(1)]);
  return out;
};

/** The pen and line type of a stroke on their own. */
const lineOf = (penId: string | undefined, lineTypeId?: string): StairLine => ({
  ...(penId ? { penId } : {}),
  ...(lineTypeId ? { lineTypeId } : {}),
});

/** `segs` with its first `d` mm (measured along the run) cut off. */
const trimStart = (segs: [Vec2, Vec2][], d: number): [Vec2, Vec2][] => {
  const out: [Vec2, Vec2][] = [];
  let left = d;
  for (const seg of segs) {
    if (left <= 0) {
      out.push(seg);
      continue;
    }
    const len = segLength(seg);
    if (len <= left) {
      left -= len;
      continue;
    }
    const t = left / len;
    const [a, b] = seg;
    out.push([[a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])], b]);
    left = 0;
  }
  return out;
};

/** Number of sides of the start circle. */
const CIRCLE_SEGMENTS = 16;
/** A head is at most this share of the flight width, whatever its paper size. */
export const STAIR_HEAD_WIDTH_SHARE = 0.4;
/** A head shorter than this (model mm) is not drawn. */
const MIN_HEAD_MM = 1;

/**
 * The plan symbol of a resolved stair in `style`, for one storey.
 *
 * - Body = every edge of every outline ring plus the tread lines. With the
 *   storey's break line on and the cut meeting the flight it is split at the
 *   break into `'lower'` (foot side) and `'upper'`, each with its own stroke or
 *   hidden, plus the `'break'` line, kept inside the outline
 *   (`stairBreakSegments`). Otherwise it is one `'whole'` stroke.
 * - Arrow = the builder's walking line: a `'walk'` stroke over the visible
 *   sides, and a `'head'` stroke (head and start mark, always solid) or a fill.
 *   A builder with no walking line gets its `plan.arrow` strokes drawn as they
 *   are.
 */
export const stairPlanSymbol = (
  resolved: Pick<ResolvedStair, 'plan' | 'planBreak'>,
  style: StairStyle,
  o: StairSymbolOptions,
): StairSymbol => {
  const strokes: StairSymbolStroke[] = [];
  const fills: StairSymbolFill[] = [];
  const push = (role: StairSymbolRole, line: StairLine, segments: [Vec2, Vec2][]): void => {
    if (segments.length > 0) strokes.push({ role, line, segments });
  };
  const { plan } = resolved;
  const sides = stairSideLines(style, o.storey);
  const brk = sides.split ? resolved.planBreak(o.cutZ) : null;

  if (o.body !== false) {
    const body: [Vec2, Vec2][] = [];
    for (const ring of plan.outlines) {
      for (let i = 0; i < ring.length; i++) body.push([ring[i], ring[(i + 1) % ring.length]]);
    }
    for (const t of plan.treads) body.push(t);
    if (!brk) {
      push('whole', sides.whole, body.map(([a, b]): [Vec2, Vec2] => [[a[0], a[1]], [b[0], b[1]]]));
    } else {
      const parts = splitSegmentsByRing(body, brk.lower);
      if (sides.lower) push('lower', sides.lower, parts.inside);
      if (sides.upper) push('upper', sides.upper, parts.outside);
      push('break', sides.breakLine ?? {}, stairBreakSegments(plan, brk));
    }
  }

  const arrow = style.arrow;
  if (!arrow.visible) return { strokes, fills };
  const shaftLine = lineOf(arrow.penId, arrow.lineTypeId);
  const headLine = lineOf(arrow.penId);

  const walk = plan.walk;
  if (!walk) {
    // A builder without a walking line: its own arrow strokes, as they are.
    push('walk', shaftLine, plan.arrow.map(([a, b]): [Vec2, Vec2] => [[a[0], a[1]], [b[0], b[1]]]));
    return { strokes, fills };
  }

  const full: [Vec2, Vec2][] = [];
  for (let i = 0; i + 1 < walk.length; i++) full.push([[walk[i][0], walk[i][1]], [walk[i + 1][0], walk[i + 1][1]]]);
  let kept = full;
  if (brk && !(sides.lower && sides.upper)) {
    // The walking line shows on the visible side only; with both hidden there is no arrow.
    const parts = splitSegmentsByRing(full, brk.lower);
    kept = sides.lower ? parts.inside : sides.upper ? parts.outside : [];
  }
  kept = kept.filter((s) => segLength(s) > 1e-9);
  if (kept.length === 0) return { strokes, fills };

  const keptLength = kept.reduce((sum, s) => sum + segLength(s), 0);
  const last = kept[kept.length - 1];
  const lastLen = segLength(last);
  const ux = (last[1][0] - last[0][0]) / lastLen;
  const uy = (last[1][1] - last[0][1]) / lastLen;
  // Flight width: the plan's own, else the extent of the first outline ring across the walking direction.
  let width = plan.flightWidth !== undefined && plan.flightWidth > 0 ? plan.flightWidth : Infinity;
  const ring0 = plan.outlines[0];
  if (width === Infinity && ring0 && ring0.length > 0) {
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of ring0) {
      const c = -uy * p[0] + ux * p[1];
      lo = Math.min(lo, c);
      hi = Math.max(hi, c);
    }
    width = hi - lo;
  }
  const L = Math.min(arrow.headSize * o.planScale, STAIR_HEAD_WIDTH_SHARE * width, 0.5 * keptLength);
  const sized = Number.isFinite(L) && L >= MIN_HEAD_MM;

  const marks: [Vec2, Vec2][] = [];
  let shaft = kept;
  if (sized) {
    const tip = last[1];
    const bx = tip[0] - ux * L;
    const by = tip[1] - uy * L;
    const w1: Vec2 = [bx - uy * 0.6 * L, by + ux * 0.6 * L];
    const w2: Vec2 = [bx + uy * 0.6 * L, by - ux * 0.6 * L];
    if (arrow.head === 'open' || arrow.head === 'closed') {
      marks.push([[tip[0], tip[1]], w1], [[tip[0], tip[1]], w2]);
      if (arrow.head === 'closed') marks.push([w1, w2]);
    } else if (arrow.head === 'filled') {
      fills.push({ role: 'head', line: headLine, ring: [[tip[0], tip[1]], w1, w2] });
    }

    // The start mark belongs to the foot of the stair: none on a run that begins at the break.
    const first = kept[0];
    const startsAtFoot = Math.hypot(first[0][0] - walk[0][0], first[0][1] - walk[0][1]) < 1e-6;
    if (startsAtFoot && arrow.start !== 'none') {
      const firstLen = segLength(first);
      const sx = (first[1][0] - first[0][0]) / firstLen;
      const sy = (first[1][1] - first[0][1]) / firstLen;
      const [cx, cy] = walk[0];
      if (arrow.start === 'circle') {
        const r = 0.3 * L;
        const at = (k: number): Vec2 => {
          const a = (2 * Math.PI * k) / CIRCLE_SEGMENTS;
          const c = Math.cos(a) * r;
          const s = Math.sin(a) * r;
          return [cx + c * sx - s * sy, cy + c * sy + s * sx];
        };
        for (let k = 0; k < CIRCLE_SEGMENTS; k++) marks.push([at(k), at((k + 1) % CIRCLE_SEGMENTS)]);
        // The shaft starts at the circle's edge.
        shaft = trimStart(kept, r);
      } else {
        const h = L / 2;
        marks.push([[cx - sy * h, cy + sx * h], [cx + sy * h, cy - sx * h]]);
      }
    }
  }

  push('walk', shaftLine, shaft);
  push('head', headLine, marks);
  return { strokes, fills };
};
