/**
 * Heads-up controls for the active rotate-reference command. Mirrors the draw HUD
 * chrome. The user clicks three points — pivot, start line, end line — and the
 * reference rotates by the swept angle about the pivot (one undoable step).
 * Snapping works like the measure tool; Shift locks the line to a world axis.
 * Escape (or Cancel) ends the command without rotating anything.
 */

import { useEffect } from 'react';
import { useStore } from '@state/store';
import { rotationDegrees } from '@core/index';

const STAGE_HINT: Record<'base' | 'start' | 'rotate', string> = {
  base: 'Click the pivot point',
  start: 'Click to set the start line',
  rotate: 'Click to set the angle · Shift locks to an axis',
};

export const RotateRefControls = () => {
  const rotateRef = useStore((s) => s.rotateRef);
  const referenceName = useStore((s) =>
    s.rotateRef ? s.model.references[s.rotateRef.referenceId]?.name : undefined,
  );
  const cancelRotateRef = useStore((s) => s.cancelRotateRef);

  // Keyboard handling for the rotate command (single source of truth).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!useStore.getState().rotateRef) return;
      const el = document.activeElement;
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelRotateRef();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cancelRotateRef]);

  if (!rotateRef) return null;

  const { stage, base, start, cursor } = rotateRef;
  const angle = stage === 'rotate' && base && start && cursor ? rotationDegrees(base, start, cursor) : null;

  return (
    <div className="draw-hud">
      <div className="draw-hud-row">
        <strong>Rotate reference</strong>
        {angle !== null && <span className="muted small">{angle.toFixed(1)}°</span>}
      </div>

      {referenceName && <div className="muted small">{referenceName}</div>}
      <div className="muted small">{STAGE_HINT[stage]}</div>

      <div className="draw-hud-actions">
        <button className="subtle" onClick={cancelRotateRef}>
          Cancel
        </button>
      </div>
    </div>
  );
};
