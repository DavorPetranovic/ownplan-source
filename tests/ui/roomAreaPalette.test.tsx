// @vitest-environment jsdom
/**
 * The room palette offers Add area / Subtract area (the shared region boolean
 * draw flow on a `room` target) on a drawn room; on a wall-bound room they show
 * disabled with the reason, and Detach turns them on.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { useStore } from '@state/store';
import { renderPalette } from '@ui/selection/palettes';
import { createRoom, createWall, emptyModel, LEVEL_0_ID, type SceneModel } from '@core/index';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});
const s = () => useStore.getState();

const SQUARE: [number, number][] = [[0, 0], [4000, 0], [4000, 3000], [0, 3000]];

const open = (m: SceneModel, id: string) => {
  useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, hiddenLayerIds: {} });
  s().openPalette({ kind: 'room', id }, 0, 0);
  render(<>{renderPalette(s().palette!)}</>);
};

describe('room palette: Add area / Subtract area', () => {
  it('starts the shared region draw on a drawn room', () => {
    const m = emptyModel();
    const id = createRoom(m, { boundary: SQUARE });
    open(m, id);
    const add = screen.getByRole('button', { name: 'Add area' });
    expect(add).toBeEnabled();
    expect(add.getAttribute('title')).toBe('Add area: draw a shape overlapping the room to merge it in');
    fireEvent.click(add);
    expect(s().draw?.mode).toBe('regionAdd');
    expect(s().draw?.regionTarget).toEqual({ kind: 'room', id });
    cleanup();
    open(s().model, id);
    fireEvent.click(screen.getByRole('button', { name: 'Subtract area' }));
    expect(s().draw?.mode).toBe('regionSubtract');
    expect(s().draw?.regionTarget).toEqual({ kind: 'room', id });
  });

  it('shows them disabled with the reason on a wall-bound room, enabled once detached', () => {
    const m = emptyModel();
    SQUARE.forEach((p, i) => createWall(m, [p, SQUARE[(i + 1) % 4]], `W${i}`, { thickness: 200 }));
    const id = createRoom(m, { boundary: [[100, 100], [3900, 100], [3900, 2900], [100, 2900]], seed: [2000, 1500] });
    open(m, id);
    for (const name of ['Add area', 'Subtract area']) {
      const b = screen.getByRole('button', { name });
      expect(b).toBeDisabled();
      expect(b.getAttribute('title')).toBe('Detach the room first: its outline follows the walls');
    }
    fireEvent.click(screen.getByRole('button', { name: 'Detach' }));
    cleanup();
    open(s().model, id);
    expect(screen.getByRole('button', { name: 'Add area' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Subtract area' })).toBeEnabled();
  });
});
