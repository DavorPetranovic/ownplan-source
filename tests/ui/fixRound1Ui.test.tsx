// @vitest-environment jsdom
/**
 * Fix round 1, ui group: regressions from the doc-workspace e2e browser test.
 * - Esc that closes a menu-bar menu is spent there (it used to close the sheet
 *   in the focused tile too).
 * - Every menu shows each sub-group heading once (Window had two PANELS).
 * - The Sheets window command is named after its window.
 * - The idle 2D overlays stand down for the section line and rotate commands,
 *   and starting the section line drops the hover candidate list.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { MenuBar } from '@ui/MenuBar';
import { MENU_ORDER, commandsInMenu, getCommand } from '../../src/ui/commands';
import { isCommandActive2d } from '../../src/render/scene2d/commandActive';
import { useStore } from '@state/store';
import type { HoverState } from '@state/store';

const INITIAL_STATE = useStore.getState();

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

describe('menu bar Escape', () => {
  it('closes the open menu without reaching the window keydown handlers', () => {
    render(<MenuBar />);
    fireEvent.click(screen.getByText('Window'));
    expect(document.querySelector('.menu-dropdown')).not.toBeNull();

    // Stands in for SheetView / tool handlers, which listen on window (bubble).
    const seen: KeyboardEvent[] = [];
    const spy = (e: KeyboardEvent) => seen.push(e);
    window.addEventListener('keydown', spy);
    try {
      fireEvent.keyDown(document.body, { key: 'Escape', bubbles: true });
    } finally {
      window.removeEventListener('keydown', spy);
    }
    expect(document.querySelector('.menu-dropdown')).toBeNull();
    expect(seen).toHaveLength(0);
  });

  it('leaves Escape alone while no menu is open', () => {
    render(<MenuBar />);
    const seen: KeyboardEvent[] = [];
    const spy = (e: KeyboardEvent) => seen.push(e);
    window.addEventListener('keydown', spy);
    try {
      fireEvent.keyDown(document.body, { key: 'Escape', bubbles: true });
    } finally {
      window.removeEventListener('keydown', spy);
    }
    expect(seen).toHaveLength(1);
    expect(seen[0].defaultPrevented).toBe(false);
  });
});

describe('menu sub-groups', () => {
  it('shows each group heading once per menu (one contiguous run)', () => {
    for (const menu of MENU_ORDER) {
      const runs: string[] = [];
      for (const c of commandsInMenu(menu)) {
        if (c.group && c.group !== runs[runs.length - 1]) runs.push(c.group);
      }
      expect({ menu, runs }).toEqual({ menu, runs: [...new Set(runs)] });
    }
  });

  it('names the Sheets window command after its window', () => {
    expect(getCommand('document.sheetSettings')?.label).toBe('Sheets…');
  });
});

describe('2D idle overlays', () => {
  it('treat the section line and rotate as commands', () => {
    const s = useStore.getState();
    expect(isCommandActive2d(s)).toBe(false);
    expect(isCommandActive2d({ ...s, sectionTool: { a: null, cursor: null } })).toBe(true);
    expect(isCommandActive2d({ ...s, rotate: {} as never })).toBe(true);
  });

  it('starting the section line drops the hover candidate list', () => {
    useStore.setState({ hover: { candidates: [], index: 0 } as unknown as HoverState });
    useStore.getState().startSectionLine();
    expect(useStore.getState().hover).toBeNull();
  });
});
