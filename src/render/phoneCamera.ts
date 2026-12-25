/**
 * The cameras of a phone: how a view made on a large screen stands on a small
 * one, and where fingers take it. Z is up. No React, no three.
 */
import type { ViewCamera, ViewCamera3D } from '@core/index';
import { DEFAULT_FOV_3D } from '@core/index';

type P2 = readonly [number, number];
type V3 = [number, number, number];

const RAD = Math.PI / 180;

/** Share of the width of its widest picture that an upright screen still shows; the rest of the turn is height. */
const KEPT = 0.8;
/** Wider than this a picture is drawn out at its edges, degrees. */
const FOV_MOST = 78;

/** The lens for a screen taller than wide: as much to the sides as it can take, for a view framed on a wide one. */
export const uprightFov = (fov: number, aspect: number): number => {
  if (!(aspect > 0) || aspect >= KEPT) return fov;
  return Math.max(fov, Math.min(FOV_MOST, (2 * Math.atan((Math.tan((fov * RAD) / 2) * KEPT) / aspect)) / RAD));
};

/** The canvas a saved plan camera is taken to come from, px: its zoom is pixels per mm, and the canvas is not saved. */
const SAVED_ON = { width: 1500, height: 900 };
/** A saved camera this near to the whole drawing shows the whole drawing. */
const NEARLY_ALL = 1.4;

/** A saved plan camera on a canvas of `size`: what it showed where it was saved, or all of it (`fit`) where that is nearly the same. */
export const onSmallScreen = (cam: ViewCamera, size: { width: number; height: number }, fit: ViewCamera | null): ViewCamera => {
  if (!(size.width > 0 && size.height > 0)) return cam;
  const zoom = cam.zoom * Math.min(1, size.width / SAVED_ON.width, size.height / SAVED_ON.height);
  return fit && zoom < fit.zoom * NEARLY_ALL ? fit : { x: cam.x, y: cam.y, zoom };
};

const ZOOM_LEAST = 1e-4;
const ZOOM_MOST = 100;

/** A plan camera after fingers went from around `from` to around `to` (px from the middle of the canvas, y down), `grow` times as far apart. */
export const movePlan = (cam: ViewCamera, from: P2, to: P2, grow: number): ViewCamera => {
  const zoom = Math.min(ZOOM_MOST, Math.max(ZOOM_LEAST, cam.zoom * grow));
  return { x: cam.x + from[0] / cam.zoom - to[0] / zoom, y: cam.y - from[1] / cam.zoom + to[1] / zoom, zoom };
};

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const along = (a: V3, d: V3, k: number): V3 => [a[0] + d[0] * k, a[1] + d[1] * k, a[2] + d[2] * k];
const len = (a: V3): number => Math.hypot(a[0], a[1], a[2]);

/** As near to straight up or down as a view is turned, radians: past it up would be down. */
const POLE = 0.02;
/** As low as a view from above is turned, radians from straight down: lower it would be under the ground. */
const LOWEST = 80 * RAD;

/** Looking down more steeply than this a view is one from above; else somebody stands there, radians. */
const STEEP = 18 * RAD;
/** Whether a saved view stands on the ground or a floor: then fingers turn the head and walk. */
export const stands = (cam: ViewCamera3D): boolean => {
  const o = sub(cam.target, cam.position);
  return Math.atan2(-o[2], Math.hypot(o[0], o[1])) < STEEP;
};

/** One finger in Orbit mode: it turns about what it looks at, by `dx`, `dy` px of a picture `height` px high. */
export const orbitBy = (cam: ViewCamera3D, dx: number, dy: number, height: number, start: ViewCamera3D = cam): ViewCamera3D => {
  const o = sub(cam.position, cam.target);
  const r = len(o);
  if (!(r > 0) || !(height > 0)) return cam;
  const turn = (1.1 * Math.PI) / height;
  const around = Math.atan2(o[1], o[0]) - dx * turn;
  const was = Math.acos(Math.max(-1, Math.min(1, o[2] / r)));
  // Orbit back down to the original eye level, even after a series of upward swipes.
  const initial = sub(start.position, start.target);
  const limit = Math.max(LOWEST, Math.atan2(Math.hypot(initial[0], initial[1]), initial[2]));
  const down = Math.min(Math.max(limit, was), Math.max(POLE, was - dy * turn));
  const flat = r * Math.sin(down);
  return { ...cam, position: along(cam.target, [flat * Math.cos(around), flat * Math.sin(around), r * Math.cos(down)], 1) };
};

/** One finger where somebody stands: the head turns, and what is seen goes along with the finger. */
export const lookBy = (cam: ViewCamera3D, dx: number, dy: number, height: number): ViewCamera3D => {
  const o = sub(cam.target, cam.position);
  const r = len(o);
  if (!(r > 0) || !(height > 0)) return cam;
  const turn = ((cam.fov ?? DEFAULT_FOV_3D) * RAD) / height;
  const around = Math.atan2(o[1], o[0]) + dx * turn;
  const up = Math.max(-1.4, Math.min(1.4, Math.asin(Math.max(-1, Math.min(1, o[2] / r))) + dy * turn));
  const flat = r * Math.cos(up);
  return { ...cam, target: along(cam.position, [flat * Math.cos(around), flat * Math.sin(around), r * Math.sin(up)], 1) };
};

/** Nearer than this to what it looks at, the eye takes that along: it walks on and never gets stuck before it, mm. */
const NEAREST = 1500;

/**
 * Two fingers: what the view looks at goes along with them, and comes nearer as
 * they part. `from` and `to` as in `movePlan`; `height` of the picture, px.
 */
export const pinchBy = (cam: ViewCamera3D, from: P2, to: P2, grow: number, height: number): ViewCamera3D => {
  const o = sub(cam.target, cam.position);
  const far = len(o);
  if (!(far > 0) || !(height > 0) || !(grow > 0)) return cam;
  const f: V3 = [o[0] / far, o[1] / far, o[2] / far];
  // To the right of the view and up in it.
  const flat = Math.hypot(f[0], f[1]) || 1;
  const right: V3 = [f[1] / flat, -f[0] / flat, 0];
  const up: V3 = [right[1] * f[2], -right[0] * f[2], right[0] * f[1] - right[1] * f[0]];
  const wanted = far / grow;
  const now = Math.max(wanted, Math.min(far, NEAREST));
  // Millimetres to a pixel, at what it looks at.
  const mm = (2 * Math.tan(((cam.fov ?? DEFAULT_FOV_3D) * RAD) / 2)) / height;
  const target = along(along(along(cam.target, right, (from[0] * far - to[0] * now) * mm), up, (to[1] * now - from[1] * far) * mm), f, now - wanted);
  return { ...cam, target, position: along(target, f, -now) };
};

const distance = (cam: ViewCamera3D): number => len(sub(cam.target, cam.position));
/** The whole camera, its eye at `eye`. */
const carried = (cam: ViewCamera3D, eye: V3): ViewCamera3D => ({ ...cam, position: eye, target: along(cam.target, sub(eye, cam.position), 1) });

/** Share of the way to what it looked at that somebody walks: the house is there, and the eye would go on through it. */
const AHEAD = 0.88;
/** Steps back there always are, mm. */
const BACK_LEAST = 3000;

/**
 * Two fingers where somebody stands: as `pinchBy`, at the height of the eyes,
 * and near where the view stood at the start: the ground and the walls
 * elsewhere are not known here.
 */
export const walkBy = (cam: ViewCamera3D, from: P2, to: P2, grow: number, height: number, start: ViewCamera3D): ViewCamera3D => {
  const next = pinchBy(cam, from, to, grow, height);
  const way = sub(start.target, start.position);
  const far = Math.max(BACK_LEAST, len(way));
  const flat = Math.hypot(way[0], way[1]) || 1;
  const went = sub(next.position, start.position);
  const on = (went[0] * way[0] + went[1] * way[1]) / flat;
  const less = Math.max(0, on - flat * AHEAD) / flat;
  const x = went[0] - way[0] * less;
  const y = went[1] - way[1] * less;
  const k = Math.min(1, far / (Math.hypot(x, y) || 1));
  // Up and down with both fingers, never by walking.
  const z = pinchBy(cam, from, to, 1, height).position[2];
  return carried(next, [start.position[0] + x * k, start.position[1] + y * k, Math.min(start.position[2] + far, Math.max(start.position[2], z))]);
};

/** A view from above goes back this many times as far as it stood at the start. */
const BACK_MOST = 5;
/** And stays this much above what it looked at, mm. */
const ABOVE = 500;

/** Two fingers on a view from above: as `pinchBy`, above the ground and in sight of it. */
export const hoverBy = (cam: ViewCamera3D, from: P2, to: P2, grow: number, height: number, start: ViewCamera3D): ViewCamera3D => {
  const now = distance(cam);
  const wanted = Math.min(Math.max(now, distance(start) * BACK_MOST), Math.max(Math.min(now, NEAREST), now / grow));
  const next = pinchBy(cam, from, to, now / wanted, height);
  const [x, y, z] = next.position;
  return carried(next, [x, y, Math.max(z, Math.min(cam.position[2], start.target[2] + ABOVE))]);
};
