// @vitest-environment jsdom
/**
 * The Object card's catalog picker (v90): the starter fixtures, furniture and
 * fittings are listed under their category; a click builds the type when the
 * project has none, places a copy and hangs it on the cursor (the shared
 * Move), and the built type is listed once, under its category.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { emptyModel } from '@core/index';
import { useStore } from '@state/store';
import { ToolProperties } from '@ui/panels/ToolProperties';
import { objectCatalogDefinitions } from '@state/slices/objectCatalog';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});
const s = () => useStore.getState();

describe('Object card catalog picker', () => {
  it('groups the catalog by category and places a fixture on the cursor', () => {
    s().loadJson(JSON.stringify(emptyModel()));
    useStore.setState({ placePanelOpen: true });
    render(<ToolProperties />);
    for (const label of ['Fixtures', 'Furniture', 'Fittings']) expect(screen.getByText(label)).toBeInTheDocument();
    const fixtures = screen.getByText('Fixtures').closest('details')!;
    const wc = objectCatalogDefinitions().find((d) => d.id === 'fixture-wc')!;
    fireEvent.click(within(fixtures).getByText(wc.name));
    const groups = Object.values(s().model.groups);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ category: 'fixture', wallMount: true });
    expect(s().move?.target).toEqual({ kind: 'group', groupId: groups[0].id });
    expect(s().move?.base).toEqual([0, 0]);
    // The built type is listed once: under its category, not again as an editor.
    s().cancelMove();
    useStore.setState({ selectedGroupId: null, placePanelOpen: true });
    cleanup();
    render(<ToolProperties />);
    expect(screen.getAllByText(wc.name)).toHaveLength(1);
  });
});
