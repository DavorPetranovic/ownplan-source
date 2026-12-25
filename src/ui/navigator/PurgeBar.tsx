/**
 * The Purge confirm of the Unused lens, drawn inline in the lens toolbar row
 * (round 9). A floating popover above the button covered the Navigator header
 * (Lens, Tabs, Tree) and one below covered the Unused rows; an inline bar
 * covers neither: it takes its own line in the toolbar and pushes the list
 * down. The Purge... button toggles it; Escape or a press outside closes it,
 * except a press on an In Purge tick (`keepOpenOn`), so the live count follows
 * the ticks while it is open.
 */
import { useEffect, useRef, type RefObject } from 'react';

export const PurgeBar = ({
  summary,
  onPurge,
  onClose,
  toggleRef,
  keepOpenOn,
}: {
  /** "Remove 2 views and 1 preset", or null when nothing is ticked. */
  summary: string | null;
  onPurge: () => void;
  onClose: () => void;
  /** The button that opened the bar: a press on it toggles, so it is not "outside". */
  toggleRef: RefObject<HTMLElement | null>;
  keepOpenOn?: (target: Element) => boolean;
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const keepRef = useRef(keepOpenOn);
  keepRef.current = keepOpenOn;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const down = (e: globalThis.MouseEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || toggleRef.current?.contains(t)) return;
      if (t instanceof Element && keepRef.current?.(t)) return;
      closeRef.current();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      e.preventDefault();
      closeRef.current();
    };
    document.addEventListener('mousedown', down, true);
    window.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('mousedown', down, true);
      window.removeEventListener('keydown', key, true);
    };
  }, [toggleRef]);

  return (
    <div ref={ref} className="dn-purge" role="group" aria-label="Purge">
      {summary ? (
        <>
          <span className="dn-name">{summary}</span>
          <button type="button" className="dn-btn xs primary" onClick={onPurge}>
            Purge
          </button>
        </>
      ) : (
        <span className="dn-name dn-empty-inline">Nothing ticked</span>
      )}
    </div>
  );
};
