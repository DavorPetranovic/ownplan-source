// @vitest-environment jsdom
/**
 * The status bar's hidden-elements chip (restored 2026-11-26 after the quick options row went in S7):
 * it shows whenever the open view hides elements ("N hidden") and switches Show hidden on and off.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useStore } from '@state/store';
import { StatusBar } from '@ui/StatusBar';
import { emptyModel, makeId } from '@core/index';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const load = (hidden: number) => {
  const m = emptyModel();
  const viewId = makeId('view');
  const byEntity: Record<string, { hidden: boolean }> = {};
  for (let i = 0; i < hidden; i++) byEntity[`wall-${i}`] = { hidden: true };
  m.views[viewId] = { id: viewId, name: 'Plan', kind: 'plan', levelId: 'level-0', scale: 100, overrides: { byEntity } } as any;
  useStore.setState({ model: m, activeViewId: viewId, revealHiddenInView: false } as any);
};

describe('status bar hidden-elements chip', () => {
  it('is absent when the view hides nothing', () => {
    load(0);
    render(<StatusBar />);
    expect(screen.queryByText(/hidden/)).toBeNull();
  });

  it('counts the hidden elements and toggles Show hidden', () => {
    load(3);
    render(<StatusBar />);
    const chip = screen.getByRole('button', { name: '3 hidden' });
    fireEvent.click(chip);
    expect(useStore.getState().revealHiddenInView).toBe(true);
    const on = screen.getByRole('button', { name: 'Showing hidden ✕' });
    fireEvent.click(on);
    expect(useStore.getState().revealHiddenInView).toBe(false);
    expect(screen.getByRole('button', { name: '3 hidden' })).toBeInTheDocument();
  });
});
