/**
 * Global shortcut dispatcher (PU-T10). Mounted once (App): on keydown it
 * normalizes the event, finds the registry command bound to that shortcut, and
 * runs it if enabled. Guarded so it never fires while typing in a field or while
 * a HUD/transient command owns the keyboard. `Delete`/`Backspace` are left to
 * App's richer contextual handler (selection delete + draw backspace), so they
 * are skipped here to avoid double dispatch.
 */
import { useEffect } from 'react';
import { useStore } from '@state/store';
import { drawOwnsKeys } from '@state/drawRepeat';
import { isEnabled } from './registry';
import { commandForShortcut, eventToShortcut } from './shortcuts';

const keyboardOwned = (): boolean => {
  const s = useStore.getState();
  return Boolean(
    // The Projects page owns the keyboard while it is open.
    s.showProjects ||
    drawOwnsKeys(s.draw) || s.measure || s.crop || s.setOrigin || s.rotateRef || s.contour || s.spot ||
      s.move || s.rotate || s.mirror || s.split || s.pushpull || s.moveDim || s.reassign || s.jog || s.annoDim,
  );
};

/** Input types that take typed text: a shortcut there would steal the keystroke. */
const TEXT_INPUT_TYPES = new Set([
  'text', 'search', 'number', 'email', 'url', 'password', 'tel',
  'date', 'time', 'datetime-local', 'month', 'week',
]);

/**
 * True when `el` takes typed text (a text-like input, a textarea, an editable
 * element). Checkboxes, radios, ranges and buttons let shortcuts through, so
 * Ctrl+Z still undoes right after clicking a Properties checkbox; a select lets
 * through only modified ones (`controlKeepsKey`).
 */
export const isTextEntry = (el: Element | null): boolean => {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) return TEXT_INPUT_TYPES.has((el.type || 'text').toLowerCase());
  return el instanceof HTMLElement && (el.isContentEditable || el.getAttribute('contenteditable') === 'true' || el.getAttribute('contenteditable') === '');
};

/**
 * True when the focused control keeps `e` for itself: a select navigates its
 * options with plain keys (type-ahead letters, arrows), so only a shortcut
 * with Ctrl / Cmd / Alt reaches the commands from a focused select.
 */
export const controlKeepsKey = (el: Element | null, e: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey'>): boolean =>
  el instanceof HTMLSelectElement && !(e.ctrlKey || e.metaKey || e.altKey);

export const useCommandShortcuts = (): void => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTextEntry(document.activeElement)) return;
      if (controlKeepsKey(document.activeElement, e)) return;
      if (keyboardOwned()) return;
      if (e.key === 'Delete' || e.key === 'Backspace' || e.key === 'Escape') return; // App owns these
      const cmd = commandForShortcut(eventToShortcut(e));
      if (!cmd) return;
      const s = useStore.getState();
      if (!isEnabled(cmd, s)) return;
      e.preventDefault();
      cmd.run(s);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
};
