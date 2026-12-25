// @vitest-environment jsdom
/**
 * Properties panel, option 8 "a card per group": the selected element's name
 * sits in the header and its fields in titled cards (Size, Position, Solid
 * operations, Display for a wall). Every field the panel showed before the
 * cards must still be there.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { SelectionSettingsPanel } from '@ui/panels/SelectionSettingsPanel';
import { useStore } from '@state/store';
import { sampleModel, createWall, createSolidOp, createGroup, type SceneModel } from '@core/index';

const INITIAL_STATE = useStore.getState();

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

/** The label texts of a card's fields, in order. */
const labels = (card: HTMLElement) =>
  [...card.querySelectorAll('.settings-field > span:first-child')].map((s) => s.textContent);

const cardTitles = (container: HTMLElement) =>
  [...container.querySelectorAll('.prop-card-title')].map((t) => t.textContent);

describe('Properties cards (option 8)', () => {
  it('groups a wall into Size, Position, Solid operations and Display, keeping every field', () => {
    const model: SceneModel = sampleModel();
    const wallId = createWall(model, [[0, 0], [3000, 0]], 'Wall 1', { wallId: 'pc1' });
    const cutter = createWall(model, [[1500, -500], [1500, 500]], 'Wall 2', { wallId: 'pc2' });
    expect(createSolidOp(model, 'subtract', wallId, [cutter])).not.toBeNull();
    useStore.setState({ model, selectedWallId: wallId });

    const { container } = render(<SelectionSettingsPanel />);
    expect(container.querySelector('.settings-panel')).toHaveClass('prop-cards');
    expect(cardTitles(container)).toEqual(['Size', 'Position', 'Solid operations', 'Display']);

    // Header: the name field and the count.
    const head = container.querySelector('.settings-head') as HTMLElement;
    expect(within(head).getByRole('textbox', { name: 'Name' })).toHaveValue('Wall 1');
    expect(head).toHaveTextContent('1 wall');

    const size = screen.getByRole('region', { name: 'Size' });
    expect(labels(size)).toEqual(['Type', 'Thickness', 'Driven by', 'Site']);
    expect(within(size).getByRole('spinbutton', { name: 'Thickness' })).toBeInTheDocument();
    expect(within(size).getByRole('combobox', { name: 'Thickness binding' })).toBeInTheDocument();

    const position = screen.getByRole('region', { name: 'Position' });
    expect(labels(position)).toEqual(['Justify', 'Height', 'Base offset', 'Storeys']);
    for (const j of ['Center', 'Left', 'Right']) {
      expect(within(position).getByRole('button', { name: j })).toHaveAttribute('title', j);
    }
    expect(within(position).getByRole('button', { name: 'Center' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(position).getByRole('spinbutton', { name: 'Height' })).toBeInTheDocument();
    expect(within(position).getByRole('button', { name: 'Inherit' })).toBeInTheDocument();
    expect(within(position).getByRole('spinbutton', { name: 'Base offset' })).toBeInTheDocument();

    const ops = screen.getByRole('region', { name: 'Solid operations' });
    expect(ops).toHaveTextContent('Wall 2');
    expect(within(ops).getByRole('combobox', { name: 'Operation with Wall 2' })).toBeInTheDocument();
    expect(within(ops).getByRole('button', { name: 'Remove' })).toBeInTheDocument();

    const display = screen.getByRole('region', { name: 'Display' });
    expect(labels(display)).toEqual(['Renovation', 'Layer', 'Fill']);
  });

  it('leaves out the Solid operations card when the wall has none', () => {
    const model: SceneModel = sampleModel();
    const wallId = createWall(model, [[0, 0], [3000, 0]], 'Wall 1', { wallId: 'pc3' });
    useStore.setState({ model, selectedWallId: wallId });
    const { container } = render(<SelectionSettingsPanel />);
    expect(cardTitles(container)).toEqual(['Size', 'Position', 'Display']);
  });

  it('gives a solid the same cards, every field kept', () => {
    const model: SceneModel = sampleModel();
    const solidId = Object.keys(model.extrusions)[0];
    expect(solidId).toBeTruthy();
    useStore.setState({ model, selectedExtrusionId: solidId });
    const { container } = render(<SelectionSettingsPanel />);
    expect(cardTitles(container)).toEqual(expect.arrayContaining(['Shape', 'Position', 'Display', 'Area']));
    const all = labels(container);
    for (const f of ['Taper', 'Tilt', 'Height', 'Base offset', 'Level', 'Storeys', 'Pen', 'Line Type', 'Renovation', 'Layer', 'Fill', 'Material', 'Area class', 'Building']) {
      expect(all).toContain(f);
    }
  });

  it('shows no empty Variables card for a group whose variables are all hidden', () => {
    const model: SceneModel = sampleModel();
    const solidId = Object.keys(model.extrusions)[0];
    const groupId = createGroup(model, [solidId], 'Object 1', 'pcg1');
    model.groups[groupId].variables = {
      v1: { id: 'v1', name: 'Width', value: 900, unit: 'mm', bindings: [], hidden: true },
    } as unknown as NonNullable<SceneModel['groups'][string]['variables']>;
    useStore.setState({ model, selectedGroupId: groupId });
    const { container } = render(<SelectionSettingsPanel />);
    expect(cardTitles(container)).toContain('Group');
    expect(cardTitles(container)).not.toContain('Variables');
  });

  it('keeps the plain panel with nothing selected', () => {
    useStore.setState({ model: sampleModel() });
    const { container } = render(<SelectionSettingsPanel />);
    expect(container.querySelector('.settings-panel')).not.toHaveClass('prop-cards');
    expect(container.querySelector('.prop-card')).toBeNull();
    expect(container.querySelector('.settings-head')).toHaveTextContent('Properties');
  });
});
