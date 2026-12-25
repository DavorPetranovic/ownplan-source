/**
 * Stair builder 'stringer' (v117, v121): a straight flight of open treads on
 * steel stringers. Slab treads stand on one to three stringers that run up
 * under the flight, carried by a short post on each stringer or by one long
 * cross riser that runs over all of them, flat or a T with a bearing plate.
 * Each stringer stands on the home floor at its foot (or ends in a level foot
 * under the lowest tread) and is cut square at the arrival edge at its top.
 *
 * The flight itself is the 'basic' one with its risers and concrete off: the
 * plan symbol, the metrics, the plan-cut break and the tread plates come from
 * `basicStairBuilder`, so a stringer stair draws, schedules, takes a railing
 * and cuts a stairwell exactly as a straight flight with the same going,
 * risers, width, tread and nosing does. This builder adds the steel. A first
 * riser of its own height, a top tread of its own depth and a top tread flush
 * with the arrival floor are the same 'basic' flight lifted, stretched at its
 * last tread, or counted with one riser more (`stringerStairFlight`).
 *
 * Frame (as 'basic'): x up the flight from the bottom riser line, y across it
 * (centred), z up from the home storey. Tread i spans x from i·going - nosing
 * to (i + 1)·going (the top tread to the arrival edge) with its top at the
 * first riser + i·riser height.
 *
 * Steel, in the side view: the stringer's top edge is the pitch line that
 * passes `stringerGap` under the back edge of every tread (under its bearing
 * plate, where it has one), where tread and stringer come closest; its bottom
 * edge is that line lowered by `stringerDepth` measured square to the pitch.
 * Under a top tread deep enough for the pitch line to reach it, the stringer
 * runs on level against its underside. A post stands at the middle of its
 * tread's going, a cross riser at the middle of its tread's depth, from the
 * stringer up to the tread. A support whose stringer has not left the floor
 * yet stands on the floor.
 */
import type { Vec2 } from '../geometry/vec2';
import { triangulateFlat } from '../blocks/polygon-triangulation-2d';
import {
  BASIC_STAIR_DEFAULTS,
  basicAutoRisers,
  basicStairBuilder,
  basicStairLimits,
  basicStairProfile,
  type BasicStairLimits,
  type BasicStairParams,
} from './basic';
import { appendPrismAcrossY, appendTeeAcrossY, BOX_TRIS } from './prism';
import type { StairBuilder, StairDiagnostic, StairLocal, StairLocalMesh, StairSite } from './types';

/** The stringer counts a flight can have: one under the middle, a pair set in from the edges, or the pair and one in the middle (v121). */
export const STRINGER_COUNTS = [1, 2, 3] as const;
/** What carries a tread on the stringers: a post on each, or one cross riser over all of them (v121). */
export const STRINGER_SUPPORTS = ['post', 'bar'] as const;
/** How a stringer ends at its foot: run down to the floor, or level under the lowest tread (v121). */
export const STRINGER_FEET = ['floor', 'level'] as const;
export type StringerSupport = (typeof STRINGER_SUPPORTS)[number];
export type StringerFoot = (typeof STRINGER_FEET)[number];

/** A type alias (not an interface), so it is assignable to `StairParams`. */
export type StringerStairParams = {
  width: number;
  going: number;
  risers: number;
  /** As 'basic': the riser count follows the stair height and the going. */
  risersAuto: boolean;
  /** Slab tread thickness (mm). */
  treadThickness: number;
  /** Tread front past the riser line (mm). */
  nosing: number;
  /** Height of the first riser (mm) when it differs from the others, which share the rest; 0 = all alike (v121). */
  firstRiser: number;
  /** The top tread lies flush with the arrival floor: the flight has a tread for every riser (v121). */
  topFlush: boolean;
  /** Depth of the top tread, nose to back (mm); 0 = as the others (v121). */
  topTreadDepth: number;
  /** 1 = one stringer under the middle; 2 = a pair, `stringerInset` in from each edge; 3 = the pair and one in the middle. */
  stringers: number;
  /** Two or three: flight edge to the centreline of the outer stringer (mm). */
  stringerInset: number;
  /** Stringer depth, square to the pitch (mm). */
  stringerDepth: number;
  /** Stringer thickness across the flight (mm). */
  stringerThickness: number;
  /** Clear height between the stringer and the back edge of each tread, where they come closest (mm). */
  stringerGap: number;
  stringerFoot: StringerFoot;
  support: StringerSupport;
  /** Post size, square (mm). */
  postSize: number;
  /** Cross riser thickness (mm). */
  barThickness: number;
  /** Flight edge to the end of a cross riser (mm). */
  barInset: number;
  /** Bearing plate on top of each cross riser, under its tread (mm); 0 = none, a flat bar. */
  plateThickness: number;
  /** How far the plate stays inside the tread on every side (mm). */
  plateInset: number;
};

export const STRINGER_STAIR_DEFAULTS = {
  width: 1200,
  going: 300,
  risers: 17,
  risersAuto: false,
  treadThickness: 50,
  nosing: 0,
  firstRiser: 0,
  topFlush: false,
  topTreadDepth: 0,
  stringers: 2,
  stringerInset: 250,
  stringerDepth: 200,
  stringerThickness: 75,
  stringerGap: 40,
  stringerFoot: 'floor',
  support: 'post',
  postSize: 50,
  barThickness: 25,
  barInset: 150,
  plateThickness: 0,
  plateInset: 5,
} as const;

const NUMBER_KEYS = [
  'width',
  'going',
  'risers',
  'treadThickness',
  'nosing',
  'stringers',
  'stringerInset',
  'stringerDepth',
  'stringerThickness',
  'stringerGap',
  'postSize',
  'firstRiser',
  'topTreadDepth',
  'barThickness',
  'barInset',
  'plateThickness',
  'plateInset',
] as const;
const FLAG_KEYS = ['risersAuto', 'topFlush'] as const;
/** Keys holding one name of a list. A name this build does not know is unreadable, never replaced by the default. */
const CHOICE_KEYS = { stringerFoot: STRINGER_FEET, support: STRINGER_SUPPORTS } as const;

/** Riser height (mm) when no storey above sets the rise (as 'basic'). */
const DEFAULT_RISER_MM = 175;

/** Length tolerance (mm). */
const EPS = 1e-6;

/** The flight as a 'basic' one with its treads only. */
const asBasic = (p: StringerStairParams): BasicStairParams => ({
  ...BASIC_STAIR_DEFAULTS,
  width: p.width,
  going: p.going,
  risers: p.risers,
  risersAuto: p.risersAuto,
  treadThickness: p.treadThickness,
  nosing: p.nosing,
  treadOn: true,
  riserOn: false,
  concreteOn: false,
});

/** A stringer flight as the 'basic' one it is drawn from, and the numbers that differ. */
export interface StringerFlight {
  /** The 'basic' flight and its site: the same treads `lift` lower, the top one a going deep. */
  basic: BasicStairParams;
  site: StairSite;
  /** First riser line to the arrival edge (mm). */
  run: number;
  rise: number;
  /** Height of the first riser, and of the others (mm). */
  first: number;
  rh: number;
  /** Treads, the flush top one included. */
  steps: number;
  lift: number;
  /** Going of the top tread: its riser line to the arrival edge (mm). */
  topGoing: number;
  /** Every riser and tread is alike: the 'basic' flight is this flight. */
  plain: boolean;
}

/** The nosing as 'basic' draws it. */
const drawnNosing = (p: Pick<StringerStairParams, 'going' | 'nosing'>): number => Math.min(Math.max(p.nosing, 0), p.going / 2);

/** The going of the top tread: what its depth leaves past the nosing, at least half a going. */
const topGoingOf = (p: Pick<StringerStairParams, 'going' | 'nosing' | 'topTreadDepth'>): number =>
  p.topTreadDepth > 0 ? Math.max(p.topTreadDepth - drawnNosing(p), p.going / 2) : p.going;

/** The smallest and the largest first riser: it holds its tread above the floor and leaves the others at least half the mean. */
const firstRiserRange = (p: StringerStairParams, mean: number): [number, number] => [
  Math.min(p.treadThickness, mean),
  (mean * (Math.ceil(p.risers - 1) + 2)) / 2,
];

/** The flight of these parameters on a site; null = degenerate (no body). */
export const stringerStairFlight = (p: StringerStairParams, site: StairSite): StringerFlight | null => {
  const { width, going: g, risers } = p;
  if (!(risers >= 2) || !(width > 0) || !(g > 0)) return null;
  const rise = site.storeyRise ?? risers * DEFAULT_RISER_MM;
  const mean = rise / risers;
  if (!(mean > 0)) return null;
  const others = Math.ceil(risers - 1);
  const own = p.firstRiser > 0;
  const [firstMin, firstMax] = firstRiserRange(p, mean);
  const first = own ? Math.min(Math.max(p.firstRiser, firstMin), firstMax) : mean;
  const rh = own ? (rise - first) / others : mean;
  const steps = p.topFlush ? others + 1 : others;
  const topGoing = topGoingOf(p);
  const plain = !p.topFlush && !own && topGoing === g;
  return {
    basic: plain ? asBasic(p) : { ...asBasic(p), risers: steps + 1 },
    site: plain ? site : { baseZ: site.baseZ, storeyRise: (steps + 1) * rh },
    run: (steps - 1) * g + topGoing,
    rise,
    first,
    rh,
    steps,
    lift: first - rh,
    topGoing,
    plain,
  };
};

/** The limits that follow the riser heights (mm): a stored value past one is drawn at it. */
export interface StringerRiserLimits extends BasicStairLimits {
  firstRiserMin: number;
  firstRiser: number;
  /** A bearing plate leaves some riser under it. */
  plateThickness: number;
}

/** The limits of a flight that need its site, for every surface that takes a size (as `basicStairLimits`). */
export const stringerRiserLimits = (p: StringerStairParams, site: StairSite): StringerRiserLimits => {
  const f = stringerStairFlight(p, site);
  if (!f) return { ...basicStairLimits(p, site), firstRiserMin: 0, firstRiser: 0, plateThickness: 0 };
  const lim = basicStairLimits(f.basic, f.site);
  const [firstRiserMin, firstRiser] = firstRiserRange(p, f.rise / p.risers);
  const tread = Math.min(Math.max(p.treadThickness, 0), lim.treadThickness);
  return { ...lim, firstRiserMin, firstRiser, plateThickness: Math.max(0, Math.min(f.first, f.rh) - tread - 1) };
};

/** The sizes the body draws within (mm): a stored value past one is drawn at it. */
export interface StringerStairLimits {
  /** The stringers share the width between them, so they never overlap. */
  stringerThickness: number;
  /** The inset of the outer stringers, smallest and largest: they stay inside the flight and clear of each other. */
  stringerInsetMin: number;
  stringerInset: number;
  /** A post, and a cross riser, is at most half the going long (of the top tread, when that is shorter). */
  postSize: number;
  barThickness: number;
  /** A cross riser ends inside its plate and reaches the middle of the outer stringers. */
  barInsetMin: number;
  barInset: number;
  plateInset: number;
  /** The smallest top tread, nose to back: its going is at least half the others'. */
  topTreadDepthMin: number;
}

export const stringerStairLimits = (
  p: Pick<
    StringerStairParams,
    'width' | 'going' | 'nosing' | 'topTreadDepth' | 'stringers' | 'stringerThickness' | 'stringerInset' | 'plateThickness' | 'plateInset'
  >,
): StringerStairLimits => {
  const n = p.stringers;
  const half = p.width / 2;
  const max = Math.max(0, p.width / n);
  const st = Math.min(Math.max(p.stringerThickness, 1), Math.max(1, max));
  const insetMax = Math.max(st / 2, half - (n === 3 ? st : st / 2));
  const going = Math.min(p.going, topGoingOf(p));
  const outer = n === 1 ? Math.max(0, half - st / 2) : Math.min(Math.max(p.stringerInset, st / 2), insetMax);
  const plateInset = Math.max(0, Math.min(going / 8, outer - 1));
  const drawnPlateInset = Math.min(Math.max(p.plateInset, 0), plateInset);
  // Inside the plate at each end by 1 mm (less on a flight hardly wider than that), also over a stringer as wide as the flight.
  const barInsetMin = p.plateThickness > 0 ? drawnPlateInset + Math.min(1, (half - drawnPlateInset) / 2) : 0;
  return {
    stringerThickness: max,
    stringerInsetMin: st / 2,
    stringerInset: insetMax,
    postSize: Math.max(0, going / 2),
    barThickness: Math.max(0, going / 2),
    barInsetMin,
    barInset: Math.max(outer, barInsetMin),
    plateInset,
    topTreadDepthMin: drawnNosing(p) + p.going / 2,
  };
};

/** One cross riser in the side view. */
export interface StringerBar {
  /** The bar itself; null where the stringer meets the tread. */
  bar: Vec2[] | null;
  /** Its bearing plate; null = a flat bar. */
  plate: Vec2[] | null;
}

/** The side view of a stringer flight: closed rings, counter-clockwise in (x, z). */
export interface StringerProfile {
  flight: StringerFlight;
  /** One ring per tread. */
  treads: Vec2[][];
  /** The stringer's side ring (every stringer has it); null = the flight is too low for one. */
  stringer: Vec2[] | null;
  /** One ring per post, in tread order; [] with cross risers. */
  posts: Vec2[][];
  /** One per tread; [] with posts. */
  bars: StringerBar[];
  /** Stringer centrelines across the flight (y). */
  stringerYs: number[];
  /** Stringer thickness across the flight (mm), as drawn. */
  stringerThickness: number;
  /** Post size across the flight (mm), as drawn: within the room beside each stringer. */
  postSize: number;
  /** Half the length of a cross riser, and of its plate, across the flight (mm). */
  barHalf: number;
  plateHalf: number;
  /** The stringer top line: z at x. */
  topAt: (x: number) => number;
}

/** Clip a convex ring to z >= 0 (Sutherland-Hodgman, one plane). */
const clipAboveFloor = (ring: Vec2[]): Vec2[] => {
  const out: Vec2[] = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const ina = a[1] >= -EPS;
    const inb = b[1] >= -EPS;
    if (ina) out.push([a[0], Math.max(a[1], 0)]);
    if (ina !== inb) {
      const t = a[1] / (a[1] - b[1]);
      out.push([a[0] + t * (b[0] - a[0]), 0]);
    }
  }
  // Drop repeats (a corner exactly on the floor is pushed twice).
  return out.filter((q, i) => {
    const r = out[(i + 1) % out.length];
    return Math.abs(q[0] - r[0]) > EPS || Math.abs(q[1] - r[1]) > EPS;
  });
};

/** Cap triangles of a ring: a fan when it is convex, else by the triangulation block. */
const capTris = (ring: readonly Vec2[]): number[] => {
  const n = ring.length;
  const convex = ring.every((a, i) => {
    const b = ring[(i + 1) % n];
    const c = ring[(i + 2) % n];
    return (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) >= -EPS;
  });
  if (!convex) return Array.from(triangulateFlat(ring.flat(), []));
  const t: number[] = [];
  for (let i = 1; i + 1 < n; i++) t.push(0, i, i + 1);
  return t;
};

/** A ring without repeated points and points on a straight side, which the triangulation would leave out. */
const tidyRing = (ring: readonly Vec2[]): Vec2[] => {
  const out = [...ring];
  for (let i = 0; i < out.length && out.length > 3; ) {
    const a = out[(i + out.length - 1) % out.length];
    const b = out[i];
    const c = out[(i + 1) % out.length];
    const off = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) <= 1e-4 || off <= 1e-4 * Math.hypot(c[0] - a[0], c[1] - a[1])) {
      out.splice(i, 1);
      i = Math.max(0, i - 1);
    } else i++;
  }
  return out;
};

/**
 * The side view of a 'stringer' flight; null = degenerate (no body). Pure in
 * (p, site); stored sizes past a limit are drawn at it.
 */
export const stringerStairProfile = (p: StringerStairParams, site: StairSite): StringerProfile | null => {
  const f = stringerStairFlight(p, site);
  const basic = f && basicStairProfile(f.basic, f.site);
  if (!f || !basic) return null;
  const { width, going: g } = p;
  const { rh, run, steps, first } = f;
  // A stored tread with no thickness (a script wrote it) is the plan of a flight with no body.
  if (!basic.treads.length) {
    const none = { treads: [], stringer: null, posts: [], bars: [], stringerYs: [] };
    return { flight: f, ...none, stringerThickness: 0, postSize: 0, barHalf: 0, plateHalf: 0, topAt: () => 0 };
  }
  const treads = f.plain
    ? basic.treads
    : basic.treads.map((ring, i) => ring.map(([x, z], k): Vec2 => [i === steps - 1 && (k === 1 || k === 2) ? run : x, z + f.lift]));
  // The tread underside as 'basic' draws it (a thick tread is clamped there).
  const b = treads[0][3][1] - treads[0][0][1];

  const lim = stringerStairLimits(p);
  const bar = p.support === 'bar';
  const ps = Math.min(Math.max(bar ? p.barThickness : p.postSize, 1), bar ? lim.barThickness : lim.postSize);
  const st = Math.min(Math.max(p.stringerThickness, 1), Math.max(1, lim.stringerThickness));
  const gap = Math.max(p.stringerGap, 0);
  const sd = Math.max(p.stringerDepth, 1);
  const pt = bar ? Math.max(0, Math.min(p.plateThickness, stringerRiserLimits(p, site).plateThickness)) : 0;
  const pi = pt > 0 ? Math.min(Math.max(p.plateInset, 0), lim.plateInset) : 0;
  const s = rh / g;
  // Pitch line: `gap` under the back edge of every tread a going deep.
  const pitchAt = (x: number): number => s * (x - g) + first - b - pt - gap;
  const dv = sd * Math.sqrt(1 + s * s);
  /** Underside of tread i, or of its plate. */
  const underOf = (i: number): number => treads[i][0][1] - pt;
  const underTop = underOf(steps - 1);
  // The pitch line reaches the top tread: from there the stringer runs level against it.
  const head = !f.plain && pitchAt(run) > underTop + EPS;
  const foot = p.stringerFoot === 'level';

  /** Middle of the support under tread i. */
  const supportX = (i: number): number => {
    const going = i === steps - 1 ? f.topGoing : g;
    if (!bar) return i * g + Math.min(g, going) / 2;
    // The middle of a tread as deep as the others: the steel keeps its spacing under a top tread of its own depth.
    const front = treads[i][0][0];
    return Math.min(front + (g - treads[0][0][0]) / 2, treads[i][1][0] - pi - ps / 2 - 1);
  };
  /** Where a level foot ends: the back of the lowest support. */
  const xFoot = supportX(0) + ps / 2;

  const topAt = (x: number): number => {
    const z = foot ? Math.max(pitchAt(x), underOf(0)) : pitchAt(x);
    return head ? Math.min(z, underTop) : z;
  };
  const x0 = g - (first - b - pt - gap) / s; // pitchAt(x0) = 0
  const xHead = x0 + underTop / s;
  const xLevel = x0 + underOf(0) / s;

  // The stringer: the band between its two edges up to the arrival edge,
  // clipped by the floor.
  let stringer: Vec2[] | null = null;
  const xStart = foot ? xFoot : x0;
  if (xStart < run - EPS && topAt(run) > EPS) {
    let ring: Vec2[];
    if (!head && !foot) {
      ring = clipAboveFloor([
        [x0, pitchAt(x0) - dv],
        [run, pitchAt(run) - dv],
        [run, pitchAt(run)],
        [x0, pitchAt(x0)],
      ]);
    } else {
      // With a level end: both edges by their bends, left to right.
      const lowAt = (x: number): number => Math.max(0, head ? Math.min(pitchAt(x) - dv, underTop - sd) : pitchAt(x) - dv);
      const along = (bends: number[]): number[] => [
        xStart,
        ...bends.filter((x) => x > xStart + EPS && x < run - EPS).sort((l, r) => l - r),
        run,
      ];
      const low = along([x0 + dv / s, ...(head ? [xHead + (dv - sd) / s] : [])]).map((x): Vec2 => [x, lowAt(x)]);
      const top = along([...(foot ? [xLevel] : []), ...(head ? [xHead] : [])]).map((x): Vec2 => [x, Math.max(topAt(x), 0)]);
      ring = tidyRing([...low, ...top.reverse()]);
    }
    if (ring.length >= 3) stringer = ring;
  }

  // One support per tread, from the stringer (or the floor) up to the tread or its plate.
  const bends: Vec2[] = [foot ? [xLevel, underOf(0)] : [x0, 0], ...(head ? [[xHead, underTop] as Vec2] : [])];
  const supportRing = (i: number): Vec2[] | null => {
    const xc = supportX(i);
    const x1 = xc - ps / 2;
    const x2 = xc + ps / 2;
    const zu = underOf(i);
    // The lowest support of a level foot stands on the floor in front of it.
    const onStringer = !!stringer && !(foot && i === 0);
    const z1 = onStringer ? Math.max(topAt(x1), 0) : 0;
    const z2 = onStringer ? Math.max(topAt(x2), 0) : 0;
    if (zu - Math.max(z1, z2) <= EPS) return null;
    // A support across a bend of the stringer's top edge follows it: its
    // underside bends where the stringer leaves the floor, or turns level.
    const under = onStringer ? bends.filter(([x]) => x1 < x - EPS && x < x2 - EPS) : [];
    return [[x1, z1], ...under, [x2, z2], [x2, zu], [x1, zu]];
  };
  const rings = treads.map((_, i) => supportRing(i));
  const plateRing = (i: number): Vec2[] => {
    const [a, c] = treads[i];
    return [[a[0] + pi, a[1] - pt], [c[0] - pi, c[1] - pt], [c[0] - pi, c[1]], [a[0] + pi, a[1]]];
  };

  const half = width / 2;
  const inset = Math.min(Math.max(p.stringerInset, lim.stringerInsetMin), lim.stringerInset);
  const stringerYs = p.stringers === 1 ? [0] : p.stringers === 3 ? [-half + inset, 0, half - inset] : [-half + inset, half - inset];
  // Across the flight a post keeps within the flight and off its neighbour.
  const yc = Math.abs(stringerYs[0]);
  const room = p.stringers === 1 ? width : Math.min(p.stringers === 3 ? yc : 2 * yc, 2 * (half - yc));
  return {
    flight: f,
    treads,
    stringer,
    posts: bar ? [] : rings.filter((r): r is Vec2[] => r !== null),
    bars: bar ? rings.map((r, i) => ({ bar: r, plate: pt > 0 ? plateRing(i) : null })) : [],
    stringerYs,
    stringerThickness: st,
    postSize: Math.max(1, Math.min(ps, room)),
    barHalf: half - Math.min(Math.max(p.barInset, lim.barInsetMin), lim.barInset),
    plateHalf: half - pi,
    topAt,
  };
};

/**
 * Plan, metrics, break and notes of the flight: the 'basic' one, with its last
 * tread stretched to this flight's run and its heights counted from its own
 * first riser.
 */
const flightLocal = (p: StringerStairParams, site: StairSite, f: StringerFlight | null): StairLocal => {
  if (!f || f.plain) return basicStairBuilder.resolve(asBasic(p), site);
  const b = basicStairBuilder.resolve(f.basic, f.site);
  const { run, rise, first, rh, steps, topGoing } = f;
  const g = p.going;
  const end = (steps - 1) * g;
  /** The last tread stretched; the arrow keeps its shape and moves with the arrival edge. */
  const stretch = ([x, y]: Vec2): Vec2 => [x <= end ? x : end + ((x - end) * topGoing) / g, y];
  // Over one short tread the arrow's ends move in with the tread, else it would turn round.
  const short = steps === 1 ? Math.min(1, topGoing / g) : 1;
  const [[start], [tip]] = b.plan.arrow[0];
  const from = ([x, y]: Vec2): Vec2 => [x - start + start * short, y];
  const shift = ([x, y]: Vec2): Vec2 => [x - tip + (short < 1 ? tip * short : tip + run - steps * g), y];
  const outlines = b.plan.outlines.map((ring) => ring.map(stretch));
  const [shaft, ...heads] = b.plan.arrow;
  const nosings: Vec2[] = [[0, first], ...(steps > 1 ? [[end, first + (steps - 1) * rh] as Vec2] : []), [run, rise]];
  return {
    ...b,
    plan: {
      outlines,
      footprint: outlines,
      treads: b.plan.treads,
      arrow: [[from(shaft[0]), shift(shaft[1])], ...heads.map(([u, v]): [Vec2, Vec2] => [shift(u), shift(v)])],
      ...(b.plan.walk ? { walk: [from(b.plan.walk[0]), ...b.plan.walk.slice(1).map(shift)] } : {}),
    },
    metrics: { risers: p.risers, rise, riserHeight: rh, runLength: run, pitch: { nosings, going: g, treads: steps } },
    breakAt(h) {
      if (!(h > 0 && h < rise)) return null;
      const brk = b.breakAt(Math.min(Math.max(h - f.lift, EPS), (steps + 1) * rh - EPS));
      return brk && { line: [stretch(brk.line[0]), stretch(brk.line[1])], lower: brk.lower.map(stretch) };
    },
  };
};

/** How many stringers, in words: "1 stringer", "3 stringers". */
export const stringerCountText = (n: number): string => `${n} stringer${n === 1 ? '' : 's'}`;

export const stringerStairBuilder: StairBuilder<StringerStairParams> = {
  id: 'stringer',
  label: 'Stringer flight (open treads)',
  rev: 2,
  // A new stair counts its risers from its height.
  defaults: () => ({ ...STRINGER_STAIR_DEFAULTS, risersAuto: true }),
  parse(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const r = raw as Record<string, unknown>;
    const out = { ...STRINGER_STAIR_DEFAULTS } as StringerStairParams;
    for (const k of NUMBER_KEYS) {
      if (r[k] === undefined) continue; // absent = default
      if (typeof r[k] !== 'number' || !Number.isFinite(r[k])) return null;
      out[k] = r[k] as number;
    }
    for (const k of FLAG_KEYS) {
      if (r[k] === undefined) continue; // absent = default
      if (typeof r[k] !== 'boolean') return null;
      out[k] = r[k] as boolean;
    }
    const choices: Record<string, unknown> = out;
    for (const k of Object.keys(CHOICE_KEYS) as (keyof typeof CHOICE_KEYS)[]) {
      const v = r[k];
      if (v === undefined) continue; // absent = default
      if (typeof v !== 'string' || !(CHOICE_KEYS[k] as readonly string[]).includes(v)) return null;
      choices[k] = v;
    }
    // A stringer count this build does not draw (a newer build wrote it) makes the
    // seed unreadable: a fallback would be written back over it by the next edit.
    if (!(STRINGER_COUNTS as readonly number[]).includes(out.stringers)) return null;
    return out; // no range check: a stored risers = 1 still draws its outline
  },
  // As 'basic': risers is a whole count, sizes are positive. The insets and the
  // support sizes have limits that follow the width and the going: they are clamps
  // in the body, so narrowing the flight is never the edit that fails.
  valid: (p) =>
    p.width > 0 &&
    p.going > 0 &&
    p.risers >= 2 &&
    Number.isInteger(p.risers) &&
    p.treadThickness > 0 &&
    p.nosing >= 0 &&
    p.nosing < p.going &&
    (STRINGER_COUNTS as readonly number[]).includes(p.stringers) &&
    p.stringerInset >= 0 &&
    p.stringerDepth > 0 &&
    p.stringerThickness > 0 &&
    p.stringerGap >= 0 &&
    p.postSize > 0 &&
    p.barThickness > 0 &&
    p.barInset >= 0 &&
    p.plateThickness >= 0 &&
    p.plateInset >= 0 &&
    p.firstRiser >= 0 &&
    p.topTreadDepth >= 0 &&
    (STRINGER_FEET as readonly unknown[]).includes(p.stringerFoot) &&
    (STRINGER_SUPPORTS as readonly unknown[]).includes(p.support),
  fitToSite(p, site) {
    if (!p.risersAuto) return null;
    const n = basicAutoRisers(site.storeyRise, p.going);
    return n !== null && n !== p.risers ? { ...p, risers: n } : null;
  },
  summary(p) {
    const steps = Math.max(0, p.topFlush ? p.risers : p.risers - 1);
    const run = steps > 0 ? (steps - 1) * p.going + topGoingOf(p) : 0;
    return `${p.risers} risers · run ${Math.round(run)} mm · ${stringerCountText(p.stringers)}`;
  },
  resolve(p, site) {
    const profile = stringerStairProfile(p, site);
    const flight = flightLocal(p, site, profile?.flight ?? null);
    // The flight's own notes, under this builder's name.
    const diagnostics: StairDiagnostic[] = (flight.diagnostics ?? []).map((d) => ({ ...d, rule: d.rule.replace(/^basic\./, 'stringer.') }));
    if (profile && !profile.stringer && profile.treads.length) {
      diagnostics.push({ rule: 'stringer.noStringer', message: 'The flight is too low for a stringer: the treads stand on the floor.' });
    }
    const half = p.width / 2;
    const body = (): StairLocalMesh[] => {
      if (!profile) return [];
      const out: StairLocalMesh[] = [];
      const part = (name: StairLocalMesh['part']): StairLocalMesh => {
        const mesh: StairLocalMesh = { positions: [], indices: [], part: name };
        out.push(mesh);
        return mesh;
      };
      if (!profile.treads.length) return [];
      const treads = part('tread');
      for (const ring of profile.treads) appendPrismAcrossY(treads, ring, BOX_TRIS, -half, half);
      if (profile.stringer) {
        const mesh = part('stringer');
        const tris = capTris(profile.stringer);
        const t = profile.stringerThickness / 2;
        for (const y of profile.stringerYs) appendPrismAcrossY(mesh, profile.stringer, tris, y - t, y + t);
      }
      if (profile.posts.length) {
        const mesh = part('post');
        const t = profile.postSize / 2;
        for (const y of profile.stringerYs) for (const ring of profile.posts) appendPrismAcrossY(mesh, ring, capTris(ring), y - t, y + t);
      }
      if (profile.bars.some((x) => x.bar || x.plate)) {
        const mesh = part('riser');
        const { barHalf, plateHalf } = profile;
        for (const { bar, plate } of profile.bars) {
          if (bar && plate) appendTeeAcrossY(mesh, bar, capTris(bar), barHalf, plate, plateHalf);
          else if (bar) appendPrismAcrossY(mesh, bar, capTris(bar), -barHalf, barHalf);
          else if (plate) appendPrismAcrossY(mesh, plate, BOX_TRIS, -plateHalf, plateHalf);
        }
      }
      return out;
    };
    return {
      plan: flight.plan,
      metrics: flight.metrics,
      body,
      breakAt: (h) => flight.breakAt(h),
      ...(diagnostics.length ? { diagnostics } : {}),
    };
  },
};
