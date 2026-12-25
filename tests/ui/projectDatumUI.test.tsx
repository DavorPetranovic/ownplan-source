// @vitest-environment jsdom
/**
 * The project datum field (v94) in Project Information: it shows the stored
 * offset, commits on Enter, and an empty field clears it.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useStore } from '@state/store';
import { formatRL } from '@core/index';
import { ProjectInfoWindow } from '@ui/panels/ProjectInfoWindow';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

describe('Project Information: datum', () => {
  it('sets the AHD offset every RL adds, and clears it', () => {
    render(<ProjectInfoWindow onClose={() => {}} />);
    const field = screen.getByLabelText('Datum (AHD)') as HTMLInputElement;
    expect(field.value).toBe('0');
    fireEvent.change(field, { target: { value: '23500' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(s().model.docSettings.datumOffset).toBe(23500);
    expect(formatRL(s().model, 0)).toBe('RL 23.500');
    fireEvent.change(field, { target: { value: '' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(s().model.docSettings.datumOffset).toBeUndefined();
  });
});
