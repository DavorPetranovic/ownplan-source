/**
 * Plan symbology of the building parts (v99, gap G11). Pure core: which parts
 * a plan draws and how, flattened by {@link partsPlanPrint} into the neutral
 * print primitives (planPrint.ts) that BOTH sheet emitters draw. The screen
 * (Parts2D.tsx) draws the same geometry from {@link partsPlanSymbols}.
 *
 * - **Floor plan:** each ramp on the storey gets an arrow up its run and its
 *   gradient ("1:14"). Ceilings and footings stay off floor plans.
 * - **Reflected ceiling plan** (`View.partsPlan: 'ceiling'`): every ceiling on
 *   the storey draws its outline with its height ("CH 2400") at its centre.
 * - **Footing plan** (`View.partsPlan: 'footing'`): the storey's footings draw
 *   as one merged outline (strips meeting at a corner read as one footing),
 *   each labelled with its size ("SF 450 x 500", "PF 900 x 900 x 500").
 */
import type { Extrusion, Id, PartsPlan, SceneModel, View } from '../types';
import { LEVEL_0_ID } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { isLayerHidden, profileRing } from '../model';
import { polygonCentroid } from '../geometry/polygon';
import { polyBool } from '../blocks/polygon-boolean-2d';
import { isRenoHidden, statusOf, type RenoContext } from '../renovation';
import { resolveStairStroke } from '../appearance/resolve';
import { hiddenLayerMap, resolveViewSettings } from '../doc/viewSettings';
import type { PlanPrintLayer, PrintStroke } from '../export/planPrint';
import { isRoofPlanView } from '../roofs/roofPlan2d';
import { ceilingLabel } from './ceiling';
import { footingLabel } from './footing';
import { rampGradeOf, runExtent, type RampStatus } from './ramp';

/** Label text height on paper (mm). */
export const PART_TEXT_PAPER = 2.5;
/** Ramp arrow: shaft at most this long on paper, head length and half width (mm). */
export const RAMP_ARROW_PAPER = 10;
export const RAMP_HEAD_PAPER = 1.6;
export const RAMP_HEAD_HALF_PAPER = 0.6;
/** Paper-mm weights of the part pens. */
export const PART_PRINT_WEIGHTS = { ceiling: 0.25, footing: 0.35, arrow: 0.13 } as const;

/** The parts plan a view is, or null for a floor plan (and every view that is not a plan). */
export const partsPlanOf = (view: Pick<View, 'kind' | 'partsPlan'> | null | undefined): PartsPlan | null =>
  view && view.kind === 'plan' && (view.partsPlan === 'ceiling' || view.partsPlan === 'footing') ? view.partsPlan : null;

export interface PartsPlanFilter {
  hiddenLayerIds?: Record<Id, boolean>;
  hiddenElementIds?: Record<Id, boolean>;
  reno?: RenoContext | null;
}

/** A labelled part outline (a ceiling or a footing). */
export interface PartOutline {
  id: Id;
  part: 'ceiling' | 'footing';
  rings: Vec2[][];
  label: string;
  /** Text baseline centre (model mm). */
  labelAt: Vec2;
}

/** A ramp's plan arrow. */
export interface RampArrow {
  id: Id;
  tail: Vec2;
  tip: Vec2;
  head: [Vec2, Vec2, Vec2];
  label: string;
  labelAt: Vec2;
  status: RampStatus;
}

export interface PartsPlanSymbols {
  outlines: PartOutline[];
  /** Footing plan: the merged outline rings of all footings drawn (empty elsewhere). */
  merged: Vec2[][];
  arrows: RampArrow[];
}

const shown = (m: SceneModel, ex: Extrusion, levelId: Id, opts: PartsPlanFilter): boolean =>
  (ex.levelId ?? LEVEL_0_ID) === levelId &&
  !isLayerHidden(ex.layerId, opts.hiddenLayerIds ?? {}) &&
  !opts.hiddenElementIds?.[ex.id] &&
  !isRenoHidden(ex, opts.reno ?? null) &&
  profileRing(m, ex.outerProfileId).length >= 3;

/** The arrow up a ramp's run at plan scale 1:`scale`, labelled with its gradient. */
export const rampArrow = (m: SceneModel, ex: Extrusion, scale: number): RampArrow | null => {
  const grade = rampGradeOf(m, ex);
  const ring = profileRing(m, ex.outerProfileId);
  if (!grade || !ex.ramp || ring.length < 3) return null;
  const l = Math.hypot(ex.ramp.dir[0], ex.ramp.dir[1]);
  const ext = runExtent(ring, ex.ramp.dir);
  if (!(l > 0) || !ext) return null;
  // Pointing up the slope (a falling ramp points back along its run).
  const sgn = grade.rise < 0 ? -1 : 1;
  const d: Vec2 = [(sgn * ex.ramp.dir[0]) / l, (sgn * ex.ramp.dir[1]) / l];
  const c = polygonCentroid(ring);
  const half = Math.min((RAMP_ARROW_PAPER * scale) / 2, ((ext.max - ext.min) / 2) * 0.8);
  if (!(half > 0)) return null;
  const tail: Vec2 = [c[0] - d[0] * half, c[1] - d[1] * half];
  const tip: Vec2 = [c[0] + d[0] * half, c[1] + d[1] * half];
  const hl = Math.min(RAMP_HEAD_PAPER * scale, half);
  const hw = (RAMP_HEAD_HALF_PAPER * hl) / RAMP_HEAD_PAPER;
  const base: Vec2 = [tip[0] - d[0] * hl, tip[1] - d[1] * hl];
  const n: Vec2 = [-d[1], d[0]];
  const head: [Vec2, Vec2, Vec2] = [tip, [base[0] + n[0] * hw, base[1] + n[1] * hw], [base[0] - n[0] * hw, base[1] - n[1] * hw]];
  // The label sits beside the shaft on its upper side, clear by a 1 mm gap.
  const up: Vec2 = n[1] > 1e-9 || (Math.abs(n[1]) <= 1e-9 && n[0] > 0) ? n : [-n[0], -n[1]];
  const width = grade.label.length * PART_TEXT_PAPER * 0.55;
  const off = (1 + (Math.abs(up[0]) * width) / 2) * scale;
  return { id: ex.id, tail, tip, head, label: grade.label, labelAt: [c[0] + up[0] * off, c[1] + up[1] * off], status: grade.status };
};

/** Where a label's baseline sits so the text centres on `c` (model mm). */
const centred = (c: Vec2, scale: number): Vec2 => [c[0], c[1] - (PART_TEXT_PAPER * scale) / 2];

/** What a plan of `levelId` draws for the building parts. */
export const partsPlanSymbols = (
  m: SceneModel,
  levelId: Id,
  mode: PartsPlan | null,
  scale: number,
  opts: PartsPlanFilter = {},
): PartsPlanSymbols => {
  const out: PartsPlanSymbols = { outlines: [], merged: [], arrows: [] };
  for (const ex of Object.values(m.extrusions)) {
    if (!ex.part || !shown(m, ex, levelId, opts)) continue;
    if (mode === null && ex.part === 'ramp') {
      const a = rampArrow(m, ex, scale);
      if (a) out.arrows.push(a);
    } else if (mode === 'ceiling' && ex.part === 'ceiling') {
      const outer = profileRing(m, ex.outerProfileId);
      const rings = [outer, ...ex.holeProfileIds.map((h) => profileRing(m, h)).filter((r) => r.length >= 3)];
      out.outlines.push({ id: ex.id, part: 'ceiling', rings, label: ceilingLabel(ex), labelAt: centred(polygonCentroid(outer), scale) });
    } else if (mode === 'footing' && ex.part === 'footing' && ex.footing) {
      const outer = profileRing(m, ex.outerProfileId);
      out.outlines.push({ id: ex.id, part: 'footing', rings: [outer], label: footingLabel(ex.footing), labelAt: centred(polygonCentroid(outer), scale) });
    }
  }
  if (mode === 'footing' && out.outlines.length) {
    const pieces = out.outlines.map((o) => ({ outer: o.rings[0], holes: [] as Vec2[][] }));
    const r = polyBool('union', [pieces[0]], pieces.slice(1));
    out.merged = r.ok ? r.value.flatMap((p) => [p.outer, ...p.holes]) : out.outlines.map((o) => o.rings[0]);
  }
  return out;
};

const ringSegs = (ring: Vec2[]): [Vec2, Vec2][] => ring.map((p, i) => [p, ring[(i + 1) % ring.length]] as [Vec2, Vec2]);

/**
 * What a plan view prints for the building parts, as neutral print
 * primitives. Parts carry no pen of their own: they print at the pen-table
 * default with the renovation look, like stairs and roofs.
 */
export const partsPlanPrint = (m: SceneModel, view: View, levelId: Id, scale: number, reno: RenoContext | null): PlanPrintLayer => {
  const out: PlanPrintLayer = { fills: [], strokes: [], texts: [] };
  const mode = partsPlanOf(view);
  // A roof plan draws no parts; a floor plan without ramps prints exactly as before parts existed.
  if (isRoofPlanView(view)) return out;
  if (mode === null && !Object.values(m.extrusions).some((ex) => ex.part === 'ramp')) return out;
  const hiddenLayerIds = hiddenLayerMap(resolveViewSettings(view, m));
  const sym = partsPlanSymbols(m, levelId, mode, scale, { hiddenLayerIds, reno });
  const pen = (id: Id) => resolveStairStroke(m, {}, statusOf(m.extrusions[id]), reno);
  const stroke = (color: string, weight: number, segments: [Vec2, Vec2][]): void => {
    if (segments.length) out.strokes.push({ color, weight, dash: null, segments } satisfies PrintStroke);
  };
  const text = (color: string, at: Vec2, s: string): void => {
    out.texts.push({ at, text: s, height: PART_TEXT_PAPER, color, anchor: 'middle' });
  };
  if (mode === 'footing' && sym.outlines.length) {
    const a = resolveStairStroke(m, {}, 'existing', reno);
    stroke(a.color, PART_PRINT_WEIGHTS.footing, sym.merged.flatMap(ringSegs));
  }
  for (const o of sym.outlines) {
    const a = pen(o.id);
    if (a.hidden) continue;
    if (o.part === 'ceiling') stroke(a.color, PART_PRINT_WEIGHTS.ceiling, o.rings.flatMap(ringSegs));
    text(a.color, o.labelAt, o.label);
  }
  for (const ar of sym.arrows) {
    const a = pen(ar.id);
    if (a.hidden) continue;
    stroke(a.color, PART_PRINT_WEIGHTS.arrow, [[ar.tail, ar.tip]]);
    out.fills.push({ rings: [ar.head], color: a.color });
    text(a.color, ar.labelAt, ar.label);
  }
  return out;
};
