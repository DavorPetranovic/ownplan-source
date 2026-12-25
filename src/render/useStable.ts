/**
 * Early cutoff for render-side derived values (incremental scale, stage 8):
 * hand back the previous object while the new value is equal to it
 * (`sameValue`: numbers bit for bit, arrays and plain objects deep), so a memo
 * or a drei `<Line points>` keyed on it does not rebuild its geometry on a
 * commit that left the value alone.
 */
import { useRef } from 'react';
import { sameValue } from '@core/sameValue';

export const useStable = <T,>(value: T): T => {
  const ref = useRef(value);
  if (ref.current !== value && !sameValue(ref.current, value)) ref.current = value;
  return ref.current;
};
