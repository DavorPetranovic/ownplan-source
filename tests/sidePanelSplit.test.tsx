// @vitest-environment jsdom
/**
 * Right column (2026-11-01): no Selection summary in the main workspace;
 * since the References panel retired (Dev Note 29b1670f) the Navigator fills
 * the column. A double-click while drawing never opens the element under the path.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render } from '@testing-library/react';
import { useStore } from '@state/store';
import { SidePanel } from '@ui/SidePanel';
import { drawOwnsDoubleClick, DRAW_DBLCLICK_MS } from '@render/scene2d/DrawOverlay';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
  try {
    localStorage.clear();
  } catch {
    // no storage
  }
});

describe('the right column', () => {
  it('shows only the Navigator, filling the column: no Selection, trace or References area', () => {
    const { container, queryByText } = render(<SidePanel />);
    expect(container.querySelector('.side-nav-pane .doc-nav')).not.toBeNull();
    // The References panel is retired (Dev Note 29b1670f): no lower area, no resize handle.
    expect(container.querySelector('.side-lower')).toBeNull();
    expect(container.querySelector('[role="separator"]')).toBeNull();
    expect(queryByText('References')).toBeNull();
    expect(queryByText('Selection')).toBeNull();
    expect(queryByText('Nothing selected.')).toBeNull();
  });

  it('keeps the Navigator list filling its pane instead of the 62vh cap', () => {
    const css = readFileSync(resolve(__dirname, '../src/styles/global.css'), 'utf8');
    expect(css).toMatch(/\.side-nav-pane \.dn-list\s*\{[^}]*max-height:\s*none/);
    expect(css).toMatch(/\.side-nav-pane\s*\{[^}]*flex:\s*1 1 auto/);
  });
});

describe('a double-click while drawing', () => {
  it('belongs to the draw while armed and just after the click that ended it', () => {
    expect(drawOwnsDoubleClick(true, 1000, 0)).toBe(true);
    expect(drawOwnsDoubleClick(false, 1000, 900)).toBe(true);
    expect(drawOwnsDoubleClick(false, 900 + DRAW_DBLCLICK_MS, 900)).toBe(false);
    expect(drawOwnsDoubleClick(false, 1000, 0)).toBe(false);
  });
});
