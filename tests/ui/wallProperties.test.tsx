// @vitest-environment jsdom
/**
 * The wall's values live in Properties (WallProperties.tsx) since the wall
 * palette became verbs only (design round 3, option 4); since Properties
 * option 8 they sit in the panel's Size and Position cards.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';

import { SelectionSettingsPanel } from '@ui/panels/SelectionSettingsPanel';
import { useStore } from '@state/store';
import { sampleModel, createWall, type SceneModel } from '@core/index';

const INITIAL_STATE = useStore.getState();

const seed = () => {
  const model: SceneModel = sampleModel();
  const wallId = createWall(model, [[0, 0], [3000, 0]], 'Wall 1', { wallId: 'wp1' });
  useStore.setState({ model, selectedWallId: wallId });
  return wallId;
};

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

describe('WallProperties', () => {
  it('edits justification and toggles the storey height', async () => {
    const user = userEvent.setup();
    const wallId = seed();
    render(<SelectionSettingsPanel />);

    await user.click(screen.getByRole('button', { name: 'Left' }));
    expect(useStore.getState().model.walls[wallId].justification).toBe('left');

    const inherit = screen.getByRole('button', { name: 'Inherit' });
    expect(inherit).toHaveAttribute('aria-pressed', 'true');
    await user.click(inherit);
    expect(useStore.getState().model.walls[wallId].height).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: 'Inherit' }));
    expect(useStore.getState().model.walls[wallId].height).toBeUndefined();
  });

  it('shows thickness and base offset fields', () => {
    seed();
    render(<SelectionSettingsPanel />);
    expect(screen.getByRole('spinbutton', { name: 'Thickness' })).toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: 'Base offset' })).toBeInTheDocument();
  });

  it('renames the wall from the header name field', async () => {
    const user = userEvent.setup();
    const wallId = seed();
    render(<SelectionSettingsPanel />);
    const name = screen.getByRole('textbox', { name: 'Name' });
    await user.clear(name);
    await user.type(name, 'North wall{Enter}');
    expect(useStore.getState().model.walls[wallId].name).toBe('North wall');
  });
});
