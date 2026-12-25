/**
 * The light of a 3D style (`Style3D.light`, v123): defaults, the load's
 * reading, and where its sun stands. Pure: no React, no three.js.
 *
 * A style's light resolves against the fixed defaults below and never against
 * a browser's own setting, so a saved view looks the same for everybody.
 */
import type {
  Effects3D,
  LightSource3D,
  SceneModel,
  Style3DPreset,
  StyleLight3D,
  ToneMapping3D,
  ViewCamera3D,
} from '../types';
import type { Vec3 } from '../geometry/vec3';
import { projectTrueNorth } from '../doc/trueNorth';
import { sunAt, sunPlanDirection } from './shadow';
import { normalizeShadowTime } from './site';

export const LIGHT_SOURCES_3D: readonly LightSource3D[] = ['sky', 'studio'];
export const TONE_MAPPINGS_3D: readonly ToneMapping3D[] = ['aces', 'agx', 'neutral'];
export const EFFECTS_3D: readonly Effects3D[] = ['off', 'ao', 'ao-ssr'];

/** The exposure slider's reach, in stops either way. */
export const EXPOSURE_STOPS = 3;

/** The fixed sun of a style that names none: the 3D view's own key light. */
export const DEFAULT_SUN_3D = { azimuth: 128.66, altitude: 49.51 } as const;

/** A light with every field present but the sun's two, which exclude each other. */
export type ResolvedLight3D = Required<Omit<StyleLight3D, 'when'>> & Pick<StyleLight3D, 'when'>;

export const DEFAULT_LIGHT_3D: ResolvedLight3D = {
  on: false,
  source: 'sky',
  sun: { ...DEFAULT_SUN_3D },
  clouds: 0.5,
  exposure: 0,
  toneMapping: 'aces',
  glossy: false,
  effects: 'off',
  bloom: 0.3,
  roomLight: false,
};

/** Realistic light that names no effects shades its corners. */
export const resolveLight3d = (l: StyleLight3D | undefined): ResolvedLight3D => ({
  ...DEFAULT_LIGHT_3D,
  ...(l?.on ? { effects: 'ao' as const } : {}),
  ...(l ?? {}),
});

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const within = (x: unknown, lo: number, hi: number): number | undefined => (finite(x) ? Math.min(hi, Math.max(lo, x)) : undefined);
const oneOf = <T extends string>(x: unknown, all: readonly T[]): T | undefined => (all.includes(x as T) ? (x as T) : undefined);

/** A stored light, field by field: one that does not read is left out. Undefined when nothing reads. */
export const normalizeStyleLight3d = (raw: unknown): StyleLight3D | undefined => {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const s = r.sun as Record<string, unknown> | undefined;
  const all: StyleLight3D = {
    on: typeof r.on === 'boolean' ? r.on : undefined,
    source: oneOf(r.source, LIGHT_SOURCES_3D),
    when: normalizeShadowTime(r.when) ?? undefined,
    sun: s && finite(s.azimuth) && finite(s.altitude) ? { azimuth: ((s.azimuth % 360) + 360) % 360, altitude: Math.min(90, Math.max(-12, s.altitude)) } : undefined,
    clouds: within(r.clouds, 0, 1),
    exposure: within(r.exposure, -EXPOSURE_STOPS, EXPOSURE_STOPS),
    toneMapping: oneOf(r.toneMapping, TONE_MAPPINGS_3D),
    glossy: typeof r.glossy === 'boolean' ? r.glossy : undefined,
    effects: oneOf(r.effects, EFFECTS_3D),
    bloom: within(r.bloom, 0, 1),
    roomLight: typeof r.roomLight === 'boolean' ? r.roomLight : undefined,
  };
  const kept = Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined)) as StyleLight3D;
  return Object.keys(kept).length ? kept : undefined;
};

/** v123 load: every style's light is read field by field; an entry that is no style is dropped. */
export const normalizeStyles3d = (styles: SceneModel['styles3d']): SceneModel['styles3d'] => {
  if (!Object.values(styles).some((s) => !s || s.light !== undefined)) return styles;
  const out: SceneModel['styles3d'] = {};
  for (const [id, s] of Object.entries(styles)) {
    if (!s) continue;
    const { light: raw, ...rest } = s;
    const light = normalizeStyleLight3d(raw);
    out[id] = { ...rest, ...(light ? { light } : {}) } as Style3DPreset;
  }
  return out;
};

/** Unit vector from the scene toward the sun of a light (+X plan right, +Y plan up, +Z up). */
export const sunDirection3d = (m: Pick<SceneModel, 'docSettings'>, light: Pick<ResolvedLight3D, 'when' | 'sun'>): Vec3 => {
  const sun = light.when ? sunAt(m, light.when) : light.sun;
  const [x, y] = sunPlanDirection(sun, light.when ? projectTrueNorth(m) : 0);
  const a = (sun.altitude * Math.PI) / 180;
  return [x * Math.cos(a), y * Math.cos(a), Math.sin(a)];
};

// --- The lens of a 3D camera ---------------------------------------------------

/** The 3D view's field of view when a camera names none (degrees, vertical). */
export const DEFAULT_FOV_3D = 45;
export const FOV_MIN_3D = 5;
export const FOV_MAX_3D = 110;
/** The picture shifts at most by this share of its height. */
export const SHIFT_MAX_3D = 0.5;

/** The lens whose picture is as high as this field of view on a 36 x 24 mm frame. */
export const focalOfFov = (fov: number): number => 12 / Math.tan((fov * Math.PI) / 360);
export const fovOfFocal = (mm: number): number => (Math.atan(12 / Math.max(mm, 1e-3)) * 360) / Math.PI;

/** A camera whose lens is in range; a default or unreadable lens value is left out. */
export const normalizeLens = (cam: ViewCamera3D): ViewCamera3D => {
  const { fov: rawFov, shift: rawShift, ...rest } = cam;
  const fov = within(rawFov, FOV_MIN_3D, FOV_MAX_3D);
  const shift = within(rawShift, -SHIFT_MAX_3D, SHIFT_MAX_3D);
  return {
    ...rest,
    ...(fov !== undefined && Math.abs(fov - DEFAULT_FOV_3D) > 1e-6 ? { fov } : {}),
    ...(shift !== undefined && Math.abs(shift) > 1e-6 ? { shift } : {}),
  };
};
