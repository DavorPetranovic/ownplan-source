/**
 * Where an underlay draws right now: its placement, shifted by a running Move
 * of it and turned by a running Rotate (render-time previews; the model
 * changes on the last click). Shared by its line work, its pictures and its
 * selection highlight, so all three move together.
 */
import { DEFAULT_PLACEMENT, rotatePlacementAround, rotationDegrees, type Reference, type ReferencePlacement } from '@core/index';
import { useStore } from '@state/store';

/** The previewed placement of `reference`; `live` off (a trace copy) draws the committed one. */
export const useUnderlayPlacement = (reference: Reference, live = true): ReferencePlacement => {
  const id = reference.id;
  const moveDx = useStore((s) => (live && s.move?.target.kind === 'reference' && s.move.target.id === id ? s.move.dx : 0));
  const moveDy = useStore((s) => (live && s.move?.target.kind === 'reference' && s.move.target.id === id ? s.move.dy : 0));
  const rotatePreview = useStore((s) =>
    live && s.rotateRef && s.rotateRef.referenceId === id && s.rotateRef.stage === 'rotate' ? s.rotateRef : null,
  );
  const placed = reference.placement ?? DEFAULT_PLACEMENT;
  const p0 = moveDx || moveDy ? { ...placed, x: placed.x + moveDx, y: placed.y + moveDy } : placed;
  const base = rotatePreview?.base;
  const start = rotatePreview?.start;
  const cur = rotatePreview?.cursor;
  return base && start && cur ? rotatePlacementAround(p0, base, rotationDegrees(base, start, cur)) : p0;
};
