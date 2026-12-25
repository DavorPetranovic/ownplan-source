/**
 * The X / Y (or single distance) fields of a running command. While one holds
 * focus the cursor and the arrow-key axis lock keep working: the field mirrors
 * the live distance until a number is typed. `AXIS_KEYS` marks such a field, so
 * the app key handler (globalKeys.ts) takes the arrows there; every other field
 * keeps its own arrow keys. Home, End and the mouse still move the caret.
 */
import { useEffect, useLayoutEffect, type RefObject } from 'react';

/** Spread on an input whose arrow keys lock the running command's axis. */
export const AXIS_KEYS = { 'data-axis-keys': '' } as const;

export const takesAxisKeys = (el: Element | null): boolean => !!el?.hasAttribute('data-axis-keys');

type FieldRef = RefObject<HTMLInputElement>;

/** The start of a number with no digit yet ("-", "."): the user is typing, the cursor must not overwrite it. */
const NUMBER_START = /^(-|-?[.])$/;

/** The live distance as field text, or the number being started in the focused field. */
export const liveFieldText = (ref: FieldRef, shown: string, value: number): string =>
  ref.current && document.activeElement === ref.current && NUMBER_START.test(shown) ? shown : String(Math.round(value));

/** Keeps a focused field selected while the cursor changes its value, so the first digit replaces it. */
export const useLiveFieldSelection = (ref: FieldRef, value: string, typed: boolean): void => {
  useLayoutEffect(() => {
    if (!typed && !NUMBER_START.test(value) && ref.current && document.activeElement === ref.current) ref.current.select();
  }, [ref, value, typed]);
};

/** The field Tab goes to: the other one, or the locked axis's first. */
export const nextAxisField = (x: FieldRef, y: FieldRef, lock: 'x' | 'y' | null): HTMLInputElement | null => {
  const el = document.activeElement;
  if (el === x.current) return y.current;
  if (el === y.current) return x.current;
  return lock === 'y' ? y.current : x.current;
};

/** A lock taken while typing moves the focus to the locked axis's field. */
export const useFocusFollowsLock = (x: FieldRef, y: FieldRef, lock: 'x' | 'y' | null): void => {
  useEffect(() => {
    const el = document.activeElement;
    if (!lock || !el || (el !== x.current && el !== y.current)) return;
    const to = lock === 'y' ? y.current : x.current;
    if (to && to !== el) {
      to.focus();
      to.select();
    }
  }, [x, y, lock]);
};
