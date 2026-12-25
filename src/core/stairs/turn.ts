/**
 * Stair builders 'quarter' (L-shaped: a quarter turn with a square landing or
 * balanced winders) and 'half' (U-shaped: a half turn with a landing across
 * both flights). Plan, break and the winder treads come from the riser-line
 * layout in turnLayout.ts; the bodies from the 'basic' side view where a flight
 * is straight, so a flight of a turned stair is built the way a straight one is.
 *
 * Frame: x up the first flight from its bottom riser face, y across it
 * (centred), z up from the home storey. A left turn puts the second flight on
 * +y; a right turn is the left one mirrored in y.
 *
 * Landing stairs: the first flight is a 'basic' flight with a slab piece at the
 * top as long as the landing (its top riser plate stands on the last tread and
 * the landing's tread plate lies on the slab). The second flight is a 'basic'
 * flight set down to its soffit at the foot, standing on the landing; a strip of
 * concrete carries its first riser plate. Each piece is a closed mesh and the
 * pieces only touch, so a section fills every part from its own cut loops.
 *
 * Winders: every tread is a column in plan (the region between its riser
 * lines), with its plates on top; the concrete underside follows the pitch
 * along the centre line, at least one waist under the tread.
 */
import type { Vec2 } from '../geometry/vec2';
import { triangulateFlat } from '../blocks/polygon-triangulation-2d';
import { basicAutoRisers, basicStairProfile, BASIC_STAIR_DEFAULTS, type BasicStairParams } from './basic';
import { appendPrismAcrossY, BOX_TRIS } from './prism';
import {
  goingsAt,
  growRing,
  landingLayout,
  lineAt,
  regionBetween,
  ringArea2,
  sideHit,
  sidePoint,
  winderLayout,
  winderTurnLength,
  type TurnLayout,
  type TurnLine,
} from './turnLayout';
import type { StairBuilder, StairDiagnostic, StairLocal, StairLocalMesh, StairPlanBreak, StairSite } from './types';

export const TURN_DIRECTIONS = ['left', 'right'] as const;
export type TurnDirection = (typeof TURN_DIRECTIONS)[number];
/** What takes the turn of an L stair: a square landing, or winders. */
export const QUARTER_TURN_TYPES = ['landing', 'winders'] as const;
export type QuarterTurnType = (typeof QUARTER_TURN_TYPES)[number];

/** The keys both turned builders share. A type alias, so it is assignable to `StairParams`. */
export type TurnStairParams = {
  width: number;
  going: number;
  risers: number;
  /** The riser count follows the stair height and the going (as 'basic'). */
  risersAuto: boolean;
  /** Risers up to the turn (landing stairs: the first flight, its top riser onto the landing). */
  split: number;
  /** The split is picked by the stair: half the risers, or the turn centred for winders. */
  splitAuto: boolean;
  /** The side the stair turns to, walking up. */
  direction: TurnDirection;
  treadOn: boolean;
  riserOn: boolean;
  concreteOn: boolean;
  treadThickness: number;
  riserThickness: number;
  waist: number;
  /** Concrete thickness of the landing under its tread plate (mm). */
  landingThickness: number;
};

export type QuarterStairParams = TurnStairParams & {
  turnType: QuarterTurnType;
  /** Tapered treads (winders): the turn's treads and the ones balanced past it. */
  winders: number;
};

export type HalfStairParams = TurnStairParams & {
  /** Landing depth along the flights (mm). */
  landingDepth: number;
  /** Gap between the two flights (mm). */
  gap: number;
};

const TURN_DEFAULTS = {
  width: 900,
  going: 250,
  risers: 17,
  risersAuto: false,
  split: 8,
  splitAuto: true,
  direction: 'left',
  treadOn: true,
  riserOn: true,
  concreteOn: true,
  treadThickness: 40,
  riserThickness: 20,
  waist: 150,
  landingThickness: 200,
} as const;

export const QUARTER_STAIR_DEFAULTS = { ...TURN_DEFAULTS, turnType: 'landing', winders: 5 } as const;
export const HALF_STAIR_DEFAULTS = { ...TURN_DEFAULTS, landingDepth: 900, gap: 100 } as const;

/** Winder count limits (tapered treads). */
export const WINDERS_MIN = 3;
export const WINDERS_MAX = 9;

/**
 * Tapered tread limits at the walking line (mm), the NCC ranges for a stair:
 * going 240 to 355, two risers plus a going 550 to 700. A stair under 1 m wide
 * is measured on its centre line, a wider one 270 mm in from each side.
 */
export const WINDER_GOING_MIN = 240;
export const WINDER_GOING_MAX = 355;
export const WINDER_2RG_MIN = 550;
export const WINDER_2RG_MAX = 700;
/** From this width up, the goings are measured 270 mm in from each side. */
export const WINDER_WIDE = 1000;
export const WINDER_WIDE_INSET = 270;

const DEFAULT_RISER_MM = 175;
const MAX_TREAD_SHARE = 0.8;
/** The fewest risers a turned stair has: two flights of one tread each round the turn. */
const MIN_TURN_RISERS = 4;

const COMMON_NUMBERS = ['width', 'going', 'risers', 'split', 'treadThickness', 'riserThickness', 'waist', 'landingThickness'] as const;
const COMMON_FLAGS = ['risersAuto', 'splitAuto', 'treadOn', 'riserOn', 'concreteOn'] as const;

/** Tolerant read: absent = default, wrong type or a name this build does not know = unreadable. */
const parseWith = <P extends Record<string, unknown>>(
  raw: unknown,
  defaults: P,
  numbers: readonly string[],
  flags: readonly string[],
  choices: Record<string, readonly string[]>,
): P | null => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const out: Record<string, unknown> = { ...defaults };
  for (const k of numbers) {
    if (r[k] === undefined) continue;
    if (typeof r[k] !== 'number' || !Number.isFinite(r[k])) return null;
    out[k] = r[k];
  }
  for (const k of flags) {
    if (r[k] === undefined) continue;
    if (typeof r[k] !== 'boolean') return null;
    out[k] = r[k];
  }
  for (const [k, list] of Object.entries(choices)) {
    const v = r[k];
    if (v === undefined) continue;
    if (typeof v !== 'string' || !list.includes(v)) return null;
    out[k] = v;
  }
  return out as P;
};

const commonValid = (p: TurnStairParams): boolean =>
  p.width > 0 &&
  p.going > 0 &&
  Number.isInteger(p.risers) &&
  p.risers >= MIN_TURN_RISERS &&
  Number.isInteger(p.split) &&
  p.split >= 1 &&
  p.treadThickness > 0 &&
  p.riserThickness > 0 &&
  p.riserThickness < p.going &&
  p.waist > 0 &&
  p.landingThickness > 0 &&
  (TURN_DIRECTIONS as readonly unknown[]).includes(p.direction);

const fitRisers = <P extends TurnStairParams>(p: P, site: StairSite): P | null => {
  if (!p.risersAuto) return null;
  const n = basicAutoRisers(site.storeyRise, p.going);
  if (n === null) return null;
  const next = Math.max(MIN_TURN_RISERS, n);
  return next !== p.risers ? { ...p, risers: next } : null;
};

/** The sizes a turned stair is drawn with on its site. */
interface TurnNumbers {
  W: number;
  g: number;
  N: number;
  rise: number;
  rh: number;
  /** Riser plate, tread plate, waist (mm, as drawn). */
  a: number;
  b: number;
  w: number;
  T: number;
}

const numbersOf = (p: TurnStairParams, site: StairSite): TurnNumbers | null => {
  const N = p.risers;
  if (!(N >= MIN_TURN_RISERS) || !(p.width > 0) || !(p.going > 0)) return null;
  const rise = site.storeyRise ?? N * DEFAULT_RISER_MM;
  const rh = rise / N;
  if (!(rh > 0)) return null;
  const g = p.going;
  return {
    W: p.width,
    g,
    N: Math.round(N),
    rise,
    rh,
    a: p.riserOn ? Math.min(Math.max(p.riserThickness, 0), g / 2) : 0,
    b: p.treadOn ? Math.min(Math.max(p.treadThickness, 0), MAX_TREAD_SHARE * rh) : 0,
    w: Math.max(p.waist, 1),
    T: Math.max(p.landingThickness, 1),
  };
};

/** Risers in the first flight of a landing stair: half (rounded up) when automatic; both flights keep a tread. */
const landingSplit = (p: TurnStairParams, N: number): number =>
  Math.min(N - 2, Math.max(2, p.splitAuto ? Math.ceil(N / 2) : Math.round(p.split)));

/** Risers before the winders: the turn centred when automatic. null = the turn does not fit the stair. */
const winderSplit = (p: TurnStairParams, n: TurnNumbers): number | null => {
  const spare = (n.N - 1) * n.g - winderTurnLength(n.W);
  if (spare < -1e-9) return null;
  const most = 1 + Math.floor(spare / n.g + 1e-9);
  const want = p.splitAuto ? 1 + Math.round(spare / (2 * n.g)) : Math.round(p.split);
  return Math.min(most, Math.max(1, want));
};

/** The layout of a turned stair (left turn); null = degenerate or the turn does not fit. */
export const turnLayoutOf = (builder: 'quarter' | 'half', p: TurnStairParams & Partial<QuarterStairParams & HalfStairParams>, site: StairSite): TurnLayout | null => {
  const n = numbersOf(p, site);
  if (!n) return null;
  if (builder === 'quarter' && p.turnType === 'winders') {
    const n1 = winderSplit(p, n);
    if (n1 === null) return null;
    const k = Math.min(WINDERS_MAX, Math.max(WINDERS_MIN, Math.round(p.winders ?? 5)));
    return winderLayout(n.W, n.g, n.rh, n.N, n1, k);
  }
  const n1 = landingSplit(p, n.N);
  if (builder === 'quarter') return landingLayout('L', n.W, n.g, n.rh, n.N, n1, n.W, 0);
  return landingLayout('U', n.W, n.g, n.rh, n.N, n1, Math.max(p.landingDepth ?? n.W, 1), Math.max(p.gap ?? 0, 0));
};

/** What a turned stair is made of, for the panel, the editor and tests. */
export interface TurnStairInfo {
  layout: TurnLayout;
  riserHeight: number;
  /** Risers and run of each straight flight (landing stairs); [] for winders. */
  flights: { risers: number; run: number }[];
  /** The landing in plan: along the first flight and across it (mm); null = winders. */
  landing: { along: number; across: number } | null;
  /** The tapered treads and their goings on each walking line (one list per line, one entry per tapered tread). */
  winders: { first: number; last: number; offsets: number[]; goings: number[][] } | null;
}

/** The walking lines a winder's going is measured on: their distances from the inner side. */
export const winderMeasureOffsets = (W: number): number[] => (W < WINDER_WIDE ? [W / 2] : [WINDER_WIDE_INSET, W - WINDER_WIDE_INSET]);

export const turnStairInfo = (builder: 'quarter' | 'half', p: TurnStairParams & Partial<QuarterStairParams & HalfStairParams>, site: StairSite): TurnStairInfo | null => {
  const layout = turnLayoutOf(builder, p, site);
  if (!layout) return null;
  if (layout.kind === 'W') {
    const { first, last } = layout.winders!;
    const offsets = winderMeasureOffsets(layout.W);
    const goings = offsets.map((d) => goingsAt(layout, d).slice(first, last + 1).map((v) => v ?? NaN));
    return { layout, riserHeight: layout.rh, flights: [], landing: null, winders: { first, last, offsets, goings } };
  }
  const n2 = layout.N - layout.n1;
  return {
    layout,
    riserHeight: layout.rh,
    flights: [
      { risers: layout.n1, run: (layout.n1 - 1) * layout.g },
      { risers: n2, run: (n2 - 1) * layout.g },
    ],
    landing: { along: layout.D, across: layout.kind === 'L' ? layout.W : 2 * layout.W + layout.G },
    winders: null,
  };
};

// ---------------------------------------------------------------------------
// Bodies

/** Cap triangles of a plan ring (counter-clockwise), counter-clockwise as seen from above. */
const capTris = (ring: Vec2[]): number[] => {
  const flat: number[] = [];
  for (const [x, y] of ring) flat.push(x, y);
  const raw = Array.from(triangulateFlat(flat, []));
  const out: number[] = [];
  for (let t = 0; t + 2 < raw.length; t += 3) {
    const [i, j, k] = [raw[t], raw[t + 1], raw[t + 2]];
    const a = ring[i];
    const b = ring[j];
    const c = ring[k];
    const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (cross >= 0) out.push(i, j, k);
    else out.push(i, k, j);
  }
  return out;
};

/**
 * Append the vertical prism of a plan ring (counter-clockwise) to `into`, its
 * underside at `z0[k]` and its top at `z1[k]` under vertex k: a closed mesh,
 * faces wound outward.
 */
const appendColumn = (into: StairLocalMesh, ring: Vec2[], z0: number[], z1: number[]): void => {
  const n = ring.length;
  const tris = capTris(ring);
  const base = into.positions.length / 3;
  for (let k = 0; k < n; k++) into.positions.push(ring[k][0], ring[k][1], z0[k]);
  for (let k = 0; k < n; k++) into.positions.push(ring[k][0], ring[k][1], z1[k]);
  for (let t = 0; t + 2 < tris.length; t += 3) {
    into.indices.push(base + tris[t + 2], base + tris[t + 1], base + tris[t]);
    into.indices.push(base + n + tris[t], base + n + tris[t + 1], base + n + tris[t + 2]);
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    into.indices.push(base + i, base + j, base + n + j);
    into.indices.push(base + i, base + n + j, base + n + i);
  }
};

/** The ring counter-clockwise and worth a body (an area over 1 mm²); null otherwise. */
const ccw = (ring: Vec2[]): Vec2[] | null => {
  if (ring.length < 3) return null;
  const a2 = ringArea2(ring);
  if (Math.abs(a2) < 2) return null;
  return a2 > 0 ? ring : [...ring].reverse();
};

/** A quarter-turn placement of a stair-frame piece: origin, quarter turns (counter-clockwise), lift. */
interface Frame {
  ox: number;
  oy: number;
  q: 0 | 1 | 2;
  dz: number;
}

const COS = [1, 0, -1] as const;
const SIN = [0, 1, 0] as const;

/** Append `src` placed by `f` to `into`. */
const appendPlaced = (into: StairLocalMesh, src: StairLocalMesh, f: Frame): void => {
  const c = COS[f.q];
  const s = SIN[f.q];
  const base = into.positions.length / 3;
  for (let i = 0; i + 2 < src.positions.length; i += 3) {
    const x = src.positions[i];
    const y = src.positions[i + 1];
    into.positions.push(f.ox + x * c - y * s, f.oy + x * s + y * c, f.dz + src.positions[i + 2]);
  }
  for (const k of src.indices) into.indices.push(base + k);
};

/** A box ring in a flight's side view (x, z), counter-clockwise. */
const sideBox = (x0: number, x1: number, z0: number, z1: number): Vec2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];

/** The three part meshes of a stair under construction. */
interface Parts {
  concrete: StairLocalMesh;
  tread: StairLocalMesh;
  riser: StairLocalMesh;
}

const newParts = (): Parts => ({
  concrete: { positions: [], indices: [], part: 'concrete' },
  tread: { positions: [], indices: [], part: 'tread' },
  riser: { positions: [], indices: [], part: 'riser' },
});

/** A side-view ring pushed across `y0..y1` and placed by `f`, into the part mesh. */
const pushSide = (into: StairLocalMesh, ring: Vec2[], tris: readonly number[], y0: number, y1: number, f: Frame): void => {
  if (!(y1 > y0) || Math.abs(ringArea2(ring)) < 1e-6) return;
  const tmp: StairLocalMesh = { positions: [], indices: [] };
  appendPrismAcrossY(tmp, ring, tris, y0, y1);
  appendPlaced(into, tmp, f);
};

const flightParams = (p: TurnStairParams, risers: number, extra: Partial<BasicStairParams>): BasicStairParams => ({
  ...BASIC_STAIR_DEFAULTS,
  width: p.width,
  going: p.going,
  risers,
  risersAuto: false,
  treadOn: p.treadOn,
  riserOn: p.riserOn,
  concreteOn: p.concreteOn,
  treadThickness: p.treadThickness,
  riserThickness: p.riserThickness,
  waist: p.waist,
  nosing: 0,
  ...extra,
});

/** A 'basic' flight's parts placed by `f`. */
const pushFlight = (parts: Parts, q: BasicStairParams, rise: number, f: Frame): ReturnType<typeof basicStairProfile> => {
  const prof = basicStairProfile(q, { baseZ: 0, storeyRise: rise });
  if (!prof) return null;
  const h = q.width / 2;
  if (prof.concrete) pushSide(parts.concrete, prof.concrete.ring, prof.concrete.tris, -h, h, f);
  for (const r of prof.treads) pushSide(parts.tread, r, BOX_TRIS, -h, h, f);
  for (const r of prof.risers) pushSide(parts.riser, r, BOX_TRIS, -h, h, f);
  return prof;
};

/** The body of a landing stair (left turn), one mesh per part. */
const landingBody = (p: TurnStairParams, l: TurnLayout, n: TurnNumbers): Parts => {
  const parts = newParts();
  const { W, g, rh, N, n1, a, b } = { ...n, n1: l.n1, N: l.N };
  const h = W / 2;
  const n2 = N - n1;
  const run1 = (n1 - 1) * g;
  const zL = n1 * rh;
  const zt = zL - b;
  const Dl = l.D;
  const F1: Frame = { ox: 0, oy: 0, q: 0, dz: 0 };
  const F2: Frame = l.kind === 'L' ? { ox: run1 + h, oy: h, q: 1, dz: zL } : { ox: run1, oy: W + l.G, q: 2, dz: zL };

  // First flight, carried into the landing as a slab piece under the landing's tread plate.
  const prof1 = pushFlight(parts, flightParams(p, n1, { topType: 'slab', topLength: Dl, topThickness: n.T, topDrop: b }), n1 * rh, F1);
  const slab = prof1?.ends.top ?? null;
  const F = slab ? slab.F : zt - n.T;
  if (!slab) {
    // A flight too short for a slab piece (or no concrete): the landing's front riser and concrete on their own.
    if (a > 0) pushSide(parts.riser, sideBox(run1, run1 + a, (n1 - 1) * rh, zt), BOX_TRIS, -h, h, F1);
    if (p.concreteOn) {
      if (a > 0) pushSide(parts.concrete, sideBox(run1, run1 + a, Math.min(F, (n1 - 1) * rh - 1), (n1 - 1) * rh), BOX_TRIS, -h, h, F1);
      pushSide(parts.concrete, sideBox(run1 + a, run1 + Dl, F, zt), BOX_TRIS, -h, h, F1);
    }
  }
  if (p.concreteOn) {
    // The U landing past the first flight's width, and the strip under the second flight's first riser plate.
    if (l.kind === 'U') pushSide(parts.concrete, sideBox(run1, run1 + Dl, F, zt), BOX_TRIS, h, 3 * h + l.G, F1);
    if (a > 0) pushSide(parts.concrete, sideBox(0, a, F - zL, 0), BOX_TRIS, -h, h, F2);
  }
  if (b > 0) {
    const across = l.kind === 'L' ? h : 3 * h + l.G;
    pushSide(parts.tread, sideBox(run1, run1 + Dl, zt, zL), BOX_TRIS, -h, across, F1);
  }
  // Second flight: stands on the landing, its foot set down to the soffit.
  pushFlight(parts, flightParams(p, n2, { bottomType: 'recess', bottomDrop: 1e9, topType: 'edge' }), n2 * rh, F2);
  return parts;
};

/** The centre-line distance of a plan point of a winder stair (left turn): what the soffit follows. */
const winderS = (l: TurnLayout, pt: Vec2): number => {
  const h = l.W / 2;
  if (pt[0] <= l.a1) return pt[0];
  const A = winderTurnLength(l.W);
  if (pt[1] >= h) return l.a1 + A + (pt[1] - h);
  const th = Math.min(Math.PI / 2, Math.max(0, Math.atan2(pt[0] - l.a1, h - pt[1])));
  return l.a1 + th * h;
};

/** Riser line `i` moved `a` up the stair, kept between its own line and the next. */
const offsetLine = (l: TurnLayout, i: number, a: number): TurnLine => {
  const ln = l.lines[i];
  const next = l.lines[i + 1];
  if (!(a > 0) || !next) return ln;
  const dx = ln.O[0] - ln.P[0];
  const dy = ln.O[1] - ln.P[1];
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  const M: Vec2 = [(ln.P[0] + ln.O[0]) / 2 + a * nx, (ln.P[1] + ln.O[1]) / 2 + a * ny];
  const hi = sideHit(l.inner, M, [-dx, -dy]);
  const ho = sideHit(l.outer, M, [dx, dy]);
  const u = Math.min(next.u, Math.max(ln.u, hi ? hi.s : ln.u + a));
  const v = Math.min(next.v, Math.max(ln.v, ho ? ho.s : ln.v + a));
  return lineAt(l, u, v);
};

/** The body of a winder stair (left turn): one column per tread, its plates on top. */
const winderBody = (p: TurnStairParams, l: TurnLayout, n: TurnNumbers): Parts => {
  const parts = newParts();
  const { g, rh, a, b, w } = n;
  const N = l.N;
  const d = (w * Math.sqrt(g * g + rh * rh)) / g;
  const soffit = (s: number): number => (rh / g) * (s - a) - b - d;
  const off: TurnLine[] = l.lines.map((_, i) => (i < N - 1 ? offsetLine(l, i, a) : l.lines[i]));
  for (let i = 0; i < N - 1; i++) {
    const top = (i + 1) * rh;
    if (b > 0) {
      const ring = ccw(regionBetween(l, l.lines[i], off[i + 1]));
      if (ring) appendColumn(parts.tread, ring, ring.map(() => top - b), ring.map(() => top));
    }
    if (a > 0) {
      const ring = ccw(regionBetween(l, l.lines[i], off[i]));
      if (ring) appendColumn(parts.riser, ring, ring.map(() => i * rh), ring.map(() => top - b));
    }
    if (p.concreteOn) {
      const ring = ccw(regionBetween(l, off[i], off[i + 1]));
      if (ring) {
        const ct = top - b;
        const z0 = ring.map((pt) => Math.max(0, Math.min(soffit(winderS(l, pt)), ct - w)));
        appendColumn(parts.concrete, ring, z0, ring.map(() => ct));
      }
    }
  }
  return parts;
};

/** A stair-frame mesh mirrored in y (right turn): the faces keep winding outward. */
const mirrored = (m: StairLocalMesh): StairLocalMesh => {
  const positions = m.positions.slice();
  for (let i = 1; i < positions.length; i += 3) positions[i] = -positions[i];
  const indices: number[] = [];
  for (let t = 0; t + 2 < m.indices.length; t += 3) indices.push(m.indices[t], m.indices[t + 2], m.indices[t + 1]);
  return { positions, indices, ...(m.part ? { part: m.part } : {}) };
};

const flipPt = (q: Vec2): Vec2 => [q[0], -q[1]];

// ---------------------------------------------------------------------------
// Resolve

const fmt = (v: number): string => String(Math.round(v));

/** The winder checks: going and 2R+G at the walking line(s) of the tapered treads. */
const winderDiagnostics = (info: TurnStairInfo, asked: number | undefined): StairDiagnostic[] => {
  if (!info.winders) return [];
  const out: StairDiagnostic[] = [];
  const built = info.winders.last - info.winders.first + 1;
  if (asked !== undefined && Math.round(asked) !== built) {
    out.push({
      rule: 'turn.windersRaised',
      level: 'warning',
      message: `The turn needs ${built} winders at this width and going: ${built} are built in place of ${Math.round(asked)}.`,
    });
  }
  const all = info.winders.goings.flat().filter((v) => Number.isFinite(v));
  if (all.length === 0) return out;
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  if (lo < WINDER_GOING_MIN - 0.5 || hi > WINDER_GOING_MAX + 0.5) {
    out.push({
      rule: 'turn.winderGoing',
      level: 'warning',
      message: `Winder going at the walking line ${lo === hi ? fmt(lo) : `${fmt(lo)} to ${fmt(hi)}`} mm: the NCC range is ${WINDER_GOING_MIN} to ${WINDER_GOING_MAX} mm.`,
    });
  }
  const rr = 2 * info.riserHeight;
  if (rr + lo < WINDER_2RG_MIN - 0.5 || rr + hi > WINDER_2RG_MAX + 0.5) {
    out.push({
      rule: 'turn.winder2RG',
      level: 'warning',
      message: `Winder 2R+G at the walking line ${fmt(rr + lo)} to ${fmt(rr + hi)} mm: the NCC range is ${WINDER_2RG_MIN} to ${WINDER_2RG_MAX} mm.`,
    });
  }
  return out;
};

/** A stand-in plan for a seed that has no layout (too few risers, or winders that do not fit). */
const fallbackLocal = (p: TurnStairParams, site: StairSite, rule: string, message: string): StairLocal => {
  const h = Math.max(p.width, 1) / 2;
  const run = Math.max(1, (Math.max(p.risers, 2) - 1) * Math.max(p.going, 1));
  const ring: Vec2[] = [[0, -h], [run, -h], [run, h], [0, h]];
  const rise = site.storeyRise ?? p.risers * DEFAULT_RISER_MM;
  return {
    plan: { outlines: [ring], treads: [], arrow: [[[0, 0], [run, 0]]], footprint: [ring] },
    body: () => [],
    breakAt: () => null,
    metrics: { risers: p.risers, rise, riserHeight: p.risers > 0 ? rise / p.risers : 0, runLength: run },
    diagnostics: [{ rule, level: 'warning', message }],
  };
};

const resolveTurn = (builder: 'quarter' | 'half', p: TurnStairParams & Partial<QuarterStairParams & HalfStairParams>, site: StairSite): StairLocal => {
  const n = numbersOf(p, site);
  const info = turnStairInfo(builder, p, site);
  if (!n || !info) {
    return n
      ? fallbackLocal(p, site, 'turn.noFit', 'The stair is too short for winders round the turn: add risers or a longer going.')
      : fallbackLocal(p, site, 'turn.degenerate', `A turned stair needs at least ${MIN_TURN_RISERS} risers.`);
  }
  const l = info.layout;
  const right = p.direction === 'right';
  const P = right ? flipPt : (q: Vec2): Vec2 => [q[0], q[1]];
  const ring = (r: Vec2[]): Vec2[] => r.map(P);
  const outline = ring(l.outline);
  const treads: [Vec2, Vec2][] = [];
  for (let i = 1; i < l.N - 1; i++) treads.push([P(l.lines[i].P), P(l.lines[i].O)]);
  const walk = ring(l.walk);
  // A plain arrow from the walking line, for a consumer that does not draw it as a style.
  const arrow: [Vec2, Vec2][] = [];
  for (let i = 0; i + 1 < walk.length; i++) arrow.push([walk[i], walk[i + 1]]);
  const tip = walk[walk.length - 1];
  const prev = walk[walk.length - 2];
  const len = Math.hypot(tip[0] - prev[0], tip[1] - prev[1]) || 1;
  const ux = (tip[0] - prev[0]) / len;
  const uy = (tip[1] - prev[1]) / len;
  const headLen = Math.min(l.g * 1.2, l.W * 0.4);
  arrow.push([tip, [tip[0] - ux * headLen - uy * headLen * 0.6, tip[1] - uy * headLen + ux * headLen * 0.6]]);
  arrow.push([tip, [tip[0] - ux * headLen + uy * headLen * 0.6, tip[1] - uy * headLen - ux * headLen * 0.6]]);

  const diagnostics: StairDiagnostic[] = [...winderDiagnostics(info, p.winders)];
  if (site.storeyRise !== null && !(site.storeyRise > 0)) {
    diagnostics.push({ rule: 'turn.noHeight', message: 'The top is at or below the foot: the stair has no height.' });
  }

  const body = (): StairLocalMesh[] => {
    const parts = l.kind === 'W' ? winderBody(p, l, n) : landingBody(p, l, n);
    const out: StairLocalMesh[] = [];
    for (const name of ['concrete', 'tread', 'riser'] as const) {
      const m = parts[name];
      if (m.indices.length === 0) continue;
      out.push(right ? mirrored(m) : m);
    }
    return out;
  };

  return {
    plan: { outlines: [outline], treads, arrow, walk, flightWidth: l.W, footprint: [outline] },
    metrics: { risers: l.N, rise: n.rise, riserHeight: l.rh, runLength: l.runLength },
    body,
    breakAt(hc): StairPlanBreak | null {
      if (!(hc > 0 && hc < n.rise)) return null;
      let t = Math.min(l.N - 1, Math.max(0, hc / l.rh - 1));
      // A cut over the landing breaks the flight that leaves it.
      if (l.landing !== null && t > l.landing && t < l.landing + 1) t = l.landing + 1;
      const k = Math.min(Math.floor(t), l.N - 2);
      const f = t - k;
      const A = l.lines[k];
      const B = l.lines[k + 1];
      const u = A.u + f * (B.u - A.u);
      const v = A.v + f * (B.v - A.v);
      const d = Math.min(l.W * 0.25, l.runLength / 2);
      // The slant stays on the flight the cut meets: it never reaches round onto the landing.
      const lo = l.landing !== null && k > l.landing ? l.lines[l.landing + 1] : l.lines[0];
      const hi = l.landing !== null && t <= l.landing ? l.lines[l.landing] : l.lines[l.N - 1];
      const bu = Math.min(hi.u, Math.max(lo.u, u + d));
      const bv = Math.min(hi.v, Math.max(lo.v, v - d));
      const brk: TurnLine = { P: sidePoint(l.inner, bu), O: sidePoint(l.outer, bv), u: bu, v: bv };
      // The lower part: from the foot to the break, every side but the break grown by 1 mm.
      const start = l.lines[0];
      const lower: Vec2[] = [start.P, start.O];
      for (let i = 0; i < l.outer.pts.length; i++) if (l.outer.at[i] > start.v + 1e-7 && l.outer.at[i] < brk.v - 1e-7) lower.push(l.outer.pts[i]);
      const breakEdge = lower.length;
      lower.push(brk.O, brk.P);
      for (let i = l.inner.pts.length - 1; i >= 0; i--) if (l.inner.at[i] < brk.u - 1e-7 && l.inner.at[i] > start.u + 1e-7) lower.push(l.inner.pts[i]);
      const grown = growRing(lower, lower.map((_, i) => (i === breakEdge ? 0 : 1)));
      return { line: [P(brk.O), P(brk.P)], lower: ring(grown) };
    },
    ...(diagnostics.length ? { diagnostics } : {}),
  };
};

const COMMON_CHOICES = { direction: TURN_DIRECTIONS } as const;

export const quarterStairBuilder: StairBuilder<QuarterStairParams> = {
  id: 'quarter',
  label: 'L-shaped (quarter turn)',
  rev: 1,
  defaults: () => ({ ...QUARTER_STAIR_DEFAULTS, risersAuto: true }),
  parse: (raw) =>
    parseWith(raw, { ...QUARTER_STAIR_DEFAULTS } as QuarterStairParams, [...COMMON_NUMBERS, 'winders'], COMMON_FLAGS, {
      ...COMMON_CHOICES,
      turnType: QUARTER_TURN_TYPES,
    }),
  valid: (p) =>
    commonValid(p) &&
    (QUARTER_TURN_TYPES as readonly unknown[]).includes(p.turnType) &&
    Number.isInteger(p.winders) &&
    p.winders >= WINDERS_MIN &&
    p.winders <= WINDERS_MAX,
  fitToSite: (p, site) => fitRisers(p, site),
  summary: (p) => `${p.risers} risers · L, ${p.turnType === 'winders' ? `${p.winders} winders` : 'landing'}`,
  resolve: (p, site) => resolveTurn('quarter', p, site),
};

export const halfStairBuilder: StairBuilder<HalfStairParams> = {
  id: 'half',
  label: 'U-shaped (half turn)',
  rev: 1,
  defaults: () => ({ ...HALF_STAIR_DEFAULTS, risersAuto: true }),
  parse: (raw) => parseWith(raw, { ...HALF_STAIR_DEFAULTS } as HalfStairParams, [...COMMON_NUMBERS, 'landingDepth', 'gap'], COMMON_FLAGS, COMMON_CHOICES),
  valid: (p) => commonValid(p) && p.landingDepth > 0 && p.gap >= 0,
  fitToSite: (p, site) => fitRisers(p, site),
  summary: (p) => `${p.risers} risers · U, landing ${Math.round(p.landingDepth)}`,
  resolve: (p, site) => resolveTurn('half', p, site),
};

/** The effective split of a turned stair on its site (risers up to the turn); null = no layout. */
export const turnStairSplit = (builder: 'quarter' | 'half', p: TurnStairParams & Partial<QuarterStairParams & HalfStairParams>, site: StairSite): number | null =>
  turnLayoutOf(builder, p, site)?.n1 ?? null;
