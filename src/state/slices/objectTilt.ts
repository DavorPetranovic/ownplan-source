/**
 * Object-editor elevation **tilt** command (v59) — the graphical hinge+lean
 * gesture.
 * Modelled on the plan Rotate command (`rotate.ts`) but a 2-click flow, not
 * 3: the elevation already gives the angle an unambiguous reference
 * ("straight up" from the pivot), so there is no separate start-line click.
 *   1. `pivot` — click sets the hinge point + (via the active elevation
 *      plane) its world axis.
 *   2. `angle` — drag away from the pivot; the signed angle from "straight
 *      up" to the cursor becomes the lean. Typing an exact value (Tab, like
 *      the Rotate HUD) freezes cursor tracking.
 * Commits through `setExtrusionTilt` (the same store action the Stage-1
 * numeric field uses), so there is one write path for the whole field.
 */
import { elevationTiltSpec } from '@core/index';
import type { AppState } from '../store';
import type { StoreSlice } from './types';

type ObjectTiltSlice = Pick<
  AppState,
  | 'objectTilt'
  | 'startObjectTilt'
  | 'setObjectTiltCursor'
  | 'addObjectTiltPoint'
  | 'setObjectTiltAngle'
  | 'beginObjectTiltKeyboard'
  | 'commitObjectTilt'
  | 'cancelObjectTilt'
>;

/** Signed lean (radians) from "straight up" at `pivot` to `cursor`, both in elevation `[h, z]`
 *  — matches the sign convention `elevationTiltSpec`'s `ELEVATION_AXIS_DIR` is built for. */
const liveAngleRad = (pivot: [number, number], cursor: [number, number]): number =>
  Math.atan2(cursor[0] - pivot[0], cursor[1] - pivot[1]);

export const createObjectTiltSlice: StoreSlice<ObjectTiltSlice> = (set, get, _commit) => {
  /** Convert to radians and write the tilt (or clear it at 0°). Ends the command.
   *  No angle bound — see resolveTiltAngle's doc comment; a lean is a valid rigid
   *  rotation at any angle, including past 90° (a solid lying on its back). */
  const apply = (deg: number) => {
    const t = get().objectTilt;
    if (!t || !t.pivot) {
      set({ objectTilt: null });
      return;
    }
    if (deg === 0) {
      get().setExtrusionTilt(t.extrusionId, null);
      set({ objectTilt: null, palette: null });
      return;
    }
    const spec = elevationTiltSpec(get().model, t.extrusionId, t.plane, t.pivot, (deg * Math.PI) / 180);
    if (!spec) {
      set({ objectTilt: null });
      return;
    }
    get().setExtrusionTilt(t.extrusionId, spec);
    set({ objectTilt: null, palette: null });
  };

  return {
    objectTilt: null,

    startObjectTilt: (extrusionId) => {
      const plane = get().objectSketchPlane;
      if (plane === 'top') return; // the gesture only exists inside an elevation
      const p = get().palette;
      set({
        objectTilt: {
          extrusionId,
          plane,
          stage: 'pivot',
          pivot: null,
          cursor: null,
          keyboard: false,
          angleDeg: 0,
        },
        // Stand down the other pointer commands, like startSelectionRotate does.
        move: null,
        rotate: null,
        mirror: null,
        palette: p ? { target: { kind: 'face', id: extrusionId }, x: p.x, y: p.y } : null,
      });
    },

    setObjectTiltCursor: (point) => {
      const t = get().objectTilt;
      if (!t || t.keyboard) return;
      set({ objectTilt: { ...t, cursor: point } });
    },

    addObjectTiltPoint: (point) => {
      const t = get().objectTilt;
      if (!t) return;
      if (t.stage === 'pivot') {
        set({ objectTilt: { ...t, pivot: point, cursor: point, stage: 'angle' } });
        return;
      }
      const deg = t.keyboard ? t.angleDeg : (liveAngleRad(t.pivot!, point) * 180) / Math.PI;
      apply(deg);
    },

    setObjectTiltAngle: (deg) => {
      const t = get().objectTilt;
      if (!t) return;
      set({ objectTilt: { ...t, keyboard: true, angleDeg: deg } });
    },

    beginObjectTiltKeyboard: () => {
      const t = get().objectTilt;
      if (t && !t.keyboard) set({ objectTilt: { ...t, keyboard: true } });
    },

    commitObjectTilt: () => {
      const t = get().objectTilt;
      if (!t || !t.pivot) {
        set({ objectTilt: null });
        return;
      }
      const deg = t.keyboard
        ? t.angleDeg
        : t.cursor
          ? (liveAngleRad(t.pivot, t.cursor) * 180) / Math.PI
          : 0;
      apply(deg);
    },

    cancelObjectTilt: () => set({ objectTilt: null }),
  };
};
