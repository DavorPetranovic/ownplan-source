/**
 * Heads-up readout for the active measure command. Mirrors the draw HUD's chrome
 * but is a pure tape measure: it reports the current segment length and the
 * running (cumulative) distance along the clicked path — plus the enclosed area
 * once the path closes a loop (≥ 3 points). The live cursor counts as a
 * provisional vertex, and no geometry is ever created.
 *   - Backspace removes the last placed point; Escape cancels the measure.
 */

import { useEffect } from 'react';
import { polygonArea, pathLength, formatArea, formatLength } from '@core/index';
import { useStore } from '@state/store';

export const MeasureControls = () => {
  const measure = useStore((s) => s.measure);
  const removeLastMeasurePoint = useStore((s) => s.removeLastMeasurePoint);
  const cancelMeasure = useStore((s) => s.cancelMeasure);
  const toggleMeasureAxisLock = useStore((s) => s.toggleMeasureAxisLock);
  const setMeasureOrtho = useStore((s) => s.setMeasureOrtho);

  // Keyboard handling for the measure command (single source of truth).
  // Arrows lock an axis (tap again to free); holding Shift is a transient
  // dominant-axis (ortho) lock — dev-note feature.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!useStore.getState().measure) return;
      const el = document.activeElement;
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelMeasure();
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        removeLastMeasurePoint();
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        toggleMeasureAxisLock('x');
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        toggleMeasureAxisLock('y');
      } else if (e.key === 'Shift') {
        setMeasureOrtho(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Shift') setMeasureOrtho(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [removeLastMeasurePoint, cancelMeasure, toggleMeasureAxisLock, setMeasureOrtho]);

  if (!measure) return null;

  const { points, cursor } = measure;
  // The live path includes the cursor as a provisional vertex (matches the overlay).
  const path = cursor ? [...points, cursor] : points;
  const total = pathLength(path); // cumulative distance along the open path
  const last = points.length >= 1 ? points[points.length - 1] : null;
  const segment = last && cursor ? Math.hypot(cursor[0] - last[0], cursor[1] - last[1]) : 0;
  const area = polygonArea(path);
  const closed = path.length >= 3;

  return (
    <div className="draw-hud">
      <div className="draw-hud-row">
        <strong>Measure</strong>
        <span className="muted small">
          {points.length} point{points.length === 1 ? '' : 's'}
        </span>
      </div>

      <div className="measure-readout">
        <div>
          <span className="muted small">Segment</span>
          <strong>{last && cursor ? formatLength(segment) : '—'}</strong>
        </div>
        <div>
          <span className="muted small">Distance</span>
          <strong>{path.length >= 2 ? formatLength(total) : '—'}</strong>
        </div>
        <div>
          <span className="muted small">Area</span>
          <strong>{closed ? formatArea(area) : '—'}</strong>
        </div>
      </div>

      <div className="muted small">
        Click to add points · Backspace removes the last · Esc cancels
        {measure.axisLock ? ` · ${measure.axisLock.toUpperCase()} locked (arrow frees)` : ' · arrows lock an axis · hold Shift for ortho'}
      </div>

      <div className="draw-hud-actions">
        {points.length >= 1 && (
          <button className="subtle" onClick={removeLastMeasurePoint}>
            Undo point
          </button>
        )}
        <button className="subtle" onClick={cancelMeasure}>
          Done
        </button>
      </div>
    </div>
  );
};
