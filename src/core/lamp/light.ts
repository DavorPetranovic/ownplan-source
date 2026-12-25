/**
 * The light a lamp gives: its colour from a temperature, its strength from the
 * output in lumen, and where it points. No renderer in here; the realistic
 * light of the 3D view reads these numbers.
 */
import type { Lamp, SceneModel } from '../types';
import type { Vec3 } from '../geometry/vec3';

/** A spot's beam when none is stored (radians, the full angle). */
export const DEFAULT_SPOT_ANGLE = Math.PI / 3;
/** A line lamp's length when none is stored (mm). */
export const DEFAULT_LAMP_LENGTH = 1200;

/** The widest beam a spot takes: just under a half sphere. */
export const MAX_SPOT_ANGLE = (170 * Math.PI) / 180;

export const lampAngle = (l: Pick<Lamp, 'angle'>): number => Math.min(MAX_SPOT_ANGLE, l.angle ?? DEFAULT_SPOT_ANGLE);
export const lampLength = (l: Pick<Lamp, 'length'>): number => l.length ?? DEFAULT_LAMP_LENGTH;

/** Where a lamp hangs: its height above its storey, in world mm. */
export const lampZ = (m: Pick<SceneModel, 'levels'>, l: Pick<Lamp, 'height' | 'levelId'>): number => (m.levels[l.levelId ?? '']?.elevation ?? 0) + l.height;

/** The way a spot points: straight down at tilt 0, towards `rotation` as it tilts, straight up at 180 degrees. */
export const lampAim = (l: Pick<Lamp, 'tilt' | 'rotation'>): Vec3 => {
  const t = l.tilt ?? 0;
  const r = l.rotation ?? 0;
  return [Math.sin(t) * Math.cos(r), Math.sin(t) * Math.sin(r), -Math.cos(t)];
};

/** The run of a line lamp in plan (a unit vector). */
export const lampRun = (l: Pick<Lamp, 'rotation'>): Vec3 => [Math.cos(l.rotation ?? 0), Math.sin(l.rotation ?? 0), 0];

/** CIE xy of a black body at `kelvin` (Kim et al. 2002), 1667 to 25000 K. */
const planckian = (kelvin: number): [number, number] => {
  const t = Math.min(25_000, Math.max(1667, kelvin));
  const x =
    t <= 4000
      ? -0.2661239e9 / t ** 3 - 0.2343589e6 / t ** 2 + 0.8776956e3 / t + 0.17991
      : -3.0258469e9 / t ** 3 + 2.1070379e6 / t ** 2 + 0.2226347e3 / t + 0.24039;
  const y =
    t <= 2222
      ? -1.1063814 * x ** 3 - 1.3481102 * x ** 2 + 2.18555832 * x - 0.20219683
      : t <= 4000
        ? -0.9549476 * x ** 3 - 1.37418593 * x ** 2 + 2.09137015 * x - 0.16748867
        : 3.081758 * x ** 3 - 5.8733867 * x ** 2 + 3.75112997 * x - 0.37001483;
  return [x, y];
};

/** Linear sRGB of a chromaticity, scaled to luminance 1. */
const linearOf = ([x, y]: [number, number]): Vec3 => {
  const X = x / y;
  const Z = (1 - x - y) / y;
  return [3.2406 * X - 1.5372 - 0.4986 * Z, -0.9689 * X + 1.8758 + 0.0415 * Z, 0.0557 * X - 0.204 + 1.057 * Z].map((v) => Math.max(0, v)) as Vec3;
};

/** The white the picture is set to among lamps: between lamp light and daylight, so a warm lamp reads warm and not orange. */
const PICTURE_WHITE = 4300;

/** The colour of a lamp in linear light at luminance 1, as a camera set to {@link PICTURE_WHITE} shows it. */
export const lampColor = (kelvin: number): Vec3 => {
  const lamp = linearOf(planckian(kelvin));
  const white = linearOf(planckian(PICTURE_WHITE));
  const c: Vec3 = [lamp[0] / white[0], lamp[1] / white[1], lamp[2] / white[2]];
  const lum = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  return [c[0] / lum, c[1] / lum, c[2] / lum];
};

/** The share of a spot's beam that fades at its edge. */
export const SPOT_EDGE = 0.35;

/**
 * Strength at the middle of the beam in candela: the output over the whole
 * sphere for a point, over the cone for a spot (its soft edge counted as half),
 * and per metre of its length, square to it, for a line.
 */
export const lampCandela = (l: Pick<Lamp, 'kind' | 'output' | 'angle' | 'length'>): number => {
  if (l.kind === 'line') return l.output / (Math.PI * Math.PI * (lampLength(l) / 1000));
  if (l.kind === 'point') return l.output / (4 * Math.PI);
  const outer = Math.cos(lampAngle(l) / 2);
  const inner = outer + (1 - outer) * SPOT_EDGE;
  return l.output / (2 * Math.PI * (1 - (outer + inner) / 2));
};
