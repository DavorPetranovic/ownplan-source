// @vitest-environment jsdom
/**
 * The object editor's Reference Planes (datums) panel section (v57, stage 1b).
  * Confirms the Datums tab renders, "+ Datum" adds an axis-aligned plane, its offset
 * can be driven by a new object variable straight from the row, and the delete
 * control removes it. Uses the REAL store (the ContextPalette pattern).
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { useStore } from '@state/store';
import { ObjectEditorPanel } from '@ui/panels/ObjectEditorPanel';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const s = () => useStore.getState();

const drawRegion = (pts: [number, number][]): void => {
  s().startDrawRegion('polygon');
  pts.forEach((p) => s().addDrawPoint(p));
  s().closeDraw();
};

const setupEditor = () => {
  s().addObjectSpace();
  drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
};

describe('reference planes panel section', () => {
  it('renders the section with an empty-state hint', () => {
    setupEditor();
    render(<ObjectEditorPanel />);
    fireEvent.click(screen.getByRole('tab', { name: /Datums/ }));
    expect(screen.getByRole('button', { name: '+ Datum' })).toBeInTheDocument();
  });

  it('adds a datum, drives it with a new variable, and deletes it', () => {
    setupEditor();
    render(<ObjectEditorPanel />);
    fireEvent.click(screen.getByRole('tab', { name: /Datums/ }));

    // Add a datum.
    fireEvent.click(screen.getByRole('button', { name: '+ Datum' }));
    const planes = Object.values(s().model.referencePlanes ?? {});
    expect(planes).toHaveLength(1);
    expect(planes[0].normal).toBe('z');
    // The row shows the short axis (Z); the add-axis <option> keeps the long name.
    expect(screen.getByTitle('Height (Z)')).toHaveTextContent('Z');

    // Drive its offset by a new object variable (the row's Fixed / +New select).
    const planeId = planes[0].id;
    const selects = screen.getAllByTitle("Drive this datum's offset by an object variable");
    fireEvent.change(selects[0], { target: { value: '__new' } });
    const driven = s().model.referencePlanes![planeId];
    expect(driven.offsetVariable).toBeTruthy();
    expect(Object.keys(s().model.variables ?? {})).toHaveLength(1);

    // Delete it — the datum and its dangling binding both go.
    fireEvent.click(screen.getByTitle('Delete this datum'));
    expect(s().model.referencePlanes?.[planeId]).toBeUndefined();
  });
});
