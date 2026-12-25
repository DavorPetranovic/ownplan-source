/**
 * How plants, lawns and meadows draw in the 3D view: with their pictures or as
 * simple bodies, and the wind. Display preferences: per browser (localStorage),
 * never part of the saved project. What the pictures may cost is the 3D
 * view's quality (`useQuality3d`).
 */
import { create } from 'zustand';

export interface Vegetation3DState {
  detailed: boolean;
  /** 0 = still, 1 = fresh breeze. Above 0 the view draws continuously. */
  wind: number;
  /** The page takes pictures for sheets (render/picture): plants keep full detail, however long a frame takes. Never stored. */
  still: boolean;
  setDetailed: (on: boolean) => void;
  setWind: (v: number) => void;
}

const KEY = 'cadd.vegetation3d';
type Saved = Pick<Vegetation3DState, 'detailed' | 'wind'>;

/** Reads the saved choice; anything unreadable falls back to the default. */
export const parseVegetation3d = (raw: string | null): Saved => {
  let v: Partial<Record<keyof Saved, unknown>> = {};
  try {
    v = (raw ? (JSON.parse(raw) as typeof v | null) : null) ?? {};
  } catch {
    v = {};
  }
  return {
    detailed: typeof v.detailed === 'boolean' ? v.detailed : true,
    wind: typeof v.wind === 'number' && Number.isFinite(v.wind) ? Math.min(1, Math.max(0, v.wind)) : 0,
  };
};

const load = (): Saved => {
  try {
    return parseVegetation3d(typeof localStorage === 'undefined' ? null : localStorage.getItem(KEY));
  } catch {
    return parseVegetation3d(null);
  }
};

export const useVegetation3d = create<Vegetation3DState>((set, get) => {
  const persist = (): void => {
    const { detailed, wind } = get();
    try {
      localStorage.setItem(KEY, JSON.stringify({ detailed, wind }));
    } catch {
      /* storage full or blocked: the choice lasts the session */
    }
  };
  return {
    ...load(),
    still: false,
    setDetailed: (detailed) => {
      set({ detailed });
      persist();
    },
    setWind: (v) => {
      if (!Number.isFinite(v)) return;
      set({ wind: Math.min(1, Math.max(0, v)) });
      persist();
    },
  };
});
