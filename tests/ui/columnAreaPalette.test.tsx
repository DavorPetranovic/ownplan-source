// @vitest-environment jsdom
/**
 * The column palette offers Add area / Subtract area (the shared region
 * boolean draw flow on a `column` target); a beam's does not. Both offer
 * Solid operations. The tooltip says
 * when the profile is copied first (shared, default or catalogue).
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { useStore, type PaletteTarget } from '@state/store';
import { renderPalette } from '@ui/selection/palettes';
import { createStructuralMember, emptyModel, LEVEL_0_ID, type Id, type SceneModel } from '@core/index';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});
const s = () => useStore.getState();

const open = (m: SceneModel, id: Id) => {
  useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, hiddenLayerIds: {} });
  s().openPalette({ kind: 'structural', id } as PaletteTarget, 0, 0);
  render(<>{renderPalette(s().palette!)}</>);
};

describe('column palette: Add area / Subtract area', () => {
  it('starts the shared region draw on the column', () => {
    const m = emptyModel();
    const id = createStructuralMember(m, { kind: 'column', position: [0, 0], levelId: LEVEL_0_ID });
    open(m, id);
    const add = screen.getByRole('button', { name: 'Add area' });
    expect(add.getAttribute('title')).toMatch(/makes a copy of 90x45 timber/);
    fireEvent.click(add);
    expect(s().draw?.mode).toBe('regionAdd');
    expect(s().draw?.regionTarget).toEqual({ kind: 'column', id });
    cleanup();
    open(s().model, id);
    fireEvent.click(screen.getByRole('button', { name: 'Subtract area' }));
    expect(s().draw?.mode).toBe('regionSubtract');
    expect(s().draw?.regionTarget).toEqual({ kind: 'column', id });
  });

  it('a custom profile only this column draws: no copy note', () => {
    const m = emptyModel();
    m.sectionProfiles.own = { id: 'own', name: 'Own', shape: 'custom', outer: [[-50, -50], [50, -50], [50, 50], [-50, 50]], holes: [] };
    const id = createStructuralMember(m, { kind: 'column', position: [0, 0], levelId: LEVEL_0_ID, sectionProfileId: 'own' });
    open(m, id);
    expect(screen.getByRole('button', { name: 'Add area' }).getAttribute('title')).not.toMatch(/copy/);
  });

  it('a beam has no area verbs but has Solid operations', () => {
    const m = emptyModel();
    const id = createStructuralMember(m, { kind: 'beam', start: [0, 0], end: [3000, 0], levelId: LEVEL_0_ID });
    open(m, id);
    expect(screen.queryByRole('button', { name: 'Add area' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Edit profile' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Solid operations' })).toBeInTheDocument();
  });
});
