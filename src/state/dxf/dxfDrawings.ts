/**
 * Transient cache of parsed DXF underlays, keyed by Reference id. This is view
 * state (not undoable, not serialised), kept out of the SceneModel exactly like
 * other render-time scratch. Renderers call `ensure(id)` to lazily load + parse
 * a reference's bytes from IndexedDB; the picker calls `prime(id, text)` to seed
 * the cache immediately after a file is added (no IndexedDB round-trip).
 */

import { create } from 'zustand';
import { getReferenceBytes } from './referenceBytes';
import { prepareDxf, type PreparedDxf } from './prepareDxf';
import { isPdfBytes, loadPdfVectorPage } from '../pdfReference';

export interface DxfEntry {
  status: 'loading' | 'ready' | 'error';
  prepared?: PreparedDxf;
  error?: string;
}

interface DxfDrawingsState {
  entries: Record<string, DxfEntry>;
  /** Per-reference hidden DXF layer names (transient, not persisted). */
  hiddenDxfLayers: Record<string, string[]>;
  /**
   * Idempotently load + parse a reference's bytes from IndexedDB (no-op if already cached).
   * PDF bytes (a vector PDF reference, v109) convert the given page (default 1);
   * `key` is where the bytes are stored (`referenceBytesKey`, default the id).
   */
  ensure: (id: string, page?: number, key?: string) => void;
  /** Parse already-in-hand DXF text and cache it (used right after a file is picked). */
  prime: (id: string, text: string) => void;
  /** Cache an already-converted drawing (a vector PDF page, right after it is placed). */
  primePrepared: (id: string, prepared: PreparedDxf) => void;
  /** Forget a cached entry (on delete). */
  drop: (id: string) => void;
  /** Toggle a single DXF layer's visibility for the given reference. */
  toggleDxfLayer: (refId: string, layerName: string) => void;
  /** Replace the whole hidden-DXF-layer map (used to restore a saved view). */
  setHiddenDxfLayers: (map: Record<string, string[]>) => void;
}

export const useDxfDrawings = create<DxfDrawingsState>((set, get) => ({
  entries: {},
  hiddenDxfLayers: {},

  ensure: (id, page, key) => {
    if (get().entries[id]) return; // already loading/ready/error
    set((s) => ({ entries: { ...s.entries, [id]: { status: 'loading' } } }));
    getReferenceBytes(key ?? id)
      .then((buf) => {
        if (!buf) {
          set((s) => ({
            entries: { ...s.entries, [id]: { status: 'error', error: 'File data not found on this device.' } },
          }));
          return;
        }
        if (isPdfBytes(buf)) return loadPdfVectorPage(buf, page ?? 1, undefined, key ?? id).then((prepared) => get().primePrepared(id, prepared));
        try {
          const prepared = prepareDxf(new TextDecoder().decode(buf));
          set((s) => ({ entries: { ...s.entries, [id]: { status: 'ready', prepared } } }));
        } catch (e) {
          set((s) => ({ entries: { ...s.entries, [id]: { status: 'error', error: String(e) } } }));
        }
      })
      .catch((e) => {
        set((s) => ({ entries: { ...s.entries, [id]: { status: 'error', error: String(e) } } }));
      });
  },

  prime: (id, text) => {
    try {
      const prepared = prepareDxf(text);
      set((s) => ({ entries: { ...s.entries, [id]: { status: 'ready', prepared } } }));
    } catch (e) {
      set((s) => ({ entries: { ...s.entries, [id]: { status: 'error', error: String(e) } } }));
    }
  },

  primePrepared: (id, prepared) => set((s) => ({ entries: { ...s.entries, [id]: { status: 'ready', prepared } } })),

  drop: (id) =>
    set((s) => {
      const entries = { ...s.entries };
      delete entries[id];
      const hiddenDxfLayers = { ...s.hiddenDxfLayers };
      delete hiddenDxfLayers[id];
      return { entries, hiddenDxfLayers };
    }),

  toggleDxfLayer: (refId, layerName) =>
    set((s) => {
      const current = s.hiddenDxfLayers[refId] ?? [];
      const hidden = current.includes(layerName)
        ? current.filter((n) => n !== layerName)
        : [...current, layerName];
      return { hiddenDxfLayers: { ...s.hiddenDxfLayers, [refId]: hidden } };
    }),

  setHiddenDxfLayers: (map) => set({ hiddenDxfLayers: map }),
}));

/** Imperative helpers for non-React callers (the store, the file picker). */
export const dropDxf = (id: string): void => useDxfDrawings.getState().drop(id);
export const primeDxf = (id: string, text: string): void => useDxfDrawings.getState().prime(id, text);
export const primePrepared = (id: string, prepared: PreparedDxf): void => useDxfDrawings.getState().primePrepared(id, prepared);
export const toggleDxfLayerImperative = (refId: string, layerName: string): void =>
  useDxfDrawings.getState().toggleDxfLayer(refId, layerName);
/** Snapshot the current hidden-DXF-layer map (for saving a view). */
export const getHiddenDxfLayers = (): Record<string, string[]> => {
  const map = useDxfDrawings.getState().hiddenDxfLayers;
  // Deep-ish clone so the saved snapshot can't be mutated by later toggles.
  const out: Record<string, string[]> = {};
  for (const [id, names] of Object.entries(map)) if (names.length) out[id] = [...names];
  return out;
};
/** Restore a saved view's hidden-DXF-layer map into the live underlay store. */
export const setHiddenDxfLayersImperative = (map: Record<string, string[]>): void =>
  useDxfDrawings.getState().setHiddenDxfLayers(map);
