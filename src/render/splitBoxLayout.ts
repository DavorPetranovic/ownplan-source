/**
 * Screen placement of the split boxes (Add vertex, Divide): plain maths over
 * screen pixels (y down), so it is unit tested without a canvas. A box sits
 * at the middle of its part of the edge, turned along the edge and kept
 * upright; a part shorter on screen than its box pushes the box out past the
 * part's far end, as a dimension puts its number outside a short dimension.
 * Every box stays inside the visible tile, so a focused box is always seen.
 */
import { uprightAngle } from '@core/index';

/** A screen point in CSS pixels, y down. */
export type Px = [number, number];

/** Clear space (px) a box keeps from the part it labels. */
export const SPLIT_BOX_GAP_PX = 8;
/** The box width (px) assumed before the box has been measured. */
export const SPLIT_BOX_WIDTH_PX = 56;

export interface SplitBoxPlace {
  /** Shift (px) from the box's anchor (the part's middle) to where it is drawn. */
  offset: Px;
  /** CSS rotation (degrees, clockwise on screen), upright. */
  angleDeg: number;
  /** True when the part is too short on screen and the box sits past its far end. */
  pushed: boolean;
}

/** The upright CSS rotation (degrees) of text running from `a` to `b` on screen. */
export const uprightScreenDeg = (a: Px, b: Px): number => {
  if (a[0] === b[0] && a[1] === b[1]) return 0;
  return (uprightAngle(Math.atan2(b[1] - a[1], b[0] - a[0])) * 180) / Math.PI;
};

/**
 * Place one box. `mid` is the part's middle and `tip` a point further along
 * the edge's direction from it (both on screen); `near` is the split point
 * and `far` the end of the edge this part reaches. `side` is -1 for the part
 * towards the edge's start, +1 towards its end (the push direction when the
 * part has no length on screen). Without `near` and `far` (Divide) the box
 * sits beside the edge at its anchor. With `view` (the tile's size in pixels)
 * the box is kept whole inside the tile.
 */
export const splitBoxPlacement = (
  mid: Px,
  tip: Px,
  boxWidth: number,
  part?: { near: Px; far: Px; side: 1 | -1 },
  view?: Px,
): SplitBoxPlace => {
  const gap = SPLIT_BOX_GAP_PX;
  const angleDeg = uprightScreenDeg(mid, tip);
  const place = (offset: Px, pushed: boolean): SplitBoxPlace => ({
    offset: view ? clampToView(mid, offset, angleDeg, boxWidth, view) : offset,
    angleDeg,
    pushed,
  });
  if (!part) {
    // Divide's box sits beside the edge, so the cut at the middle stays in view.
    const a = (angleDeg * Math.PI) / 180;
    const lift = SPLIT_BOX_HEIGHT_PX / 2 + gap;
    return place([Math.sin(a) * lift, -Math.cos(a) * lift], false);
  }
  const { near, far, side } = part;
  let ux = far[0] - near[0];
  let uy = far[1] - near[1];
  const len = Math.hypot(ux, uy);
  if (len >= boxWidth + gap) return place([0, 0], false);
  if (len > 1e-6) {
    ux /= len;
    uy /= len;
  } else {
    const tx = tip[0] - mid[0];
    const ty = tip[1] - mid[1];
    const tl = Math.hypot(tx, ty);
    [ux, uy] = tl > 1e-6 ? [(tx / tl) * side, (ty / tl) * side] : [side, 0];
  }
  const reach = boxWidth / 2 + gap;
  const at: Px = [far[0] + ux * reach, far[1] + uy * reach];
  return place([at[0] - mid[0], at[1] - mid[1]], true);
};

/** The box height (px) the placement allows for. */
export const SPLIT_BOX_HEIGHT_PX = 20;

/** The offset that keeps the turned box whole inside a view of `view` pixels. */
const clampToView = (mid: Px, offset: Px, angleDeg: number, boxWidth: number, view: Px): Px => {
  const a = (angleDeg * Math.PI) / 180;
  const c = Math.abs(Math.cos(a));
  const s = Math.abs(Math.sin(a));
  const hx = (c * boxWidth + s * SPLIT_BOX_HEIGHT_PX) / 2 + SPLIT_BOX_GAP_PX;
  const hy = (s * boxWidth + c * SPLIT_BOX_HEIGHT_PX) / 2 + SPLIT_BOX_GAP_PX;
  const clamp = (x: number, h: number, size: number) => (size <= 2 * h ? size / 2 : Math.min(size - h, Math.max(h, x)));
  const x = clamp(mid[0] + offset[0], hx, view[0]);
  const y = clamp(mid[1] + offset[1], hy, view[1]);
  return [x - mid[0], y - mid[1]];
};
