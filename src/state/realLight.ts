/**
 * The 3D light of this browser: what the global default 3D style lights with,
 * and how much this machine can draw. A named style saves its own light with
 * the project (`Style3D.light`) and wins over the default here; the quality
 * wins over both, so a weak machine stays usable in anybody's project.
 */
import { create } from 'zustand';
import { normalizeStyleLight3d, resolveLight3d, type StyleLight3D } from '@core/index';
import { PHONE } from './phone';

/** What the 3D effects may cost: everything, or what a laptop without its own graphics card draws smoothly. */
export type Quality3D = 'high' | 'laptop';
export type QualityChoice3D = 'auto' | Quality3D;
export const QUALITY_CHOICES_3D: readonly QualityChoice3D[] = ['auto', 'high', 'laptop'];

const LIGHT_KEY = 'cadd.light3d';
const QUALITY_KEY = 'cadd.quality3d';
/** Keys of before the light moved into the styles, read once as the first default. */
const OLD_LIGHT_KEY = 'cadd.realLight3d';
const OLD_EFFECTS_KEY = 'cadd.effects3d';

const read = (key: string): string | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage full or blocked: the choice lasts the session */
  }
};

/** A stored light; anything unreadable falls back to the default, field by field. */
export const parseLight3d = (raw: string | null): StyleLight3D => {
  try {
    return normalizeStyleLight3d(raw ? JSON.parse(raw) : undefined) ?? {};
  } catch {
    return {};
  }
};

/** The light the older keys described. Their exposure was a plain factor, not stops, and is dropped. */
export const lightFromOldKeys = (light: string | null, effects: string | null): StyleLight3D => {
  let old: Record<string, unknown> = {};
  try {
    old = (light ? JSON.parse(light) : {}) as Record<string, unknown>;
  } catch {
    /* not readable */
  }
  return normalizeStyleLight3d({ on: old?.on, source: old?.environment, toneMapping: old?.toneMapping, glossy: old?.glossy, effects }) ?? {};
};

const loadLight = (): StyleLight3D => {
  const raw = read(LIGHT_KEY);
  return raw === null ? lightFromOldKeys(read(OLD_LIGHT_KEY), read(OLD_EFFECTS_KEY)) : parseLight3d(raw);
};

/**
 * What a graphics card of this name can carry. Cards built into a processor,
 * phones, software drawing and names the browser hides count as a laptop.
 */
export const qualityOfGpu = (name: string | null | undefined): Quality3D => {
  if (!name) return 'laptop';
  // Intel gives the Arc name to both: only a card of its own has a model number like A770 or B580.
  if (/\barc\b.*\b[ab]\d{2,3}m?\b/i.test(name)) return 'high';
  if (/swiftshader|software|basic render|llvmpipe|intel|mali|adreno|powervr/i.test(name)) return 'laptop';
  if (/\b(rtx|quadro|tesla|titan)\b|geforce (gtx|rtx)|radeon (rx|pro)|firepro/i.test(name)) return 'high';
  if (/apple m\d+ (pro|max|ultra)/i.test(name)) return 'high';
  return 'laptop';
};

interface Light3dPrefs {
  /** The global default style's light. */
  light: StyleLight3D;
  setLight: (patch: StyleLight3D) => void;
  quality: QualityChoice3D;
  setQuality: (q: QualityChoice3D) => void;
  /** The graphics card's name, once a 3D canvas has asked for it. */
  gpu: string | null;
  setGpu: (name: string) => void;
}

const loadQuality = (): QualityChoice3D => {
  const v = read(QUALITY_KEY) as QualityChoice3D | null;
  return v && QUALITY_CHOICES_3D.includes(v) ? v : 'auto';
};

export const useLight3dPrefs = create<Light3dPrefs>((set, get) => ({
  light: loadLight(),
  setLight: (patch) => {
    const light = normalizeStyleLight3d({ ...get().light, ...patch }) ?? {};
    set({ light });
    write(LIGHT_KEY, JSON.stringify(light));
  },
  quality: loadQuality(),
  setQuality: (quality) => {
    if (!QUALITY_CHOICES_3D.includes(quality)) return;
    set({ quality });
    write(QUALITY_KEY, quality);
  },
  gpu: null,
  setGpu: (name) => {
    if (get().gpu !== name) set({ gpu: name });
  },
}));

/** The quality the 3D view draws at: the user's choice, else the card's. A phone has the lighter one whatever it says. */
export const quality3dOf = (s: Pick<Light3dPrefs, 'quality' | 'gpu'>): Quality3D => (PHONE ? 'laptop' : s.quality === 'auto' ? qualityOfGpu(s.gpu) : s.quality);
export const useQuality3d = (): Quality3D => useLight3dPrefs(quality3dOf);

/** What is drawn of a light at a quality: reflections and bloom are for a graphics card of one's own. */
export const lightAtQuality = (light: StyleLight3D | undefined, q: Quality3D) => {
  const l = resolveLight3d(light);
  return q === 'high' ? l : { ...l, bloom: 0, effects: l.effects === 'ao-ssr' ? ('ao' as const) : l.effects };
};
