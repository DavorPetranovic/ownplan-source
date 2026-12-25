import { createContext, useContext } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * The palette's drag row carries the selection's name (action palette option 2, picked
 * 2026-12-06, Dev Note fbd7b981): ContextPalette provides the slot in its header, and each
 * palette's `PalHead` (title, then a short note) renders into it. Outside a palette (a test
 * rendering one palette alone) the head stays inline.
 */
export const PalHeadSlot = createContext<HTMLElement | null>(null);

/** A name or note cut short in the title row shows in full as its tooltip (its own tooltip wins). */
const showCutText = (e: MouseEvent<HTMLDivElement>) => {
  for (const el of Array.from(e.currentTarget.querySelectorAll<HTMLElement>('.palette-title, .palette-note'))) {
    const own = el.hasAttribute('title') && el.dataset.cut !== '1';
    if (own) continue;
    if (el.scrollWidth > el.clientWidth) {
      el.title = el.textContent ?? '';
      el.dataset.cut = '1';
    } else if (el.dataset.cut === '1') {
      el.removeAttribute('title');
      delete el.dataset.cut;
    }
  }
};

export const PalHead = ({ children }: { children: ReactNode }) => {
  const slot = useContext(PalHeadSlot);
  const head = (
    <div className="pal-head" onMouseEnter={showCutText}>
      {children}
    </div>
  );
  return slot ? createPortal(head, slot) : head;
};
