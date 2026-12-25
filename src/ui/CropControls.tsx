/**
 * Heads-up controls for the active reference-crop command. Mirrors the draw HUD's
 * chrome. The user draws the outer mask ring first, then any number of holes:
 *   - Enter / Finish ring commits the current ring (≥ 3 points) and, after the
 *     outer, switches to adding holes.
 *   - Backspace removes the last placed point; Escape ends the crop.
 * Finished rings are applied to the reference immediately (and are undoable).
 */

import { useEffect } from 'react';
import { useStore } from '@state/store';

export const CropControls = () => {
  const crop = useStore((s) => s.crop);
  const referenceName = useStore((s) => (s.crop ? s.model.references[s.crop.referenceId]?.name : undefined));
  const finishCropRing = useStore((s) => s.finishCropRing);
  const removeLastCropPoint = useStore((s) => s.removeLastCropPoint);
  const cancelCrop = useStore((s) => s.cancelCrop);

  // Keyboard handling for the crop command (single source of truth).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!useStore.getState().crop) return;
      const el = document.activeElement;
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelCrop();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        finishCropRing();
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        removeLastCropPoint();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [finishCropRing, removeLastCropPoint, cancelCrop]);

  if (!crop) return null;

  const count = crop.points.length;
  const canFinish = count >= 3;
  const outerStage = crop.stage === 'outer';
  const title = outerStage ? 'Crop: outer boundary' : 'Crop: holes';
  const hint = outerStage
    ? 'Click the boundary · click the first point or Enter to apply'
    : 'Click a hole to cut out · Enter applies · Done when finished';

  return (
    <div className="draw-hud">
      <div className="draw-hud-row">
        <strong>{title}</strong>
        <span className="muted small">
          {count} point{count === 1 ? '' : 's'}
        </span>
      </div>

      {referenceName && <div className="muted small">{referenceName}</div>}
      <div className="muted small">{hint}</div>

      <div className="draw-hud-actions">
        <button onClick={finishCropRing} disabled={!canFinish}>
          {outerStage ? 'Apply boundary' : 'Add hole'}
        </button>
        {count >= 1 && (
          <button className="subtle" onClick={removeLastCropPoint}>
            Undo point
          </button>
        )}
        <button className="subtle" onClick={cancelCrop}>
          Done
        </button>
      </div>
    </div>
  );
};
