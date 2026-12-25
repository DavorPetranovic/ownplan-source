/**
 * The stair editor of builder 'basic' (the straight flight): its drawing, its
 * handles and its typed dimensions. Everything is derived from the builder's own
 * plan and side view (`basicStairBuilder.resolve`, `basicStairProfile`), so the
 * editor shows exactly what the body is built from. With the concrete on, the
 * scene also names two windows of the section (`ends`: the foot and the top),
 * which the editor draws enlarged; the connection sizes are tagged with theirs.
 *
 * Frame as in basic.ts: x up the flight from the bottom riser face, y across it
 * (centred), z up from the home storey.
 */
import type { Vec2 } from '../geometry/vec2';
import type { StairParams } from '../types';
import {
  basicStairBuilder,
  basicStairEndLimits,
  basicStairLimits,
  basicStairProfile,
  type BasicProfile,
  type BasicStairEndLimits,
  type BasicStairParams,
} from './basic';
import type { StairEditDim, StairEditHandle, StairEditor, StairEditScene } from './editors';
import type { StairPart, StairSite } from './types';

/** Smallest values a drag gives (mm). */
const MIN_WIDTH = 100;
const MIN_GOING = 50;
const MIN_WAIST = 20;
const MIN_PLATE = 5;
/** Longest slab piece a drag or a typed value gives (mm). */
const MAX_SLAB_LENGTH = 3000;
/** Grid of the connection handles (mm). */
const END_STEP = 5;
/**
 * Largest snap reach of the handles that move a level (set-down, slab drop,
 * slab thickness), in mm. Their whole travel is one or two hundred millimetres
 * and the edges they snap to (a slab top and its soffit) lie that far apart, so
 * the app's reach in pixels, which is 90 mm and more in a fitted section, would
 * leave no free value between two edges.
 */
const END_SNAP_REACH = 25;
/** A typed connection size this close to its limit (mm) is taken as the limit: the dimension shows one decimal. */
const TYPED_SLACK = 0.05;
/**
 * The end views (mm): how far each window reaches past what it frames. Bottom:
 * `front` of floor before the first nosing, `back` past the foot flat, `under`
 * the foot, `over` the first step. Top: `before` the top step, `past` the end
 * face of a slab piece (`pastEdge` the arrival edge without one), `below` the
 * lowest concrete, `above` the arrival level. A window grows with its
 * connection without a cap, so it always holds every handle and dimension of
 * its end; whether a window that large is still worth drawing enlarged is the
 * layout's call.
 */
const END_WIN = {
  front: 250,
  back: 150,
  under: 250,
  over: 60,
  before: 100,
  past: 250,
  pastEdge: 400,
  below: 60,
  above: 100,
} as const;

const EPS = 1e-6;

/**
 * `v` on the `step` grid, kept inside [lo, hi]. The upper limit is taken on the
 * grid too, so rounding never lands above `hi`.
 */
const snapClamp = (v: number, step: number, lo: number, hi: number): number => {
  const top = Math.floor(hi / step + 1e-9) * step;
  const snapped = Math.round(v / step) * step;
  return Math.max(Math.min(snapped, top), Math.min(lo, hi));
};

/** The connection sizes: each has a section handle and a dimension while its type acts. */
const END_KEYS = ['bottomDrop', 'topDrop', 'topLength', 'topThickness'] as const;
type EndKey = (typeof END_KEYS)[number];
const isEndKey = (id: string): id is EndKey => (END_KEYS as readonly string[]).includes(id);

/**
 * The range a connection size is drawn in: outside it the body draws the limit.
 * The slab length has no upper limit in the body, only the editor's cap, so a
 * length `stored` over the cap (Properties takes any) is drawn as stored: it
 * may stay or come down, and the handle moves from where it stands.
 */
const endRange = (key: EndKey, lim: BasicStairEndLimits, stored: number): [number, number] => {
  switch (key) {
    case 'bottomDrop':
      return [0, lim.bottomDrop];
    case 'topDrop':
      return [0, lim.topDrop];
    case 'topLength':
      return [lim.topLengthMin, Math.max(MAX_SLAB_LENGTH, lim.topLengthMin, stored)];
    case 'topThickness':
      return [lim.topThicknessMin, Infinity];
  }
};

/**
 * A connection size under drag, from the size it is drawn at (the stored value
 * inside [lo, hi]). On the grid, or with `exact` rounded to 0.1 mm only; either
 * way kept inside the limits themselves, which need not lie on the grid: a foot
 * set down to its limit or a slab piece dropped onto the top tread closes
 * exactly. A press with no travel keeps the drawn size. null = the stored value
 * lies past a limit and the drawn size did not move: nothing to write.
 */
const dragEnd = (stored: number, delta: number, lo: number, hi: number, exact: boolean): number | null => {
  const drawn = Math.min(Math.max(stored, lo), hi);
  const v = drawn + delta;
  const rounded = exact ? Math.round(v * 10) / 10 : Math.round(v / END_STEP) * END_STEP;
  const next = delta === 0 ? drawn : Math.min(Math.max(rounded, lo), hi);
  return stored !== drawn && next === drawn ? null : next;
};

/** A typed connection size inside [lo, hi], or the limit itself for a value a rounding away from it; null = outside. */
const typedEnd = (value: number, lo: number, hi: number): number | null =>
  value < lo - TYPED_SLACK || value > hi + TYPED_SLACK ? null : Math.min(Math.max(value, lo), hi);

/** The step the detail shows: the third one, or the last full one of a short flight. */
const detailStep = (steps: number): number => (steps >= 2 ? Math.min(2, steps - 1) : 0);

const read = (params: StairParams): BasicStairParams | null => basicStairBuilder.parse(params);

/** Number of steps the profile draws (one tread ring or one riser ring or one concrete top each). */
const stepsOf = (p: BasicStairParams): number => Math.ceil(p.risers - 1);

/**
 * A run typed or dragged is a length the stair keeps: with the automatic riser
 * count on, the count would follow the new going and change the run again, so
 * such an edit picks the count it has (v80).
 */
const keepCount = (p: BasicStairParams): Partial<BasicStairParams> => (p.risersAuto ? { risersAuto: false } : {});

/**
 * Where the waist is measured: from a re-entrant corner of the concrete near mid
 * flight, square to the pitch, down to the soffit. A flight with no such corner
 * over its soffit (a single step has none at all) is measured at the middle of
 * the soffit, from the pitch line through where the corners would be. null = no
 * soffit.
 */
const waistSpan = (p: BasicStairParams, f: BasicProfile): { from: Vec2; to: Vec2; dir: Vec2; value: number } | null => {
  if (!f.concrete || f.xf === null) return null;
  const g = p.going;
  const len = Math.sqrt(g * g + f.rh * f.rh);
  const dir: Vec2 = [f.rh / len, -g / len];
  const w = (f.d * g) / len;
  const steps = stepsOf(p);
  let best: number | null = null;
  for (let j = 1; j < steps; j++) {
    const footX = j * g + f.a + w * dir[0];
    if (!(footX > f.xf + EPS && footX <= f.run + EPS)) continue;
    if (best === null || Math.abs(j - steps / 2) < Math.abs(best - steps / 2)) best = j;
  }
  if (best === null) {
    const x = (f.xf + f.run) / 2;
    const to: Vec2 = [x, (f.rh / g) * (x - f.a) - f.b - f.d];
    return { from: [to[0] - w * dir[0], to[1] - w * dir[1]], to, dir, value: w };
  }
  const from: Vec2 = [best * g + f.a, best * f.rh - f.b];
  return { from, to: [from[0] + w * dir[0], from[1] + w * dir[1]], dir, value: w };
};

const scene = (params: StairParams, site: StairSite): StairEditScene | null => {
  const p = read(params);
  if (!p) return null;
  const f = basicStairProfile(p, site);
  if (!f) return null;
  const plan = basicStairBuilder.resolve(p, site).plan;
  const outline = plan.outlines[0];
  const g = p.going;
  const half = p.width / 2;
  const steps = stepsOf(p);
  const m = detailStep(steps);

  const shapes: { part: StairPart; rings: Vec2[][] }[] = [];
  if (f.concrete) shapes.push({ part: 'concrete', rings: [f.concrete.ring] });
  if (f.treads.length) shapes.push({ part: 'tread', rings: f.treads });
  if (f.risers.length) shapes.push({ part: 'riser', rings: f.risers });

  // The floors run one going past the flight at each end.
  // A slab piece at the top pushes the far end out with it.
  const slab = f.ends.top;
  const xMin = 0 - f.n - g;
  const xMax = slab ? Math.max(f.run + g, slab.xE + g) : f.run + g;
  const floors: [Vec2, Vec2][] = [
    [[xMin, 0], [xMax, 0]],
    [[f.run, f.rise], [xMax, f.rise]],
  ];

  const hasPlates = f.a > 0 || f.b > 0;
  // One step with a fifth of a going and of a riser around it.
  const padX = 0.2 * g;
  const padZ = 0.2 * f.rh;
  const detail = hasPlates
    ? { xMin: m * g - f.n - padX, xMax: (m + 1) * g + f.a + padX, zMin: m * f.rh - padZ, zMax: (m + 1) * f.rh + padZ }
    : null;

  // The end views: the foot and the top of the concrete, with what is around
  // them. From the sizes as drawn only, so a stored size changes nothing while
  // its type does not act.
  let ends: StairEditScene['ends'] = null;
  if (f.concrete) {
    // Where the soffit leaves the home level with no set-down: the foot flat at its longest.
    const xf0 = f.a + ((f.b + f.d) * g) / f.rh;
    // The underside at the arrival edge: the soffit, or the foot of a flight too short for one.
    const underRun = f.xf === null ? f.ends.zb : (f.rh / g) * (f.run - f.a) - f.b - f.d;
    const low = slab ? Math.min(slab.F, underRun) : underRun;
    ends = {
      bottom: {
        xMin: 0 - f.n - END_WIN.front,
        xMax: Math.max(xf0, g) + END_WIN.back,
        zMin: f.ends.zb - END_WIN.under,
        zMax: f.rh + END_WIN.over,
      },
      top: {
        xMin: f.run - g - END_WIN.before,
        xMax: slab ? slab.xE + END_WIN.past : f.run + END_WIN.pastEdge,
        zMin: low - END_WIN.below,
        zMax: f.rise + END_WIN.above,
      },
    };
  }

  const dims: StairEditDim[] = [];
  const handles: StairEditHandle[] = [];

  // Plan: width across the foot, run along one side (riser face to arrival edge).
  dims.push({ id: 'width', view: 'plan', a: [0 - f.n, -half], b: [0 - f.n, half], axis: [0, 1], side: 1, value: p.width, editable: true });
  dims.push({ id: 'run', view: 'plan', a: [0, half], b: [f.run, half], axis: [1, 0], side: 1, value: f.run, editable: true });
  const midX = (0 - f.n + f.run) / 2;
  handles.push({ id: 'width+', view: 'plan', at: [midX, half], dir: [0, 1] });
  handles.push({ id: 'width-', view: 'plan', at: [midX, -half], dir: [0, -1] });
  handles.push({ id: 'run', view: 'plan', at: [f.run, 0], dir: [1, 0] });

  // Section: going over the detailed step, rise floor to floor (the storeys own it).
  // The rise reads as its own length: the riser count and height are in the controls.
  const top = (m + 1) * f.rh;
  dims.push({ id: 'going', view: 'section', a: [m * g, top], b: [(m + 1) * g, top], axis: [1, 0], side: 1, value: g, editable: true });
  // The rise stands at the arrival edge, or at the end face of a slab piece.
  const riseX = slab ? slab.xE : f.run;
  dims.push({ id: 'rise', view: 'section', a: [riseX, 0], b: [riseX, f.rise], axis: [0, 1], side: -1, value: f.rise, editable: false });
  const waist = waistSpan(p, f);
  if (waist) {
    dims.push({ id: 'waist', view: 'section', a: waist.from, b: waist.to, axis: waist.dir, side: 0, value: waist.value, editable: true });
    handles.push({ id: 'waist', view: 'section', at: waist.to, dir: waist.dir });
  }

  // Connections of the concrete, each only while its type acts. Every handle
  // sits on the face it moves and moves with it, 1 mm per 1 mm. Each is tagged
  // with its end: that end's enlarged view shows it too.
  if (f.concrete && p.bottomType === 'recess') {
    const zb = f.ends.zb;
    dims.push({ id: 'bottomDrop', view: 'section', a: [f.a, zb], b: [f.a, 0], axis: [0, 1], side: 1, value: f.ends.drop, editable: true, end: 'bottom' });
    // Middle of the flat underside of the foot.
    handles.push({
      id: 'bottomDrop',
      view: 'section',
      at: [(f.a + Math.min(f.xf ?? f.run, f.run)) / 2, zb],
      dir: [0, -1],
      snap: true,
      snapReach: END_SNAP_REACH,
      end: 'bottom',
    });
  }
  if (slab) {
    const { xE, zt, F } = slab;
    const topX = (f.ends.xr + xE) / 2;
    // A drop of 0 keeps its dimension, so a size can be typed: its value stands beside the handle.
    dims.push({ id: 'topDrop', view: 'section', a: [topX, zt], b: [topX, f.rise], axis: [0, 1], side: 0, value: slab.drop, editable: true, end: 'top' });
    handles.push({ id: 'topDrop', view: 'section', at: [topX, zt], dir: [0, -1], snap: true, snapReach: END_SNAP_REACH, end: 'top' });
    // The flat underside starts where the soffit reaches it. Its thickness is
    // measured at its middle; the handle sits at its start, as far from the
    // length handle on the end face as the piece allows.
    const flatStart = Math.min(Math.max(slab.xs, f.ends.xr), xE);
    const flatX = (flatStart + xE) / 2;
    // Measured upwards, so its value is written on the side away from the end
    // face: on a short flat (about 100 mm of the default piece) a value on the
    // other side lies on the length handle and takes its press.
    dims.push({ id: 'topThickness', view: 'section', a: [flatX, F], b: [flatX, zt], axis: [0, 1], side: 0, value: slab.thickness, editable: true, end: 'top' });
    handles.push({ id: 'topThickness', view: 'section', at: [flatStart, F], dir: [0, -1], snap: true, snapReach: END_SNAP_REACH, end: 'top' });
    // A taper's length follows its thickness: shown, not edited.
    const taper = p.topType === 'taper';
    dims.push({ id: 'topLength', view: 'section', a: [f.run, f.rise], b: [xE, f.rise], axis: [1, 0], side: 1, value: slab.length, editable: !taper, end: 'top' });
    if (!taper) handles.push({ id: 'topLength', view: 'section', at: [xE, (zt + F) / 2], dir: [1, 0], snap: true, end: 'top' });
  }

  // Detail: the plates of step m.
  if (f.b > 0) {
    const front = m * g - f.n;
    dims.push({ id: 'treadThickness', view: 'detail', a: [front, top - f.b], b: [front, top], axis: [0, 1], side: 1, value: f.b, editable: true });
    dims.push({ id: 'nosing', view: 'detail', a: [front, top], b: [m * g, top], axis: [1, 0], side: 1, value: f.n, editable: true });
    handles.push({ id: 'treadThickness', view: 'detail', at: [(m + 0.5) * g, top - f.b], dir: [0, -1] });
    handles.push({ id: 'nosing', view: 'detail', at: [front, top - f.b / 2], dir: [-1, 0] });
  }
  if (f.a > 0) {
    const foot = m * f.rh;
    dims.push({ id: 'riserThickness', view: 'detail', a: [m * g, foot], b: [m * g + f.a, foot], axis: [1, 0], side: -1, value: f.a, editable: true });
    handles.push({ id: 'riserThickness', view: 'detail', at: [m * g + f.a, (foot + top - f.b) / 2], dir: [1, 0] });
  }

  return {
    plan: { outline, treads: plan.treads, arrow: plan.arrow },
    section: { shapes, floors },
    detail,
    ends,
    dims,
    handles,
    readout: { riserHeight: f.rh, twoRPlusG: 2 * f.rh + g },
    bounds: { xMin, xMax, yMin: -half, yMax: half, zMin: Math.min(0, f.ends.zb), zMax: f.rise },
  };
};

/**
 * A plate size under drag. The drag starts from the size the plate is drawn at
 * (the limit when the stored value is over it), so the edge follows the pointer
 * from the first millimetre. null = a stored value over the limit whose plate is
 * still drawn at the limit: nothing moved, nothing to write.
 */
const dragPlate = (stored: number, delta: number, step: number, lo: number, limit: number): number | null => {
  const next = snapClamp(Math.min(stored, limit) + delta, step, lo, limit);
  return stored > limit && next >= snapClamp(limit, step, lo, limit) ? null : next;
};

const drag = (handle: string, start: StairParams, site: StairSite, delta: number, opts?: { exact?: boolean }): StairParams => {
  const p = read(start);
  if (!p || !Number.isFinite(delta)) return {};
  if (isEndKey(handle)) {
    if (handle === 'topLength' && p.topType === 'taper') return {}; // the taper sets its own length
    const end = basicStairEndLimits(p, site);
    if (!end) return {}; // no flight to measure
    const [lo, hi] = endRange(handle, end, p[handle]);
    const next = dragEnd(p[handle], delta, lo, hi, opts?.exact === true);
    return next === null ? {} : { [handle]: next };
  }
  const steps = stepsOf(p);
  const lim = basicStairLimits(p, site);
  switch (handle) {
    case 'width+':
    case 'width-':
      // The flight stays centred: both long edges move.
      return { width: snapClamp(p.width + 2 * delta, 10, MIN_WIDTH, Infinity) };
    case 'run': {
      if (steps < 1) return {};
      // The going stays above the riser plate and the nosing, which the builder requires.
      const floor = Math.max(MIN_GOING, Math.floor(Math.max(p.riserThickness, p.nosing) / 5) * 5 + 5);
      // A run is a length: an automatic count would change it again, so the drag keeps the count.
      return { going: snapClamp((steps * p.going + delta) / steps, 5, floor, Infinity), ...keepCount(p) };
    }
    case 'waist':
      return { waist: snapClamp(p.waist + delta, 5, MIN_WAIST, Infinity) };
    case 'treadThickness': {
      if (!basicStairProfile(p, site)) return {}; // no flight to measure
      const next = dragPlate(p.treadThickness, delta, 1, MIN_PLATE, lim.treadThickness);
      return next === null ? {} : { treadThickness: next };
    }
    case 'riserThickness': {
      const next = dragPlate(p.riserThickness, delta, 1, MIN_PLATE, lim.riserThickness);
      return next === null ? {} : { riserThickness: next };
    }
    case 'nosing': {
      const next = dragPlate(p.nosing, delta, 5, 0, lim.nosing);
      return next === null ? {} : { nosing: next };
    }
    default:
      return {};
  }
};

const typed = (dim: string, start: StairParams, site: StairSite, value: number): StairParams | null => {
  const p = read(start);
  if (!p || !Number.isFinite(value)) return null;
  // Above a limit the body would be drawn at the limit, so the typed value would not show.
  const lim = basicStairLimits(p, site);
  let patch: Partial<BasicStairParams>;
  if (isEndKey(dim)) {
    if (dim === 'topLength' && p.topType === 'taper') return null; // the taper sets its own length
    // Past a limit the body would be drawn at the limit, as for the plates.
    const end = basicStairEndLimits(p, site);
    if (!end) return null;
    const [lo, hi] = endRange(dim, end, p[dim]);
    const next = typedEnd(value, lo, hi);
    if (next === null) return null;
    patch = { [dim]: next };
    return basicStairBuilder.valid({ ...p, ...patch }) ? patch : null;
  }
  switch (dim) {
    case 'width':
      patch = { width: value };
      break;
    case 'run': {
      const steps = stepsOf(p);
      if (steps < 1) return null;
      patch = { going: value / steps, ...keepCount(p) };
      break;
    }
    case 'going':
      patch = { going: value };
      break;
    case 'waist':
      patch = { waist: value };
      break;
    case 'treadThickness':
      if (!basicStairProfile(p, site) || value > lim.treadThickness + EPS) return null;
      patch = { treadThickness: value };
      break;
    case 'riserThickness':
      if (value > lim.riserThickness + EPS) return null;
      patch = { riserThickness: value };
      break;
    case 'nosing':
      if (value > lim.nosing + EPS) return null;
      patch = { nosing: value };
      break;
    default:
      return null; // 'rise' belongs to the storeys; unknown ids change nothing
  }
  return basicStairBuilder.valid({ ...p, ...patch }) ? patch : null;
};

export const basicStairEditor: StairEditor = { scene, drag, typed };
