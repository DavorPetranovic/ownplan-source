/**
 * A side-panel section with a clickable header that collapses/expands its body.
 *
 * Collapse state **persists per user** to localStorage (PU-T7 — "power users
 * arrange once and keep it"): the layout survives reload. Keyed by the section
 * title (stable + unique across panels); falls back to `defaultOpen` when no
 * stored preference exists or storage is unavailable.
 */

import { useEffect, useState, type ReactNode } from 'react';

interface CollapsibleSectionProps {
  title: string;
  defaultOpen?: boolean;
  children: ReactNode;
}

const KEY = (title: string) => `cadd.panel.${title}`;

const readOpen = (title: string, fallback: boolean): boolean => {
  try {
    const v = localStorage.getItem(KEY(title));
    return v === null ? fallback : v === '1';
  } catch {
    return fallback;
  }
};

export const CollapsibleSection = ({
  title,
  defaultOpen = true,
  children,
}: CollapsibleSectionProps) => {
  const [open, setOpen] = useState(() => readOpen(title, defaultOpen));

  useEffect(() => {
    try {
      localStorage.setItem(KEY(title), open ? '1' : '0');
    } catch {
      // Storage unavailable (private mode / SSR) — keep the in-memory state only.
    }
  }, [title, open]);

  return (
    <section className="panel-section">
      <button
        type="button"
        className="panel-section-header"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="panel-section-caret" aria-hidden>
          {open ? '▾' : '▸'}
        </span>
        <span className="panel-section-title">{title}</span>
      </button>
      {open && <div className="panel-section-body">{children}</div>}
    </section>
  );
};
