// @vitest-environment jsdom
/**
 * Review 2026-11-28 (pooled item 45): menus name each group once, and the
 * first-screen tooltips and hints read as plain instructions.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useStore } from '@state/store';
import { MENU_ORDER, commandsInMenu, getCommand, isEnabled } from '@ui/commands';
import '@ui/commands/appCommands';
import { DrawControls } from '@ui/DrawControls';
import { StatusBar, commandHint } from '@ui/StatusBar';
import { Toolbar } from '@ui/Toolbar';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

/** The group headers a menu shows, in order (MenuBar: one above each run of a group). */
const headers = (menu: (typeof MENU_ORDER)[number]) => {
  const cmds = commandsInMenu(menu);
  return cmds.flatMap((c, i) => (c.group && c.group !== cmds[i - 1]?.group ? [c.group] : []));
};

describe('menus show each group heading once', () => {
  for (const menu of MENU_ORDER) {
    it(menu, () => {
      const h = headers(menu);
      expect(h, h.join(' | ')).toEqual([...new Set(h)]);
    });
  }

  it('Document has one sheets heading', () => {
    expect(headers('document').filter((g) => /sheets/i.test(g))).toEqual(['Views & Sheets']);
  });
});

describe('the AI Assistant is for a signed-in account', () => {
  it('greys out with a reason when signed out', () => {
    useStore.setState({ loggedIn: false, accountServer: true });
    const cmd = getCommand('window.agent')!;
    expect(isEnabled(cmd, s())).toBe(false);
    expect(cmd.disabledReason?.(s())).toBe('Log in to use');
    useStore.setState({ loggedIn: true });
    expect(isEnabled(cmd, s())).toBe(true);
  });

  it('its description holds no em dash', () => {
    expect(getCommand('window.agent')!.description).not.toMatch(/—/);
  });
});

describe('first-screen wording', () => {
  it('the Wall tooltip is a plain instruction', () => {
    const d = getCommand('draw.wall')!.description!;
    expect(d).not.toMatch(/polyline|derives/);
  });

  it('the Save button says what it needs, with no repo folder', () => {
    useStore.setState({ loggedIn: false, accountServer: true });
    render(<Toolbar />);
    const save = screen.getByRole('button', { name: 'Save' });
    expect(save.getAttribute('title')).not.toMatch(/dev-saves|repo/);
    expect(save).toHaveAttribute('title', 'Save (log in first)');
  });

  it('starting Wall shows one instruction; the HUD adds only its keys once X / Y show', () => {
    s().startDrawWall();
    const { container, rerender } = render(<DrawControls />);
    expect(container.textContent).not.toMatch(/Enter on 0|Tab/);
    render(<StatusBar />);
    expect(screen.getByText('Wall: click each corner; Enter on the last corner or Finish ends it')).toBeInTheDocument();
    act(() => s().addDrawPoint([0, 0]));
    rerender(<DrawControls />);
    expect(container.textContent).toMatch(/Tab: type X \/ Y · Enter: add point/);
    expect(container.textContent).not.toMatch(/Enter on 0/);
  });

  // Review 2026-11-28 wave 2: Enter adds a point while the cursor is away from
  // the last one and ends the path only on it; the status line must say so.
  for (const [tool, start] of [
    ['wall', () => s().startDrawWall()],
    ['railing', () => s().startDrawRailing()],
    ['polyline', () => s().startDrawPolyline()],
  ] as const) {
    it(`the ${tool} status line says what Enter does`, () => {
      start();
      render(<DrawControls />);
      act(() => {
        s().addDrawPoint([0, 0]);
        s().addDrawPoint([3000, 0]);
      });
      expect(commandHint(s())).toMatch(/Enter on the last (corner|point) or Finish ends it/);
      // Cursor away from the last point: Enter adds a point, the path goes on.
      act(() => s().setDrawCursor([3000, 2000], false, 1));
      fireEvent.keyDown(window, { key: 'Enter' });
      expect(s().draw?.points).toHaveLength(3);
      // Cursor on the last point: Enter ends it.
      act(() => s().setDrawCursor([3000, 2000], false, 1));
      fireEvent.keyDown(window, { key: 'Enter' });
      expect(s().draw?.points).toEqual([]);
    });
  }

  it('the status bar and the tool palette name the works status the same way', () => {
    render(<StatusBar />);
    expect(screen.getByRole('combobox', { name: /Renovation/ })).toBeInTheDocument();
    expect(screen.queryByText(/New elements/)).toBeNull();
  });
});
