/**
 * One input box of a running Add vertex or Divide, drawn on the canvas over
 * the edge (SplitBoxes places it). A distance box shows the distance (mm) from
 * the new vertex to one end of the edge and follows the cursor until a box is
 * typed in; typing sets the vertex from that end, and the other box follows.
 * Divide's box holds the number of parts. The store names the focused box, so
 * Tab (the app key handler) moves focus across the canvas's own React root.
 *
 * `CanvasBoxInput` is the box itself (look, focus, typing), shared with the
 * push/pull distance box (PushPullBox.tsx).
 */
import { useEffect, useRef, useState } from 'react';
import { useStore } from '@state/store';
import type { SplitBox } from '@state/slices/split';

/** The accessible name of each box. */
export const SPLIT_BOX_LABEL: Record<SplitBox, string> = {
  start: 'Distance to start',
  end: 'Distance to end',
  parts: 'Number of parts',
};

const shown = (box: SplitBox, value: number): string =>
  !Number.isFinite(value) ? '' : box === 'parts' ? String(value) : String(Math.round(value));

/**
 * A typed text as a number, read the way the palette fields read it
 * ('1500mm' is 1500). An empty box is null (the vertex goes back to the
 * cursor); text with no number is NaN, which Enter refuses.
 */
export const typedSplitValue = (text: string): number | null => {
  const t = text.trim();
  if (!t) return null;
  const n = parseFloat(t);
  return Number.isFinite(n) ? n : NaN;
};

/**
 * A box sits in the canvas's event source (drei Html mounts into it), so a
 * press, move or click on it would reach the canvas handlers as a pick at a
 * wrong point. The box keeps them.
 */
const keep = (e: { stopPropagation: () => void }) => e.stopPropagation();
const KEEP_POINTER = {
  onPointerDown: keep,
  onPointerMove: keep,
  onPointerUp: keep,
  onClick: keep,
  onDoubleClick: keep,
  onContextMenu: keep,
} as const;

export interface CanvasBoxInputProps {
  label: string;
  /** The live value as text, shown until the box is typed in. */
  text: string;
  /** The store names this box as focused: it takes the keyboard. */
  focused: boolean;
  /** Drop the typed text and show the live value again. */
  reset: boolean;
  inputMode: 'numeric' | 'decimal';
  /** Keep the live value selected while focused and untyped, so typing replaces it. */
  keepSelected?: boolean;
  onText: (text: string) => void;
  onFocusChange: (on: boolean) => void;
}

/** The box on the canvas: one look and one way of typing for every command that shows one. */
export const CanvasBoxInput = ({ label, text, focused, reset, inputMode, keepSelected, onText, onFocusChange }: CanvasBoxInputProps) => {
  const ref = useRef<HTMLInputElement>(null);
  // The text while typing; null shows the live value.
  const [draft, setDraft] = useState<string | null>(null);

  useEffect(() => {
    if (reset) setDraft(null);
  }, [reset]);

  useEffect(() => {
    const el = ref.current;
    if (focused && el && document.activeElement !== el) {
      // The canvas container scrolls when a child takes focus: keep the plan still.
      el.focus({ preventScroll: true });
      el.select();
    }
  }, [focused]);

  useEffect(() => {
    const el = ref.current;
    if (keepSelected && draft === null && el && document.activeElement === el) el.select();
  }, [keepSelected, draft, text]);

  return (
    <input
      ref={ref}
      {...KEEP_POINTER}
      className="split-box"
      type="text"
      inputMode={inputMode}
      aria-label={label}
      value={draft ?? text}
      onFocus={(e) => {
        onFocusChange(true);
        e.currentTarget.select();
      }}
      onBlur={() => onFocusChange(false)}
      onChange={(e) => {
        setDraft(e.target.value);
        onText(e.target.value);
      }}
    />
  );
};

export const SplitBoxField = ({ box, value }: { box: SplitBox; value: number }) => {
  const focused = useStore((s) => s.split?.focus === box);
  // Another distance box holds the typed value: this one shows the remainder.
  const typedElsewhere = useStore((s) => box !== 'parts' && !!s.split?.keyboard && s.split.fromEnd !== box);
  const setSplitBox = useStore((s) => s.setSplitBox);
  const setDivideParts = useStore((s) => s.setDivideParts);
  const focusSplitBox = useStore((s) => s.focusSplitBox);

  const onText = (text: string) => {
    const n = typedSplitValue(text);
    if (box === 'parts') setDivideParts(n ?? NaN);
    else setSplitBox(box, n);
  };

  return (
    <CanvasBoxInput
      label={SPLIT_BOX_LABEL[box]}
      text={shown(box, value)}
      focused={focused}
      reset={!focused || typedElsewhere}
      inputMode={box === 'parts' ? 'numeric' : 'decimal'}
      onText={onText}
      onFocusChange={(on) => focusSplitBox(box, on)}
    />
  );
};
