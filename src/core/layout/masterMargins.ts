/**
 * A sheet template's printable margin (`SpaceMaster.margins`): the inset guide
 * the template editor draws inside the page outline. The template canvas is
 * the page at 1:1 (paper mm, bottom-left at the world origin), so the page and
 * margin rectangles are plain world rectangles; both are snap sources while a
 * template is open (`masterPageSnapEdges`).
 */
import type { MasterMargins, PaperSize } from '../types';
import { PAPER_SIZES_MM } from '../types';
import type { SnapEdge } from '../model';
import type { Vec2 } from '../geometry/vec2';

/** The margin on every side when a template stores none (paper mm). */
export const DEFAULT_MASTER_MARGIN = 10;

const SIDES = ['top', 'right', 'bottom', 'left'] as const;

/** The largest margin a side may take: one mm short of half the page across it. */
const sideLimit = (size: PaperSize, side: (typeof SIDES)[number]): number => {
  const page = PAPER_SIZES_MM[size] ?? PAPER_SIZES_MM.A1;
  const across = side === 'left' || side === 'right' ? page.width : page.height;
  return Math.max(0, across / 2 - 1);
};

/**
 * Clamp margins to the page: each side at least 0 and less than half the page
 * across it (so the printable area never closes). A side that is not a finite
 * number falls back to `fallback` (the stored side, else the default).
 */
export const clampMasterMargins = (
  size: PaperSize,
  m: Partial<Record<keyof MasterMargins, unknown>> | null | undefined,
  fallback?: MasterMargins,
): MasterMargins => {
  const out = {} as MasterMargins;
  for (const side of SIDES) {
    const raw = m?.[side];
    const v = typeof raw === 'number' && Number.isFinite(raw) ? raw : (fallback?.[side] ?? DEFAULT_MASTER_MARGIN);
    out[side] = Math.min(Math.max(v, 0), sideLimit(size, side));
  }
  return out;
};

/**
 * The margins a template draws with: its stored value, clamped to its page,
 * with any side that is missing or not a number at the default. Absent
 * margins (every template before this setting) are 10 mm on every side.
 */
export const masterMargins = (master: { size: PaperSize; margins?: unknown } | null | undefined): MasterMargins => {
  const size = master?.size ?? 'A1';
  const m = master?.margins;
  return clampMasterMargins(size, m && typeof m === 'object' ? (m as Partial<Record<keyof MasterMargins, unknown>>) : null);
};

/**
 * The largest margin all four sides can share: the smaller side limit, so a
 * uniform value never clamps the two axes differently (A4 297 x 210: 104 mm).
 */
export const uniformMarginLimit = (size: PaperSize): number =>
  Math.min(...SIDES.map((side) => sideLimit(size, side)));

/** True when all four sides are equal (the Properties card shows one field). */
export const marginsUniform = (m: MasterMargins): boolean =>
  m.top === m.right && m.top === m.bottom && m.top === m.left;

/** An axis-aligned rectangle, min and max corners (paper mm = template world mm). */
export interface PageRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** The page outline and the margin rectangle of a template, or null for an unknown size. */
export const masterPageRects = (
  master: { size: PaperSize; margins?: unknown } | null | undefined,
): { page: PageRect; margin: PageRect } | null => {
  const page = master ? PAPER_SIZES_MM[master.size] : undefined;
  if (!master || !page) return null;
  const m = masterMargins(master);
  return {
    page: { x0: 0, y0: 0, x1: page.width, y1: page.height },
    margin: { x0: m.left, y0: m.bottom, x1: page.width - m.right, y1: page.height - m.top },
  };
};

/**
 * One rectangle's sides as snap candidates, each split at its midpoint, so the
 * shared snap search (`snapAmong`, the Move / Split alignment) finds the
 * corners and the edge midpoints as end points, and any point on a side.
 */
const rectSnapEdges = (r: PageRect): SnapEdge[] => {
  const corners: Vec2[] = [
    [r.x0, r.y0],
    [r.x1, r.y0],
    [r.x1, r.y1],
    [r.x0, r.y1],
  ];
  const out: SnapEdge[] = [];
  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    out.push({ start: a, end: mid }, { start: mid, end: b });
  }
  return out;
};

/**
 * The page outline and margin rectangle of the open template as snap
 * candidates (world coordinates); empty when `master` is absent (any Space
 * that is not a sheet template).
 */
export const masterPageSnapEdges = (master: { size: PaperSize; margins?: unknown } | null | undefined): SnapEdge[] => {
  const rects = masterPageRects(master);
  return rects ? [...rectSnapEdges(rects.page), ...rectSnapEdges(rects.margin)] : [];
};

/** The edge midpoints of the page and margin rectangles (the snap glyph shows them as midpoints). */
export const masterPageMidpoints = (master: { size: PaperSize; margins?: unknown } | null | undefined): Vec2[] => {
  const rects = masterPageRects(master);
  if (!rects) return [];
  const mids = (r: PageRect): Vec2[] => {
    const cx = (r.x0 + r.x1) / 2;
    const cy = (r.y0 + r.y1) / 2;
    return [
      [cx, r.y0],
      [r.x1, cy],
      [cx, r.y1],
      [r.x0, cy],
    ];
  };
  return [...mids(rects.page), ...mids(rects.margin)];
};
