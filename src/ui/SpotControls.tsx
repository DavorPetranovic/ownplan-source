/**
 * Heads-up controls for the active "add spot heights" command. Each plan click
 * places one point at the elevation typed here; the command stays armed for rapid
 * placement until Done / Escape.
 */

import { useEffect, useState } from 'react';
import { useStore } from '@state/store';

export const SpotControls = () => {
  const spot = useStore((s) => s.spot);
  const setSpotElevation = useStore((s) => s.setSpotElevation);
  const cancelSpot = useStore((s) => s.cancelSpot);

  const terrainId = spot?.terrainId ?? null;
  const [zStr, setZStr] = useState('0');

  useEffect(() => {
    setZStr(String(Math.round(useStore.getState().spot?.elevation ?? 0)));
  }, [terrainId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!useStore.getState().spot) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelSpot();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cancelSpot]);

  if (!spot) return null;

  const handleZ = (value: string) => {
    setZStr(value);
    const n = parseFloat(value);
    if (Number.isFinite(n)) setSpotElevation(n);
  };

  return (
    <div className="draw-hud">
      <div className="draw-hud-row">
        <strong>Add spot heights</strong>
      </div>

      <div className="move-fields">
        <label>
          <span>Z</span>
          <input
            type="text"
            inputMode="decimal"
            value={zStr}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => handleZ(e.target.value)}
          />
        </label>
      </div>

      <div className="muted small">mm · Click to drop a point at this elevation · Esc cancels</div>

      <div className="draw-hud-actions">
        <button className="subtle" onClick={cancelSpot}>
          Done
        </button>
      </div>
    </div>
  );
};
