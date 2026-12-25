/**
 * Shadow study (gap G21). The site location and true north are project data
 * (`DocSettings.site`, `DocSettings.trueNorth`, edited here with undo); the
 * live overlay switch and its date are transient view state. The overlay
 * draws the council set (9 am, 12 noon, 3 pm) for that date on the plan; the
 * printed set is three shadow study views (`View.shadowStudy`) placed on a
 * sheet by `makeShadowDiagrams`.
 */
import { cloneData } from '@core/cloneData';
import {
  COUNCIL_SHADOW_DATE,
  councilShadowTimes,
  shadowGroundLevel,
  setSiteLocation,
  setSiteTrueNorth,
  shadowTimeLabel,
  makeId,
  type GeoDate,
  type Id,
  type SceneModel,
  type SiteLocation,
} from '@core/index';
import type { AppState } from '../store';
import type { StoreSlice } from './types';
import { freshViewName } from './sheets';
import { useDisplayPrefs } from '../displayPrefs';

export interface SolarConfig {
  /** The live overlay's date (its hours are the council set). */
  date: GeoDate;
  showShadows: boolean;
}

/** The name of the sheet the council set lands on. */
export const SHADOW_SHEET_NAME = 'Shadow diagrams';

type SolarSlice = Pick<
  AppState,
  'solar' | 'setSolar' | 'setSiteLocation' | 'setSiteTrueNorth' | 'makeShadowDiagrams'
>;

export const createSolarSlice: StoreSlice<SolarSlice> = (set, get, commit) => {
  /** Commit `op` only when a probe on a copy says it changes something. */
  const tryCommit = (label: string, op: (m: SceneModel) => boolean): boolean => {
    if (!op(cloneData(get().model))) return false;
    commit((m) => {
      op(m);
      return m;
    }, label);
    return true;
  };

  return {
    solar: {
      date: { year: new Date().getFullYear(), month: COUNCIL_SHADOW_DATE.month, day: COUNCIL_SHADOW_DATE.day },
      showShadows: false,
    },

    setSolar: (patch) => set({ solar: { ...get().solar, ...patch } }),

    setSiteLocation: (patch: Partial<SiteLocation>) => tryCommit('solar.setSiteLocation', (m) => setSiteLocation(m, patch)),

    setSiteTrueNorth: (deg: number | null) => tryCommit('solar.setSiteTrueNorth', (m) => setSiteTrueNorth(m, deg)),

    makeShadowDiagrams: (year?: number) => {
      const m0 = get().model;
      const ground = shadowGroundLevel(m0);
      if (!ground) return null;
      const scale = get().workingScale ?? useDisplayPrefs.getState().planScale;
      const times = councilShadowTimes(year ?? get().solar.date.year);
      const viewIds: Id[] = times.map(() => makeId('view'));
      commit((m) => {
        times.forEach((t, i) => {
          const name = freshViewName(m, `Shadows ${shadowTimeLabel(t)}`);
          m.views[viewIds[i]] = { id: viewIds[i], name, kind: 'plan', levelId: ground.id, scale, shadowStudy: t };
        });
        return m;
      }, 'solar.makeShadowDiagrams');
      const sheetId = get().addSheet(undefined, SHADOW_SHEET_NAME);
      for (const vid of viewIds) get().addDrawing(sheetId, vid);
      // One menu action is one undo step: the views, the sheet and its three
      // drawings fold into the entry that holds the model before the action.
      const h = get().history;
      const at = h.past.lastIndexOf(m0);
      if (at >= 0 && at < h.past.length - 1) set({ history: { past: h.past.slice(0, at + 1), future: [] } });
      return sheetId;
    },
  };
};
