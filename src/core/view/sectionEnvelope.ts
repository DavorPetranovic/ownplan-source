/**
 * The planning envelope on a section or elevation (v93, gap G27). Pure
 * geometry the section scene adds on top of its drawing, as neutral
 * primitives (fills, lines, texts) that the canvas, the sheet view and both
 * print emitters draw the same way:
 *
 * - the **height plane**: natural ground plus the site's maximum height,
 *   sampled along the drawing so it follows the ground profile (the way an
 *   LEP measures height: every point against the ground directly below it);
 * - the **breach**: every part of the model above that plane, projected into
 *   the drawing, unioned and drawn as a tinted area under a warning outline;
 * - the **finished ground line** of an elevation, when a terrain is marked
 *   finished, captioned beside the natural ground line.
 *
 * No React, no three.js. The 2D union goes through the polygon-boolean slot.
 */
import type { SceneModel, Id } from '../types';
import type { Vec2 } from '../geometry/vec2';
import type { SectionPlane, SectionBody } from '../geometry/meshSection';
import { polyBool } from '../blocks/polygon-boolean-2d';
import type { MultiPoly } from '../geometry/polyTypes';
import { naturalGroundSampler, finishedGroundSampler, hasFinishedGround } from './ground';
import { paperDashArray } from '../appearance/lineType';
import { viewScaleOf } from '../doc/viewSettings';

/** One overlay line set at one pen: paper-mm weight and dash (null = solid). */
export interface SectionOverlayLine {
  segments: [Vec2, Vec2][];
  color: string;
  weight: number;
  dash: number[] | null;
}

/** An overlay caption: drawing-frame anchor (h, v), paper-mm height. */
export interface SectionOverlayText {
  at: Vec2;
  text: string;
  color: string;
  height: number;
  anchor: 'start' | 'end';
}

/** A filled overlay area: outer ring then holes (even-odd), in the drawing frame. */
export interface SectionOverlayFill {
  rings: Vec2[][];
  color: string;
}

/** Everything the envelope adds to one section drawing. */
export interface SectionEnvelope {
  fills: SectionOverlayFill[];
  lines: SectionOverlayLine[];
  texts: SectionOverlayText[];
  /** Greatest height of the model above the plane in this drawing (mm); 0 = none. */
  breachMm: number;
}

export const HEIGHT_PLANE_INK = '#b91c1c';
export const HEIGHT_PLANE_WEIGHT = 0.35;
export const HEIGHT_PLANE_DASH = [4, 1.5];
/** The breach tint, opaque (pre-blended on white so SVG and PDF print alike). */
export const BREACH_FILL = '#fbd5d5';
export const BREACH_WEIGHT = 0.35;
export const FINISHED_GROUND_INK = '#4d7c0f';
export const FINISHED_GROUND_WEIGHT = 0.5;
export const FINISHED_GROUND_LABEL = 'FINISHED GROUND LINE';
/** Caption height on paper (mm), as the natural ground caption. */
export const OVERLAY_TEXT_HEIGHT = 3;

const SAMPLES = 160;
/** A part counts as above the plane past this margin (mm). */
const BREACH_TOL = 1;

/** How the height plane prints in one view (v110): shown or not, and its ink, weight and dash. */
export interface HeightPlaneStyle {
  show: boolean;
  color: string;
  weight: number;
  dash: number[] | null;
}

/**
 * The height plane style of a view (v110, `View.heightPlane`): its pen's
 * colour and weight and its line type's dash at the view's scale. Absent
 * fields (or no view) keep today's red 0.35 mm dashed plane.
 */
export const heightPlaneStyleOf = (model: SceneModel, viewId: Id | undefined): HeightPlaneStyle => {
  const view = viewId ? model.views[viewId] : undefined;
  const hp = view?.heightPlane;
  const pen = hp?.penId ? model.pens[hp.penId] : undefined;
  const lt = hp?.lineTypeId ? model.lineTypes[hp.lineTypeId] : undefined;
  return {
    show: hp?.show !== false,
    color: pen?.color ?? HEIGHT_PLANE_INK,
    weight: pen?.weight ?? HEIGHT_PLANE_WEIGHT,
    dash: lt && view ? paperDashArray(lt, viewScaleOf(view, model)) : HEIGHT_PLANE_DASH,
  };
};

/** Metres for a caption: "9.0 m", "8.5 m", "0.45 m". */
export const metresLabel = (mm: number): string => {
  let s = (mm / 1000).toFixed(3).replace(/0+$/, '');
  if (s.endsWith('.')) s += '0';
  return `${s} m`;
};

/** The plan point under drawing position `h` on the vertical plane `w` in front of the line. */
const planAt = (plane: SectionPlane, h: number, w: number): Vec2 => [
  plane.origin[0] + plane.h[0] * h + plane.n[0] * w,
  plane.origin[1] + plane.h[1] * h + plane.n[1] * w,
];

/**
 * A ground surface sampled along the drawing from `h0` to `h1` on the plane
 * `w`, raised by `lift`: segments (h, v) joined where consecutive samples are
 * covered.
 */
export const sampleGroundAlong = (
  zAt: (p: Vec2) => number | null,
  plane: SectionPlane,
  w: number,
  h0: number,
  h1: number,
  lift = 0,
  samples = SAMPLES,
): [Vec2, Vec2][] => {
  const segs: [Vec2, Vec2][] = [];
  const step = (h1 - h0) / samples;
  if (!(step > 0)) return segs;
  let prev: number | null = null;
  for (let i = 0; i <= samples; i++) {
    const h = h0 + i * step;
    const z = zAt(planAt(plane, h, w));
    if (prev !== null && z !== null) segs.push([[h - step, prev + lift], [h, z + lift]]);
    prev = z;
  }
  return segs;
};

/** The leftmost point of a segment set. */
const leftEnd = (segs: [Vec2, Vec2][]): Vec2 => {
  let p = segs[0][0];
  for (const [a, b] of segs) {
    if (a[0] < p[0]) p = a;
    if (b[0] < p[0]) p = b;
  }
  return p;
};

/** The site's maximum height (mm): the first terrain carrying one; null when none does. */
export const siteMaxHeight = (m: SceneModel): number | null => {
  for (const t of Object.values(m.terrains)) {
    const h = t.envelope?.maxHeight;
    if (typeof h === 'number' && Number.isFinite(h) && h > 0) return h;
  }
  return null;
};

/** Signed area of a ring (positive counter-clockwise). */
const ringArea = (r: Vec2[]): number => {
  let a = 0;
  for (let i = 0; i < r.length; i++) {
    const p = r[i];
    const q = r[(i + 1) % r.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
};

/**
 * The parts of the bodies above the height plane, in the drawing frame:
 * each triangle clipped to where its height above natural ground exceeds
 * `maxHeight`, projected to (h, v), then all pieces unioned. Also returns the
 * greatest excess and where it is.
 */
export const breachRegions = (
  bodies: { solidId: Id; body: SectionBody }[],
  plane: SectionPlane,
  zAt: (p: Vec2) => number | null,
  maxHeight: number,
  skip: (solidId: Id) => boolean = () => false,
): { regions: MultiPoly; maxExcess: number; maxAt: Vec2 | null } => {
  const pieces: Vec2[][] = [];
  let maxExcess = 0;
  let maxAt: Vec2 | null = null;
  for (const { solidId, body } of bodies) {
    if (skip(solidId)) continue;
    const pos = body.positions;
    const nv = pos.length / 3;
    // Excess per vertex (null where no ground lies under it).
    const ex = new Array<number | null>(nv);
    for (let i = 0; i < nv; i++) {
      const h = pos[i * 3];
      const v = pos[i * 3 + 1];
      const w = pos[i * 3 + 2];
      const g = zAt(planAt(plane, h, w));
      ex[i] = g === null ? null : v - (g + maxHeight);
      const e = ex[i];
      if (e !== null && e > maxExcess) {
        maxExcess = e;
        maxAt = [h, v];
      }
    }
    const idx = body.indices;
    for (let t = 0; t < idx.length; t += 3) {
      const tri = [idx[t], idx[t + 1], idx[t + 2]];
      const es = tri.map((k) => ex[k]);
      if (es.some((e) => e === null)) continue;
      const e3 = es as number[];
      if (e3.every((e) => e <= BREACH_TOL)) continue;
      // Clip the triangle to e > 0 (Sutherland-Hodgman on one linear function).
      const poly: Vec2[] = [];
      for (let k = 0; k < 3; k++) {
        const ia = tri[k];
        const ib = tri[(k + 1) % 3];
        const ea = e3[k];
        const eb = e3[(k + 1) % 3];
        const pa: Vec2 = [pos[ia * 3], pos[ia * 3 + 1]];
        const pb: Vec2 = [pos[ib * 3], pos[ib * 3 + 1]];
        if (ea >= 0) poly.push(pa);
        if ((ea >= 0) !== (eb >= 0)) {
          const s = ea / (ea - eb);
          poly.push([pa[0] + (pb[0] - pa[0]) * s, pa[1] + (pb[1] - pa[1]) * s]);
        }
      }
      if (poly.length >= 3 && Math.abs(ringArea(poly)) > 1) pieces.push(poly);
    }
  }
  if (pieces.length === 0) return { regions: [], maxExcess: maxExcess > BREACH_TOL ? maxExcess : 0, maxAt };
  const r = polyBool(
    'union',
    [{ outer: pieces[0], holes: [] }],
    pieces.slice(1).map((outer) => ({ outer, holes: [] })),
  );
  const regions: MultiPoly = r.ok ? r.value : pieces.map((outer) => ({ outer, holes: [] }));
  return { regions, maxExcess: maxExcess > BREACH_TOL ? maxExcess : 0, maxAt };
};

/**
 * The envelope overlay of one section drawing. `w` is the plane the ground is
 * read on (the line's `groundAt`), `hRange` the drawing's horizontal extent.
 * `elevation` adds the finished ground line. `style` (v110) sets the height
 * plane's look, or leaves out the plane and the breach. Null when there is
 * nothing to draw.
 */
export const sectionEnvelopeOverlay = (
  model: SceneModel,
  plane: SectionPlane,
  bodies: { solidId: Id; body: SectionBody }[],
  w: number,
  hRange: [number, number],
  elevation: boolean,
  style: HeightPlaneStyle = heightPlaneStyleOf(model, undefined),
): SectionEnvelope | null => {
  const out: SectionEnvelope = { fills: [], lines: [], texts: [], breachMm: 0 };
  const [h0, h1] = hRange;
  const maxHeight = style.show ? siteMaxHeight(model) : null;

  if (elevation && hasFinishedGround(model)) {
    const segs = sampleGroundAlong(finishedGroundSampler(model), plane, w, h0, h1);
    if (segs.length > 0) {
      out.lines.push({ segments: segs, color: FINISHED_GROUND_INK, weight: FINISHED_GROUND_WEIGHT, dash: null });
      out.texts.push({ at: leftEnd(segs), text: FINISHED_GROUND_LABEL, color: FINISHED_GROUND_INK, height: OVERLAY_TEXT_HEIGHT, anchor: 'start' });
    }
  }

  if (maxHeight !== null) {
    const natural = naturalGroundSampler(model);
    const plan = sampleGroundAlong(natural, plane, w, h0, h1, maxHeight);
    if (plan.length > 0) {
      out.lines.push({ segments: plan, color: style.color, weight: style.weight, dash: style.dash });
      out.texts.push({
        at: leftEnd(plan),
        text: `HEIGHT PLANE ${metresLabel(maxHeight)}`,
        color: style.color,
        height: OVERLAY_TEXT_HEIGHT,
        anchor: 'start',
      });
    }
    const { regions, maxExcess, maxAt } = breachRegions(bodies, plane, natural, maxHeight, (id) => !!model.terrains[id]);
    if (regions.length > 0) {
      out.fills.push(...regions.map((p) => ({ rings: [p.outer, ...p.holes], color: BREACH_FILL })));
      const segs: [Vec2, Vec2][] = [];
      for (const p of regions)
        for (const ring of [p.outer, ...p.holes])
          for (let i = 0; i < ring.length; i++) segs.push([ring[i], ring[(i + 1) % ring.length]]);
      out.lines.push({ segments: segs, color: HEIGHT_PLANE_INK, weight: BREACH_WEIGHT, dash: null });
    }
    if (maxExcess > 0 && maxAt) {
      out.breachMm = maxExcess;
      out.texts.push({ at: maxAt, text: `+${metresLabel(maxExcess)}`, color: HEIGHT_PLANE_INK, height: OVERLAY_TEXT_HEIGHT, anchor: 'start' });
    }
  }
  return out.lines.length + out.fills.length + out.texts.length > 0 ? out : null;
};
