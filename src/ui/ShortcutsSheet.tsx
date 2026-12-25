/**
 * Help → Shortcuts sheet (PU-T10): lists every command's keyboard shortcut,
 * grouped by its home menu, and flags any collision (a key bound twice). Opened
 * by the `help.shortcuts` command via a window event (so the command stays a
 * pure store descriptor) and closed with Escape / click-away.
 */
import { useEffect, useState } from 'react';
import { MENU_LABELS, MENU_ORDER, commandsInMenu } from '@ui/commands';
import { shortcutCollisions } from '@ui/commands/shortcuts';

export const SHORTCUTS_EVENT = 'cadd:open-shortcuts';

export const ShortcutsSheet = () => {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(SHORTCUTS_EVENT, onOpen);
    return () => window.removeEventListener(SHORTCUTS_EVENT, onOpen);
  }, []);

  useEffect(() => {
    if (!open) return;
    // Capture phase, and the Esc is used up: it closes this dialog only, never
    // also a focused sheet tile or a tool listening further down.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open]);

  if (!open) return null;
  const collisions = shortcutCollisions();
  const menus = MENU_ORDER.map((id) => ({
    id,
    cmds: commandsInMenu(id).filter((c) => c.shortcut),
  })).filter((m) => m.cmds.length > 0);

  return (
    <div className="cmd-palette-backdrop" onPointerDown={() => setOpen(false)}>
      <div className="shortcuts-sheet" onPointerDown={(e) => e.stopPropagation()}>
        <div className="shortcuts-head">Keyboard shortcuts</div>
        {collisions.size > 0 && (
          <div className="shortcuts-warn">
            ⚠ Conflicting bindings: {[...collisions.keys()].join(', ')}
          </div>
        )}
        <div className="shortcuts-body">
          {menus.map(({ id, cmds }) => (
            <div className="shortcuts-group" key={id}>
              <div className="shortcuts-group-title">{MENU_LABELS[id]}</div>
              {cmds.map((c) => (
                <div className="shortcuts-row" key={c.id}>
                  <span className="shortcuts-label">{c.label}</span>
                  <kbd className={`shortcuts-kbd${collisions.has(c.shortcut!) ? ' clash' : ''}`}>
                    {c.shortcut}
                  </kbd>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
