/**
 * Reference-crop slice (P0-T4): draw a mask polygon over a DXF underlay — the
 * `outer` ring first, then any number of `hole` rings. Points are collected in
 * world coordinates (so they snap to the placed drawing) and converted to the
 * reference's local frame when a ring is committed to `reference.clip`.
 */
import { refLocalFromWorld, DEFAULT_PLACEMENT } from '@core/index';
import type { AppState } from '../store';
import type { StoreSlice } from './types';
import { refCommandSelection } from './refTransform';

type CropSlice = Pick<
  AppState,
  | 'crop'
  | 'startCrop'
  | 'startCropHole'
  | 'addCropPoint'
  | 'setCropCursor'
  | 'removeLastCropPoint'
  | 'finishCropRing'
  | 'cancelCrop'
>;

export const createCropSlice: StoreSlice<CropSlice> = (set, get) => ({
  crop: null,

  startCrop: (referenceId) => {
    if (!get().model.references[referenceId]) return;
    set({
      crop: { referenceId, stage: 'outer', points: [], cursor: null },
      // A crop owns the cursor, so stand down the other pointer commands and
      // clear any selection (mirrors how draw / measure start).
      draw: null,
      measure: null,
      setOrigin: null,
      rotateRef: null,
      move: null,
      split: null,
      pushpull: null,
      moveDim: null,
      ...refCommandSelection(get(), referenceId),
      linkSourceId: null,
    });
  },

  startCropHole: (referenceId) => {
    const ref = get().model.references[referenceId];
    if (!ref?.clip) return; // a hole needs an outer ring to sit in
    set({
      crop: { referenceId, stage: 'hole', points: [], cursor: null },
      draw: null,
      measure: null,
      setOrigin: null,
      rotateRef: null,
      move: null,
      split: null,
      pushpull: null,
      moveDim: null,
      ...(get().selection?.kind === 'reference' && get().selection?.id === referenceId ? {} : { palette: null }),
    });
  },

  addCropPoint: (point) => {
    const { crop } = get();
    if (!crop) return;
    set({ crop: { ...crop, points: [...crop.points, point] } });
  },

  setCropCursor: (point) => {
    const { crop } = get();
    if (!crop) return;
    set({ crop: { ...crop, cursor: point } });
  },

  removeLastCropPoint: () => {
    const { crop } = get();
    if (!crop || crop.points.length === 0) return;
    set({ crop: { ...crop, points: crop.points.slice(0, -1) } });
  },

  finishCropRing: () => {
    const { crop, model } = get();
    if (!crop || crop.points.length < 3) return;
    const ref = model.references[crop.referenceId];
    if (!ref) {
      set({ crop: null });
      return;
    }
    // World ring → the reference's local frame, where the clip is stored.
    const placement = ref.placement ?? DEFAULT_PLACEMENT;
    const ring = crop.points.map((p) => refLocalFromWorld(placement, p));

    const before = model;
    if (crop.stage === 'outer') {
      // New outer replaces the boundary but keeps any existing holes (they live
      // in the same local frame and stay meaningful relative to the drawing).
      get().setReferenceClip(crop.referenceId, { outer: ring, holes: ref.clip?.holes ?? [] });
      if (get().model === before) return; // refused (crosses itself): the ring stays to fix
      // Continue straight into adding holes.
      set({ crop: { ...crop, stage: 'hole', points: [], cursor: null } });
    } else {
      const existing = get().model.references[crop.referenceId]?.clip;
      if (!existing) {
        set({ crop: null });
        return;
      }
      get().setReferenceClip(crop.referenceId, { outer: existing.outer, holes: [...existing.holes, ring] });
      if (get().model === before) return; // refused (crosses itself): the ring stays to fix
      set({ crop: { ...crop, points: [], cursor: null } }); // stay in hole stage for more
    }
  },

  cancelCrop: () => set({ crop: null }),
});
