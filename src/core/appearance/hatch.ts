/**
 * Vector hatch pattern library (P6-T1). Parametric poché patterns emitted as
 * **scale-aware line sets** in model coordinates: the caller passes the spacing
 * in model-mm (= paper-mm × view scale), so a 1:100 brick hatch is twice as
 * dense in model space as a 1:200 one but identical on paper. Pure + testable;
 * the renderer (P6-T2) and the SVG emitter (P8) clip these to a face.
 */
import { type Vec2 } from '../geometry/vec2';
import { clipSegmentToRegion, type ClipRegion } from '../geometry/clipPolygon';
import { type Bounds } from '../spatial/grid';

export type HatchPatternId =
  | 'solid'
  | 'percentBlend'
  | 'hatch45'
  | 'crosshatch'
  | 'brick'
  | 'concrete'
  | 'earth';

export type HatchLine = [Vec2, Vec2];

/** Every built-in hatch pattern id (the procedural set), in menu order. */
export const BUILTIN_HATCH_PATTERNS: HatchPatternId[] = [
  'solid',
  'percentBlend',
  'hatch45',
  'crosshatch',
  'brick',
  'concrete',
  'earth',
];
const BUILTIN_HATCH_SET = new Set<string>(BUILTIN_HATCH_PATTERNS);
/** Whether a fill's `pattern` key is a built-in id (vs a custom `HatchPattern` id). */
export const isBuiltinHatch = (pattern: string): pattern is HatchPatternId =>
  BUILTIN_HATCH_SET.has(pattern);

/**
 * One straight **line family** of a custom hatch pattern: an infinite set of
 * parallel lines at `angle` (degrees CCW from +X), `spacing` apart (perpendicular,
 * model-mm), phase-shifted by `offset` along the family normal, optionally broken
 * into a repeating `dash` run (mm: drawn, gap, drawn, …; absent/empty = solid).
 * A custom pattern is one or more families (e.g. a square grid = a 0° + a 90° one).
 */
export interface HatchFamily {
  angle: number;
  spacing: number;
  offset?: number;
  dash?: number[];
}

/** Convert a paper-mm spacing to model-mm at a drawing scale (1:`scale`). */
export const hatchModelSpacing = (paperMm: number, scale: number): number => paperMm * scale;

/** Parse a CSS hex colour (#rgb or #rrggbb) to [r, g, b] 0–255; null if malformed. */
const parseHex = (c: string): [number, number, number] | null => {
  const s = c.trim().replace(/^#/, '');
  const h = s.length === 3 ? [...s].map((ch) => ch + ch).join('') : s;
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
};

/**
 * Mix two CSS hex colours channel-wise: `t = 0` → pure `a`, `t = 1` → pure `b`
 * (t is clamped). The engine of the `percentBlend` fill pattern — the painted
 * colour is `background` mixed toward the foreground by `blendPercent / 100`.
 * A malformed input falls back to the other colour (else `a` as-is).
 */
export const blendHexColors = (a: string, b: string, t: number): string => {
  const ca = parseHex(a);
  const cb = parseHex(b);
  if (!ca || !cb) return ca ? a : b;
  const k = Math.min(1, Math.max(0, t));
  const mix = ca.map((v, i) => Math.round(v + (cb[i] - v) * k));
  return '#' + mix.map((v) => v.toString(16).padStart(2, '0')).join('');
};

/** AABB region (a rectangle ClipRegion) used to clip generated lines to bounds. */
const aabbRegion = (b: Bounds): ClipRegion => ({
  outer: [
    [b.minX, b.minY],
    [b.maxX, b.minY],
    [b.maxX, b.maxY],
    [b.minX, b.maxY],
  ],
  holes: [],
});

/**
 * Split the segment a→b into the **drawn** runs of a repeating dash pattern (mm):
 * `dash[0]` drawn, `dash[1]` skipped, `dash[2]` drawn, … wrapping around. An empty
 * or all-zero pattern returns the whole segment. Used by custom hatch families.
 */
const dashSplit = (a: Vec2, b: Vec2, dash: number[]): HatchLine[] => {
  const total = dash.reduce((s, d) => s + Math.max(0, d), 0);
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (total <= 0 || len === 0) return [[a, b]];
  const ux = (b[0] - a[0]) / len;
  const uy = (b[1] - a[1]) / len;
  const out: HatchLine[] = [];
  let pos = 0;
  let i = 0;
  while (pos < len) {
    const run = Math.max(0, dash[i % dash.length]);
    const next = Math.min(pos + run, len);
    if (i % 2 === 0 && run > 0) {
      out.push([
        [a[0] + ux * pos, a[1] + uy * pos],
        [a[0] + ux * next, a[1] + uy * next],
      ]);
    }
    pos = next;
    i++;
  }
  return out;
};

/**
 * A family of parallel lines at `angle` (radians), `spacing` apart, covering
 * `bounds`, each clipped to the bounds AABB. Lines are offset along the family
 * normal from the bounds centre so the set is stable. An optional `offset` (mm)
 * phase-shifts the family along its normal; an optional `dash` breaks each line.
 */
const parallelLines = (
  bounds: Bounds,
  spacing: number,
  angle: number,
  offset = 0,
  dash?: number[],
): HatchLine[] => {
  if (spacing <= 0) return [];
  const dir: Vec2 = [Math.cos(angle), Math.sin(angle)];
  const nrm: Vec2 = [-Math.sin(angle), Math.cos(angle)];
  const corners: Vec2[] = [
    [bounds.minX, bounds.minY],
    [bounds.maxX, bounds.minY],
    [bounds.maxX, bounds.maxY],
    [bounds.minX, bounds.maxY],
  ];
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  // Range of the normal-projection across the bounds (offsets to sweep).
  let nMin = Infinity;
  let nMax = -Infinity;
  for (const c of corners) {
    const d = (c[0] - cx) * nrm[0] + (c[1] - cy) * nrm[1];
    nMin = Math.min(nMin, d);
    nMax = Math.max(nMax, d);
  }
  // Half-length to extend each line so it spans the bounds before clipping.
  const span = Math.hypot(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY);
  const region = aabbRegion(bounds);
  const out: HatchLine[] = [];
  // Phase the family so a line passes through `offset` along the normal.
  const start = Math.ceil((nMin - offset) / spacing) * spacing + offset;
  for (let off = start; off <= nMax; off += spacing) {
    const px = cx + nrm[0] * off;
    const py = cy + nrm[1] * off;
    const a: Vec2 = [px - dir[0] * span, py - dir[1] * span];
    const b: Vec2 = [px + dir[0] * span, py + dir[1] * span];
    const runs = dash && dash.length > 0 ? dashSplit(a, b, dash) : [[a, b] as HatchLine];
    for (const [ra, rb] of runs) for (const seg of clipSegmentToRegion(ra, rb, region)) out.push(seg);
  }
  return out;
};

/**
 * Generate the model-space line set for a hatch pattern across `bounds` at the
 * given model-mm `spacing`. `solid` returns no lines (the face is a flat fill).
 */
export const hatchLines = (
  pattern: HatchPatternId,
  bounds: Bounds,
  spacing: number,
): HatchLine[] => {
  if (spacing <= 0) return [];
  switch (pattern) {
    case 'solid':
    case 'percentBlend': // flat blended fill — no lines
      return [];
    case 'hatch45':
      return parallelLines(bounds, spacing, Math.PI / 4);
    case 'crosshatch':
      return [...parallelLines(bounds, spacing, Math.PI / 4), ...parallelLines(bounds, spacing, -Math.PI / 4)];
    case 'earth':
      // 45° hatch with a sparser perpendicular set (a coarse earth/fill read).
      return [...parallelLines(bounds, spacing, Math.PI / 4), ...parallelLines(bounds, spacing * 3, -Math.PI / 4)];
    case 'concrete':
      // Wide crosshatch (the aggregate stipple is approximated by the grid).
      return [
        ...parallelLines(bounds, spacing * 2, Math.PI / 4),
        ...parallelLines(bounds, spacing * 2, -Math.PI / 4),
      ];
    case 'brick': {
      // Horizontal courses + staggered vertical perpends every other course.
      const courses = parallelLines(bounds, spacing, 0);
      const perpends: HatchLine[] = [];
      const region = aabbRegion(bounds);
      const brickLen = spacing * 2;
      let courseIndex = 0;
      for (let y = Math.ceil(bounds.minY / spacing) * spacing; y <= bounds.maxY; y += spacing) {
        const stagger = courseIndex % 2 === 0 ? 0 : brickLen / 2;
        for (let x = Math.ceil(bounds.minX / brickLen) * brickLen + stagger; x <= bounds.maxX; x += brickLen) {
          for (const seg of clipSegmentToRegion([x, y], [x, y + spacing], region)) perpends.push(seg);
        }
        courseIndex++;
      }
      return [...courses, ...perpends];
    }
    default:
      return [];
  }
};

/** Clip a pattern's lines to a face (outer minus holes) — the poché region. */
export const hatchLinesForFace = (
  pattern: HatchPatternId,
  region: ClipRegion,
  bounds: Bounds,
  spacing: number,
): HatchLine[] => {
  const lines = hatchLines(pattern, bounds, spacing);
  const out: HatchLine[] = [];
  for (const [a, b] of lines) for (const seg of clipSegmentToRegion(a, b, region)) out.push(seg);
  return out;
};

/** Model-space line set for a **custom** pattern (its families) across `bounds`. */
export const customHatchLines = (bounds: Bounds, families: HatchFamily[]): HatchLine[] => {
  const out: HatchLine[] = [];
  for (const f of families) {
    if (!(f.spacing > 0)) continue;
    out.push(...parallelLines(bounds, f.spacing, (f.angle * Math.PI) / 180, f.offset ?? 0, f.dash));
  }
  return out;
};

/** Clip a custom pattern's family lines to a face (outer minus holes). */
export const customHatchLinesForFace = (
  families: HatchFamily[],
  region: ClipRegion,
  bounds: Bounds,
): HatchLine[] => {
  const lines = customHatchLines(bounds, families);
  const out: HatchLine[] = [];
  for (const [a, b] of lines) for (const seg of clipSegmentToRegion(a, b, region)) out.push(seg);
  return out;
};
