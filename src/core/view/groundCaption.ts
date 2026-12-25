/**
 * Where "NATURAL GROUND LINE" is written on a printed section or elevation:
 * over the right end of the ground line, or of the part of it the frame shows,
 * and clear of both sides of the frame, so the frame never cuts the words.
 */
import type { Vec2 } from '../geometry/vec2';
import type { PaperRect } from '../paper/scale';
import { textAdvance } from '../text/fonts';
import { NATURAL_GROUND_LABEL } from './sectionScene';

/** The label's letter height, paper mm. */
export const GROUND_CAPTION_TEXT = 3;
/** Paper mm between the line and the words over it. */
const LIFT = 1.2;
/** Paper mm kept clear at the sides of the frame. */
const SIDE = 1;

/** The printed width of the label, paper mm. */
export const GROUND_CAPTION_WIDTH = textAdvance(NATURAL_GROUND_LABEL, {}, GROUND_CAPTION_TEXT);

/** The height of the ground line at its highest between two places across, or null where it has none. */
const highest = (segments: readonly (readonly [Vec2, Vec2])[], from: number, to: number): number | null => {
  let top: number | null = null;
  for (const [p, q] of segments) {
    const [a, b] = p[0] <= q[0] ? [p, q] : [q, p];
    if (b[0] < from || a[0] > to) continue;
    const at = (h: number): number => (b[0] - a[0] < 1e-9 ? Math.max(a[1], b[1]) : a[1] + ((b[1] - a[1]) * (h - a[0])) / (b[0] - a[0]));
    top = Math.max(top ?? -Infinity, at(Math.max(a[0], from)), at(Math.min(b[0], to)));
  }
  return top;
};

/** Whether a line passes through a box. */
const crosses = ([p, q]: readonly [Vec2, Vec2], [x0, x1]: Vec2, [y0, y1]: Vec2): boolean => {
  let from = 0;
  let to = 1;
  for (const [a, d, lo, hi] of [[p[0], q[0] - p[0], x0, x1], [p[1], q[1] - p[1], y0, y1]]) {
    if (Math.abs(d) < 1e-9) {
      if (a < lo || a > hi) return false;
      continue;
    }
    const [s, t] = [(lo - a) / d, (hi - a) / d];
    from = Math.max(from, Math.min(s, t));
    to = Math.min(to, Math.max(s, t));
  }
  return from <= to;
};

/**
 * The right end of the label's baseline, in drawing mm. `frame` is the frame
 * the drawing is written into (paper mm) and `origin` the drawing point at its
 * lower left corner. Where a line of `obstacles` runs through the label it moves
 * left along the ground, up to three times its own width. Null when the frame shows no ground.
 */
export const groundCaptionAt = (
  segments: readonly (readonly [Vec2, Vec2])[],
  scale: number,
  origin?: Vec2,
  frame?: Pick<PaperRect, 'w' | 'h'>,
  obstacles: readonly (readonly [Vec2, Vec2])[] = [],
): Vec2 | null => {
  const width = GROUND_CAPTION_WIDTH * scale;
  const left = origin && frame ? origin[0] + SIDE * scale : -Infinity;
  const right = origin && frame ? origin[0] + (frame.w - SIDE) * scale : Infinity;
  let end = -Infinity;
  for (const [a, b] of segments) if (Math.min(a[0], b[0]) < right) end = Math.max(end, Math.min(right, Math.max(a[0], b[0])));
  if (end <= left) return null;
  end = Math.max(end, Math.min(left + width, right));
  const at = (e: number): Vec2 | null => {
    const v = highest(segments, e - width, e);
    return v === null ? null : [e, v + LIFT * scale];
  };
  const pad = SIDE * scale;
  if (obstacles.length)
    for (let e = end; e - width >= left && e > end - 3 * width; e -= 2 * scale) {
      const c = at(e);
      if (c && !obstacles.some((o) => crosses(o, [e - width - pad, e + pad], [c[1] - pad / 2, c[1] + GROUND_CAPTION_TEXT * scale]))) return c;
    }
  return at(end);
};
