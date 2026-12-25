/**
 * Daylight from the sun's direction: how much direct sun reaches the ground,
 * what colour the sky sends down, the colour of the air at the horizon, how
 * far a camera opens up for it and how close it is to night.
 *
 * One solar constant and one clear atmosphere (Rayleigh, aerosol, ozone) drive
 * everything, so sun and shade keep their natural balance from noon to dusk.
 * The visible sky integrates the same atmosphere on the GPU from the constants
 * exported here (render/scene3d/daySky.ts). Pure: no React, no three.js.
 */
import type { Vec3 } from '../geometry/vec3';

export type Rgb = readonly [number, number, number];

/** Irradiance of the sun above the atmosphere, in scene units. */
export const SOLAR = 4.6;
/** Aerosol amount; 1 is very clear air. */
const TURBIDITY = 2.1;

/** The atmosphere, lengths in metres. */
export const AIR = {
  planet: 6371e3,
  shell: 100e3,
  rayleigh: [5.802e-6, 13.558e-6, 33.1e-6] as Rgb,
  mieScatter: 3.996e-6 * TURBIDITY,
  mieExtinct: 4.44e-6 * TURBIDITY,
  ozone: [0.65e-6, 1.881e-6, 0.085e-6] as Rgb,
  rayleighHeight: 8000,
  mieHeight: 1200,
  /** Scatter direction of the aerosol. */
  mieG: 0.76,
  /** Eye height above sea level. */
  eye: 60,
  /** Light scattered more than once, taken as even in all directions. */
  evenRayleigh: [0.075 * 0.8, 0.075, 0.075 * 1.35] as Rgb,
  evenMie: 0.07,
} as const;

/** Share of the sky's own light the air meets from all round (the ground sends back less). */
const EVEN_SKY = 0.8;

/**
 * A low sun's light scatters many times before it comes down from overhead or
 * from the side away from the sun, and turns blue on the way. `skyRadiance`
 * follows it once; this is the colour (luminance 1) it takes there, by
 * `TWILIGHT_SHARE` with the sun at the horizon and not at all once the sun
 * stands `TWILIGHT_UNTIL` (its sine) high.
 */
export const TWILIGHT_BLUE: Rgb = [0.65, 1.05, 1.54];
export const TWILIGHT_SHARE = 0.78;
export const TWILIGHT_UNTIL = 0.2;

/** What is left when the sun is far down: a dark blue sky. */
export const NIGHT_SKY: Rgb = [0.00045, 0.0008, 0.0017];

const R0 = AIR.planet;
const R1 = AIR.planet + AIR.shell;

const smooth = (x: number, a: number, b: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

const lum = (c: readonly number[]): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

/** Distance along a ray (start radius r, cosine to the zenith mu) to the top of the air. */
const toTop = (r: number, mu: number): number => -r * mu + Math.sqrt(Math.max(0, r * r * (mu * mu - 1) + R1 * R1));

/** Optical depth per channel along a ray through the air; the ground blocks it. */
const depthAlong = (r: number, mu: number, steps: number): Rgb => {
  const end = toTop(r, mu);
  // Rising rays cross the thick air first; a sinking one has it anywhere.
  const bend = mu > 0 ? 2 : 1;
  let ray = 0;
  let mie = 0;
  let ozone = 0;
  let prev = 0;
  for (let i = 1; i <= steps; i++) {
    const at = end * (i / steps) ** bend;
    const dt = at - prev;
    const t = prev + dt / 2;
    const h = Math.sqrt(r * r + t * t + 2 * r * t * mu) - R0;
    if (h < -1) return [1e3, 1e3, 1e3];
    ray += Math.exp(-h / AIR.rayleighHeight) * dt;
    mie += Math.exp(-h / AIR.mieHeight) * dt;
    ozone += Math.max(0, 1 - Math.abs(h - 25000) / 15000) * dt;
    prev = at;
  }
  const at = (i: number) => AIR.rayleigh[i] * ray + AIR.mieExtinct * mie + AIR.ozone[i] * ozone;
  return [at(0), at(1), at(2)];
};

/** Share of sunlight that reaches the ground, per channel, for a sun at this altitude (radians). */
export const sunTransmittance = (altitude: number): Rgb => {
  const d = depthAlong(R0 + AIR.eye, Math.sin(altitude), 48);
  return [Math.exp(-d[0]), Math.exp(-d[1]), Math.exp(-d[2])];
};

/**
 * Radiance of the clear sky in direction `d` (unit, +Z up) for a sun toward
 * `s`. `ambient` is the mean radiance of the sky itself, which the air
 * scatters once more: it keeps the horizon away from a low sun blue-grey.
 */
export const skyRadiance = (d: Vec3, s: Vec3, ambient: Rgb = [0, 0, 0]): Rgb => {
  const r = R0 + AIR.eye;
  const up = Math.max(d[2], 0.0005);
  const end = toTop(r, up);
  const mu = d[0] * s[0] + d[1] * s[1] + d[2] * s[2];
  const g = AIR.mieG;
  const pr = 0.0596831 * (1 + mu * mu);
  const pm = (0.1193662 * (1 - g * g) * (1 + mu * mu)) / ((2 + g * g) * Math.pow(1 + g * g - 2 * g * mu, 1.5));
  const depth = [0, 0, 0];
  const out = [0, 0, 0];
  let prev = 0;
  const N = 20;
  for (let i = 1; i <= N; i++) {
    const at = end * (i / N) ** 2;
    const dt = at - prev;
    const t = prev + dt / 2;
    prev = at;
    const q: Vec3 = [d[0] * t, d[1] * t, r + up * t];
    const rq = Math.hypot(q[0], q[1], q[2]);
    const h = Math.max(0, rq - R0);
    const ray = Math.exp(-h / AIR.rayleighHeight) * dt;
    const mie = Math.exp(-h / AIR.mieHeight) * dt;
    const ozone = Math.max(0, 1 - Math.abs(h - 25000) / 15000) * dt;
    const toSun = depthAlong(rq, (q[0] * s[0] + q[1] * s[1] + q[2] * s[2]) / rq, 16);
    for (let c = 0; c < 3; c++) {
      const here = AIR.rayleigh[c] * ray + AIR.mieExtinct * mie + AIR.ozone[c] * ozone;
      const left = Math.exp(-(depth[c] + here / 2 + toSun[c]));
      out[c] += left * (ray * AIR.rayleigh[c] * (pr + AIR.evenRayleigh[c]) + mie * AIR.mieScatter * (pm + AIR.evenMie)) * SOLAR;
      out[c] += Math.exp(-(depth[c] + here / 2)) * (ray * AIR.rayleigh[c] + mie * AIR.mieScatter) * ambient[c];
      depth[c] += here;
    }
  }
  const low = 1 - smooth(s[2], 0, TWILIGHT_UNTIL);
  const blue = TWILIGHT_SHARE * low * Math.max(1 - Math.exp(-5 * up), smooth(-mu, -0.8, 0.6));
  const grey = lum(out);
  const tinted = (c: number): number => out[c] + (TWILIGHT_BLUE[c] * grey - out[c]) * blue + NIGHT_SKY[c];
  return [tinted(0), tinted(1), tinted(2)];
};

export interface Daylight {
  /** Unit vector toward the sun. */
  direction: Vec3;
  /** Linear colour of the direct sun at the ground, its strongest channel 1. */
  colour: Rgb;
  /** Irradiance of the direct sun square to it (0 once it has set). */
  intensity: number;
  /** Irradiance the sky sends down on level ground, linear. */
  sky: Rgb;
  /** Linear radiance of the air at the horizon, all round. */
  haze: Rgb;
  /** Mean radiance of the sky before the white balance (`skyRadiance`'s `ambient`). */
  ambient: Rgb;
  /** The camera's white balance, already in `colour`, `intensity`, `sky` and `haze`. */
  balance: Rgb;
  /** The exposure a camera would pick for this light. */
  exposure: number;
  /** 0 by day, 1 when lamps carry the scene. */
  night: number;
  /** Share of the sky behind a closed grey cloud layer, and that layer's radiance overhead (a third of it at the horizon). */
  cover: number;
  overcast: Rgb;
}

/** Cloud amount from which the layer closes before the sun, and the share of the sun's and the sky's light that comes through it. */
const CLOSING = 0.5;
const SUN_THROUGH = 0.3;
const SKY_THROUGH = 0.7;
const CLOUD_GREY: Rgb = [0.975, 1, 1.045];

/** Strength of the sky as light on matte faces: stands in for light between walls, plants and ground. */
const SKY_FILL = 2.9;
/** The same under a closed cloud layer, whose even light leaves less to make up for. */
const CLOUD_FILL = 1.5;
/** The same once the sun has set: no sunlit ground is left to send light up, and nothing white outshines the sky that lights it. */
const DUSK_FILL = 0.78;
/** `height`: the sine of the sun's altitude. */
export const skyFill = (cover: number, height = 1): number => (SKY_FILL + (CLOUD_FILL - SKY_FILL) * cover) * (1 + (DUSK_FILL - 1) * smooth(-height, -0.02, 0.07));

/** Exposure in full daylight, where a white wall in the sun comes out near white and still has shape, and how much of a drop in light the camera makes up for. */
const DAY_EXPOSURE = 1.4;
const DAY_LIGHT = 4;
const ADAPTATION = 0.615;
/**
 * In the blue hour a picture is exposed for the sky, a stop longer than the rest of the fall of the light asks for:
 * trees and grass, many times darker than the sky that lights them, would drown. It ends with the last light.
 */
const BLUE_HOUR = 0.75;
const blueHour = (height: number): number => 1 + BLUE_HOUR * smooth(-height, -0.01, 0.09) * (1 - smooth(-height, 0.12, 0.26));
/** How much of the light's own tint the camera's white balance takes out. */
const WHITE_BALANCE = 0.5;

/** Irradiance of the sky on level ground. */
const skyIrradiance = (s: Vec3, ambient: Rgb): Rgb => {
  const sky = [0, 0, 0];
  const AZ = 12;
  const EL = 6;
  for (let a = 0; a < AZ; a++) {
    const az = ((a + 0.5) / AZ) * 2 * Math.PI;
    for (let e = 0; e < EL; e++) {
      // Even steps of sin squared: every sample stands for the same share of the irradiance.
      const s2 = (e + 0.5) / EL;
      const cos = Math.sqrt(1 - s2);
      const l = skyRadiance([Math.cos(az) * cos, Math.sin(az) * cos, Math.sqrt(s2)], s, ambient);
      for (let c = 0; c < 3; c++) sky[c] += (l[c] * Math.PI) / (AZ * EL);
    }
  }
  return [sky[0], sky[1], sky[2]];
};

/** Mean radiance of the air just above the horizon. */
const horizon = (s: Vec3, ambient: Rgb): Rgb => {
  const haze = [0, 0, 0];
  const AZ = 12;
  for (let a = 0; a < AZ; a++) {
    const az = ((a + 0.5) / AZ) * 2 * Math.PI;
    const l = skyRadiance([Math.cos(az), Math.sin(az), 0.015], s, ambient);
    for (let c = 0; c < 3; c++) haze[c] += l[c] / AZ;
  }
  return [haze[0], haze[1], haze[2]];
};

/**
 * The daylight of a sun toward `direction` (a little below the horizon is
 * dusk). Clouds up to half leave the sun alone; from there on they close before
 * it and the light turns soft, even and grey.
 */
export const daylight = (direction: Vec3, clouds = 0): Daylight => {
  const z = direction[2];
  const alt = Math.asin(Math.min(1, Math.max(-1, z)));
  // The disc sinks over half a degree, and the land's far edge takes it earlier than the horizon does.
  const up = smooth(z, -0.006, 0.035);
  const t = sunTransmittance(Math.max(0.004, alt));
  const clear: Rgb = [t[0] * SOLAR * up, t[1] * SOLAR * up, t[2] * SOLAR * up];
  const first = skyIrradiance(direction, [0, 0, 0]);
  const ambient: Rgb = [(first[0] * EVEN_SKY) / Math.PI, (first[1] * EVEN_SKY) / Math.PI, (first[2] * EVEN_SKY) / Math.PI];
  const clearSky = skyIrradiance(direction, ambient);
  const cover = smooth(clouds, CLOSING, 1);
  const through = SUN_THROUGH * lum(clear) * Math.max(0, z) + SKY_THROUGH * lum(clearSky);
  // An overcast sky is three times as bright overhead as at the horizon: 7 pi / 9 of its zenith falls on the ground.
  const zenith: Rgb = [0, 1, 2].map((i) => (CLOUD_GREY[i] * through * 9) / (7 * Math.PI)) as unknown as Rgb;
  const under = (c: Rgb, grey: Rgb): Rgb => [0, 1, 2].map((i) => c[i] + (grey[i] - c[i]) * cover) as unknown as Rgb;
  const beam = under(clear, [0, 0, 0]);
  const sky = under(clearSky, [CLOUD_GREY[0] * through, CLOUD_GREY[1] * through, CLOUD_GREY[2] * through]);
  const haze = under(horizon(direction, ambient), [zenith[0] / 3, zenith[1] / 3, zenith[2] / 3]);
  // What an average surface receives: partly turned to the sun, partly level.
  const turned = 0.3 + 0.7 * Math.max(0, z);
  const mean: Rgb = [beam[0] * turned + sky[0], beam[1] * turned + sky[1], beam[2] * turned + sky[2]];
  const light = lum(mean);
  // Only warm light is corrected: a blue dusk stays blue.
  const warm = WHITE_BALANCE * smooth((mean[0] - mean[2]) / Math.max(mean[0], 1e-6), 0, 0.4);
  const gain = (i: number): number => Math.pow(light / Math.max(mean[i], 1e-6), warm);
  const balance: Rgb = [gain(0), gain(1), gain(2)];
  // The camera meters the sky as strong as the model draws it, or a place without sun comes out far too light.
  const metered = turned * lum(beam) + skyFill(cover, z) * lum(sky);
  const balanced = (c: Rgb): Rgb => [c[0] * balance[0], c[1] * balance[1], c[2] * balance[2]];
  const sun = balanced(beam);
  const intensity = Math.max(sun[0], sun[1], sun[2]);
  return {
    direction,
    colour: intensity > 1e-6 ? [sun[0] / intensity, sun[1] / intensity, sun[2] / intensity] : [1, 1, 1],
    intensity,
    sky: balanced(sky),
    haze: balanced(haze),
    ambient,
    balance,
    exposure: DAY_EXPOSURE * Math.pow(DAY_LIGHT / Math.max(metered, 1e-4), ADAPTATION) * blueHour(z),
    night: smooth(-z, -0.09, 0.1),
    cover,
    overcast: balanced(zenith),
  };
};
