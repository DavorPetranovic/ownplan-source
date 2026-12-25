/**
 * A small fixed-position popover for the Navigator's menus (+ New, value
 * pickers, the context menu, delete confirms). It opens under its anchor (or
 * at a point), stays inside the window, and closes on a press outside (pointerdown or mousedown, unless
 * `keepOpenOn` accepts the target) or Escape; Escape is kept from reaching the app's global handler, so closing a
 * menu never also clears the canvas selection.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { NavIcon } from './navIcons';
import type { NavIconName } from './navModel';

/** Where a popover opens: under an element's box, or at a point (a right-click). */
export type PopAnchor = { x: number; y: number } | { rect: DOMRect };

export const anchorOf = (el: Element): PopAnchor => ({ rect: el.getBoundingClientRect() });

export const Popover = ({
  anchor,
  onClose,
  children,
  label,
  keepOpenOn,
}: {
  anchor: PopAnchor;
  onClose: () => void;
  children: ReactNode;
  label?: string;
  /** A press outside the popover on a target this accepts leaves it open. */
  keepOpenOn?: (target: Element) => boolean;
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const keepRef = useRef(keepOpenOn);
  keepRef.current = keepOpenOn;
  const start = 'rect' in anchor ? { x: anchor.rect.left, y: anchor.rect.bottom + 2 } : anchor;
  const [pos, setPos] = useState(start);

  // Keep the popover inside the window once its size is known.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const x = Math.max(4, Math.min(start.x, window.innerWidth - r.width - 4));
    const top = ('rect' in anchor ? anchor.rect.top : start.y) - r.height - 2;
    const below = start.y + r.height <= window.innerHeight - 4;
    const y = below ? start.y : Math.max(4, top);
    if (x !== pos.x || y !== pos.y) setPos({ x, y });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // Chrome sends no mousedown for a press on a disabled button, but it does
    // send pointerdown, so both close the popover (whichever comes first wins;
    // the second finds it already closing and does nothing new).
    let closed = false;
    const down = (e: Event) => {
      if (closed) return;
      const t = e.target as Node;
      if (!ref.current || ref.current.contains(t)) return;
      if (t instanceof Element && keepRef.current?.(t)) return;
      closed = true;
      onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      e.preventDefault();
      onClose();
    };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('mousedown', down, true);
    window.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('mousedown', down, true);
      window.removeEventListener('keydown', key, true);
    };
  }, [onClose]);

  return (
    <div ref={ref} className="dn-pop" role="menu" aria-label={label} style={{ left: pos.x, top: pos.y }}>
      {children}
    </div>
  );
};

/** One menu line: optional check column, label, disabled or danger state. */
export const MenuItem = ({
  label,
  onClick,
  checked,
  disabled,
  danger,
  title,
  icon,
  datum,
}: {
  label: string;
  onClick: () => void;
  checked?: boolean;
  disabled?: boolean;
  danger?: boolean;
  title?: string;
  icon?: NavIconName;
  datum?: string;
}) => (
  <button
    type="button"
    role="menuitem"
    className={`dn-mi${checked ? ' on' : ''}${danger ? ' danger' : ''}`}
    disabled={disabled}
    title={title}
    onClick={onClick}
  >
    {checked !== undefined && <span className="ck">{checked ? <NavIcon name="check" size={13} /> : null}</span>}
    {icon && <NavIcon name={icon} size={14} />}
    <span className="dn-name">{label}</span>
    {datum && <span className="dn-datum">{datum}</span>}
  </button>
);

export const MenuSep = () => <div className="dn-sep" />;
