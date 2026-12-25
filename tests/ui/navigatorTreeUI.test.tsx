// @vitest-environment jsdom
/**
 * The Navigator's Tree style (S4b) against the real store: Tabs / Tree is a
 * stored preference and switching keeps the open item and the selection; the
 * lens menu changes lens; a Model lens row selects its element on the canvas
 * and the eye hides the element (not its layer) until another item opens,
 * outside the undo history; Purge in the Unused lens is one undo step.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';

import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { DocNavigator } from '@ui/navigator/DocNavigator';
import type { SceneModel } from '@core/index';

const INITIAL_STATE = useStore.getState();
const INITIAL_PREFS = useDisplayPrefs.getState();
const s = () => useStore.getState();

beforeEach(() => {
  useDisplayPrefs.setState({ navTab: 'views', navStyle: 'tabs', navLens: 'doc', navOpen: {}, inheritanceMarks: 'both' });
});
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
  useDisplayPrefs.setState(INITIAL_PREFS, true);
});

const rowOf = (title: string) => screen.getByTitle(title);

/** Two named walls on the active storey, added straight to the model (no undo step). */
const seedWalls = () => {
  const m: SceneModel = structuredClone(s().model);
  const levelId = s().activeLevelId;
  for (const [id, name] of [
    ['wN', 'North wall'],
    ['wS', 'South wall'],
  ])
    m.walls[id] = { id, name, baseline: [[0, 0], [4000, 0]], justification: 'center', levelId } as SceneModel['walls'][string];
  useStore.setState({ model: m });
};

describe('Navigator Tree style', () => {
  it('Tabs / Tree is a preference; switching keeps the open item and reveals it', async () => {
    const level = s().activeLevelId;
    const a = s().addView('plan', 'Plan A', { levelId: level });
    s().setViewportLayout('2d');
    s().openView(a);
    render(<DocNavigator />);
    expect(rowOf('Plan A')).toHaveAttribute('aria-current', 'true');

    await userEvent.click(screen.getByRole('button', { name: 'Tree' }));
    expect(useDisplayPrefs.getState().navStyle).toBe('tree');
    expect(useDisplayPrefs.getState().navLens).toBe('doc');
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(rowOf('Plan A')).toHaveAttribute('aria-current', 'true');

    // Select a row in the Tree, go back to Tabs: the tab holding it shows, still selected.
    useDisplayPrefs.setState({ navTab: 'project' });
    await userEvent.click(screen.getByRole('button', { name: 'Tabs' }));
    expect(useDisplayPrefs.getState().navTab).toBe('views');
    expect(rowOf('Plan A')).toHaveAttribute('aria-current', 'true');
  });

  it('keeps the selected row when switching, picking the lens that lists it', async () => {
    seedWalls();
    useDisplayPrefs.setState({ navStyle: 'tree', navLens: 'type', navOpen: { 'mt:walls': true } });
    render(<DocNavigator />);
    await userEvent.click(rowOf('North wall'));
    expect(rowOf('North wall')).toHaveAttribute('aria-selected', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Tabs' }));
    await userEvent.click(screen.getByRole('button', { name: 'Tree' }));
    expect(useDisplayPrefs.getState().navLens).toBe('type');
    expect(rowOf('North wall')).toHaveAttribute('aria-selected', 'true');
  });

  it('the lens menu changes lens', async () => {
    useDisplayPrefs.setState({ navStyle: 'tree', navLens: 'doc' });
    render(<DocNavigator />);
    await userEvent.click(screen.getByRole('button', { name: 'Lens: Documentation' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Model by storey' }));
    expect(useDisplayPrefs.getState().navLens).toBe('storey');
    expect(screen.getByRole('button', { name: 'Lens: Model by storey' })).toBeInTheDocument();
  });

  it('a Model lens row selects its element; the eye hides it until another item opens, outside undo', async () => {
    seedWalls();
    useDisplayPrefs.setState({ navStyle: 'tree', navLens: 'type', navOpen: { 'mt:walls': true } });
    render(<DocNavigator />);
    await userEvent.click(rowOf('North wall'));
    expect(s().selectedWallId).toBe('wN');

    const past = s().history.past.length;
    await userEvent.click(within(rowOf('North wall')).getByRole('button', { name: 'Hide until another item opens' }));
    expect(s().hiddenElementIds).toEqual({ wN: true });
    expect(s().history.past.length).toBe(past);
    expect(within(rowOf('North wall')).getByRole('button', { name: 'Show' })).toBeInTheDocument();
    // The Walls row is mixed now; its eye hides the rest.
    expect(screen.getByRole('button', { name: 'Show 1 hidden' })).toBeInTheDocument();

    // Another storey opens: the hide clears (K-30a A).
    const other = s().addLevel();
    s().setActiveLevel(other);
    expect(s().hiddenElementIds).toEqual({});
  });

  it('Purge in the Unused lens removes the ticked views and presets in one undo step', async () => {
    const level = s().activeLevelId;
    const spare = s().addView('plan', 'Spare plan', { levelId: level });
    const preset = s().addLayerPreset('Spare layers', [])!;
    useDisplayPrefs.setState({ navStyle: 'tree', navLens: 'unused' });
    render(<DocNavigator />);
    expect(rowOf('Spare plan')).toBeInTheDocument();
    expect(rowOf('Spare layers')).toBeInTheDocument();

    // Untick the preset: only the view goes.
    await userEvent.click(within(rowOf('Spare layers')).getByRole('checkbox'));
    const before = structuredClone(s().model);
    const past = s().history.past.length;
    await userEvent.click(screen.getByRole('button', { name: 'Purge…' }));
    expect(screen.getByText(/Remove 1 view$/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Purge' }));
    expect(s().model.views[spare]).toBeUndefined();
    expect(s().model.layerPresets[preset]).toBeDefined();
    expect(s().history.past.length).toBe(past + 1);
    s().undo();
    expect(s().model).toEqual(before);
  });
});
