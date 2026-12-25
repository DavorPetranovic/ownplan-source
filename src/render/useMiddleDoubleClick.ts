/**
 * "Double-click the middle mouse button" gesture. Browsers fire the native
 * `dblclick` only for the **primary** button, so a middle (button 1) double
 * click — two presses within `MAX_GAP_MS` of each other and `MAX_MOVE_PX` apart
 * — is detected by hand here. Used to wire "zoom extents" consistently across the
 * plan, 3D, and sheet viewspaces.
 */
import { useEffect, useRef } from 'react';

const MAX_GAP_MS = 400;
const MAX_MOVE_PX = 6;

/**
 * Attach the gesture to `el` (a canvas or SVG element); returns a cleanup that
 * removes the listener.
 */
export const attachMiddleDoubleClick = (el: Element, onTrigger: () => void): (() => void) => {
  let lastT = 0;
  let lastX = 0;
  let lastY = 0;
  const onDown = (e: PointerEvent) => {
    // Middle button only, and real input only — the 3D viewport synthesises
    // middle up/down events (MiddleDragModifier) which must not count here.
    if (e.button !== 1 || !e.isTrusted) return;
    const close = e.timeStamp - lastT < MAX_GAP_MS && Math.hypot(e.clientX - lastX, e.clientY - lastY) < MAX_MOVE_PX;
    if (close) {
      lastT = 0; // consume, so a third quick press doesn't read as a second double-click
      onTrigger();
    } else {
      lastT = e.timeStamp;
      lastX = e.clientX;
      lastY = e.clientY;
    }
  };
  el.addEventListener('pointerdown', onDown as EventListener);
  return () => el.removeEventListener('pointerdown', onDown as EventListener);
};

/**
 * React hook form: wires the gesture to a (stable) element for the component's
 * life. `onTrigger` is kept in a ref so a changing callback never re-attaches the
 * listener — the effect only re-runs when the element identity changes.
 */
export const useMiddleDoubleClick = (el: Element | null, onTrigger: () => void): void => {
  const cb = useRef(onTrigger);
  cb.current = onTrigger;
  useEffect(() => {
    if (!el) return;
    return attachMiddleDoubleClick(el, () => cb.current());
  }, [el]);
};
