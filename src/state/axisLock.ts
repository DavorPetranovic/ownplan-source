/**
 * The shared arrow-key **axis lock** (Dev Notes 37b6becd): while a drafting
 * command places its next point, or a handle is being dragged, Left / Right
 * locks the motion to the X axis and Up / Down to the Y axis; a tap of the
 * locked axis frees it. Move and Measure keep their own lock of the same
 * shape (`MoveState.axisLock`, `MeasureState.axisLock`), with the same keys.
 *
 * The lock is applied where every plan tool resolves its cursor
 * (`usePlanSnap().resolve`), measured from the command's last placed point
 * (`axisLockAnchorOf`). A snap still wins on the free axis, so a locked
 * segment can end level with a corner elsewhere.
 *
 * The Free form tool (3D) joins with the two axes of its picked plane: Left /
 * Right is the plane's horizontal axis u, Up / Down its v
 * (`slices/freeformTool.ts` applies it).
 */
import { anchorPoint } from '@core/index';
import { toPlane2d } from '@core/freeform';
import type { AppState } from './store';

type Pt = [number, number];
export type AxisLock = 'x' | 'y';

const last = (pts: Pt[]): Pt | null => (pts.length ? pts[pts.length - 1] : null);

type LockState = Pick<
  AppState,
  'axisLockAnchor' | 'draw' | 'contour' | 'region' | 'crop' | 'sectionTool' | 'annoDim' | 'rotateRef' | 'model' | 'freeformTool'
>;

/**
 * The point the lock measures from: the handle being dragged, else the last
 * point the running command placed. Null = nothing to lock against yet (no
 * first point, or a command whose next click is free, like a rectangle's
 * opposite corner).
 */
export const axisLockAnchorOf = (s: LockState): Pt | null => {
  if (s.axisLockAnchor) return s.axisLockAnchor;
  if (s.draw) return s.draw.shape === 'polygon' ? last(s.draw.points) : null;
  if (s.contour) return last(s.contour.points);
  if (s.region) return last(s.region.points);
  if (s.crop) return last(s.crop.points);
  if (s.sectionTool) return s.sectionTool.a;
  if (s.annoDim) {
    const p = s.annoDim.aRef ? anchorPoint(s.model, s.annoDim.aRef) : null;
    return p ? [p[0], p[1]] : null;
  }
  if (s.rotateRef) return s.rotateRef.stage === 'start' ? s.rotateRef.base : null;
  // The Free form tool draws in 3D on its picked plane: the anchor is the last
  // point in the plane's own (u, v), and 'x' / 'y' are those two axes.
  const ff = s.freeformTool;
  if (ff?.plane) {
    const p = ff.shape === 'polygon' ? ff.points[ff.points.length - 1] : undefined;
    return p ? toPlane2d(ff.plane, p) : null;
  }
  return null;
};

/** Whether a command that takes the shared lock is running (so the arrows are its keys). */
export const axisLockRunning = (s: LockState): boolean =>
  !!(s.axisLockAnchor || s.draw || s.contour || s.region || s.crop || s.sectionTool || s.annoDim || s.rotateRef || s.freeformTool?.plane);

/** `p` held to the locked axis through `anchor`: 'x' keeps the anchor's Y, 'y' its X. */
export const lockToAxis = (p: Pt, anchor: Pt | null, lock: AxisLock | null): Pt =>
  !lock || !anchor ? p : lock === 'x' ? [p[0], anchor[1]] : [anchor[0], p[1]];

/** The axis a plain arrow key locks, or null for any other key or a modified arrow. */
export const arrowAxis = (e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey'>): AxisLock | null => {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') return 'x';
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') return 'y';
  return null;
};
