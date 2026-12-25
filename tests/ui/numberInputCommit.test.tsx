// @vitest-environment jsdom
/**
 * Gap G33: numeric fields in the Properties panels commit on Enter or blur and
 * revert on Escape, so typing "2400" is one store action and one undo step.
 * Covers the shared NumberInput and the wall fields that use it.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';

import { SelectionSettingsPanel } from '@ui/panels/SelectionSettingsPanel';
import { NumberInput } from '@ui/NumberInput';
import { Num } from '@ui/panels/PropNum';
import { useStore } from '@state/store';
import { sampleModel, createWall, wallThickness, type SceneModel } from '@core/index';

const INITIAL_STATE = useStore.getState();

const seed = () => {
  const model: SceneModel = sampleModel();
  const wallId = createWall(model, [[0, 0], [3000, 0]], 'Wall 1', { wallId: 'g33' });
  useStore.setState({ model, selectedWallId: wallId, history: { past: [], future: [] } });
  return wallId;
};

const s = () => useStore.getState();
const thickness = (id: string) => wallThickness(s().model, s().model.walls[id]);

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

describe('wall fields commit on Enter or blur', () => {
  it('typing a thickness changes nothing until the field is left, then makes one undo step', async () => {
    const user = userEvent.setup();
    const wallId = seed();
    const before = thickness(wallId);
    expect(before).not.toBe(240);
    render(<SelectionSettingsPanel />);
    const field = screen.getByRole('spinbutton', { name: 'Thickness' });

    await user.clear(field);
    await user.type(field, '240');
    expect(field).toHaveValue(240);
    expect(thickness(wallId)).toBe(before);
    expect(s().history.past).toHaveLength(0);

    await user.tab();
    expect(thickness(wallId)).toBe(240);
    expect(s().history.past).toHaveLength(1);

    s().undo();
    expect(thickness(wallId)).toBe(before);
  });

  it('Enter commits the base offset once', async () => {
    const user = userEvent.setup();
    const wallId = seed();
    render(<SelectionSettingsPanel />);
    const field = screen.getByRole('spinbutton', { name: 'Base offset' });

    await user.clear(field);
    await user.type(field, '2400');
    expect(s().model.walls[wallId].baseOffset ?? 0).toBe(0);
    await user.keyboard('{Enter}');
    expect(s().model.walls[wallId].baseOffset).toBe(2400);
    expect(s().history.past).toHaveLength(1);

    // Leaving the field after Enter does not commit again.
    await user.tab();
    expect(s().history.past).toHaveLength(1);
  });

  it('Escape reverts the field and commits nothing', async () => {
    const user = userEvent.setup();
    const wallId = seed();
    const before = thickness(wallId);
    render(<SelectionSettingsPanel />);
    const field = screen.getByRole('spinbutton', { name: 'Thickness' });

    await user.clear(field);
    await user.type(field, '999');
    await user.keyboard('{Escape}');
    expect(field).toHaveValue(Math.round(before));
    expect(thickness(wallId)).toBe(before);
    expect(s().history.past).toHaveLength(0);
  });
});

describe('a field that rounds its stored value for display', () => {
  it('sets a stored 12.4 base offset to the 12 it shows, in one undo step', async () => {
    const user = userEvent.setup();
    const wallId = seed();
    const model = s().model;
    useStore.setState({ model: { ...model, walls: { ...model.walls, [wallId]: { ...model.walls[wallId], baseOffset: 12.4 } } } });
    render(<SelectionSettingsPanel />);
    const field = screen.getByRole('spinbutton', { name: 'Base offset' });
    expect(field).toHaveValue(12);

    await user.clear(field);
    await user.type(field, '12');
    await user.tab();
    expect(s().model.walls[wallId].baseOffset).toBe(12);
    expect(s().history.past).toHaveLength(1);
  });

  it('commits a typed 0 over a stored 0.4 shown as 0, and skips the stored value itself', async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn();
    render(<NumberInput aria-label="N" value={0} exact={0.4} onCommit={onCommit} />);
    const field = screen.getByRole('spinbutton', { name: 'N' });

    await user.clear(field);
    await user.type(field, '0{Enter}');
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(0);

    await user.clear(field);
    await user.type(field, '0.4{Enter}');
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it('the shared Num row passes its unrounded value', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Num label="Size" value={99.996} onChange={onChange} />);
    const field = screen.getByRole('spinbutton', { name: 'Size' });
    expect(field).toHaveValue(100);

    await user.clear(field);
    await user.type(field, '100');
    await user.tab();
    expect(onChange).toHaveBeenCalledWith(100);
  });
});

describe('NumberInput', () => {
  it('reverts an empty or unchanged field without committing', async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn();
    render(<NumberInput aria-label="N" value={50} onCommit={onCommit} />);
    const field = screen.getByRole('spinbutton', { name: 'N' });

    await user.clear(field);
    await user.tab();
    expect(field).toHaveValue(50);

    await user.click(field);
    await user.clear(field);
    await user.type(field, '50{Enter}');
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('reports an emptied field through onCommitEmpty', async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn();
    const onCommitEmpty = vi.fn();
    render(<NumberInput aria-label="N" value={50} onCommit={onCommit} onCommitEmpty={onCommitEmpty} />);
    const field = screen.getByRole('spinbutton', { name: 'N' });

    await user.clear(field);
    await user.keyboard('{Enter}');
    expect(onCommitEmpty).toHaveBeenCalledTimes(1);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('shows a new value from the store while not being edited', () => {
    const { rerender } = render(<NumberInput aria-label="N" value={10} onCommit={() => {}} />);
    rerender(<NumberInput aria-label="N" value={20} onCommit={() => {}} />);
    expect(screen.getByRole('spinbutton', { name: 'N' })).toHaveValue(20);
  });
});
