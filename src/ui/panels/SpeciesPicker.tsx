/**
 * The species picker of the Plant cards: a compact select-like button, opening
 * a list with a search field over common and botanical names. The arrow keys
 * walk the list, Enter takes the marked row, Escape closes it.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { plantSpecies, searchSpecies } from '@core/index';
import { Icon } from '../Icon';
import './sectionProfiles.css';
import './speciesPicker.css';

/** Width of the open list (px; matches `.sp-picker-menu`). */
const MENU_WIDTH = 240;
const MENU_HEIGHT = 300;

/** `bare`: the button alone, for a table cell. */
export const SpeciesPicker = ({ value, mixed = false, bare = false, onChange }: { value: string | null; mixed?: boolean; bare?: boolean; onChange: (id: string) => void }) => {
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const [query, setQuery] = useState('');
  const [marked, setMarked] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const open = at !== null;
  const found = useMemo(() => (open ? searchSpecies(query) : []), [open, query]);
  const close = () => setAt(null);
  const toggle = () => {
    if (open) return close();
    const r = btn.current?.getBoundingClientRect();
    setQuery('');
    setMarked(Math.max(0, searchSpecies('').findIndex((s) => s.id === value)));
    // Opens upward when the window ends below it.
    const below = (r?.bottom ?? 0) + 2;
    setAt({
      top: below + MENU_HEIGHT > window.innerHeight ? Math.max(4, (r?.top ?? 0) - MENU_HEIGHT - 2) : below,
      left: Math.max(4, Math.min(r?.left ?? 0, window.innerWidth - MENU_WIDTH - 4)),
    });
  };
  const take = (id: string | undefined) => {
    if (!id) return;
    close();
    onChange(id);
    btn.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (!(e.target instanceof Node) || !root.current?.contains(e.target)) close();
    };
    document.addEventListener('mousedown', outside);
    window.addEventListener('scroll', outside, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', outside);
      window.removeEventListener('scroll', outside, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);
  useEffect(() => {
    list.current?.querySelector('.sp-row.marked')?.scrollIntoView?.({ block: 'nearest' });
  }, [marked, open]);

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setMarked((i) => Math.max(0, Math.min(found.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1))));
    } else if (e.key === 'Enter') {
      // Without this the same key press lands on the button the focus goes back to, and opens the list again.
      e.preventDefault();
      take(found[marked]?.id);
    } else if (e.key === 'Escape') close();
    else return;
    e.stopPropagation();
  };

  const current = mixed ? 'Mixed' : value ? plantSpecies(value)?.common ?? value : '';
  return (
    <div className="settings-field sp-picker" ref={root}>
      {!bare && <span>Species</span>}
      <button
        type="button"
        className="sp-picker-btn"
        aria-label="Species"
        aria-haspopup="listbox"
        aria-expanded={open}
        title={mixed ? undefined : plantSpecies(value ?? undefined)?.botanical || undefined}
        ref={btn}
        onClick={toggle}
      >
        <span className="sp-picker-name">{current}</span>
        <Icon name="caretDown" size={12} />
      </button>
      {at && (
        <div className="sp-picker-menu species-menu" style={{ position: 'fixed', top: at.top, left: at.left, right: 'auto', width: MENU_WIDTH, maxHeight: MENU_HEIGHT }} onKeyDown={onKeyDown}>
          <input
            type="text"
            aria-label="Search species"
            placeholder="Search"
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setMarked(0);
            }}
          />
          <div className="species-list" role="listbox" aria-label="Species list" ref={list}>
            {found.map((s, i) => (
              <button
                key={s.id}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={!mixed && s.id === value}
                className={`sp-row${!mixed && s.id === value ? ' active' : ''}${i === marked ? ' marked' : ''}`}
                onClick={() => take(s.id)}
              >
                <span className="species-names">
                  <span className="sp-row-name">{s.common}</span>
                  {s.botanical && <span className="species-botanical">{s.botanical}</span>}
                </span>
              </button>
            ))}
            {found.length === 0 && <p className="muted small species-none">No species found</p>}
          </div>
        </div>
      )}
    </div>
  );
};
