/**
 * Viewspaces slice — named snapshots of the **window arrangement** (not the
 * camera): the work area's view tiles (S5; with the classic layout name 2D /
 * 3D / split-h / split-v) + the divider position, whether the left Properties panel is shown, and which
 * Resources floating windows are open. "Window ▸ Save Current Viewspace"
 * captures the current arrangement; recalling one re-applies it. The list of
 * saved viewspaces persists in localStorage (matching the split-fraction /
 * settings-panel persistence), so a user's layouts survive a reload.
 */
import { cloneData } from '@core/cloneData';
import { makeId } from '@core/index';
import type { ViewportLayout, SplitFraction } from '@state/viewportLayout';
import type { TileLayout } from '@state/tileLayout';
import type { AppState, ResourceWindow } from '../store';
import type { StoreSlice } from './types';

/** A saved window arrangement. */
export interface Viewspace {
  id: string;
  name: string;
  layout: ViewportLayout;
  splitFraction: SplitFraction;
  showSettingsPanel: boolean;
  resourceWindows: Record<ResourceWindow, boolean>;
  /**
   * The view tiles (S5): tree, items and focus. `layout` stays as the classic
   * name of the arrangement for viewspaces saved before tiles (and older
   * builds), which recall through F2 / F3 / the splits.
   */
  tiles?: TileLayout;
}

const VIEWSPACES_KEY = 'cadd.viewspaces';

interface PersistShape {
  viewspaces: Record<string, Viewspace>;
  order: string[];
}

const saveViewspaces = (viewspaces: Record<string, Viewspace>, order: string[]): void => {
  try {
    localStorage.setItem(VIEWSPACES_KEY, JSON.stringify({ viewspaces, order }));
  } catch {
    // Storage unavailable (private mode / SSR) — keep the in-memory state only.
  }
};

/** Default name of the n-th saved layout (1-based). */
export const fallbackLayoutName = (n: number): string => `Layout ${n}`;

const LEGACY_DEFAULT_NAME = /^Viewspace (\d+)$/;

/**
 * The name a saved layout shows: default names saved before the rename
 * ("Viewspace 3") read as "Layout 3"; names the user typed are kept.
 */
export const layoutDisplayName = (name: string): string => {
  const m = LEGACY_DEFAULT_NAME.exec(name);
  return m ? fallbackLayoutName(Number(m[1])) : name;
};

export const loadViewspaces = (): PersistShape => {
  try {
    const raw = localStorage.getItem(VIEWSPACES_KEY);
    if (!raw) return { viewspaces: {}, order: [] };
    const p = JSON.parse(raw) as Partial<PersistShape>;
    const stored = p.viewspaces ?? {};
    // Legacy default names are renamed once (ids kept) and written back.
    let renamed = false;
    const viewspaces: Record<string, Viewspace> = {};
    for (const [id, vs] of Object.entries(stored)) {
      const name = layoutDisplayName(vs.name);
      if (name !== vs.name) renamed = true;
      viewspaces[id] = name === vs.name ? vs : { ...vs, name };
    }
    const order = (p.order ?? Object.keys(viewspaces)).filter((id) => viewspaces[id]);
    if (renamed) saveViewspaces(viewspaces, order);
    return { viewspaces, order };
  } catch {
    return { viewspaces: {}, order: [] };
  }
};

type ViewspacesSlice = Pick<
  AppState,
  | 'viewspaces'
  | 'viewspaceOrder'
  | 'showViewspaces'
  | 'toggleViewspaces'
  | 'saveViewspace'
  | 'applyViewspace'
  | 'renameViewspace'
  | 'deleteViewspace'
>;

export const createViewspacesSlice: StoreSlice<ViewspacesSlice> = (set, get) => {
  const persisted = loadViewspaces();
  return {
    viewspaces: persisted.viewspaces,
    viewspaceOrder: persisted.order,
    showViewspaces: false,

    toggleViewspaces: () => set((s) => ({ showViewspaces: !s.showViewspaces })),

    // Capture the live arrangement as a new viewspace and make it the active one.
    saveViewspace: (name) => {
      const { viewportLayout, splitFraction, showSettingsPanel, resourceWindows, viewspaces, viewspaceOrder, tiles } = get();
      const id = makeId('vsp');
      const n = name?.trim() || fallbackLayoutName(viewspaceOrder.length + 1);
      const vs: Viewspace = {
        id,
        name: n,
        layout: viewportLayout,
        splitFraction: { ...splitFraction },
        showSettingsPanel,
        resourceWindows: { ...resourceWindows },
        ...(tiles ? { tiles: cloneData(tiles) } : {}),
      };
      const nextSpaces = { ...viewspaces, [id]: vs };
      const nextOrder = [...viewspaceOrder, id];
      set({ viewspaces: nextSpaces, viewspaceOrder: nextOrder });
      saveViewspaces(nextSpaces, nextOrder);
      return id;
    },

    // Re-apply a saved arrangement. Layout + split + panel go through the existing
    // store setters (so their own persistence stays consistent); the transient
    // Resources-window flags are set directly.
    applyViewspace: (id) => {
      const vs = get().viewspaces[id];
      if (!vs) return;
      get().setSplitFraction('h', vs.splitFraction.h);
      get().setSplitFraction('v', vs.splitFraction.v);
      // The saved tiles when there are any (items the project no longer has
      // fall back to the plan); a viewspace from before tiles by its layout.
      if (!vs.tiles || !get().applyTileLayout?.(vs.tiles)) get().setViewportLayout(vs.layout);
      if (get().showSettingsPanel !== vs.showSettingsPanel) get().toggleSettingsPanel();
      set({ resourceWindows: { ...vs.resourceWindows } });
    },

    renameViewspace: (id, name) => {
      const { viewspaces, viewspaceOrder } = get();
      const vs = viewspaces[id];
      const trimmed = name.trim();
      if (!vs || !trimmed || trimmed === vs.name) return;
      const nextSpaces = { ...viewspaces, [id]: { ...vs, name: trimmed } };
      set({ viewspaces: nextSpaces });
      saveViewspaces(nextSpaces, viewspaceOrder);
    },

    deleteViewspace: (id) => {
      const { viewspaces, viewspaceOrder } = get();
      if (!viewspaces[id]) return;
      const nextSpaces = { ...viewspaces };
      delete nextSpaces[id];
      const nextOrder = viewspaceOrder.filter((x) => x !== id);
      set({ viewspaces: nextSpaces, viewspaceOrder: nextOrder });
      saveViewspaces(nextSpaces, nextOrder);
    },
  };
};
