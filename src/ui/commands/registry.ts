/**
 * Command registry (PU-T1) — the single source of truth for every invocable
 * app action. One command, many surfaces: the toolbar, menu bar (PU-T2),
 * right-click menus (PU-T3), and command palette (PU-T4) all render from the
 * **same** registry, so adding a feature is registering a command, not wiring
 * four UIs. Commands are pure descriptors over the store: `enabled`/`active`
 * read `AppState`, `run` dispatches against `store.getState()`.
 *
 * This augments — never replaces — the modeless contextual palette + direct
 * manipulation, which stay primary. Menus/palette are discoverability +
 * keyboard access over the same actions.
 */
import { canTakeOut, LOOK_ONLY_REASON } from '@state/lookOnly';
import type { AppState } from '@state/store';

/**
 * Top-level menu homes (the locked menu map; see PU-T2). The arrangement
 * follows the conventional BIM menu order (File, Edit, View, Design, Document,
 * Options, Window, Help) so users of other BIM tools find commands where they
 * expect them: Design holds every modelling tool (the former Draw + Model
 * menus), Document the annotation / paper-space commands, Options the
 * attribute tables (the former Resources menu).
 */
export type MenuId =
  | 'file'
  | 'edit'
  | 'view'
  | 'design'
  | 'document'
  | 'options'
  | 'window'
  | 'help';

export const MENU_ORDER: MenuId[] = [
  'file',
  'edit',
  'view',
  'design',
  'document',
  'options',
  'window',
  'help',
];

export const MENU_LABELS: Record<MenuId, string> = {
  file: 'File',
  edit: 'Edit',
  view: 'View',
  design: 'Design',
  document: 'Document',
  options: 'Options',
  window: 'Window',
  help: 'Help',
};

export interface Command {
  /** Stable, dotted id (e.g. `draw.polygon`) — used by every surface + shortcuts. */
  id: string;
  label: string;
  /**
   * The toolbar button's label where it differs by context (the Slab tool reads
   * "Region" inside a revolve editor, where it draws a lathe section). Menus and
   * the command palette keep `label`. Undefined = `label`.
   */
  contextLabel?: (s: AppState) => string | undefined;
  /** Inline-SVG icon key (PU-T9) — optional. */
  icon?: string;
  /** The toolbar button's icon where it differs by context, like `contextLabel`
   *  (the Slab tool shows the plain outline icon in a revolve editor). Undefined = `icon`. */
  contextIcon?: (s: AppState) => string | undefined;
  /** Keyboard shortcut, human form (e.g. `Ctrl+Z`); collisions checked in PU-T10. */
  shortcut?: string;
  /**
   * Which top-level menu this command lives in (its fixed home). Optional: a
   * command without one is reachable only from its other surfaces (toolbar,
   * shortcut, command palette) — e.g. Measure, whose menu entry duplicated the
   * toolbar button (dev note).
   */
  menu?: MenuId;
  /** Optional sub-group label, shown as a header above the run of commands that
   *  share it within a menu dropdown (e.g. "Viewport" under Window). */
  group?: string;
  /** Ordering hint within a menu/toolbar group (lower first). */
  order?: number;
  /** Longer description for tooltips / the command palette. */
  description?: string;
  /** Enabled predicate (default: always enabled). */
  enabled?: (s: AppState) => boolean;
  /** Why the command is off right now (shown as the menu item's tooltip while disabled). */
  disabledReason?: (s: AppState) => string | undefined;
  /** It carries the model out of the app (a file, another program): off in a look-only demo, see registerCommand. */
  takesOut?: boolean;
  /** Toggled/active predicate (drives highlight on toolbar + menu check). */
  active?: (s: AppState) => boolean;
  /**
   * Typed arguments (UI-101), name -> one-line description; a trailing `?`
   * on the name marks it optional. A command with arguments is filled by its
   * gesture (Navigator, rail) or run by id through the dev handle
   * (`window.__caddRun`, UI-106); the command palette lists only commands that
   * need no arguments.
   */
  params?: Record<string, string>;
  /**
   * Dispatch the action against the live store state. Commands with `params`
   * read them from `args`; the return value (a new id, a preview) goes back to
   * the caller of `__caddRun`.
   */
  run: (s: AppState, args?: CommandArgs) => unknown;
}

/** Arguments a command is run with (see {@link Command.params}). */
export type CommandArgs = Record<string, unknown>;

/** Whether a command needs arguments a bare invocation (palette, menu) cannot supply. */
export const needsArgs = (cmd: Command): boolean =>
  Object.keys(cmd.params ?? {}).some((name) => !name.endsWith('?'));

const registry = new Map<string, Command>();

/** Register a command (or replace one with the same id). Returns it for chaining. */
export const registerCommand = (cmd: Command): Command => {
  const c = cmd.takesOut ? gateTakesOut(cmd) : cmd;
  registry.set(c.id, c);
  return c;
};

/** The look-only rule (state/lookOnly.ts) ahead of the command's own `enabled`, for every surface alike. */
const gateTakesOut = (cmd: Command): Command => ({
  ...cmd,
  enabled: (s) => canTakeOut(s) && (cmd.enabled?.(s) ?? true),
  disabledReason: (s) => (canTakeOut(s) ? cmd.disabledReason?.(s) : LOOK_ONLY_REASON),
});

/** Register many commands at once. */
export const registerCommands = (cmds: Command[]): void => {
  for (const c of cmds) registerCommand(c);
};

export const getCommand = (id: string): Command | undefined => registry.get(id);

/** Every registered command, in stable insertion order. */
export const allCommands = (): Command[] => [...registry.values()];

/** Commands homed in a given menu, sorted by `order` then label. */
export const commandsInMenu = (menu: MenuId): Command[] =>
  allCommands()
    .filter((c) => c.menu === menu)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.label.localeCompare(b.label));

/** Helper: read whether a command is currently enabled (default true). */
export const isEnabled = (cmd: Command, s: AppState): boolean => cmd.enabled?.(s) ?? true;

/** Helper: read whether a command is currently active/toggled (default false). */
export const isActive = (cmd: Command, s: AppState): boolean => cmd.active?.(s) ?? false;
