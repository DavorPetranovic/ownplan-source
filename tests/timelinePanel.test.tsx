// @vitest-environment jsdom
/**
 * The Timeline tab as rendered (src/ui/TimelinePanel.tsx): the card sits
 * beside the columns and moves under them below 700 px, the Today line sits at
 * today's date, each roadmap bar is as tall as its window at the scale, and a
 * click on a bar shows it in the card.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { TimelinePanel } from '@ui/TimelinePanel';
import { isoToday, nextItems } from '@ui/roadmap';
import { DEFAULT_SCALE, barExtent, barVisible, dayNumber, dayY, placeBars } from '@ui/timeline';

const VIEW_H = 600;
let panelW = 980;
const saved = {
  w: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth'),
  h: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight'),
};

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => panelW });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => VIEW_H });
});

afterEach(() => {
  cleanup();
  if (saved.w) Object.defineProperty(HTMLElement.prototype, 'clientWidth', saved.w);
  if (saved.h) Object.defineProperty(HTMLElement.prototype, 'clientHeight', saved.h);
});

const px = (v: string) => Number.parseFloat(v);

describe('TimelinePanel', () => {
  it('puts the card beside the columns at 980 px and under them at 600 px', () => {
    panelW = 980;
    const wide = render(<TimelinePanel />);
    const root = wide.container.querySelector('.tl')!;
    expect(root).not.toHaveClass('below');
    const first = nextItems()[0];
    expect(root.querySelector('.tl-side .tl-card-title')).toHaveTextContent(first.title);
    cleanup();

    panelW = 600;
    const narrow = render(<TimelinePanel />);
    expect(narrow.container.querySelector('.tl')).toHaveClass('below');
    expect(narrow.container.querySelector('.tl-side .tl-card-title')).toHaveTextContent(first.title);
  });

  it("draws the Today line across the columns at today's date", () => {
    panelW = 980;
    const { container } = render(<TimelinePanel />);
    const now = container.querySelector<HTMLElement>('.tl-now')!;
    expect(now).toHaveTextContent('Today');
    expect(px(now.style.top)).toBeCloseTo(dayY(dayNumber(isoToday()) + 0.5, DEFAULT_SCALE), 6);
  });

  it('draws each roadmap bar as tall as its window at the scale', () => {
    panelW = 980;
    render(<TimelinePanel />);
    const drawn = placeBars().filter((b) => barVisible(b.item, DEFAULT_SCALE));
    expect(drawn.length).toBeGreaterThan(5);
    for (const b of drawn) {
      const el = screen.getByRole('button', { name: new RegExp(`^${b.item.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')},`) });
      const { top, height } = barExtent(b, DEFAULT_SCALE);
      expect(px(el.style.height), b.item.id).toBeCloseTo(height, 6);
      expect(px(el.style.height), b.item.id).toBeCloseTo((b.t1 - b.t0) * DEFAULT_SCALE, 6);
      expect(px(el.style.top), b.item.id).toBeCloseTo(top, 6);
    }
  });

  it('shows a clicked bar in the card', () => {
    panelW = 980;
    const { container } = render(<TimelinePanel />);
    const bar = placeBars().find((b) => b.item.level === 1 && b.item.id !== nextItems()[0].id)!;
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${bar.item.title},`) }));
    expect(container.querySelector('.tl-side .tl-card-title')).toHaveTextContent(bar.item.title);
    expect(container.querySelector('.tl-side .tl-id')).toHaveTextContent(bar.item.id);
  });
});
