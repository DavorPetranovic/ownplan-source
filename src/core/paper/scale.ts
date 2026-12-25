/**
 * Unit / scale transform chain (P4-T2) — the **one** place that converts between
 * model millimetres, paper millimetres, and device pixels. Both the on-screen
 * paper renderer and the vector (SVG/PDF) emitter go through here, so a 1:100
 * line of 5000mm is 50mm on paper everywhere (the watch-item: "get the
 * model-unit → paper-unit → device-pixel chain right once, centrally").
 */
import { type Vec2 } from '../geometry/vec2';

/** Device pixels per millimetre at the CSS-reference 96 dpi (1in = 25.4mm). */
export const PX_PER_MM_96DPI = 96 / 25.4;

/** model-mm → paper-mm at drawing scale 1:`scale` (e.g. 5000 @ 100 = 50). */
export const modelMmToPaperMm = (modelMm: number, scale: number): number => modelMm / scale;

/** paper-mm → model-mm (the inverse). */
export const paperMmToModelMm = (paperMm: number, scale: number): number => paperMm * scale;

/** paper-mm → device-px at a given pixel density (default 96 dpi). */
export const paperMmToPx = (paperMm: number, pxPerMm: number = PX_PER_MM_96DPI): number =>
  paperMm * pxPerMm;

/** model-mm → device-px through the full chain (scale then density). */
export const modelMmToPx = (
  modelMm: number,
  scale: number,
  pxPerMm: number = PX_PER_MM_96DPI,
): number => paperMmToPx(modelMmToPaperMm(modelMm, scale), pxPerMm);

/** A viewport's paper rectangle (paper-mm, origin at the sheet's bottom-left). */
export interface PaperRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Place a model point onto the sheet (paper-mm) for a viewport: take the offset
 * from the view's model origin, scale it down (÷scale), and translate into the
 * viewport's rectangle. The model origin is the model point that lands at the
 * viewport's bottom-left corner (the renderer picks it from the content bounds).
 */
export const placeModelPointOnPaper = (
  p: Vec2,
  modelOrigin: Vec2,
  scale: number,
  rect: PaperRect,
): Vec2 => [
  rect.x + modelMmToPaperMm(p[0] - modelOrigin[0], scale),
  rect.y + modelMmToPaperMm(p[1] - modelOrigin[1], scale),
];

/** Human label for a scale denominator, e.g. 100 → "1:100". */
export const scaleLabel = (scale: number): string => `1:${scale}`;
