/**
 * The stair editor of builder 'stringer' (open treads on steel stringers): the
 * plan as it draws, and the side view of the flight with its treads, the
 * stringer and what carries the treads on it, all from `stringerStairProfile`, so the editor shows
 * exactly what the body is built from.
 *
 * Typed dimensions: width, going and a top tread of its own depth on plan; the
 * first riser when it differs, the tread thickness, the stringer gap and the
 * stringer depth in the section. No drag handles: sizes are typed.
 */
import type { Vec2 } from '../geometry/vec2';
import type { StairParams } from '../types';
import type { StairEditDim, StairEditor, StairEditScene } from './editors';
import { stringerRiserLimits, stringerStairBuilder, stringerStairLimits, stringerStairProfile } from './stringer';
import type { StairPart, StairSite } from './types';

const sceneOf = (params: StairParams, site: StairSite): StairEditScene | null => {
  const p = stringerStairBuilder.parse(params);
  if (!p) return null;
  const profile = stringerStairProfile(p, site);
  if (!profile) return null;
  const { plan } = stringerStairBuilder.resolve(p, site);
  const g = p.going;
  const W = p.width;
  const h = W / 2;
  const { rise, rh, first, run, steps } = profile.flight;

  const shapes: { part: StairPart; rings: Vec2[][] }[] = [];
  if (profile.treads.length) shapes.push({ part: 'tread', rings: profile.treads });
  if (profile.stringer) shapes.push({ part: 'stringer', rings: [profile.stringer] });
  if (profile.posts.length) shapes.push({ part: 'post', rings: profile.posts });
  const bars = profile.bars.flatMap((x) => [x.bar, x.plate]).filter((r): r is Vec2[] => r !== null);
  if (bars.length) shapes.push({ part: 'riser', rings: bars });

  const xs = [...plan.outlines[0].map((q) => q[0]), ...shapes.flatMap((s) => s.rings.flat().map((q) => q[0]))];
  const ys = plan.outlines[0].map((q) => q[1]);
  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs);
  const zMin = Math.min(0, ...shapes.flatMap((s) => s.rings.flat().map((q) => q[1])));
  const floors: [Vec2, Vec2][] = [
    [[xMin - g, 0], [xMax + g, 0]],
    [[xMin - g, rise], [xMax + g, rise]],
  ];

  const dims: StairEditDim[] = [];
  dims.push({ id: 'width', view: 'plan', a: [0, -h], b: [0, h], axis: [0, 1], side: 1, value: W, editable: true });
  const gi = Math.min(1, Math.max(0, steps - 2));
  dims.push({ id: 'going', view: 'plan', a: [gi * g, -h], b: [(gi + 1) * g, -h], axis: [1, 0], side: -1, value: g, editable: true });
  if (profile.treads.length && (p.topTreadDepth > 0 || p.topFlush)) {
    const front = profile.treads[steps - 1][0][0];
    dims.push({ id: 'topTreadDepth', view: 'plan', a: [front, -h], b: [run, -h], axis: [1, 0], side: -1, value: run - front, editable: true });
  }
  if (profile.treads.length && p.firstRiser > 0) {
    const x = profile.treads[0][0][0];
    dims.push({ id: 'firstRiser', view: 'section', a: [x, 0], b: [x, first], axis: [0, 1], side: 1, value: first, editable: true });
  }
  dims.push({ id: 'rise', view: 'section', a: [xMax, 0], b: [xMax, rise], axis: [0, 1], side: -1, value: rise, editable: false });
  if (profile.treads.length) {
    // The top tread's front edge: its thickness, to the left of the flight.
    const t = profile.treads[steps - 1];
    const b = t[3][1] - t[0][1];
    dims.push({ id: 'treadThickness', view: 'section', a: [t[0][0], t[0][1]], b: [t[3][0], t[3][1]], axis: [0, 1], side: 1, value: b, editable: true });
  }
  if (profile.stringer) {
    // The gap at the back edge of a tread, the nearest to the middle where the stringer's top is its pitch
    // line (a level end covers the others), and the depth square to the pitch lower down.
    const middle = Math.floor((steps - 1) / 2);
    const gap = Math.max(p.stringerGap, 0);
    const at = profile.treads
      .slice(0, -1)
      .map((ring, i) => ({ i, x: (i + 1) * g, zu: (profile.bars[i]?.plate ?? ring)[0][1], zt: profile.topAt((i + 1) * g) }))
      .filter(({ zu, zt }) => zt > 0 && Math.abs(zu - zt - gap) < 1e-6)
      .sort((l, r) => Math.abs(l.i - middle) - Math.abs(r.i - middle) || r.i - l.i)[0];
    if (at) {
      dims.push({ id: 'stringerGap', view: 'section', a: [at.x, at.zt], b: [at.x, at.zu], axis: [0, 1], side: -1, value: gap, editable: true });
    }
    const s = rh / g;
    const len = Math.sqrt(1 + s * s);
    const n: Vec2 = [s / len, -1 / len]; // down, square to the pitch
    // A quarter of the way up, clear of the gap's dimension at the middle.
    const xd = Math.max(Math.floor((steps - 1) / 4) * g + g / 2, 0);
    const a: Vec2 = [xd, profile.topAt(xd)];
    const bEnd: Vec2 = [a[0] + n[0] * p.stringerDepth, a[1] + n[1] * p.stringerDepth];
    if (bEnd[1] > 0) {
      dims.push({ id: 'stringerDepth', view: 'section', a, b: bEnd, axis: n, side: 1, value: p.stringerDepth, editable: true });
    }
  }

  return {
    plan: { outline: plan.outlines[0], treads: plan.treads, arrow: plan.arrow },
    section: { shapes, floors },
    detail: null,
    ends: null,
    dims,
    handles: [],
    readout: { riserHeight: rh, twoRPlusG: 2 * rh + g },
    bounds: { xMin, xMax, yMin: Math.min(...ys), yMax: Math.max(...ys), zMin, zMax: rise },
  };
};

const typed = (dim: string, start: StairParams, site: StairSite, value: number): StairParams | null => {
  const p = stringerStairBuilder.parse(start);
  if (!p || !Number.isFinite(value)) return null;
  const lim = stringerRiserLimits(p, site);
  let patch: StairParams;
  if (dim === 'width' && value > 0) patch = { width: value };
  else if (dim === 'going' && value > 0) patch = { going: value };
  // A size past its limit would be drawn at the limit: refused, as in the panel.
  else if (dim === 'treadThickness' && value > 0 && value <= lim.treadThickness + 1e-6) patch = { treadThickness: value };
  else if (dim === 'stringerGap' && value >= 0) patch = { stringerGap: value };
  else if (dim === 'firstRiser' && value > 0 && value >= lim.firstRiserMin - 1e-6 && value <= lim.firstRiser + 1e-6) patch = { firstRiser: value };
  else if (dim === 'topTreadDepth' && value >= stringerStairLimits(p).topTreadDepthMin - 1e-6) patch = { topTreadDepth: value };
  else if (dim === 'stringerDepth' && value > 0) patch = { stringerDepth: value };
  else return null;
  return stringerStairBuilder.valid({ ...p, ...patch } as never) ? patch : null;
};

export const stringerStairEditor: StairEditor = {
  scene: sceneOf,
  drag: () => ({}),
  typed,
};
