/**
 * Misc transient UI toggles: small, mostly independent view-state flags that
 * don't belong to any one feature slice — the move/snap tolerance, the plan's
 * link-label visibility, the 2D/3D split layout + divider position, the left
 * properties panel and Settings window, the Storey Visibility editor, and the
 * floating Resources window flags. None of these touch the model (no `commit`);
 * a few persist to `localStorage` so the choice survives a reload.
 */
import { DEFAULT_SPLIT_FRACTION, clampSplitFraction, type SplitFraction } from '@state/viewportLayout';
import type { AppState, ResourceWindow } from '../store';
import type { StoreSlice } from './types';
import { presetTilesFor, tilesPatch } from './tiles';
import { clearedSelection } from './clearTransient';

/**
 * Default snap tolerance (screen pixels) for the move command: a moving
 * vertex/edge endpoint snaps onto another vertex or edge within this on-screen
 * distance. Pixels keep the grab radius constant regardless of zoom; the view
 * converts to world units (px / camera.zoom) before snapping. 0 disables it.
 * Re-exported from `store.ts` for external callers that import it from there.
 */
export const DEFAULT_SNAP_TOLERANCE = 12;

type UiTogglesSlice = Pick<
  AppState,
  | 'snapTolerance'
  | 'setSnapTolerance'
  | 'showLinkLabels'
  | 'toggleLinkLabels'
  | 'viewportLayout'
  | 'setViewportLayout'
  | 'splitFraction'
  | 'setSplitFraction'
  | 'showSettingsPanel'
  | 'toggleSettingsPanel'
  | 'placePanelOpen'
  | 'togglePlacePanel'
  | 'showSettingsWindow'
  | 'toggleSettingsWindow'
  | 'storeyVisibilityOpen'
  | 'openStoreyVisibility'
  | 'closeStoreyVisibility'
  | 'resourceWindows'
  | 'toggleResourceWindow'
  | 'closeResourceWindow'
  | 'stairStylesFocus'
  | 'openStairStyles'
  | 'sectionProfilesFocus'
  | 'openSectionProfiles'
>;

// The split divider position persists across sessions in localStorage (matching
// the CollapsibleSection / PU-T7 pattern), so power users keep their layout.
const VIEWPORT_SPLIT_KEY = 'cadd.viewport.split';
const loadSplitFraction = (): SplitFraction => {
  try {
    const raw = localStorage.getItem(VIEWPORT_SPLIT_KEY);
    if (!raw) return { ...DEFAULT_SPLIT_FRACTION };
    const p = JSON.parse(raw) as Partial<SplitFraction>;
    return { h: clampSplitFraction(p.h ?? 0.5), v: clampSplitFraction(p.v ?? 0.5) };
  } catch {
    return { ...DEFAULT_SPLIT_FRACTION };
  }
};
const saveSplitFraction = (f: SplitFraction): void => {
  try {
    localStorage.setItem(VIEWPORT_SPLIT_KEY, JSON.stringify(f));
  } catch {
    // Storage unavailable (private mode / SSR) — keep the in-memory state only.
  }
};

// The left selection-settings (properties) panel is shown by default; the user
// can toggle it from Window. Persisted so the choice survives a reload.
const SETTINGS_PANEL_KEY = 'cadd.settingsPanel';
const loadShowSettingsPanel = (): boolean => {
  try {
    return localStorage.getItem(SETTINGS_PANEL_KEY) !== '0';
  } catch {
    return true;
  }
};
const saveShowSettingsPanel = (on: boolean): void => {
  try {
    localStorage.setItem(SETTINGS_PANEL_KEY, on ? '1' : '0');
  } catch {
    // Storage unavailable — keep the in-memory state only.
  }
};

const RESOURCE_WINDOWS_CLOSED: Record<ResourceWindow, boolean> = {
  pens: false,
  lines: false,
  materials: false,
  fills: false,
  hatchPatterns: false,
  parameters: false,
  links: false,
  layers: false,
  textStyles: false,
  dimStyles: false,
  stairStyles: false,
  sectionProfiles: false,
  wallTypes: false,
  slabTypes: false,
  shadowStudy: false,
  renovation: false,
  devNotes: false,
  corrections: false,
  styles3d: false,
  sheetSettings: false,
  modelLibrary: false,
};

export const createUiTogglesSlice: StoreSlice<UiTogglesSlice> = (set, get, _commit) => ({
  snapTolerance: DEFAULT_SNAP_TOLERANCE,
  showLinkLabels: true,
  viewportLayout: '2d',
  splitFraction: loadSplitFraction(),
  showSettingsPanel: loadShowSettingsPanel(),
  placePanelOpen: false,
  showSettingsWindow: false,
  storeyVisibilityOpen: false,
  resourceWindows: { ...RESOURCE_WINDOWS_CLOSED },
  stairStylesFocus: null,
  sectionProfilesFocus: null,

  setSnapTolerance: (mm) => set({ snapTolerance: Math.max(0, mm) }),
  toggleLinkLabels: () => set((s) => ({ showLinkLabels: !s.showLinkLabels })),
  // F2 / F3 / the splits (S5): rebuild the view tiles to the classic layout,
  // keeping the tiles (and so the cameras) that fit it.
  setViewportLayout: (layout) => set((s) => tilesPatch(s, presetTilesFor(s, layout))),
  toggleSettingsPanel: () => {
    const next = !get().showSettingsPanel;
    set({ showSettingsPanel: next });
    saveShowSettingsPanel(next);
  },
  // The Object tool, on or off (the name is from when it had a panel of its own).
  // Arming it clears the selection so Properties shows the tool's card.
  togglePlacePanel: () =>
    set((s) => (s.placePanelOpen ? { placePanelOpen: false } : { placePanelOpen: true, palette: null, hover: null, ...clearedSelection() })),
  toggleSettingsWindow: () => set((s) => ({ showSettingsWindow: !s.showSettingsWindow })),
  openStoreyVisibility: () => set({ storeyVisibilityOpen: true }),
  closeStoreyVisibility: () => set({ storeyVisibilityOpen: false }),
  toggleResourceWindow: (id) =>
    set((s) => ({ resourceWindows: { ...s.resourceWindows, [id]: !s.resourceWindows[id] } })),
  closeResourceWindow: (id) =>
    set((s) => ({ resourceWindows: { ...s.resourceWindows, [id]: false } })),
  // "Edit stair styles" on a stair: never a toggle (a second click must not close
  // the window), and the window shows the style that was asked for.
  openStairStyles: (styleId) =>
    set((s) => ({ resourceWindows: { ...s.resourceWindows, stairStyles: true }, stairStylesFocus: { id: styleId } })),
  // "Edit profiles" on a beam or column: opens (never toggles) on that profile.
  openSectionProfiles: (id) =>
    set((s) => ({ resourceWindows: { ...s.resourceWindows, sectionProfiles: true }, sectionProfilesFocus: { id } })),
  setSplitFraction: (orientation, fraction) => {
    const next = { ...get().splitFraction, [orientation]: clampSplitFraction(fraction) };
    set({ splitFraction: next });
    saveSplitFraction(next);
    // A two-tile split in that orientation follows the divider position.
    const tree = get().tiles?.tree;
    if (tree?.t === 'split' && tree.kids.length === 2 && tree.dir === (orientation === 'v' ? 'row' : 'col')) {
      const f = next[orientation];
      if (tree.sizes[0] !== f) set((s) => ({ tiles: { ...s.tiles, tree: { ...tree, sizes: [f, 1 - f] } } }));
    }
  },
});
