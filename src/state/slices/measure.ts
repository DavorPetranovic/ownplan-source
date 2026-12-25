/**
 * Measure slice — the transient tape measure (P0-T4). Purely view state: it
 * never touches the model or history, so it has no `commit`. Clicking places a
 * path of points; the overlay reports running distance + enclosed area live.
 */
import type { AppState } from '../store';
import type { StoreSlice } from './types';
import { axisLockAnchorOf } from '../axisLock';
import { clearedSelection } from './clearTransient';

type MeasureSlice = Pick<
  AppState,
  | 'measure'
  | 'startMeasure'
  | 'addMeasurePoint'
  | 'setMeasureCursor'
  | 'removeLastMeasurePoint'
  | 'cancelMeasure'
  | 'toggleMeasureAxisLock'
  | 'axisLock'
  | 'axisLockAnchor'
  | 'toggleAxisLock'
  | 'setAxisLockAnchor'
  | 'setMeasureOrtho'
>;

/**
 * Constrain `point` against the measure's axis lock: an explicit lock (arrow
 * keys) pins that axis to the last placed point; transient ortho (Shift) pins
 * the dominant axis. No lock, or no point placed yet, passes through.
 */
const constrained = (
  m: { points: [number, number][]; axisLock?: 'x' | 'y' | null; ortho?: boolean },
  point: [number, number],
): [number, number] => {
  const last = m.points[m.points.length - 1];
  if (!last) return point;
  const lock =
    m.axisLock ??
    (m.ortho
      ? Math.abs(point[0] - last[0]) >= Math.abs(point[1] - last[1])
        ? 'x'
        : 'y'
      : null);
  if (lock === 'x') return [point[0], last[1]];
  if (lock === 'y') return [last[0], point[1]];
  return point;
};

export const createMeasureSlice: StoreSlice<MeasureSlice> = (set, get) => ({
  measure: null,

  axisLock: null,
  axisLockAnchor: null,
  toggleAxisLock: (axis) => {
    const s = get();
    const next = s.axisLock === axis ? null : axis;
    const d = s.draw;
    // A segment being drawn goes onto the axis at once, so Enter or a typed
    // distance right after the arrow is on it; a number typed along it stays.
    if (!next || !d || !axisLockAnchorOf(s)) set({ axisLock: next });
    else if (next === 'x') set({ axisLock: next, draw: { ...d, dy: 0, lockY: false } });
    else set({ axisLock: next, draw: { ...d, dx: 0, lockX: false } });
  },
  setAxisLockAnchor: (p) => set({ axisLockAnchor: p ? [p[0], p[1]] : null }),

  startMeasure: () =>
    set({
      measure: { points: [], cursor: null },
      // A measure owns the cursor, so stand down every other transient command
      // and clear the selection/palette (mirrors how the draw command starts).
      draw: null,
      crop: null,
      setOrigin: null,
      rotateRef: null,
      move: null,
      split: null,
      pushpull: null,
      moveDim: null,
      palette: null,
      ...clearedSelection(),
      linkSourceId: null,
    }),

  addMeasurePoint: (point) => {
    const { measure } = get();
    if (!measure) return;
    set({ measure: { ...measure, points: [...measure.points, constrained(measure, point)] } });
  },

  setMeasureCursor: (point) => {
    const { measure } = get();
    if (!measure) return;
    set({ measure: { ...measure, cursor: constrained(measure, point) } });
  },

  toggleMeasureAxisLock: (axis) => {
    const { measure } = get();
    if (!measure) return;
    // Tapping the locked axis frees it; a different axis switches the lock.
    set({ measure: { ...measure, axisLock: measure.axisLock === axis ? null : axis } });
  },

  setMeasureOrtho: (on) => {
    const { measure } = get();
    if (!measure || !!measure.ortho === on) return;
    set({ measure: { ...measure, ortho: on } });
  },

  removeLastMeasurePoint: () => {
    const { measure } = get();
    if (!measure || measure.points.length === 0) return;
    set({ measure: { ...measure, points: measure.points.slice(0, -1) } });
  },

  cancelMeasure: () => set({ measure: null }),
});
