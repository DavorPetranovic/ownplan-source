/**
 * The wheel zoom of a 3D view that goes to the cursor and past it: the eye
 * moves along the line through the cursor, slower near a surface, then on
 * through it. Nothing is remembered between notches but the orbit target.
 * Z is up, lengths in mm. No React, no three.
 */
import type { ViewCamera3D } from '@core/index';

export type V3 = [number, number, number];
/** Distance from `eye` along `dir` to the nearest drawn face, mm; null over empty space. */
export type ZoomCast = (eye: V3, dir: V3) => number | null;

/** Share of the distance left after one notch. */
const KEEP = 0.9;
/** The least move of one notch, mm: nearer than 50 / 0.1 = 500 mm to a surface every notch is this long. */
const STEP_LEAST = 50;
/** The least distance from the eye to the orbit target, mm. */
const PIVOT_NEAREST = 250;
/** Zoom out stops at this distance from the eye to the orbit target, mm. */
const PIVOT_FARTHEST = 2_000_000;
/** The least distance the pace is taken from with nothing ahead, mm. */
const OPEN_REACH = 3000;
/** The most that distance may grow in one event, as a factor of the present one. */
const GROW_MOST = 2;
/** The height of the plane that brakes over bare ground, mm. */
const GROUND_Z = 0;
/** Scroll of one notch, px. */
const NOTCH_PX = 100;
/** One line of a wheel that counts lines (`deltaMode` 1), px. */
const LINE_PX = 100 / 3;
/** One page of a wheel that counts pages (`deltaMode` 2), px. */
const PAGE_PX = 100;
/** A trackpad pinch (a ctrl wheel) counts this many times. */
const PINCH = 10;
/** A ctrl wheel is a pinch only under this |deltaY|: a real wheel notch with Ctrl held is larger. */
const PINCH_BELOW = 50;
/** The most notches one event counts. */
const NOTCHES_MOST = 4;
/** The least share of the cursor ray that runs along the view. */
export const AIM_LEAST = 0.1;

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const along = (a: V3, d: V3, k: number): V3 => [a[0] + d[0] * k, a[1] + d[1] * k, a[2] + d[2] * k];
const len = (a: V3): number => Math.hypot(a[0], a[1], a[2]);
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Notches of one wheel event; positive zooms in. */
export const wheelNotches = (e: Pick<WheelEvent, 'deltaY' | 'deltaMode' | 'ctrlKey'>): number => {
  // Read before any delta: Firefox answers a line wheel in pixels otherwise.
  const mode = e.deltaMode;
  let px = e.deltaY * (mode === 1 ? LINE_PX : mode === 2 ? PAGE_PX : 1);
  if (e.ctrlKey && mode === 0 && Math.abs(e.deltaY) < PINCH_BELOW) px *= PINCH;
  const n = clamp(-px / NOTCH_PX, -NOTCHES_MOST, NOTCHES_MOST);
  return n === 0 ? 0 : n; // never -0
};

/**
 * The camera after `notches` along `ray` (a unit vector from the eye through
 * the cursor); null when nothing moves. `cast` is asked at most twice, never
 * on zoom out. The view keeps its direction: the new target lies on the view
 * axis, at the depth of what was zoomed at.
 */
export const zoomStep = (cam: ViewCamera3D, ray: V3, notches: number, cast: ZoomCast): ViewCamera3D | null => {
  const E = cam.position;
  const toTarget = sub(cam.target, E);
  const D = len(toTarget);
  // Capped here too: a count of any size from another caller still gives a finite camera.
  const m = Math.min(Math.abs(notches), NOTCHES_MOST);
  if (!(D > 0 && m > 0)) return null;
  const f: V3 = [toTarget[0] / D, toTarget[1] / D, toTarget[2] / D];
  const c = dot(ray, f);
  if (!(c > AIM_LEAST)) return null;

  let s: number;
  let reach: number;
  if (notches < 0) {
    if (D >= PIVOT_FARTHEST) return null;
    // The target stays put: from nearer than the least orbit distance the first notch backs out to it.
    reach = clamp(D + Math.max((D / c) * (KEEP ** -m - 1), STEP_LEAST * m) * c, PIVOT_NEAREST, PIVOT_FARTHEST);
    s = -(reach - D) / c;
  } else {
    const R = clamp(D, OPEN_REACH, PIVOT_FARTHEST);
    const cap = (GROW_MOST * R) / c;
    /** What brakes ahead of `eye`: a drawn face, or the bare ground where it is nearer than the open pace reaches. */
    const ahead = (eye: V3): number | null => {
      const h = cast(eye, ray);
      if (h !== null && h > 0) return h;
      if (eye[2] > GROUND_Z && ray[2] < 0) {
        const g = (eye[2] - GROUND_Z) / -ray[2];
        if (g < R / c) return g;
      }
      return null;
    };
    const h = ahead(E);
    if (h === null) {
      s = (R / c) * (1 - KEEP ** m);
      reach = R;
    } else {
      const r = Math.min(h, cap);
      s = Math.max(r * (1 - KEEP ** m), STEP_LEAST * m);
      if (s < h) reach = clamp((r - s) * c, PIVOT_NEAREST, PIVOT_FARTHEST);
      else {
        // Through the surface: what lies behind it sets the next pace.
        const h2 = ahead(along(E, ray, s));
        reach = h2 === null ? R : clamp(Math.min(h2, cap) * c, PIVOT_NEAREST, PIVOT_FARTHEST);
      }
    }
  }
  const position = along(E, ray, s);
  return { ...cam, position, target: along(position, f, reach) };
};
