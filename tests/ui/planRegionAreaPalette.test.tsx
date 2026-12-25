// @vitest-environment jsdom
/**
 * The plan region palette offers Add area / Subtract area (the shared region
 * boolean draw flow on a `planRegion` target), whole or picked by a node or edge.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { useStore, type PaletteTarget } from '@state/store';
import { renderPalette } from '@ui/selection/palettes';
import { emptyModel, LEVEL_0_ID, type SceneModel } from '@core/index';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});
const s = () => useStore.getState();

const model = (): SceneModel => {
  const m = emptyModel();
  m.planRegions = { pr: { id: 'pr', levelId: LEVEL_0_ID, outline: [[0, 0], [2000, 0], [2000, 2000], [0, 2000]], cutHeight: 1200, name: 'Split level' } };
  return m;
};

const open = (target: PaletteTarget) => {
  useStore.setState({ model: model(), activeLevelId: LEVEL_0_ID, hiddenLayerIds: {} });
  s().openPalette(target, 0, 0);
  render(<>{renderPalette(s().palette!)}</>);
};

describe('plan region palette: Add area / Subtract area', () => {
  it('starts the shared region draw on the plan region', () => {
    open({ kind: 'planRegion', id: 'pr' });
    const add = screen.getByRole('button', { name: 'Add area' });
    expect(add.getAttribute('title')).toBe('Add area: draw a shape overlapping the region to merge it in');
    fireEvent.click(add);
    expect(s().draw?.mode).toBe('regionAdd');
    expect(s().draw?.regionTarget).toEqual({ kind: 'planRegion', id: 'pr' });
    cleanup();
    open({ kind: 'planRegion', id: 'pr' });
    fireEvent.click(screen.getByRole('button', { name: 'Subtract area' }));
    expect(s().draw?.mode).toBe('regionSubtract');
    expect(s().draw?.regionTarget).toEqual({ kind: 'planRegion', id: 'pr' });
  });

  it('is offered beside the edge and node verbs too', () => {
    open({ kind: 'planRegion', id: 'pr', edge: 0 });
    expect(screen.getByRole('button', { name: 'Push/pull' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add area' })).toBeInTheDocument();
    cleanup();
    open({ kind: 'planRegion', id: 'pr', vertex: 1 });
    expect(screen.getByRole('button', { name: 'Delete node' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Subtract area' })).toBeInTheDocument();
  });
});
