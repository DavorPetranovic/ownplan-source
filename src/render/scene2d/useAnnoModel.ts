/**
 * The model an annotation view renders from (incremental scale, stage 15):
 * the store's model, held back at the last one the view re-rendered on while
 * no step since changed anything the view draws (core/derived/annoGate.ts).
 * A commit that does not touch an annotation then re-renders none of its
 * view, so its drei lines and SDF text keep their buffers.
 *
 * `bypass` (read from the same store state) forces the current model, for a
 * view showing a live edit whose inputs the gate does not track.
 */
import { useMemo } from 'react';
import { annotationModelGate, type Id, type SceneModel } from '@core/index';
import { useStore, type AppState } from '@state/store';

export const useAnnoModel = (id: Id, bypass?: (s: AppState) => boolean): SceneModel => {
  const gate = useMemo(annotationModelGate, []);
  return useStore((s) => (bypass?.(s) ? s.model : gate(s.model, s.model.annotations[id])));
};
