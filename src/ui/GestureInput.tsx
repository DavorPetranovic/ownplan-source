/**
 * Range sliders and colour pickers that edit the model live without an undo
 * step per tick (incremental scale, stage 11; state/gesture.ts).
 *
 * Every input event runs `onValue` inside a gesture tick, so the commits it
 * makes become a live preview (the pipeline runs at most once per frame, from
 * the value the gesture started at). Releasing the pointer, leaving the
 * control, a key release or the native change event ends the gesture: the
 * newest value lands as one ordinary commit. Keyboard steps on a focused
 * slider merge into one undo step until the control loses focus.
 *
 * The control shows the value the user is dragging at once; the model, and
 * whatever reads it, follows on the next frame.
 */
import { useCallback, useEffect, useRef, useState, type InputHTMLAttributes } from 'react';
import { endGesture, inGesture } from '@state/gesture';

type Passed = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'defaultValue' | 'onChange' | 'type'>;

export function useGestureValue<T>(key: string, value: T, apply: (v: T) => void) {
  const [live, setLive] = useState<{ v: T } | null>(null);
  const keyRef = useRef(key);
  keyRef.current = key;
  const end = useCallback((close: boolean) => {
    endGesture(keyRef.current, close ? { close: true } : undefined);
    setLive(null);
  }, []);
  // The native change event (React's onChange is the input event): a range
  // fires it on release and on each keyboard step, a colour input when its
  // picker closes.
  const detach = useRef<(() => void) | null>(null);
  const ref = useCallback(
    (el: HTMLInputElement | null) => {
      detach.current?.();
      detach.current = null;
      if (!el) return;
      const onNativeChange = () => end(false);
      el.addEventListener('change', onNativeChange);
      detach.current = () => el.removeEventListener('change', onNativeChange);
    },
    [end],
  );
  // Unmounting mid-gesture (the window closed) still lands the value.
  useEffect(() => () => endGesture(keyRef.current, { close: true }), []);
  return {
    value: live ? live.v : value,
    set: (v: T) => {
      setLive({ v });
      inGesture(key, () => apply(v));
    },
    bind: {
      ref,
      onPointerUp: () => end(true),
      onBlur: () => end(true),
      onKeyUp: () => end(false),
    },
  };
}

/** A range slider whose drag previews live and commits once. */
export const GestureRange = ({
  gestureKey,
  value,
  onValue,
  ...rest
}: Passed & { gestureKey: string; value: number; onValue: (v: number) => void }) => {
  const g = useGestureValue(gestureKey, value, onValue);
  return <input {...rest} type="range" value={g.value} onChange={(e) => g.set(Number(e.target.value))} {...g.bind} />;
};

/** A colour input whose picker drag previews live and commits once. */
export const GestureColor = ({
  gestureKey,
  value,
  onValue,
  ...rest
}: Passed & { gestureKey: string; value: string; onValue: (v: string) => void }) => {
  const g = useGestureValue(gestureKey, value, onValue);
  return <input {...rest} type="color" value={g.value} onChange={(e) => g.set(e.target.value)} {...g.bind} />;
};
