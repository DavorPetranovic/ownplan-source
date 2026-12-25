/**
 * A draggable + resizable floating palette shell. Opened from the Navigator's
 * per-section cog (Spaces / Levels / Views), it gives each entity type its own
 * settings popup without crowding the right-hand inspector. The chrome — header
 * with title + close, body, bottom-right resize grip — is shared here; callers
 * supply only the body content.
 *
 * Position + size persist to localStorage (one key per palette) so each reopens
 * exactly where it was left, matching the "arrange once, keep it" convention used
 * by the collapsible side-panel sections.
 */
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
} from 'react';

/** A target that takes typed text: Escape there belongs to the field, not the palette. */
const isTextEntry = (t: EventTarget | null): boolean => {
  if (!(t instanceof HTMLElement)) return false;
  if (t.isContentEditable) return true;
  if (t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return true;
  if (t instanceof HTMLInputElement) {
    return !['button', 'checkbox', 'radio', 'range', 'color', 'submit', 'reset', 'file'].includes(t.type);
  }
  return false;
};

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface FloatingPaletteProps {
  title: string;
  /** localStorage key the palette's rect persists under. */
  storageKey: string;
  defaultRect: Rect;
  minW?: number;
  minH?: number;
  onClose: () => void;
  children: ReactNode;
}

const loadRect = (key: string, def: Rect, minW: number, minH: number): Rect => {
  try {
    const r = JSON.parse(localStorage.getItem(key) ?? '');
    if (r && typeof r.x === 'number' && typeof r.y === 'number') {
      return { x: r.x, y: r.y, w: Math.max(minW, r.w ?? def.w), h: Math.max(minH, r.h ?? def.h) };
    }
  } catch {
    /* no saved rect */
  }
  return { ...def };
};
const saveRect = (key: string, r: Rect): void => {
  try {
    localStorage.setItem(key, JSON.stringify(r));
  } catch {
    /* storage unavailable */
  }
};

export const FloatingPalette = ({
  title,
  storageKey,
  defaultRect,
  minW = 200,
  minH = 180,
  onClose,
  children,
}: FloatingPaletteProps) => {
  const [rect, setRect] = useState<Rect>(() => loadRect(storageKey, defaultRect, minW, minH));
  const rootRef = useRef<HTMLDivElement>(null);

  // A palette takes the keyboard focus when it opens (unless a field outside it
  // is being typed in), so Escape right after opening closes it. A click on the
  // canvas moves the focus out again, and Escape there keeps its usual meaning.
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const active = document.activeElement;
    if (active && active !== document.body && !el.contains(active) && isTextEntry(active)) return;
    el.focus({ preventScroll: true });
  }, []);

  // Escape closes the palette while the focus is inside it. It is stopped here,
  // so the app's global Escape (cancel the command, clear the selection) does
  // not also run. An open menu inside the palette closes first (its capture
  // listener stops the key before it reaches the palette).
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    if (isTextEntry(e.target)) return;
    e.stopPropagation();
    e.preventDefault();
    onClose();
  };
  const drag = useRef<{ x: number; y: number; w: number; h: number; px: number; py: number; mode: 'move' | 'resize' } | null>(null);

  const onPointerDown = (mode: 'move' | 'resize') => (e: ReactPointerEvent) => {
    e.preventDefault();
    drag.current = { x: rect.x, y: rect.y, w: rect.w, h: rect.h, px: e.clientX, py: e.clientY, mode };
    const onMove = (ev: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      const dx = ev.clientX - d.px;
      const dy = ev.clientY - d.py;
      setRect(
        d.mode === 'move'
          ? { ...rect, x: d.x + dx, y: d.y + dy }
          : { x: d.x, y: d.y, w: Math.max(minW, d.w + dx), h: Math.max(minH, d.h + dy) },
      );
    };
    const onUp = () => {
      drag.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setRect((r) => {
        saveRect(storageKey, r);
        return r;
      });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  return (
    <div
      ref={rootRef}
      className="float-palette"
      role="dialog"
      aria-label={title}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
    >
      <div className="float-palette-head" onPointerDown={onPointerDown('move')}>
        <span className="float-palette-title">{title}</span>
        <button
          type="button"
          aria-label="Close"
          className="float-palette-close"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={onClose}
          title="Close"
        >
          ×
        </button>
      </div>
      <div className="float-palette-body">{children}</div>
      <div className="float-palette-resize" onPointerDown={onPointerDown('resize')} title="Drag to resize" />
    </div>
  );
};
