// @vitest-environment jsdom
/**
 * Properties cards for what the first redesign left out (Dev Notes 70212570):
 * a plan region (name in the header, View range card), a multi-selection, and
 * the document records picked in the Navigator (view, sheet).
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { SelectionSettingsPanel } from '@ui/panels/SelectionSettingsPanel';
import { useStore } from '@state/store';
import { LEVEL_0_ID, createWall, sampleModel, type SceneModel } from '@core/index';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const cardTitles = (container: HTMLElement) =>
  [...container.querySelectorAll('.prop-card-title')].map((t) => t.textContent);

const labels = (container: HTMLElement) =>
  [...container.querySelectorAll('.prop-card .settings-field > span:first-child')].map((e) => e.textContent);

describe('Properties cards for the remaining kinds', () => {
  it('a plan region has its name in the header and a View range card', () => {
    const model: SceneModel = sampleModel();
    model.planRegions = {
      r1: { id: 'r1', levelId: LEVEL_0_ID, outline: [[0, 0], [2000, 0], [2000, 2000]], cutHeight: 2100, name: 'Mezzanine' },
    };
    useStore.setState({ model, selectedPlanRegionId: 'r1' });
    const { container } = render(<SelectionSettingsPanel />);
    expect(container.querySelector('.settings-panel')).toHaveClass('prop-cards');
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Mezzanine');
    expect(screen.getByLabelText('Name')).toHaveClass('prop-head-name');
    expect(cardTitles(container)).toEqual(['View range']);
    expect(labels(container)).toEqual(['Cut height', 'View top', 'View depth']);
  });

  it('a multi-selection draws on the card rail', () => {
    const model: SceneModel = sampleModel();
    const a = createWall(model, [[0, 0], [3000, 0]], 'Wall 1', { wallId: 'm1' });
    const b = createWall(model, [[0, 1000], [3000, 1000]], 'Wall 2', { wallId: 'm2' });
    useStore.setState({ model, multiSelection: [{ kind: 'wall', id: a }, { kind: 'wall', id: b }] });
    const { container } = render(<SelectionSettingsPanel />);
    expect(container.querySelector('.settings-panel')).toHaveClass('prop-cards');
    expect(container.querySelector('.settings-head')).toHaveTextContent('Properties');
    expect(container.querySelectorAll('.prop-cards > .panel-section').length).toBeGreaterThan(0);
  });

  it('a view picked in the Navigator shows a View card', () => {
    const model: SceneModel = sampleModel();
    model.views.v1 = { id: 'v1', name: 'Ground', kind: 'plan', levelId: LEVEL_0_ID, scale: 100 };
    useStore.setState({ model });
    s().setRailItem({ kind: 'view', id: 'v1' });
    const { container } = render(<SelectionSettingsPanel />);
    expect(container.querySelector('.settings-panel')).toHaveClass('prop-cards');
    expect(cardTitles(container)).toEqual(['View']);
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Ground');
  });
});
