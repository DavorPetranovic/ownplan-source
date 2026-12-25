/**
 * Heads-up controls for the active "draw material region" command. Pick the
 * material to assign here; the plan clicks place the region's closed outline.
 * Mirrors the contour HUD chrome (material picker in place of the elevation
 * field).
 *   - Enter finishes the region (≥ 3 points); Backspace removes the last point;
 *     Escape cancels. After finishing, a fresh region is re-armed with the same
 *     material for quick successive zones.
 */

import { useEffect } from 'react';
import { useStore } from '@state/store';

export const RegionControls = () => {
  const region = useStore((s) => s.region);
  const materials = useStore((s) => s.model.materials);
  const setRegionMaterial = useStore((s) => s.setRegionMaterial);
  const removeLastRegionPoint = useStore((s) => s.removeLastRegionPoint);
  const commitRegion = useStore((s) => s.commitRegion);
  const cancelRegion = useStore((s) => s.cancelRegion);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!useStore.getState().region) return;
      const el = document.activeElement;
      const inInput =
        el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelRegion();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        commitRegion();
      } else if (e.key === 'Backspace' && !inInput) {
        e.preventDefault();
        removeLastRegionPoint();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [commitRegion, cancelRegion, removeLastRegionPoint]);

  if (!region) return null;

  const count = region.points.length;

  return (
    <div className="draw-hud">
      <div className="draw-hud-row">
        <strong>Draw material region</strong>
        <span className="muted small">
          {count} point{count === 1 ? '' : 's'}
        </span>
      </div>

      <div className="move-fields">
        <label>
          <span>Material</span>
          <select value={region.materialId} onChange={(e) => setRegionMaterial(e.target.value)}>
            {Object.values(materials).map((mat) => (
              <option key={mat.id} value={mat.id}>
                {mat.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="muted small">Click to add points · Enter closes &amp; finishes · Backspace removes · Esc cancels</div>

      <div className="draw-hud-actions">
        <button onClick={commitRegion} disabled={count < 3}>
          Finish region
        </button>
        {count >= 1 && (
          <button className="subtle" onClick={removeLastRegionPoint}>
            Undo point
          </button>
        )}
        <button className="subtle" onClick={cancelRegion}>
          Done
        </button>
      </div>
    </div>
  );
};
