/**
 * The stair editor of the turned stairs ('quarter', 'half'): the plan as it
 * draws, and the side view across the first flight (x as in the plan, z up).
 * The first flight shows its side profile; an L stair's second flight is seen
 * end on (each step a band across the landing's width); a U stair's second
 * flight shows its own profile running back over the first. Winder treads are
 * shown by their extent along x.
 *
 * Typed dimensions: width, going, landing depth and gap. No drag handles: the
 * plan's sizes are typed.
 */
import type { Vec2 } from '../geometry/vec2';
import type { StairParams } from '../types';
import { basicStairProfile, BASIC_STAIR_DEFAULTS } from './basic';
import type { StairEditDim, StairEditor, StairEditScene } from './editors';
import { halfStairBuilder, quarterStairBuilder, turnLayoutOf, type HalfStairParams, type QuarterStairParams, type TurnStairParams } from './turn';
import { regionBetween } from './turnLayout';
import type { StairSite } from './types';

type AnyTurn = TurnStairParams & Partial<QuarterStairParams & HalfStairParams>;

const box = (x0: number, x1: number, z0: number, z1: number): Vec2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];

const sceneFor = (builder: 'quarter' | 'half', params: StairParams, site: StairSite): StairEditScene | null => {
  const b = builder === 'quarter' ? quarterStairBuilder : halfStairBuilder;
  const p = b.parse(params) as AnyTurn | null;
  if (!p) return null;
  const l = turnLayoutOf(builder, p, site);
  if (!l) return null;
  const resolved = b.resolve(p as never, site);
  const { plan } = resolved;
  const right = p.direction === 'right';
  const sy = right ? -1 : 1;
  const { W, g, rh, N, n1 } = l;
  const h = W / 2;
  const rise = rh * N;
  const tb = p.treadOn ? Math.min(p.treadThickness, 0.8 * rh) : 0;

  const shapes: Record<'concrete' | 'tread' | 'riser', Vec2[][]> = { concrete: [], tread: [], riser: [] };
  const run1 = (n1 - 1) * g;
  const zL = n1 * rh;
  if (l.kind === 'W') {
    for (let i = 0; i < N - 1; i++) {
      const ring = regionBetween(l, l.lines[i], l.lines[i + 1]);
      const xs = ring.map((q) => q[0]);
      const x0 = Math.min(...xs);
      const x1 = Math.max(...xs);
      const top = (i + 1) * rh;
      if (tb > 0) shapes.tread.push(box(x0, x1, top - tb, top));
      if (p.concreteOn) shapes.concrete.push(box(x0, x1, Math.max(0, top - tb - rh - p.waist), top - tb));
    }
  } else {
    const flight = (risers: number, extra: object) =>
      basicStairProfile(
        {
          ...BASIC_STAIR_DEFAULTS,
          width: W,
          going: g,
          risers,
          treadOn: p.treadOn,
          riserOn: p.riserOn,
          concreteOn: p.concreteOn,
          treadThickness: p.treadThickness,
          riserThickness: p.riserThickness,
          waist: p.waist,
          ...extra,
        },
        { baseZ: 0, storeyRise: risers * rh },
      );
    const f1 = flight(n1, { topType: 'slab', topLength: l.D, topThickness: p.landingThickness, topDrop: tb });
    const add = (prof: typeof f1, map: (q: Vec2) => Vec2) => {
      if (!prof) return;
      if (prof.concrete) shapes.concrete.push(prof.concrete.ring.map(map));
      for (const r of prof.treads) shapes.tread.push(r.map(map));
      for (const r of prof.risers) shapes.riser.push(r.map(map));
    };
    add(f1, (q) => q);
    if (tb > 0) shapes.tread.push(box(run1, run1 + l.D, zL - tb, zL));
    const n2 = N - n1;
    if (l.kind === 'U') {
      const f2 = flight(n2, { bottomType: 'recess', bottomDrop: 1e9 });
      add(f2, (q) => [run1 - q[0], zL + q[1]]);
    } else {
      for (let j = 0; j < n2 - 1; j++) {
        const top = zL + (j + 1) * rh;
        if (tb > 0) shapes.tread.push(box(run1, run1 + W, top - tb, top));
      }
      if (p.concreteOn && n2 > 1) shapes.concrete.push(box(run1, run1 + W, zL - tb - p.landingThickness, zL + (n2 - 1) * rh - tb));
    }
  }

  const xs = plan.outlines[0].map((q) => q[0]);
  const ys = plan.outlines[0].map((q) => q[1]);
  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs);
  const allZ = Object.values(shapes).flat(2).map((q) => q[1]);
  const zMin = Math.min(0, ...allZ);
  const floors: [Vec2, Vec2][] = [
    [[xMin - g, 0], [xMax + g, 0]],
    [[xMin - g, rise], [xMax + g, rise]],
  ];

  const dims: StairEditDim[] = [];
  dims.push({ id: 'width', view: 'plan', a: [0, -h * sy], b: [0, h * sy], axis: [0, sy], side: sy, value: W, editable: true });
  const gi = Math.min(1, N - 2);
  dims.push({ id: 'going', view: 'plan', a: [gi * g, -h * sy], b: [(gi + 1) * g, -h * sy], axis: [1, 0], side: -sy, value: g, editable: l.kind !== 'W' || gi + 1 <= l.winders!.first });
  if (l.kind !== 'W') {
    dims.push({ id: 'landingDepth', view: 'plan', a: [run1, -h * sy], b: [run1 + l.D, -h * sy], axis: [1, 0], side: -sy, value: l.D, editable: l.kind === 'U' });
  }
  if (l.kind === 'U') {
    dims.push({ id: 'gap', view: 'plan', a: [run1, h * sy], b: [run1, (h + l.G) * sy], axis: [0, sy], side: sy, value: l.G, editable: true });
  }
  dims.push({ id: 'rise', view: 'section', a: [xMax, 0], b: [xMax, rise], axis: [0, 1], side: -1, value: rise, editable: false });

  return {
    plan: { outline: plan.outlines[0], treads: plan.treads, arrow: plan.arrow },
    section: {
      shapes: (['concrete', 'tread', 'riser'] as const).filter((k) => shapes[k].length > 0).map((k) => ({ part: k, rings: shapes[k] })),
      floors,
    },
    detail: null,
    ends: null,
    dims,
    handles: [],
    readout: { riserHeight: rh, twoRPlusG: 2 * rh + g },
    bounds: { xMin, xMax, yMin: Math.min(...ys), yMax: Math.max(...ys), zMin, zMax: rise },
  };
};

const typedFor =
  (builder: 'quarter' | 'half') =>
  (dim: string, start: StairParams, _site: StairSite, value: number): StairParams | null => {
    const b = builder === 'quarter' ? quarterStairBuilder : halfStairBuilder;
    const p = b.parse(start);
    if (!p || !Number.isFinite(value)) return null;
    let patch: StairParams;
    if (dim === 'width' && value > 0) patch = { width: value };
    else if (dim === 'going' && value > 0) patch = { going: value };
    else if (builder === 'half' && dim === 'landingDepth' && value > 0) patch = { landingDepth: value };
    else if (builder === 'half' && dim === 'gap' && value >= 0) patch = { gap: value };
    else return null;
    const next = { ...p, ...patch };
    return b.valid(next as never) ? patch : null;
  };

const editorFor = (builder: 'quarter' | 'half'): StairEditor => ({
  scene: (params, site) => sceneFor(builder, params, site),
  drag: () => ({}),
  typed: typedFor(builder),
});

export const quarterStairEditor = editorFor('quarter');
export const halfStairEditor = editorFor('half');
