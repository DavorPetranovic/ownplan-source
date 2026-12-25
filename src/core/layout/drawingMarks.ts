/**
 * Scale bar and north point of a drawing on a sheet (gap G20). Each is a
 * per-drawing switch (`Viewport.scaleBar`, `Viewport.northPoint`; absent =
 * shown on plan drawings), and both are built here as neutral PAPER-mm
 * primitives (y up, sheet origin bottom-left) that the screen sheet, the SVG
 * emitter and the PDF emitter all draw, so the three cannot disagree. The scale
 * bar is sized to the drawing's own scale; the north point turns to the
 * project's true north (`DocSettings.trueNorth`).
 */
import type { SceneModel, Sheet, Viewport } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { projectTrueNorth } from '../doc/trueNorth';
import { pictureViewOf } from '../doc/pictures';
import {
  drawingScaleOf,
  resolveDrawing,
  ringsPaperBounds,
  viewportBoundaryPaperRings,
  type ItemDrawings,
} from './drawings';

export const MARK_INK = '#1e293b';
export const MARK_LABEL_INK = '#475569';

export interface PaperMarkLine {
  a: Vec2;
  b: Vec2;
  /** Stroke weight in paper mm. */
  weight: number;
  color: string;
}
export interface PaperMarkFill {
  /** Closed ring (first point not repeated). */
  ring: Vec2[];
  color: string;
}
export interface PaperMarkText {
  /** Baseline anchor point. */
  at: Vec2;
  text: string;
  /** Font size (em) in paper mm. */
  height: number;
  color: string;
  anchor: 'start' | 'middle' | 'end';
}
/** Paper-mm primitives (y up) every sheet renderer draws verbatim. */
export interface PaperMarks {
  lines: PaperMarkLine[];
  fills: PaperMarkFill[];
  texts: PaperMarkText[];
}

export const emptyMarks = (): PaperMarks => ({ lines: [], fills: [], texts: [] });

/** The longest bar the scale bar draws on paper (mm). */
export const SCALE_BAR_MAX_MM = 50;
/** Bar height and the number of alternating divisions. */
export const SCALE_BAR_H = 1.5;
export const SCALE_BAR_DIVISIONS = 4;
const MARK_TEXT = 2.5;
/** The shortest room a scale bar is fitted to (mm), however narrow the frame. */
const MIN_BAR_MM = 12;

/**
 * The scale bar's model length (mm) at 1:`scale`: the longest 1-2-5 step that
 * fits {@link SCALE_BAR_MAX_MM} of paper (1:100 gives 5 m, 1:20 gives 1 m).
 */
export const scaleBarLength = (scale: number, maxMm = SCALE_BAR_MAX_MM): number => {
  const s = Math.max(1e-6, scale);
  const maxModel = maxMm * s;
  let best = 1;
  for (let exp = -1; exp <= 7; exp++) {
    for (const f of [1, 2, 5]) {
      const v = f * 10 ** exp;
      if (v <= maxModel) best = v;
    }
  }
  return best;
};

/** A length for a scale bar label: metres from 1 m up ("5 m", "2.5 m"), else millimetres ("500 mm"). */
export const scaleBarLabel = (mm: number): string => {
  if (mm >= 1000) return `${Number((mm / 1000).toFixed(3))} m`;
  return `${Number(mm.toFixed(1))} mm`;
};

/** A scale bar with its top-left corner at `at` (paper mm, y up) for a drawing at 1:`scale`. */
export const scaleBarMarks = (at: Vec2, scale: number, lenModel = scaleBarLength(scale)): PaperMarks => {
  const out = emptyMarks();
  const L = lenModel / Math.max(1e-6, scale);
  const [x0, yTop] = at;
  const yBot = yTop - SCALE_BAR_H;
  const step = L / SCALE_BAR_DIVISIONS;
  for (let i = 0; i < SCALE_BAR_DIVISIONS; i += 2) {
    const xa = x0 + i * step;
    const xb = xa + step;
    out.fills.push({ ring: [[xa, yBot], [xb, yBot], [xb, yTop], [xa, yTop]], color: MARK_INK });
  }
  const w = 0.25;
  out.lines.push(
    { a: [x0, yTop], b: [x0 + L, yTop], weight: w, color: MARK_INK },
    { a: [x0, yBot], b: [x0 + L, yBot], weight: w, color: MARK_INK },
  );
  for (let i = 0; i <= SCALE_BAR_DIVISIONS; i++) out.lines.push({ a: [x0 + i * step, yBot], b: [x0 + i * step, yTop], weight: w, color: MARK_INK });
  const ty = yBot - MARK_TEXT * 1.2;
  out.texts.push(
    { at: [x0, ty], text: '0', height: MARK_TEXT, color: MARK_LABEL_INK, anchor: 'middle' },
    { at: [x0 + L / 2, ty], text: scaleBarLabel(lenModel / 2), height: MARK_TEXT, color: MARK_LABEL_INK, anchor: 'middle' },
    { at: [x0 + L, ty], text: scaleBarLabel(lenModel), height: MARK_TEXT, color: MARK_LABEL_INK, anchor: 'middle' },
  );
  return out;
};

/** North point arrow outline (paper mm, y up, pointing up) before it turns to true north. */
const ARROW: Vec2[] = [
  [0, 6],
  [2.2, -4],
  [0, -1.2],
  [-2.2, -4],
];
const NORTH_RADIUS = 5.2;

/**
 * A north point centred at `at` (paper mm, y up), its arrow turned clockwise
 * by `trueNorthDeg`: a thin circle, the filled arrow and an upright "N"
 * beyond the tip.
 */
export const northPointMarks = (at: Vec2, trueNorthDeg: number): PaperMarks => {
  const out = emptyMarks();
  const t = (trueNorthDeg * Math.PI) / 180;
  const c = Math.cos(t);
  const s = Math.sin(t);
  const turn = ([x, y]: Vec2): Vec2 => [at[0] + x * c + y * s, at[1] - x * s + y * c];
  out.fills.push({ ring: ARROW.map(turn), color: MARK_INK });
  const SEG = 32;
  for (let i = 0; i < SEG; i++) {
    const a0 = (i / SEG) * Math.PI * 2;
    const a1 = ((i + 1) / SEG) * Math.PI * 2;
    out.lines.push({
      a: [at[0] + NORTH_RADIUS * Math.cos(a0), at[1] + NORTH_RADIUS * Math.sin(a0)],
      b: [at[0] + NORTH_RADIUS * Math.cos(a1), at[1] + NORTH_RADIUS * Math.sin(a1)],
      weight: 0.18,
      color: MARK_INK,
    });
  }
  const n = turn([0, 8.6]);
  out.texts.push({ at: [n[0], n[1] - MARK_TEXT * 0.36], text: 'N', height: MARK_TEXT * 1.2, color: MARK_INK, anchor: 'middle' });
  return out;
};

/** True for a plan drawing (a plan view, or a 2D drawing, which prints as a plan). */
const isPlanDrawing = (m: SceneModel, vp: Viewport): boolean => !!vp.itemId || m.views[vp.viewId]?.kind === 'plan';

/** Whether a drawing can carry a scale bar (a 3D view's picture has no scale). */
export const drawingTakesScaleBar = (m: SceneModel, vp: Viewport): boolean => !pictureViewOf(m, vp);

/** Whether a drawing shows its scale bar: its own switch, else on for plan views (not 2D drawings). */
export const drawingShowsScaleBar = (m: SceneModel, vp: Viewport): boolean =>
  drawingTakesScaleBar(m, vp) && (vp.scaleBar ?? (!vp.itemId && m.views[vp.viewId]?.kind === 'plan'));

/** Whether a drawing shows a north point: plan drawings only; its own switch, else on for plan views. */
export const drawingShowsNorthPoint = (m: SceneModel, vp: Viewport): boolean =>
  isPlanDrawing(m, vp) && (vp.northPoint ?? !vp.itemId);

/** Whether a drawing can carry a north point at all (the UI hides the switch elsewhere). */
export const drawingTakesNorthPoint = isPlanDrawing;

/**
 * The scale bar and north point of one drawing, in paper mm (y up): the bar
 * at the frame's top-left corner, the north point at its top-right. A section
 * or elevation writes its storey names at the left edge, so its bar hangs at
 * the top right. The frame is the drawing's boundary (its crop) when it has
 * one, else its rect; a narrow one gets a shorter bar. Empty when neither
 * shows or the drawing cannot be resolved.
 */
export const drawingMarks = (m: SceneModel, sheet: Pick<Sheet, 'viewports'>, vp: Viewport, items?: ItemDrawings): PaperMarks => {
  const out = emptyMarks();
  const bar = drawingShowsScaleBar(m, vp);
  const north = drawingShowsNorthPoint(m, vp);
  if (!bar && !north) return out;
  const d = resolveDrawing(m, sheet, vp, items);
  const scale = drawingScaleOf(m, sheet, vp);
  if (!d || !scale) return out;
  const rings = d.origin ? viewportBoundaryPaperRings(d.model, d.view, vp, d.origin) : null;
  const r = vp.sheetRect;
  const bb = rings ? ringsPaperBounds(rings) : { min: [r.x, r.y] as Vec2, max: [r.x + r.w, r.y + r.h] as Vec2 };
  const add = (p: PaperMarks) => {
    out.lines.push(...p.lines);
    out.fills.push(...p.fills);
    out.texts.push(...p.texts);
  };
  if (bar) {
    const longest = Math.min(SCALE_BAR_MAX_MM, Math.max(MIN_BAR_MM, bb.max[0] - bb.min[0] - 10 - (north ? 14 : 0)));
    const length = scaleBarLength(scale, longest);
    const right = d.view.kind === 'section' || d.view.kind === 'elevation';
    add(scaleBarMarks([right ? bb.max[0] - 7 - length / scale : bb.min[0] + 3, bb.max[1] - 4], scale, length));
  }
  if (north) add(northPointMarks([bb.max[0] - 9, bb.max[1] - 10], projectTrueNorth(m)));
  return out;
};
