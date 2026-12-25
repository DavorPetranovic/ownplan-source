/**
 * Shortcut map (PU-T10): one normalized representation of keyboard shortcuts,
 * derived from the command registry, so there is a single place that maps keys
 * to commands and a single collision check. The dispatcher (`useCommandShortcuts`)
 * and the Help → Shortcuts sheet both read from here.
 */
import { allCommands, getCommand, type Command } from './registry';

/** Normalize a keyboard event to a shortcut string, e.g. `Ctrl+Shift+Z`, `P`. */
export const eventToShortcut = (e: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'key'> & { code?: string }): string => {
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.shiftKey) parts.push('Shift');
  if (e.altKey) parts.push('Alt');
  // The bracket keys by their place on the keyboard (v106 display order):
  // Shift turns ']' into '}' on a US layout, and other layouts type other characters.
  const bracket = e.code === 'BracketRight' ? ']' : e.code === 'BracketLeft' ? '[' : null;
  const key = bracket ?? (e.key.length === 1 ? e.key.toUpperCase() : e.key);
  parts.push(key);
  return parts.join('+');
};

/** The command bound to a normalized shortcut string, if any (first match wins). */
export const commandForShortcut = (shortcut: string): Command | undefined =>
  allCommands().find((c) => c.shortcut === shortcut);

/**
 * Shortcut collisions: any normalized shortcut bound by more than one command.
 * Used by the Help sheet to surface conflicts (PU-T10 "no duplicate bindings").
 */
export const shortcutCollisions = (): Map<string, Command[]> => {
  const byKey = new Map<string, Command[]>();
  for (const c of allCommands()) {
    if (!c.shortcut) continue;
    const list = byKey.get(c.shortcut) ?? [];
    list.push(c);
    byKey.set(c.shortcut, list);
  }
  for (const [k, list] of [...byKey]) if (list.length < 2) byKey.delete(k);
  return byKey;
};

/** Re-export for convenience (the sheet lists commands by their home menu). */
export { allCommands, getCommand };
