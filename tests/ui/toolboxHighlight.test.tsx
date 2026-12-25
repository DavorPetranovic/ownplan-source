// @vitest-environment jsdom
/**
 * The toolbox highlight follows the tool state. A pointer click on a toolbox
 * button must not leave it focused: a focused button shows the keyboard focus
 * ring at the next key press (Esc, Shift), so after the section line is placed
 * or cancelled 'Section' still looked on. The press itself still takes focus,
 * so a field being edited lets go (and commits) before the command runs.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { Toolbox } from '@ui/Toolbox';
import { useStore } from '@state/store';

const INITIAL_STATE = useStore.getState();

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const sectionButton = (): HTMLElement => screen.getByText('Section').closest('button')!;

describe('toolbox highlight', () => {
  it('a pointer click leaves no focus on the button; a keyboard press keeps it', () => {
    render(<Toolbox />);
    const btn = sectionButton();
    // jsdom does not move focus on a press; do what the browser does.
    btn.focus();
    expect(fireEvent.mouseDown(btn)).toBe(true); // the press is not cancelled
    fireEvent.click(btn, { detail: 1 });
    expect(useStore.getState().sectionTool).not.toBeNull();
    expect(document.activeElement).not.toBe(btn);
    act(() => useStore.getState().cancelSectionLine());

    btn.focus();
    fireEvent.click(btn, { detail: 0 }); // Enter or Space
    expect(useStore.getState().sectionTool).not.toBeNull();
    expect(document.activeElement).toBe(btn);
  });

  it('the active class follows the section tool', () => {
    render(<Toolbox />);
    const btn = sectionButton();
    fireEvent.click(btn);
    expect(useStore.getState().sectionTool).not.toBeNull();
    expect(btn).toHaveClass('active');

    act(() => useStore.getState().placeSectionPoint([0, 0]));
    act(() => useStore.getState().placeSectionPoint([5000, 0]));
    // The tool stays on after a line is placed.
    expect(sectionButton()).toHaveClass('active');
    act(() => useStore.getState().cancelSectionLine());
    expect(sectionButton()).not.toHaveClass('active');
  });
});
