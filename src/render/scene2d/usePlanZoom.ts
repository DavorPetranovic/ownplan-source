/**
 * Live 2D-plan camera zoom (orthographic `zoom` = on-screen px per model-mm),
 * mirrored into a tiny reactive store so view-time sizing can respond to it.
 *
 * The plan camera is mutated imperatively by MapControls and isn't React-
 * subscribable (`useThree((s) => s.camera.zoom)` doesn't re-render on zoom), so
 * `ZoomTracker` (mounted in the Canvas) pushes the current zoom here each frame.
 * `setZoom` no-ops when unchanged, so panning (zoom constant) causes no update —
 * only an actual zoom re-renders the things that read it.
 *
 * `trueWeightLine` reads it to draw pen weights at their true paper size as a
 * stable pixel width (worldWidth × zoom), which avoids LineMaterial's `worldUnits`
 * screen-position artifact while staying paper-true.
 *
 * View tiles (S5): each plan canvas has its own zoom, so `Viewport2D` gives
 * its canvas a store of its own through {@link PlanZoomContext}; renderers
 * read the nearest one. The module store remains the fallback (a canvas with
 * no provider) and the last zoom any canvas reported (the perf HUD reads it).
 */
import { createContext, useContext } from 'react';
import { create, useStore, type StoreApi, type UseBoundStore } from 'zustand';

/** Matches the OrthographicCamera's initial `zoom` in `Viewport2D`. */
export const INITIAL_PLAN_ZOOM = 0.07;

export interface PlanZoomState {
  zoom: number;
  setZoom: (zoom: number) => void;
}

/** A plan-zoom store (one per plan canvas). */
export const createPlanZoomStore = (): UseBoundStore<StoreApi<PlanZoomState>> =>
  create<PlanZoomState>((set, get) => ({
    zoom: INITIAL_PLAN_ZOOM,
    setZoom: (zoom) => {
      if (get().zoom !== zoom) set({ zoom });
    },
  }));

const globalPlanZoom = createPlanZoomStore();

/** The plan canvas's own zoom store; null outside a provider (the module store is used). */
export const PlanZoomContext = createContext<StoreApi<PlanZoomState> | null>(null);

/** The zoom store of the canvas this component renders in. */
export const usePlanZoomApi = (): StoreApi<PlanZoomState> => useContext(PlanZoomContext) ?? globalPlanZoom;

/** Read this canvas's plan zoom (a zustand-style selector hook). */
export const usePlanZoom = <T>(selector: (s: PlanZoomState) => T): T => useStore(usePlanZoomApi(), selector);

/** The module store: the last zoom any plan canvas reported. */
usePlanZoom.getState = globalPlanZoom.getState;
