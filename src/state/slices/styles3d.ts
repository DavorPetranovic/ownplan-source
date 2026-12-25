/**
 * 3D style presets slice, mirroring `renovation.ts`: preset *definitions* are
 * model data (persisted, undoable, CRUD via `commit`), while the **active**
 * preset the 3D preview displays through is transient view state (`set`, not
 * undoable). A saved View carries a `style3dId` and restores it on activation
 * (sheets slice); null = the global display prefs (the pre-preset look).
 */
import { makeId, clearViewSettingRefs, type Style3D } from '@core/index';
import type { AppState } from '../store';
import type { StoreSlice } from './types';

type Styles3dSlice = Pick<
  AppState,
  'activeStyle3dId' | 'setActiveStyle3d' | 'addStyle3dPreset' | 'updateStyle3dPreset' | 'deleteStyle3dPreset'
>;

export const createStyles3dSlice: StoreSlice<Styles3dSlice> = (set, get, commit) => ({
  // null = no preset: the 3D preview follows the global display prefs.
  activeStyle3dId: null,

  setActiveStyle3d: (styleId) => {
    if (styleId === null) set({ activeStyle3dId: null });
    else if (get().model.styles3d[styleId]) set({ activeStyle3dId: styleId });
  },

  // New presets snapshot the style the caller passes (typically the current
  // effective look, so "+ Style" starts from what's on screen).
  addStyle3dPreset: (name, style) => {
    const id = makeId('style3d');
    const trimmed = name?.trim() || `Style ${Object.keys(get().model.styles3d).length + 1}`;
    commit((m) => {
      m.styles3d[id] = { id, name: trimmed, ...(style ?? {}) };
      return m;
    });
    return id;
  },

  updateStyle3dPreset: (styleId, patch: Partial<Style3D> & { name?: string }) =>
    commit((m) => {
      const p = m.styles3d[styleId];
      if (p) Object.assign(p, patch, { id: styleId });
      return m;
    }),

  deleteStyle3dPreset: (styleId) => {
    if (!get().model.styles3d[styleId]) return;
    commit((m) => {
      // Unassign the preset from every view and view preset pointing at it
      // (absent = global).
      clearViewSettingRefs(m, 'style3dId', styleId);
      delete m.styles3d[styleId];
      return m;
    });
    // Drop the transient activation so the 3D preview falls back to the globals.
    if (get().activeStyle3dId === styleId) set({ activeStyle3dId: null });
  },
});
