/**
 * Heads-up controls for the active set-origin command. Mirrors the draw HUD's
 * chrome. The user clicks a single point on the reference (with snapping) and it
 * becomes the project origin (0,0); the reference is translated to match. Escape
 * (or Cancel) ends the command without moving anything. Committing is undoable.
 */

import { useEffect } from 'react';
import { useStore } from '@state/store';

export const SetOriginControls = () => {
  const setOrigin = useStore((s) => s.setOrigin);
  const referenceName = useStore((s) =>
    s.setOrigin ? s.model.references[s.setOrigin.referenceId]?.name : undefined,
  );
  const cancelSetOrigin = useStore((s) => s.cancelSetOrigin);

  // Keyboard handling for the set-origin command (single source of truth).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!useStore.getState().setOrigin) return;
      const el = document.activeElement;
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelSetOrigin();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cancelSetOrigin]);

  if (!setOrigin) return null;

  return (
    <div className="draw-hud">
      <div className="draw-hud-row">
        <strong>Set origin</strong>
      </div>

      {referenceName && <div className="muted small">{referenceName}</div>}
      <div className="muted small">Click a point — it becomes the origin (0,0)</div>

      <div className="draw-hud-actions">
        <button className="subtle" onClick={cancelSetOrigin}>
          Cancel
        </button>
      </div>
    </div>
  );
};
