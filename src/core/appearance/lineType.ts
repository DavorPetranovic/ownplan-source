/**
 * Line-type → dash geometry helpers, shared by every renderer + the vector
 * exporter so screen and print agree on a line type's rhythm.
 *
 * A line type is an ordered list of {@link DashSegment}s in millimetres, plus a
 * `scale` (paper- vs model-mm) and an end-rounding fraction. These helpers turn
 * that into the dash representation each surface needs:
 *   - `dashPattern` — the flattened `[dash, gap, …]` array (empty = solid);
 *   - `paperDashArray` — that array in **paper-mm** for SVG / the paper sheet;
 *   - `modelDash` — a single dash/gap in **model-mm** for the live WebGL canvas
 *     (drei `<Line>` supports only one dash + gap, so multi-segment patterns are
 *     approximated by their first segment on screen — print/SVG keep full fidelity).
 */
import type { DashSegment, LineScale } from '../types';

/** The structural shape these helpers need (both `LineStyle` and `ResolvedLine` satisfy it). */
export interface DashLike {
  segments: DashSegment[];
  scale: LineScale;
  round: number;
}

/**
 * Fallback paper-mm → model-mm factor for a `paper`-scale line type when no
 * drawing scale is supplied. The live plan passes its active `planScale` (so a
 * `paper` line type's dash rhythm is paper-true at any scale, matching the pen
 * weight and the SVG/PDF `paperDashArray`); this 100 is only the scale-less
 * default (a 1.5 mm paper dash ≈ 150 model-mm at 1:100).
 */
export const DEFAULT_PLOT_SCALE = 100;

/** Flatten a line type's segments to a `[dash, gap, …]` array; `[]` = solid. */
export const dashPattern = (line: DashLike): number[] => {
  const out: number[] = [];
  for (const s of line.segments) {
    out.push(Math.max(0, s.dash), Math.max(0, s.gap));
  }
  return out.some((n) => n > 0) ? out : [];
};

/** `true` when the line type draws as an unbroken solid (no usable segments). */
export const isSolid = (line: DashLike): boolean => dashPattern(line).length < 2;

/** SVG / sheet `stroke-linecap` for a line type (round caps when `round > 0`). */
export const lineCap = (line: DashLike): 'round' | 'butt' => (line.round > 0 ? 'round' : 'butt');

/**
 * The dash array in **paper-mm** for SVG / the paper sheet. `model`-scale lengths
 * are converted to paper-mm by the drawing scale (`viewScale`, e.g. 100 for
 * 1:100). Returns `null` for a solid line.
 */
export const paperDashArray = (line: DashLike, viewScale = 1): number[] | null => {
  const arr = dashPattern(line);
  if (arr.length < 2) return null;
  const conv = line.scale === 'model' ? 1 / viewScale : 1;
  return arr.map((n) => Number((n * conv).toFixed(4)));
};

/** drei `<Line>` dash props in **model-mm** (first segment only — see file note). */
export const modelDash = (
  line: DashLike,
  plotScale = DEFAULT_PLOT_SCALE,
): { dashed: boolean; dashSize?: number; gapSize?: number } => {
  const arr = dashPattern(line);
  if (arr.length < 2) return { dashed: false };
  const f = line.scale === 'paper' ? plotScale : 1;
  return { dashed: true, dashSize: arr[0] * f, gapSize: arr[1] * f };
};

/**
 * The **full** dash pattern in model-mm (every segment, not just the first),
 * scaled the same way {@link modelDash} scales a `paper`-line for the
 * scale-less model canvas. `[]` for a solid line. This is what the live canvas
 * tessellates so multi-segment line types (dash-dot, dash-dot-dot, …) render at
 * full fidelity on screen, matching the SVG/print {@link paperDashArray}.
 */
export const modelDashPattern = (line: DashLike, plotScale = DEFAULT_PLOT_SCALE): number[] => {
  const arr = dashPattern(line);
  if (arr.length < 2) return [];
  const f = line.scale === 'paper' ? plotScale : 1;
  return arr.map((n) => n * f);
};

/**
 * Tessellate a straight segment `[start → end]` into the **solid dash
 * sub-segments** of a model-mm `pattern` (`[dash, gap, dash, gap, …]`). Returns
 * `[from, to]` pairs to draw; an empty/solid pattern yields the single original
 * segment. The dash rhythm starts at `start` (butt phase), and the final dash is
 * clipped to the segment end. `cap` bounds vertex blow-up for very fine patterns
 * on long edges — past it the remainder is drawn solid so no length is lost.
 */
export const dashSegmentsAlong = (
  start: readonly [number, number],
  end: readonly [number, number],
  pattern: number[],
  cap = 512,
): [[number, number], [number, number]][] => {
  const whole: [[number, number], [number, number]][] = [[[start[0], start[1]], [end[0], end[1]]]];
  if (pattern.length < 2) return whole;
  const period = pattern.reduce((a, b) => a + Math.max(0, b), 0);
  if (period <= 0) return whole;

  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const len = Math.hypot(dx, dy);
  if (len === 0) return [];
  const ux = dx / len;
  const uy = dy / len;
  const at = (d: number): [number, number] => [start[0] + ux * d, start[1] + uy * d];

  const out: [[number, number], [number, number]][] = [];
  let d = 0;
  let i = 0;
  while (d < len && out.length < cap) {
    const seg = Math.max(0, pattern[i % pattern.length]);
    const next = Math.min(d + seg, len);
    if (i % 2 === 0 && seg > 0) out.push([at(d), at(next)]); // even index = dash (on)
    d = next;
    i++;
  }
  // Capped before reaching the end: draw the tail solid rather than dropping it.
  if (d < len) out.push([at(d), [end[0], end[1]]]);
  return out;
};

/**
 * {@link dashSegmentsAlong} generalized to a polyline chain (e.g. a tessellated
 * arc edge): the dash phase runs **continuously** across the chain's vertices,
 * so the rhythm doesn't reset at every tessellation sub-chord. A solid/empty
 * pattern yields the chain's own segments. Same `cap` tail-solid behavior.
 */
export const dashSegmentsAlongChain = (
  points: readonly (readonly [number, number])[],
  pattern: number[],
  cap = 512,
): [[number, number], [number, number]][] => {
  const out: [[number, number], [number, number]][] = [];
  if (points.length < 2) return out;
  if (pattern.length < 2 || pattern.reduce((a, b) => a + Math.max(0, b), 0) <= 0) {
    for (let i = 0; i + 1 < points.length; i++) {
      out.push([
        [points[i][0], points[i][1]],
        [points[i + 1][0], points[i + 1][1]],
      ]);
    }
    return out;
  }
  let i = 0; // pattern index (even = dash)
  let remaining = Math.max(0, pattern[0]); // length left of the current pattern segment
  let capped = false;
  for (let s = 0; s + 1 < points.length; s++) {
    const a = points[s];
    const b = points[s + 1];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (len === 0) continue;
    if (capped) {
      // Past the vertex cap: emit the rest solid so no length is lost.
      out.push([
        [a[0], a[1]],
        [b[0], b[1]],
      ]);
      continue;
    }
    const at = (d: number): [number, number] => [a[0] + (dx / len) * d, a[1] + (dy / len) * d];
    let d = 0;
    while (d < len) {
      if (out.length >= cap) {
        out.push([at(d), [b[0], b[1]]]);
        capped = true;
        break;
      }
      const step = Math.min(remaining, len - d);
      if (i % 2 === 0 && step > 0) out.push([at(d), at(d + step)]);
      d += step;
      remaining -= step;
      while (remaining <= 0) {
        i++;
        remaining = Math.max(0, pattern[i % pattern.length]);
        if (pattern.every((p) => p <= 0)) return out; // degenerate guard
      }
    }
  }
  return out;
};
