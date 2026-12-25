/**
 * A text input for a name-based variable formula (v53/v54) with **name
 * autocomplete** (sibling variables, global parameters, functions). Locally
 * controlled — it commits on blur / Enter, so the caller keeps its
 * uncontrolled-on-commit pattern. Names with spaces insert bracketed
 * (`[Corner radius]`); functions insert with an open paren.
 */
import { useEffect, useRef, useState } from 'react';

export interface FormulaCandidate {
  name: string;
  kind: 'var' | 'param' | 'fn';
}

/** The token being typed at the caret: a bracketed name, or a bare identifier. */
export const tokenAt = (text: string, caret: number): { start: number; end: number; partial: string; bracket: boolean } => {
  const before = text.slice(0, caret);
  const lb = before.lastIndexOf('[');
  const rb = before.lastIndexOf(']');
  if (lb > rb) return { start: lb + 1, end: caret, partial: before.slice(lb + 1), bracket: true };
  let i = caret;
  while (i > 0 && /[A-Za-z0-9_]/.test(text[i - 1])) i--;
  return { start: i, end: caret, partial: text.slice(i, caret), bracket: false };
};

const isBareName = (s: string): boolean => /^[A-Za-z_][A-Za-z0-9_]*$/.test(s);

/**
 * Replace the token at `caret` with a chosen candidate — functions insert with
 * an open paren, names with spaces insert bracketed, a name typed inside an open
 * `[` just closes the bracket. Returns the new text + caret. Pure (testable).
 */
export const insertCandidate = (
  text: string,
  caret: number,
  c: FormulaCandidate,
): { text: string; caret: number } => {
  const { start, end, bracket } = tokenAt(text, caret);
  let insert: string;
  if (c.kind === 'fn') insert = `${c.name}(`;
  else if (bracket) insert = `${c.name}]`;
  else insert = isBareName(c.name) ? c.name : `[${c.name}]`;
  return { text: text.slice(0, start) + insert + text.slice(end), caret: start + insert.length };
};

const KIND_LABEL: Record<FormulaCandidate['kind'], string> = { var: 'variable', param: 'parameter', fn: 'function' };

export const FormulaInput = ({
  initial,
  placeholder,
  candidates,
  onCommit,
}: {
  initial: string;
  placeholder?: string;
  candidates: FormulaCandidate[];
  onCommit: (value: string) => void;
}) => {
  const ref = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(initial);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [matches, setMatches] = useState<FormulaCandidate[]>([]);
  // Caret to restore after an insertion (setSelectionRange must run post-render).
  const pendingCaret = useRef<number | null>(null);

  // Re-seed if the committed value changed under us (e.g. another edit).
  useEffect(() => setText(initial), [initial]);

  useEffect(() => {
    if (pendingCaret.current != null && ref.current) {
      ref.current.setSelectionRange(pendingCaret.current, pendingCaret.current);
      pendingCaret.current = null;
    }
  });

  const refresh = (value: string, caret: number) => {
    const { partial } = tokenAt(value, caret);
    if (!partial) { setOpen(false); return; }
    const p = partial.toLowerCase();
    const hits = candidates
      .filter((c) => c.name.toLowerCase().includes(p))
      .sort((a, b) => Number(b.name.toLowerCase().startsWith(p)) - Number(a.name.toLowerCase().startsWith(p)))
      .slice(0, 8);
    setMatches(hits);
    setActive(0);
    setOpen(hits.length > 0);
  };

  const choose = (c: FormulaCandidate) => {
    const el = ref.current;
    const caret = el ? el.selectionStart ?? text.length : text.length;
    const next = insertCandidate(text, caret, c);
    setText(next.text);
    pendingCaret.current = next.caret;
    setOpen(false);
    // Keep focus for continued typing.
    requestAnimationFrame(() => ref.current?.focus());
  };

  return (
    <span className="formula-input">
      <input
        ref={ref}
        type="text"
        value={text}
        placeholder={placeholder}
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => { setText(e.target.value); refresh(e.target.value, e.target.selectionStart ?? e.target.value.length); }}
        onFocus={(e) => refresh(e.target.value, e.target.selectionStart ?? e.target.value.length)}
        onKeyDown={(e) => {
          if (open && matches.length) {
            if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => (a + 1) % matches.length); return; }
            if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => (a - 1 + matches.length) % matches.length); return; }
            if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choose(matches[active]); return; }
            if (e.key === 'Escape') { e.preventDefault(); setOpen(false); return; }
          }
          if (e.key === 'Enter') e.currentTarget.blur(); // commit
        }}
        onBlur={() => { setOpen(false); if (text !== initial) onCommit(text); }}
      />
      {open && (
        <ul className="formula-suggest" role="listbox">
          {matches.map((c, i) => (
            <li
              key={`${c.kind}:${c.name}`}
              role="option"
              aria-selected={i === active}
              className={i === active ? 'active' : undefined}
              // mousedown (not click) fires before the input's blur, so the pick lands.
              onMouseDown={(e) => { e.preventDefault(); choose(c); }}
              onMouseEnter={() => setActive(i)}
            >
              <span className="formula-suggest-name">{c.name}</span>
              <span className="formula-suggest-kind">{KIND_LABEL[c.kind]}</span>
            </li>
          ))}
        </ul>
      )}
    </span>
  );
};
