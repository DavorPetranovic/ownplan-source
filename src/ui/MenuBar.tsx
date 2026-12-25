/**
 * Menu bar (PU-T2): top-level menus (File / Edit / View / Design /
 * Document / Options / Window / Help) driven entirely by the command registry + the
 * locked menu map. Every global action is reachable here and shows its shortcut;
 * items grey out via each command's `enabled(state)`. This is keyboard +
 * discoverability access over the *same* commands the toolbar / palette run — it
 * never introduces a global tool mode.
 */
import { useEffect, useRef, useState } from 'react';
import { useStore } from '@state/store';
import { requestsVisible } from './panels/devNotesModel';
import {
  MENU_ORDER,
  MENU_LABELS,
  commandsInMenu,
  isActive,
  isEnabled,
  type Command,
  type MenuId,
} from '@ui/commands';

const MenuItem = ({ cmd, onRun }: { cmd: Command; onRun: () => void }) => {
  const enabled = useStore((s) => isEnabled(cmd, s));
  const active = useStore((s) => isActive(cmd, s));
  // A disabled item says why when its command knows (the split commands do).
  const reason = useStore((s) => (enabled ? undefined : cmd.disabledReason?.(s)));
  return (
    <button
      className="menu-item"
      disabled={!enabled}
      onClick={() => {
        cmd.run(useStore.getState());
        onRun();
      }}
      title={reason ?? cmd.description}
    >
      <span className="menu-item-check">{active ? '✓' : ''}</span>
      <span className="menu-item-label">{cmd.label}</span>
      {cmd.shortcut && <span className="menu-item-shortcut">{cmd.shortcut}</span>}
    </button>
  );
};

export const MenuBar = () => {
  const [open, setOpen] = useState<MenuId | null>(null);
  const barRef = useRef<HTMLDivElement>(null);
  // Requests: its own bar item after Help, for a signed-in account only.
  const requests = useStore((s) => requestsVisible(s, import.meta.env.DEV));
  const requestsOpen = useStore((s) => !!s.resourceWindows.devNotes);
  // The menu the pointer switched to on entering its title (hover while
  // another menu was open). The click that ends that same gesture must keep
  // it open; only a click on a menu that was open before the pointer arrived
  // closes it. Cleared when the pointer leaves the title.
  const hoverOpened = useRef<MenuId | null>(null);

  // Click-away / Escape closes the open menu.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) setOpen(null);
    };
    // Capture phase + stopPropagation: the Escape that closes a menu is spent
    // here, so it never reaches the sheet or tool handlers (which would close
    // the sheet in the focused tile or cancel a command).
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(null);
    };
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  // Only show menus that actually have commands (so the bar grows with the app).
  const menus = MENU_ORDER.map((id) => ({ id, cmds: commandsInMenu(id) })).filter(
    (m) => m.cmds.length > 0,
  );

  return (
    <div className="menu-bar" ref={barRef}>
      {menus.map(({ id, cmds }) => (
        <div className="menu-root" key={id}>
          <button
            className={`menu-title${open === id ? ' open' : ''}`}
            onClick={() => {
              const keep = hoverOpened.current === id;
              hoverOpened.current = null;
              setOpen((cur) => (cur === id && !keep ? null : id));
            }}
            // Hovering a sibling while a menu is open switches to it (menu-bar UX).
            onPointerEnter={() => {
              if (open !== null && open !== id) hoverOpened.current = id;
              setOpen((cur) => (cur !== null ? id : cur));
            }}
            onPointerLeave={() => {
              if (hoverOpened.current === id) hoverOpened.current = null;
            }}
          >
            {MENU_LABELS[id]}
          </button>
          {open === id && (
            <div className="menu-dropdown">
              {cmds.map((cmd, i) => (
                <div key={cmd.id} className="menu-entry">
                  {/* Sub-group header: shown once above each run of commands that
                      share a `group` (e.g. "Viewport" under Window). */}
                  {cmd.group && cmd.group !== cmds[i - 1]?.group && (
                    <div className="menu-group-label">{cmd.group}</div>
                  )}
                  <MenuItem cmd={cmd} onRun={() => setOpen(null)} />
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
      {requests && (
        <div className="menu-root">
          <button
            className={`menu-title${requestsOpen ? ' open' : ''}`}
            title="Bug and feature requests, answered by the coding agent"
            onClick={() => {
              setOpen(null);
              useStore.getState().toggleResourceWindow('devNotes');
            }}
          >
            Requests
          </button>
        </div>
      )}
    </div>
  );
};
