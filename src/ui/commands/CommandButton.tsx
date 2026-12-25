/**
 * A toolbar/menu button rendered from a {@link Command} (PU-T1). It subscribes
 * precisely to the command's derived `enabled`/`active` booleans (so it only
 * re-renders when its own state flips) and dispatches `run` against the live
 * store snapshot. The same descriptor renders here, in the menu bar, and in the
 * command palette.
 */
import { useStore } from '@state/store';
import { Icon } from '@ui/Icon';
import { getCommand, isActive, isEnabled, type Command } from './registry';

const tooltip = (cmd: Command): string =>
  cmd.description
    ? cmd.shortcut
      ? `${cmd.description} (${cmd.shortcut})`
      : cmd.description
    : cmd.shortcut
      ? `${cmd.label} (${cmd.shortcut})`
      : cmd.label;

export const CommandButton = ({ commandId, className = 'tool-btn' }: { commandId: string; className?: string }) => {
  const cmd = getCommand(commandId);
  const enabled = useStore((s) => (cmd ? isEnabled(cmd, s) : false));
  const active = useStore((s) => (cmd ? isActive(cmd, s) : false));
  const reason = useStore((s) => (cmd && !enabled ? cmd.disabledReason?.(s) : undefined));
  const contextLabel = useStore((s) => cmd?.contextLabel?.(s));
  const contextIcon = useStore((s) => cmd?.contextIcon?.(s));
  if (!cmd) return null;
  return (
    <button
      className={`${className}${active ? ' active' : ''}`}
      // A pointer click lets go of focus once it has run the command. The press
      // still takes focus first, so a field being edited loses focus and commits
      // (and keys go back to the canvas); a button left focused would show its
      // keyboard focus ring at the next key (Esc, Shift) after the tool ended,
      // which reads as the tool still on. A keyboard press (detail 0) keeps focus.
      onClick={(e) => {
        if (e.detail > 0) e.currentTarget.blur();
        cmd.run(useStore.getState());
      }}
      disabled={!enabled}
      title={reason ?? tooltip(cmd)}
    >
      {(contextIcon ?? cmd.icon) && <Icon name={contextIcon ?? cmd.icon} />}
      <span>{contextLabel ?? cmd.label}</span>
    </button>
  );
};
