/**
 * Heads-up controls for the active "draw contour" command. The whole contour
 * shares one elevation typed here (this is where the numeric-elevation authoring
 * lives); the plan clicks place its plan points. Mirrors the measure HUD chrome.
 *   - Enter finishes the contour (≥ 2 points); Backspace removes the last point;
 *     Escape cancels. After finishing, a fresh contour is re-armed at the same Z.
 */

import { useEffect, useState } from 'react';
import { useStore } from '@state/store';
import { AXIS_KEYS } from './axisFields';

export const ContourControls = () => {
  const contour = useStore((s) => s.contour);
  const setContourElevation = useStore((s) => s.setContourElevation);
  const setContourClosed = useStore((s) => s.setContourClosed);
  const removeLastContourPoint = useStore((s) => s.removeLastContourPoint);
  const commitContour = useStore((s) => s.commitContour);
  const cancelContour = useStore((s) => s.cancelContour);

  const terrainId = contour?.terrainId ?? null;
  const [zStr, setZStr] = useState('0');

  // Reset the field when a new contour command starts (elevation persists across
  // the re-arm after each finish, so we only resync on a fresh terrain target).
  useEffect(() => {
    setZStr(String(Math.round(useStore.getState().contour?.elevation ?? 0)));
  }, [terrainId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!useStore.getState().contour) return;
      const el = document.activeElement;
      const inInput = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelContour();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        commitContour();
      } else if (e.key === 'Backspace' && !inInput) {
        e.preventDefault();
        removeLastContourPoint();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [commitContour, cancelContour, removeLastContourPoint]);

  if (!contour) return null;

  const count = contour.points.length;
  const handleZ = (value: string) => {
    setZStr(value);
    const n = parseFloat(value);
    if (Number.isFinite(n)) setContourElevation(n);
  };

  return (
    <div className="draw-hud">
      <div className="draw-hud-row">
        <strong>Draw contour</strong>
        <span className="muted small">
          {count} point{count === 1 ? '' : 's'}
        </span>
      </div>

      <div className="move-fields">
        <label>
          <span>Z</span>
          <input
            type="text"
            inputMode="decimal"
            {...AXIS_KEYS}
            value={zStr}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => handleZ(e.target.value)}
          />
        </label>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={contour.closed}
            onChange={(e) => setContourClosed(e.target.checked)}
          />
          <span>Closed</span>
        </label>
      </div>

      <div className="muted small">mm · Click to add points · Enter finishes · Backspace removes · Esc cancels</div>

      <div className="draw-hud-actions">
        <button onClick={commitContour} disabled={count < 2}>
          Finish contour
        </button>
        {count >= 1 && (
          <button className="subtle" onClick={removeLastContourPoint}>
            Undo point
          </button>
        )}
        <button className="subtle" onClick={cancelContour}>
          Done
        </button>
      </div>
    </div>
  );
};
