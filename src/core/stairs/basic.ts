/**
 * Stair builder 'basic': the straight flight. Plan symbology, metrics and the
 * plan-cut break are the v67-v77 expressions written in the stair frame
 * (core/stairs/resolve.ts places them); with nosing 0 they are bit-identical to
 * v77 (tests/stairBasicParity.test.ts checks them against a frozen copy of the
 * old code), so do not reorder that arithmetic.
 *
 * The body (v79) is up to three parts in the flight's side view, each pushed
 * across the width as one closed mesh: the concrete flight with a waist soffit
 * parallel to the pitch, the tread plates and the riser plates. The FINISHED
 * profile (riser faces at i x going, tread tops at (i + 1) x riser height) never
 * moves: the concrete is that profile set back by the riser thickness and down
 * by the tread thickness, and a part switched off gives its space back to it.
 *
 * Frame: x up the flight from the bottom riser face, y across it (centred),
 * z up from the home storey. Plan run = (risers - 1) x going: the top riser
 * lands on the arrival floor.
 *
 * Connections: how the concrete meets the floors. Bottom 'floor' (the foot
 * stands on the home level) or 'recess' (set down below it); top 'edge' (cut
 * at the arrival edge), 'slab' (carried on as a slab piece behind its own top
 * riser) or 'taper' (the waist runs on past the top riser until its soffit
 * meets the underside of the arrival slab, v80). They act only while the concrete is on, and they never move the
 * finished profile, the plan symbol or the metrics. With the default types the
 * output is the rev 2 output bit for bit (tests/stairBasicConnections.test.ts
 * checks it against a frozen copy), so do not reorder that arithmetic either.
 */
import type { Vec2 } from '../geometry/vec2';
import { appendPrismAcrossY, BOX_TRIS } from './prism';
import type { StairBuilder, StairDiagnostic, StairLocalMesh, StairPart, StairSite } from './types';

/** How the concrete meets the home floor: on it, or set down below it. */
export const BASIC_BOTTOM_TYPES = ['floor', 'recess'] as const;
/**
 * How the concrete meets the arrival floor: cut at its edge, carried into the
 * slab as a slab piece, or tapered: the waist goes on until it meets the slab
 * soffit (v80; an older build refuses a stair with it).
 */
export const BASIC_TOP_TYPES = ['edge', 'slab', 'taper'] as const;
export type BasicBottomType = (typeof BASIC_BOTTOM_TYPES)[number];
export type BasicTopType = (typeof BASIC_TOP_TYPES)[number];
/** The name each connection type is shown under. */
export const BASIC_CONNECTION_LABELS: Record<BasicBottomType | BasicTopType, string> = {
  floor: 'On floor',
  recess: 'Set down',
  edge: 'To edge',
  slab: 'Into slab',
  taper: 'Taper to slab',
};

/** A type alias (not an interface), so it is assignable to `StairParams`. */
export type BasicStairParams = {
  width: number;
  going: number;
  risers: number;
  /**
   * The riser count follows the stair height and the going (v80,
   * {@link basicAutoRisers}): kept in `risers` by `fitToSite` on every edit.
   * A count the user picks switches it off. Absent (a stair stored before
   * v80) = off: its stored count stays.
   */
  risersAuto: boolean;
  /** Which parts are built. All off = plan symbol only. */
  treadOn: boolean;
  riserOn: boolean;
  concreteOn: boolean;
  /** Tread plate thickness (mm). */
  treadThickness: number;
  /** Riser plate thickness (mm). */
  riserThickness: number;
  /** Concrete waist (mm): perpendicular from the concrete's re-entrant corners to the soffit. */
  waist: number;
  /** Tread projection past the riser face (mm). */
  nosing: number;
  /** Connection of the concrete at the foot. */
  bottomType: BasicBottomType;
  /** 'recess': how far the concrete foot is set down below the home level (mm). */
  bottomDrop: number;
  /** Connection of the concrete at the top. */
  topType: BasicTopType;
  /** 'slab': length of the slab piece past the arrival edge (mm). 'taper' derives its own. */
  topLength: number;
  /** 'slab': thickness of the slab piece; 'taper': thickness of the slab the waist meets (mm). */
  topThickness: number;
  /** 'slab', 'taper': how far the top of the slab lies below the arrival level (mm). */
  topDrop: number;
};

export const BASIC_STAIR_DEFAULTS = {
  width: 900,
  going: 250,
  risers: 17,
  risersAuto: false,
  treadOn: true,
  riserOn: true,
  concreteOn: true,
  treadThickness: 40,
  riserThickness: 20,
  waist: 150,
  nosing: 0,
  bottomType: 'floor',
  bottomDrop: 50,
  topType: 'edge',
  topLength: 400,
  topThickness: 200,
  topDrop: 0,
} as const;

const NUMBER_KEYS = [
  'width',
  'going',
  'risers',
  'treadThickness',
  'riserThickness',
  'waist',
  'nosing',
  'bottomDrop',
  'topLength',
  'topThickness',
  'topDrop',
] as const;
const FLAG_KEYS = ['risersAuto', 'treadOn', 'riserOn', 'concreteOn'] as const;
/** Keys holding one name of a list. A name this build does not know is unreadable, never replaced by the default. */
const CHOICE_KEYS = { bottomType: BASIC_BOTTOM_TYPES, topType: BASIC_TOP_TYPES } as const;

/** Riser height (mm) when no storey above sets the rise. */
const DEFAULT_RISER_MM = 175;

/** The step a riser count is picked for: two risers plus one going (mm). */
export const BASIC_TARGET_STEP = 600;
/** Riser height bounds (mm, the NCC range for a stair): the count keeps the riser within them. */
export const BASIC_MAX_RISER = 190;
export const BASIC_MIN_RISER = 115;
/** The most risers an automatic count gives (about 30 m of stair); above it the count is left as it is. */
export const BASIC_MAX_AUTO_RISERS = 200;

/**
 * The riser count for a stair `height` with this `going`: the whole count whose
 * riser height is nearest to the one that makes two risers plus one going
 * {@link BASIC_TARGET_STEP} (kept within {@link BASIC_MIN_RISER} ..
 * {@link BASIC_MAX_RISER}), raised while a riser would be over the maximum.
 * At least 2. Null = no height or no going to count from.
 */
export const basicAutoRisers = (height: number | null, going: number): number | null => {
  if (height === null || !Number.isFinite(height) || !(height > 0) || !(going > 0)) return null;
  const target = Math.min(BASIC_MAX_RISER, Math.max(BASIC_MIN_RISER, (BASIC_TARGET_STEP - going) / 2));
  let n = Math.max(2, Math.round(height / target));
  while (height / n > BASIC_MAX_RISER + 1e-9) n++;
  // A height that is a slip (a value in the wrong unit) keeps the stored count
  // instead of building thousands of steps.
  return n <= BASIC_MAX_AUTO_RISERS ? n : null;
};

/** A tread plate is at most this share of the riser height (the riser plate keeps the rest). */
const MAX_TREAD_SHARE = 0.8;

/** Length tolerance (mm) for where the soffit meets the floor. */
const EPS = 1e-6;

/** A slab piece at the top is at least this much longer than the riser plate (mm). */
const MIN_SLAB_PAST_RISER = 50;

/** The largest plate sizes the body draws (mm): a stored value above one is drawn at it. */
export interface BasicStairLimits {
  treadThickness: number;
  riserThickness: number;
  nosing: number;
}

const limitsFor = (going: number, rh: number): BasicStairLimits => ({
  treadThickness: MAX_TREAD_SHARE * rh,
  riserThickness: going / 2,
  nosing: going / 2,
});

/**
 * The plate limits of a flight on its site, for every surface that takes a
 * size (the Properties card, the stair editor): what they accept is what the
 * body draws. The tread limit follows the riser height, so it needs the site.
 */
export const basicStairLimits = (p: Pick<BasicStairParams, 'going' | 'risers'>, site: StairSite): BasicStairLimits => {
  const rh = p.risers > 0 ? (site.storeyRise ?? p.risers * DEFAULT_RISER_MM) / p.risers : 0;
  return limitsFor(p.going, rh > 0 ? rh : 0);
};

/**
 * The sizes the body is built with. Stored values are clamped here, so a value
 * that fails `valid` (a file or script wrote it) still draws a closed body:
 * `a` riser plate, `b` tread plate, `n` nosing, `w` waist.
 */
const effectiveSizes = (p: BasicStairParams, rh: number): { a: number; b: number; n: number; w: number; treadClamped: boolean } => {
  const lim = limitsFor(p.going, rh);
  const a = p.riserOn ? Math.min(Math.max(p.riserThickness, 0), lim.riserThickness) : 0;
  const b = p.treadOn ? Math.min(Math.max(p.treadThickness, 0), lim.treadThickness) : 0;
  const n = p.treadOn && b > 0 ? Math.max(0, Math.min(p.nosing, lim.nosing)) : 0;
  const w = Math.max(p.waist, 1);
  return { a, b, n, w, treadClamped: p.treadOn && p.treadThickness > MAX_TREAD_SHARE * rh };
};

/** The numbers every part of a flight is built from. */
interface Flight {
  /** Going. */
  g: number;
  rise: number;
  /** Riser height. */
  rh: number;
  steps: number;
  run: number;
  a: number;
  b: number;
  n: number;
  /** Vertical depth of the waist. */
  d: number;
  treadClamped: boolean;
}

/** The numbers of a flight on its site; null = degenerate (no body). */
const flightOf = (p: BasicStairParams, site: StairSite): Flight | null => {
  const { width, going: g, risers } = p;
  if (risers < 2 || width <= 0 || g <= 0) return null;
  const rise = site.storeyRise ?? risers * DEFAULT_RISER_MM;
  const rh = rise / risers;
  if (!(rh > 0)) return null;
  // A whole count gives risers - 1 steps. A fractional count already stored draws
  // one step more than its outline, as it always did.
  const steps = Math.ceil(risers - 1);
  const run = steps * g;
  const { a, b, n, w, treadClamped } = effectiveSizes(p, rh);
  const d = (w * Math.sqrt(g * g + rh * rh)) / g;
  return { g, rise, rh, steps, run, a, b, n, d, treadClamped };
};

type FlightLine = Pick<Flight, 'g' | 'rise' | 'rh' | 'run' | 'steps' | 'a' | 'b' | 'd'>;

/** The soffit line at x: the pitch line through the concrete's re-entrant corners, lowered by the waist. */
const soffitAt = (f: Pick<Flight, 'g' | 'rh' | 'a' | 'b' | 'd'>, x: number): number => (f.rh / f.g) * (x - f.a) - f.b - f.d;

/**
 * The largest and smallest connection sizes the body draws (mm): a stored value
 * past one is drawn at it. They follow the flight and its site, so the edit
 * gate (`valid`) cannot hold them.
 */
export interface BasicStairEndLimits {
  /** Largest set-down of the foot: down to where the soffit line meets the front face. */
  bottomDrop: number;
  /** Largest drop of the slab piece below the arrival level: one riser, down to the top tread. */
  topDrop: number;
  /** Smallest length of the slab piece. */
  topLengthMin: number;
  /**
   * Smallest thickness of the slab piece: where the soffit reaches its end face.
   * With 'taper' picked the length follows the thickness, so any thickness from
   * 1 mm is drawn: the limit is 1.
   */
  topThicknessMin: number;
}

/** The slab piece at the top as drawn. */
type SlabPiece = NonNullable<BasicProfile['ends']['top']>;

/**
 * Both connections as drawn, with their limits. The limits come from the stored
 * numbers whatever the picked types; the shapes follow the types, and only
 * while the concrete is on. With 'floor' and 'edge' this is the plain flight:
 * `drop` 0 (so `zb` is +0 and `xfRaw` the same doubles as without it), `xr` = run.
 */
const effectiveEnds = (
  p: BasicStairParams,
  f: FlightLine,
): {
  zb: number;
  drop: number;
  /** Where the soffit line meets the underside of the foot. */
  xfRaw: number;
  xr: number;
  top: SlabPiece | null;
  bottomClamped: boolean;
  topClamped: boolean;
  topSkipped: boolean;
  topStepped: boolean;
  limits: BasicStairEndLimits;
} => {
  const dropMax = f.b + f.d;
  const topDropMax = f.rise - f.steps * f.rh;
  const lengthMin = f.a + MIN_SLAB_PAST_RISER;
  const dT = Math.min(Math.max(p.topDrop, 0), topDropMax);
  const zt = f.rise - dT;
  // 'taper': the piece ends where the soffit line reaches the slab soffit, so
  // its length follows the thickness. A slab too thick for that (the soffit
  // meets it before the shortest piece) is drawn as the shortest slab piece:
  // the waist meets the slab face with a step at the top riser.
  const taper = p.concreteOn && p.topType === 'taper';
  const T = Math.max(p.topThickness, 1);
  const xMeet = f.a + ((zt - T + f.b + f.d) * f.g) / f.rh;
  const taperLength = xMeet - f.run;
  const length = taper ? Math.max(taperLength, lengthMin) : Math.max(p.topLength, lengthMin);
  const xE = f.run + length;
  // The soffit must have reached the slab soffit by the end face, and the piece keeps some body.
  const tMin = Math.max(zt - soffitAt(f, xE), 1);

  const recess = p.concreteOn && p.bottomType === 'recess';
  const drop = recess ? Math.min(Math.max(p.bottomDrop, 0), dropMax) : 0;
  const zb = 0 - drop;
  const xfRaw = f.a + ((f.b + f.d - drop) * f.g) / f.rh;
  // A slab piece needs a soffit at the arrival edge to grow from.
  const wanted = p.concreteOn && (p.topType === 'slab' || taper);
  const slab = wanted && xfRaw < f.run - EPS;
  let top: SlabPiece | null = null;
  if (slab) {
    // A full taper meets the slab soffit exactly at the end face: written so, not recomputed.
    const tapered = taper && taperLength >= lengthMin;
    const thickness = tapered ? T : Math.max(p.topThickness, tMin);
    const F = zt - thickness;
    const xs = tapered ? xE : f.a + ((F + f.b + f.d) * f.g) / f.rh;
    top = { xE, zt, F, xs, length, thickness, drop: dT };
  }
  return {
    zb,
    drop,
    xfRaw,
    xr: slab ? f.run + f.a : f.run,
    top,
    bottomClamped: recess && p.bottomDrop > dropMax,
    topClamped: slab && p.topDrop > topDropMax,
    topSkipped: wanted && !slab,
    // Only a slab whose soffit lies below the soffit at the top riser steps there; a little
    // thinner, the waist still meets it just past the riser and the piece runs on flat.
    topStepped: slab && taper && taperLength <= f.a,
    limits: { bottomDrop: dropMax, topDrop: topDropMax, topLengthMin: lengthMin, topThicknessMin: taper ? 1 : tMin },
  };
};

/**
 * The connection limits of a flight on its site, for every surface that takes
 * a size (the Properties card, the stair editor): what they accept is what the
 * body draws. From the stored numbers whatever the picked types, so a size can
 * be set before its type is picked. null = degenerate flight (no body).
 */
export const basicStairEndLimits = (p: BasicStairParams, site: StairSite): BasicStairEndLimits | null => {
  const f = flightOf(p, site);
  return f ? effectiveEnds(p, f).limits : null;
};

/** The flight's side view (x up the flight, z up): what the body is pushed from, and what the stair editor draws. */
export interface BasicProfile {
  rise: number;
  /** Riser height. */
  rh: number;
  run: number;
  /** Effective riser plate thickness (0 = no riser plates). */
  a: number;
  /** Effective tread plate thickness (0 = no tread plates). */
  b: number;
  /** Effective nosing. */
  n: number;
  /** Vertical depth of the waist: from the pitch line through the concrete's re-entrant corners down to the soffit. */
  d: number;
  /** Where the soffit leaves the floor (the set-down level for a 'recess' foot); null = the flight is too short for a soffit (solid block). */
  xf: number | null;
  /** One four-point ring per tread plate, counter-clockwise; [] = treads off. */
  treads: Vec2[][];
  /** One four-point ring per riser plate, counter-clockwise; [] = risers off. */
  risers: Vec2[][];
  /** The concrete ring (counter-clockwise) with its triangles as ring indices; null = concrete off. */
  concrete: { ring: Vec2[]; tris: number[] } | null;
  /** The stored tread thickness is over the limit and was drawn at the limit. */
  treadClamped: boolean;
  /** The connections of the concrete as drawn. With the concrete off: the plain flight (0, 0, run, null). */
  ends: {
    /** Underside of the foot: 0, or minus the effective set-down. */
    zb: number;
    /** Effective set-down (0 for 'floor'). */
    drop: number;
    /** The concrete's last column line: run, or run + a (the concrete face of the top riser) with a slab piece. */
    xr: number;
    /** The slab piece as drawn; null = the top is cut at the arrival edge. */
    top: {
      /** End face. */
      xE: number;
      /** Top of the piece. */
      zt: number;
      /** Flat underside of the piece. */
      F: number;
      /** Where the soffit line reaches `F`: before `xr` for a thick piece (it steps down there), at `xE` for the thinnest. */
      xs: number;
      /** Effective length past the arrival edge. */
      length: number;
      /** Effective thickness. */
      thickness: number;
      /** Effective drop below the arrival level. */
      drop: number;
    } | null;
  };
  /** The stored set-down is over its limit and was drawn at the limit. */
  bottomClamped: boolean;
  /** The stored slab drop is over its limit and was drawn at the limit. */
  topClamped: boolean;
  /** 'slab' is picked, but the flight has no soffit at the arrival edge: drawn as 'edge'. */
  topSkipped: boolean;
}

/**
 * The side view of a 'basic' flight; null = degenerate (no body). Abutting
 * faces of different parts are written with the same expressions, so they
 * coincide exactly.
 */
export const basicStairProfile = (p: BasicStairParams, site: StairSite): BasicProfile | null => {
  const flight = flightOf(p, site);
  if (!flight) return null;
  const { g, rise, rh, steps, run, a, b, n, d, treadClamped } = flight;
  const { zb, drop, xfRaw, xr, top, bottomClamped, topClamped, topSkipped } = effectiveEnds(p, flight);

  // Tread i lies on the concrete and runs back under the next riser plate; the
  // top tread stops at the arrival edge, or runs back to the top riser's
  // concrete face when there is a slab piece.
  const treads: Vec2[][] = [];
  if (p.treadOn && b > 0) {
    for (let i = 0; i < steps; i++) {
      const xb = i < steps - 1 || top ? (i + 1) * g + a : run;
      treads.push([
        [i * g - n, (i + 1) * rh - b],
        [xb, (i + 1) * rh - b],
        [xb, (i + 1) * rh],
        [i * g - n, (i + 1) * rh],
      ]);
    }
  }
  // Riser i stands on the tread below (the floor for the first) and stops under
  // its own tread. The top riser is the arrival floor edge: no plate. A slab
  // piece is the exception: its concrete face stands behind a plate of its own,
  // from the top tread up to the top of the piece.
  const riserRings: Vec2[][] = [];
  if (p.riserOn && a > 0) {
    for (let i = 0; i < steps; i++) {
      riserRings.push([
        [i * g, i * rh],
        [i * g + a, i * rh],
        [i * g + a, (i + 1) * rh - b],
        [i * g, (i + 1) * rh - b],
      ]);
    }
    if (top && top.zt > steps * rh + EPS) {
      riserRings.push([
        [run, steps * rh],
        [xr, steps * rh],
        [xr, top.zt],
        [run, top.zt],
      ]);
    }
  }

  let concrete: BasicProfile['concrete'] = null;
  if (p.concreteOn) {
    /** Column line j: the concrete face of riser j; for the last, the arrival edge or the top riser's concrete face. */
    const X = (j: number): number => (j < steps ? j * g + a : xr);
    /** Concrete top of step i. */
    const T = (i: number): number => (i + 1) * rh - b;
    /** Underside at x: the soffit once it has left the foot level, that level (the floor, or the set-down) before it. */
    const bot = (x: number): number => (x > xfRaw + EPS ? (rh / g) * (x - a) - b - d : zb);
    const ring: Vec2[] = [];
    // Underside, foot to top: one vertex on every column line, plus the point
    // where the soffit leaves the foot level when it falls inside a column.
    const under: number[] = [];
    const foot: number[] = [];
    for (let j = 0; j <= steps; j++) {
      under.push(ring.length);
      ring.push([X(j), bot(X(j))]);
      if (j < steps && X(j) + EPS < xfRaw && xfRaw < X(j + 1) - EPS) {
        foot[j] = ring.length;
        ring.push([xfRaw, zb]);
      }
    }
    // Slab piece, from the soffit at the top riser's concrete face round its end
    // face and back along its top. Its underside is the lower of the soffit and
    // the flat `F`, so the waist is never thinned: a thick piece steps down at
    // the riser line (`low`), a thinner one leaves the soffit at a kink (`kink`),
    // the thinnest runs the soffit straight to the end face.
    let piece: { low?: number; kink?: number; e0: number; e1: number; p1?: number } | null = null;
    if (top) {
      // Ring order: the vertex under the riser line or the kink (at most one of the two), the end face, the top.
      const at = (x: number, z: number): number => ring.push([x, z]) - 1;
      const low = top.F < ring[under[steps]][1] - EPS ? at(xr, top.F) : undefined;
      const kink = low === undefined && xr + EPS < top.xs && top.xs < top.xE - EPS ? at(top.xs, top.F) : undefined;
      const e0 = at(top.xE, top.F);
      const e1 = at(top.xE, top.zt);
      // With the piece dropped onto a concrete top that has no tread plate, its top IS that step top.
      const p1 = top.zt > T(steps - 1) + EPS ? at(xr, top.zt) : undefined;
      piece = { low, kink, e0, e1, p1 };
    }
    // Steps, top to foot: the back and the front of each concrete top.
    const back: number[] = [];
    const front: number[] = [];
    for (let i = steps - 1; i >= 0; i--) {
      back[i] = ring.length;
      ring.push([X(i + 1), T(i)]);
      front[i] = ring.length;
      ring.push([X(i), T(i)]);
    }
    // One convex polygon per column, fanned from its upper underside vertex.
    // `back[j - 1]` lies on column j's left edge: it is a ring vertex, so the
    // fan splits that edge there and no T-junction is left against column j - 1.
    const tris: number[] = [];
    for (let j = 0; j < steps; j++) {
      const pivot = under[j + 1];
      const around = [back[j], front[j]];
      if (j >= 1) around.push(back[j - 1]);
      around.push(under[j]);
      if (foot[j] !== undefined) around.push(foot[j]);
      for (let k = 0; k + 1 < around.length; k++) tris.push(pivot, around[k], around[k + 1]);
    }
    // The slab piece, fanned from its one reflex vertex (the kink), or from the
    // foot of its end face when it has none (then it is convex). Every vertex on
    // the riser line is in the fan and the pivot is off that line, so the edge
    // shared with the last column (soffit to `back[steps - 1]`) is one edge on
    // both sides: no T-junction.
    if (piece) {
      const around = [piece.e1];
      if (piece.p1 !== undefined) around.push(piece.p1);
      around.push(back[steps - 1], under[steps]);
      if (piece.low !== undefined) around.push(piece.low);
      if (piece.kink !== undefined) around.unshift(piece.e0);
      const pivot = piece.kink ?? piece.e0;
      for (let k = 0; k + 1 < around.length; k++) tris.push(pivot, around[k], around[k + 1]);
    }
    concrete = { ring, tris };
  }

  return {
    rise,
    rh,
    run,
    a,
    b,
    n,
    d,
    xf: xfRaw < run - EPS ? xfRaw : null,
    treads,
    risers: riserRings,
    concrete,
    treadClamped,
    ends: { zb, drop, xr, top },
    bottomClamped,
    topClamped,
    topSkipped,
  };
};

export const basicStairBuilder: StairBuilder<BasicStairParams> = {
  id: 'basic',
  label: 'Straight flight',
  rev: 2,
  // A new stair counts its risers from its height (a stored one without the key keeps its count).
  defaults: () => ({ ...BASIC_STAIR_DEFAULTS, risersAuto: true }),
  parse(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const r = raw as Record<string, unknown>;
    const out = { ...BASIC_STAIR_DEFAULTS } as BasicStairParams;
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
    // A connection type this build does not know (a newer build wrote it) makes
    // the seed unreadable: a fallback would be written back over it by the next edit.
    const choices: Record<string, unknown> = out;
    for (const k of Object.keys(CHOICE_KEYS) as (keyof typeof CHOICE_KEYS)[]) {
      const v = r[k];
      if (v === undefined) continue; // absent = default
      if (typeof v !== 'string' || !(CHOICE_KEYS[k] as readonly string[]).includes(v)) return null;
      choices[k] = v;
    }
    return out; // no range check: a stored risers = 1 still draws its outline
  },
  // Risers are a COUNT: a fractional one draws a body one step longer than its
  // outline, so no edit may store it (a placed stair and the Stair tool share this
  // gate). `parse` above still reads one that is already stored, unrounded. The
  // part sizes are checked also while their part is off, so switching it on is
  // never the edit that fails. The connection sizes likewise, while their type
  // is not picked; their limits follow the site and are clamps in the body.
  valid: (p) =>
    p.width > 0 &&
    p.going > 0 &&
    p.risers >= 2 &&
    Number.isInteger(p.risers) &&
    p.treadThickness > 0 &&
    p.riserThickness > 0 &&
    p.waist > 0 &&
    p.nosing >= 0 &&
    p.riserThickness < p.going &&
    p.nosing < p.going &&
    (BASIC_BOTTOM_TYPES as readonly unknown[]).includes(p.bottomType) &&
    (BASIC_TOP_TYPES as readonly unknown[]).includes(p.topType) &&
    p.bottomDrop >= 0 &&
    p.topLength > 0 &&
    p.topThickness > 0 &&
    p.topDrop >= 0,
  fitToSite(p, site) {
    if (!p.risersAuto) return null;
    const n = basicAutoRisers(site.storeyRise, p.going);
    return n !== null && n !== p.risers ? { ...p, risers: n } : null;
  },
  summary: (p) => `${p.risers} risers · run ${Math.round(Math.max(0, p.risers - 1) * p.going)} mm`,
  resolve(p, site) {
    const { width, going, risers } = p;
    const half = width / 2;
    const run = Math.max(0, risers - 1) * going;
    const rise = site.storeyRise ?? risers * DEFAULT_RISER_MM;
    const rh = rise / risers;
    // Guards the body and the break, NOT the plan (a degenerate flight still draws its outline).
    const degenerate = risers < 2 || width <= 0 || going <= 0;
    // The first tread projects past the bottom riser face by the nosing. Written
    // `0 - n` and `x - n`: with nosing 0 that is +0 and x, bit for bit the v77 plan.
    const { n, treadClamped } = effectiveSizes(p, rh);
    const outline: Vec2[] = [[0 - n, half], [run, half], [run, -half], [0 - n, -half]];
    const treads: [Vec2, Vec2][] = [];
    for (let i = 1; i < risers - 1; i++) treads.push([[i * going - n, half], [i * going - n, -half]]);
    // Arrow: centreline shaft from the first tread to just past the last, plus
    // a chevron head pointing UP the flight.
    const headLen = Math.min(going * 1.2, width * 0.4);
    const tip: Vec2 = [run - going * 0.4, 0];
    const arrow: [Vec2, Vec2][] = [
      [[going * 0.4, 0], tip],
      [tip, [run - going * 0.4 - headLen, headLen * 0.6]],
      [tip, [run - going * 0.4 - headLen, -headLen * 0.6]],
    ];
    // Walking line: the two ends of the shaft above, as its own points.
    const walk: Vec2[] = [[going * 0.4, 0], [run - going * 0.4, 0]];
    // What was drawn at a limit, or left out. The connections report only while their type acts.
    const flight = flightOf(p, site);
    const ends = flight ? effectiveEnds(p, flight) : null;
    const diagnostics: StairDiagnostic[] = [];
    if (treadClamped && !degenerate) {
      diagnostics.push({ rule: 'basic.treadClamped', message: 'The tread is drawn at 0.8 of the riser height, its limit.' });
    }
    if (ends?.bottomClamped) diagnostics.push({ rule: 'basic.bottomClamped', message: 'The set-down is drawn at its limit.' });
    if (ends?.topClamped) diagnostics.push({ rule: 'basic.topClamped', message: 'The slab drop is drawn at its limit.' });
    if (ends?.topStepped) {
      diagnostics.push({
        rule: 'basic.topStepped',
        message: 'The slab is too thick for the waist to taper into: it steps down at the top riser.',
      });
    }
    if (ends?.topSkipped) {
      diagnostics.push({ rule: 'basic.topSkipped', message: 'The flight is too short for a slab piece at the top.' });
    }
    if (site.storeyRise !== null && !(site.storeyRise > 0)) {
      diagnostics.push({ rule: 'basic.noHeight', message: 'The top is at or below the foot: the stair has no height.' });
    }
    // One closed mesh per part that is on, in the order concrete, tread, riser.
    // Sections fill each part from its own cut loops, so every mesh is watertight.
    const bodyOf = (q: BasicStairParams): StairLocalMesh[] => {
      if (degenerate) return [];
      const profile = basicStairProfile(q, site);
      if (!profile) return [];
      const out: StairLocalMesh[] = [];
      const part = (name: StairPart): StairLocalMesh => {
        const mesh: StairLocalMesh = { positions: [], indices: [], part: name };
        out.push(mesh);
        return mesh;
      };
      if (profile.concrete) appendPrismAcrossY(part('concrete'), profile.concrete.ring, profile.concrete.tris, -half, half);
      if (profile.treads.length) {
        const mesh = part('tread');
        for (const ring of profile.treads) appendPrismAcrossY(mesh, ring, BOX_TRIS, -half, half);
      }
      if (profile.risers.length) {
        const mesh = part('riser');
        for (const ring of profile.risers) appendPrismAcrossY(mesh, ring, BOX_TRIS, -half, half);
      }
      return out;
    };
    // A connection that acts reaches past the plan symbol (the slab piece runs on
    // behind the arrival edge, the set-down under the home level). The plan never
    // shows them, so the plan cut projects the plain flight.
    const connected = !degenerate && !!ends && (ends.top !== null || ends.drop > 0);
    return {
      plan: { outlines: [outline], treads, arrow, footprint: [outline], walk },
      metrics: { risers, rise, riserHeight: rh, runLength: run },
      body: () => bodyOf(p),
      ...(connected ? { planBody: () => bodyOf({ ...p, bottomType: 'floor', topType: 'edge' }) } : {}),
      // A diagonal across the flight where the nosing line reaches the cut.
      breakAt(h) {
        if (degenerate) return null;
        if (!(h > 0 && h < rise)) return null;
        const runB = (risers - 1) * going;
        const w = width;
        // The nosing of riser i sits at x = i·going, height (i+1)·rh.
        const xc = Math.min(runB, Math.max(0, (h / rh - 1) * going));
        const d = Math.min(w * 0.25, runB / 2);
        const e = 1;
        const k = (2 * d * e) / w;
        return {
          line: [[xc - d, -half], [xc + d, half]],
          // The foot starts at the first tread's nosing (`0 - n - e` is -e with nosing 0).
          lower: [[0 - n - e, -half - e], [xc - d - k, -half - e], [xc + d + k, half + e], [0 - n - e, half + e]],
        };
      },
      ...(diagnostics.length ? { diagnostics } : {}),
    };
  },
};
