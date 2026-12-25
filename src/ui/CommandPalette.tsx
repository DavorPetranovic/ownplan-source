/**
 * Command palette (PU-T4): Ctrl/⌘-P opens a fuzzy search over every registered
 * command; Enter runs the highlighted match; shortcuts are shown. It is guarded
 * so it never hijacks an active HUD's keyboard (a draw/move/dimension command
 * owns the keyboard while running — see DrawControls) and never opens while
 * typing in a field. Disabled commands are shown but cannot be run.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '@state/store';
import { drawOwnsKeys } from '@state/drawRepeat';
import { allCommands, isEnabled, needsArgs, type Command } from '@ui/commands';

/** True when some HUD/command owns the keyboard, so the palette must stand down. */
const keyboardOwned = (): boolean => {
  const s = useStore.getState();
  return Boolean(
    drawOwnsKeys(s.draw) || s.measure || s.crop || s.setOrigin || s.rotateRef || s.contour || s.spot ||
      s.move || s.split || s.pushpull || s.moveDim || s.reassign || s.jog || s.annoDim,
  );
};

/** Subsequence fuzzy match: every char of `q` appears in order in `text`. Returns a score (lower = better) or -1. */
const fuzzyScore = (q: string, text: string): number => {
  if (!q) return 0;
  const t = text.toLowerCase();
  let ti = 0;
  let score = 0;
  let lastHit = -1;
  for (const ch of q.toLowerCase()) {
    const hit = t.indexOf(ch, ti);
    if (hit < 0) return -1;
    score += hit - lastHit; // reward contiguous / early matches
    lastHit = hit;
    ti = hit + 1;
  }
  return score;
};

export const CommandPalette = () => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  // Ctrl/⌘-P toggles the palette (guarded against active HUDs + text fields).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'p' || e.key === 'P')) {
        const el = document.activeElement;
        const typing = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
        if (typing || keyboardOwned()) return; // let the field / HUD keep the key
        e.preventDefault();
        setOpen((o) => !o);
        setQuery('');
        setIndex(0);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  const results = useMemo(() => {
    if (!open) return [];
    const scored = allCommands()
      .filter((cmd) => !needsArgs(cmd))
      .map((cmd) => ({ cmd, score: fuzzyScore(query.trim(), `${cmd.label} ${cmd.id}`) }))
      .filter((r) => r.score >= 0)
      .sort((a, b) => a.score - b.score || a.cmd.label.localeCompare(b.cmd.label));
    return scored.map((r) => r.cmd);
  }, [open, query]);

  if (!open) return null;

  const run = (cmd: Command) => {
    const s = useStore.getState();
    if (!isEnabled(cmd, s)) return;
    cmd.run(s);
    setOpen(false);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      setOpen(false);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setIndex((i) => Math.min(i + 1, results.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const cmd = results[index];
      if (cmd) run(cmd);
    }
  };

  const state = useStore.getState();

  return (
    <div className="cmd-palette-backdrop" onPointerDown={() => setOpen(false)}>
      <div className="cmd-palette" onPointerDown={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          className="cmd-palette-input"
          placeholder="Run a command…"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
          }}
          onKeyDown={onKeyDown}
        />
        <div className="cmd-palette-list">
          {results.length === 0 && <div className="cmd-palette-empty">No matching command</div>}
          {results.map((cmd, i) => {
            const enabled = isEnabled(cmd, state);
            return (
              <button
                key={cmd.id}
                className={`cmd-palette-item${i === index ? ' selected' : ''}`}
                disabled={!enabled}
                onPointerEnter={() => setIndex(i)}
                onClick={() => run(cmd)}
              >
                <span className="cmd-palette-item-label">{cmd.label}</span>
                {cmd.shortcut && <span className="cmd-palette-item-shortcut">{cmd.shortcut}</span>}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
