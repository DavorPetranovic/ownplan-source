/**
 * The one sun of the 3D view. Everything that answers to daylight reads it
 * here: the shadow maps, the sky, plants that shade themselves, mirrors that
 * redraw when the light turns, lamps that come on at dusk.
 *
 * `useSunLight` is a plain zustand store: components subscribe with a selector,
 * code in a frame callback calls `useSunLight.getState()`. The values are
 * linear and belong together: `SunLight3D` (render/scene3d) replaces them in
 * one step whenever the shown style, its date and hour or the site changes,
 * and asks every 3D canvas for a frame.
 */
import { create } from 'zustand';
import type { Vec3 } from '@core/geometry/vec3';
import type { Rgb } from '@core/index';

export interface SunLightState {
  /** Realistic light is on. Off, the values below describe the plain 3D view's key light. */
  real: boolean;
  /** Unit vector from the scene toward the sun; +Z is up. Below the horizon at dusk. */
  direction: Vec3;
  /** Colour of the direct sun at the ground, its strongest channel 1. */
  colour: Rgb;
  /** Strength of the direct sun: what its directional light uses. 0 once it has set. */
  intensity: number;
  /** Irradiance of the sky on level ground. */
  sky: Rgb;
  /** Colour of the air at the horizon, what distance fades into. */
  haze: Rgb;
  /** The renderer's exposure for this light, before the style's own stops. */
  exposure: number;
  /** 0 by day, 1 when it is dark enough for lamps to carry the scene. */
  night: number;
}

/** The plain 3D view's key light: south-westish, well above. */
export const PLAIN_SUN: SunLightState = {
  real: false,
  direction: [10 / Math.hypot(10, 8, 15), -8 / Math.hypot(10, 8, 15), 15 / Math.hypot(10, 8, 15)],
  colour: [1, 1, 1],
  intensity: 1.1,
  sky: [1, 1, 1],
  haze: [1, 1, 1],
  exposure: 1,
  night: 0,
};

export const useSunLight = create<SunLightState>(() => PLAIN_SUN);

const same = (a: SunLightState, b: SunLightState): boolean => (Object.keys(b) as (keyof SunLightState)[]).every((k) => String(a[k]) === String(b[k]));

/** Replace the whole light; subscribers hear of it only when something changed. */
export const setSunLight = (next: SunLightState): void => {
  if (!same(useSunLight.getState(), next)) useSunLight.setState(next, true);
};
