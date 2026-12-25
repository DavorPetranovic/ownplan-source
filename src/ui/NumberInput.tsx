import { useRef, useState, type InputHTMLAttributes } from 'react';

type NativeProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'defaultValue' | 'onChange'>;

export interface NumberInputProps extends NativeProps {
  /** The committed value shown while the field is not being edited; null shows an empty field (and the placeholder). */
  value: number | null;
  /**
   * The unrounded stored value, when `value` is rounded for display. The commit is
   * skipped only when the typed number equals the stored value, so 12 can replace a
   * stored 12.4 that the field shows as 12.
   */
  exact?: number | null;
  /** Called once per edit, on Enter or blur, with the typed number when it differs from the stored value. */
  onCommit: (v: number) => void;
  /** Several elements with different values (`value` is null): clearing what was typed is an edit too. */
  mixed?: boolean;
  /** Called when the field is committed empty. Without it an empty field reverts to `value`. */
  onCommitEmpty?: () => void;
  /** Called on every keystroke whose draft parses to a finite number (a live preview); the commit still comes on Enter or blur. */
  onDraft?: (v: number) => void;
}

/**
 * A numeric field that commits on Enter or blur and reverts on Escape (gap G33).
 * Typing keeps a local draft, so "2400" is one edit: one store action, one undo
 * step and one rebuild, instead of one for each of 2, 24, 240 and 2400. Text that
 * does not parse to a finite number reverts to `value` without committing.
 */
export const NumberInput = ({ value, exact, mixed = false, onCommit, onCommitEmpty, onDraft, onKeyDown, onBlur, ...rest }: NumberInputProps) => {
  const [draft, setDraftState] = useState<string | null>(null);
  // The ref reads the latest draft inside the same event (Enter, then the blur it may cause).
  const draftRef = useRef<string | null>(null);
  const setDraft = (d: string | null) => {
    draftRef.current = d;
    setDraftState(d);
  };

  const commit = () => {
    const d = draftRef.current;
    if (d === null) return;
    setDraft(null);
    const text = d.trim();
    if (text === '') {
      if (onCommitEmpty && (value !== null || mixed)) onCommitEmpty();
      return;
    }
    const n = Number(text);
    if (!Number.isFinite(n) || n === (exact === undefined ? value : exact)) return;
    onCommit(n);
  };

  return (
    <input
      {...rest}
      type="number"
      value={draft ?? (value === null ? '' : String(value))}
      onChange={(e) => {
        setDraft(e.target.value);
        const t = e.target.value.trim();
        const n = Number(t);
        if (onDraft && t !== '' && Number.isFinite(n)) onDraft(n);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
        else if (e.key === 'Escape' && draftRef.current !== null) {
          setDraft(null);
          e.stopPropagation();
          e.currentTarget.blur();
        }
        onKeyDown?.(e);
      }}
      onBlur={(e) => {
        commit();
        onBlur?.(e);
      }}
    />
  );
};
