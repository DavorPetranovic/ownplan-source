import { useEffect, useRef, useState } from 'react';
import { useStore } from '@state/store';
import { PalBtn } from './pills';
import { PalHead } from './PalHead';

/**
 * Active tilt-gesture UI (v59 — Object Editor Front/Side elevation). 2-click
 * flow: pivot → angle; in the angle stage, Tab focuses the angle field to
 * type an exact value (mirrors `RotateControls`). Enter applies, Escape
 * cancels. The live silhouette + drag line are drawn by `ObjectTiltOverlay`.
 */
const TILT_HINT: Record<'pivot' | 'angle', string> = {
  pivot: 'Click the hinge point · snaps to corners and datums',
  angle: 'Drag to lean · Tab to type an exact angle',
};

export const ObjectTiltControls = () => {
  const objectTilt = useStore((s) => s.objectTilt);
  const model = useStore((s) => s.model);
  const setObjectTiltAngle = useStore((s) => s.setObjectTiltAngle);
  const beginObjectTiltKeyboard = useStore((s) => s.beginObjectTiltKeyboard);
  const commitObjectTilt = useStore((s) => s.commitObjectTilt);
  const cancelObjectTilt = useStore((s) => s.cancelObjectTilt);

  const inputRef = useRef<HTMLInputElement>(null);
  const [str, setStr] = useState('0');

  const stage = objectTilt?.stage ?? 'pivot';
  const keyboard = objectTilt?.keyboard ?? false;
  const pivot = objectTilt?.pivot ?? null;
  const cursor = objectTilt?.cursor ?? null;
  const liveAngle = keyboard
    ? (objectTilt?.angleDeg ?? 0)
    : stage === 'angle' && pivot && cursor
      ? (Math.atan2(cursor[0] - pivot[0], cursor[1] - pivot[1]) * 180) / Math.PI
      : 0;

  // Mirror the live (cursor-driven) angle into the field until the user types.
  useEffect(() => {
    if (!keyboard) setStr(liveAngle.toFixed(1));
  }, [liveAngle, keyboard]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelObjectTilt();
      } else if (e.key === 'Enter' && stage === 'angle') {
        e.preventDefault();
        commitObjectTilt();
      } else if (e.key === 'Tab' && stage === 'angle') {
        e.preventDefault();
        beginObjectTiltKeyboard();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stage, beginObjectTiltKeyboard, commitObjectTilt, cancelObjectTilt]);

  if (!objectTilt) return null;
  const ex = model.extrusions[objectTilt.extrusionId];

  const handleChange = (value: string) => {
    setStr(value);
    const n = parseFloat(value);
    if (Number.isFinite(n)) setObjectTiltAngle(n);
  };

  return (
    <div className="palette-body pal-prompt">
      <PalHead><span className="palette-title">Tilt{ex ? ` · ${ex.name}` : ''}</span></PalHead>
      <div className="palette-note">{TILT_HINT[stage]}</div>

      {stage === 'angle' && (
        <>
          <div className="palette-label">Angle · Tab to edit</div>
          <div className="move-fields">
            <label>
              <span>°</span>
              <input
                ref={inputRef}
                type="text"
                inputMode="decimal"
                value={str}
                onFocus={(e) => {
                  beginObjectTiltKeyboard();
                  e.currentTarget.select();
                }}
                onChange={(e) => handleChange(e.target.value)}
              />
            </label>
          </div>
          <div className="palette-note">degrees (0 = plumb) · Enter to apply</div>
          <PalBtn icon="check" label="Apply tilt" onClick={commitObjectTilt} />
        </>
      )}

      <PalBtn icon="close" label="Cancel" onClick={cancelObjectTilt} />
    </div>
  );
};
