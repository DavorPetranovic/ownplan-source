/**
 * The profile picker (v82) the Beam and Column cards use, and later any tool
 * that takes a section profile: a compact select-like button showing the
 * picked profile's outline and name, opening a list of the model's profiles
 * with their outlines and sizes. "Edit profiles…" under the list opens the
 * Profiles window on the picked one.
 *
 * `value` null (or an id the model no longer has) is the default profile, the
 * same fallback the member itself draws with.
 */
import { useEffect, useRef, useState } from 'react';
import { useStore } from '@state/store';
import { DEFAULT_SECTION_PROFILE_ID, resolveSectionProfile, sectionSizeLabel, type Id } from '@core/index';
import { Icon } from '../Icon';
import { ProfileThumb } from './profileSvg';
import './sectionProfiles.css';

/** Width of the open list (px; matches `.sp-picker-menu`). */
const MENU_WIDTH = 240;

export const ProfilePicker = ({
  label = 'Profile',
  value,
  mixed = false,
  onChange,
}: {
  label?: string;
  value: Id | null | undefined;
  /** Several members with different profiles: the button says so and no row is marked. */
  mixed?: boolean;
  /** The picked id; the default profile reports null (stored as absent). */
  onChange: (id: Id | null) => void;
}) => {
  const model = useStore((s) => s.model);
  const openSectionProfiles = useStore((s) => s.openSectionProfiles);
  const [open, setOpen] = useState(false);
  // Where the list opens, in viewport pixels. The list floats (fixed) because
  // the Properties column is narrower than the list and clips its overflow.
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const toggle = (): void => {
    if (open) return setOpen(false);
    const r = btn.current?.getBoundingClientRect();
    if (r) setAt({ top: r.bottom + 2, left: Math.max(4, Math.min(r.left, window.innerWidth - MENU_WIDTH - 4)) });
    setOpen(true);
  };
  const current = resolveSectionProfile(model, value ?? null);
  const list = Object.values(model.sectionProfiles ?? {});

  // A click anywhere else, or Escape, closes the list.
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    // A fixed list would drift from its button: scrolling or resizing closes it.
    const away = (e: Event) => {
      if (root.current && e.target instanceof Node && root.current.contains(e.target)) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key, true);
    window.addEventListener('scroll', away, true);
    window.addEventListener('resize', away);
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key, true);
      window.removeEventListener('scroll', away, true);
      window.removeEventListener('resize', away);
    };
  }, [open]);

  return (
    <div className="settings-field sp-picker" ref={root}>
      <span>{label}</span>
      <button
        type="button"
        className="sp-picker-btn"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={mixed ? 'Different profiles' : `${current.name}${sectionSizeLabel(current) ? `, ${sectionSizeLabel(current)}` : ''}`}
        ref={btn}
        onClick={toggle}
      >
        {!mixed && <ProfileThumb profile={current} size={16} />}
        <span className="sp-picker-name">{mixed ? 'Mixed' : current.name}</span>
        <Icon name="caretDown" size={12} />
      </button>
      {open && (
        <div
          className="sp-picker-menu"
          role="listbox"
          aria-label={`${label} list`}
          style={at ? { position: 'fixed', top: at.top, left: at.left, right: 'auto', width: MENU_WIDTH } : undefined}
        >
          {list.map((p) => (
            <button
              key={p.id}
              type="button"
              role="option"
              aria-selected={!mixed && p.id === current.id}
              className={`sp-row${!mixed && p.id === current.id ? ' active' : ''}`}
              onClick={() => {
                onChange(p.id === DEFAULT_SECTION_PROFILE_ID ? null : p.id);
                setOpen(false);
              }}
            >
              <ProfileThumb profile={p} />
              <span className="sp-row-name">{p.name}</span>
              <span className="sp-row-size">{sectionSizeLabel(p)}</span>
            </button>
          ))}
          <button
            type="button"
            className="settings-subaction sp-picker-edit"
            onClick={() => {
              setOpen(false);
              openSectionProfiles(current.id);
            }}
          >
            Edit profiles…
          </button>
        </div>
      )}
    </div>
  );
};
