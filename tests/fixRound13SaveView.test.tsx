// @vitest-environment jsdom
/**
 * Browser-test round 13: Save view on a plain storey keeps the scale the
 * View settings card shows (the display default, not a fixed 1:100), and the
 * sheet tile's own Place view button works while its tile is unfocused: the
 * click focuses that tile and opens the picker for its sheet.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { SheetView } from '@ui/SheetView';
import { TileIdContext } from '@render/tileContext';

const INITIAL_STATE = useStore.getState();
const INITIAL_PREFS = useDisplayPrefs.getState();
const s = () => useStore.getState();

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
  useDisplayPrefs.setState(INITIAL_PREFS, true);
});

describe('1. Save view on a plain storey keeps the scale the card shows', () => {
  it('scale set to 1:200 on a plain storey saves a 1:200 view', () => {
    s().setActiveView(null);
    expect(s().workingScale).toBeNull();
    s().setWorkingScale(200);
    expect(useDisplayPrefs.getState().planScale).toBe(200);
    const id = s().saveCurrentView(null);
    const v = s().model.views[id];
    expect(v.scale).toBe(200);
    // The tiles link to the new view and keep drawing at 1:200.
    expect(s().settingsViewId).toBe(id);
    expect(s().workingScale).toBe(200);
    expect(useDisplayPrefs.getState().planScale).toBe(200);
  });

  it('the hidden layers shown are saved with the scale', () => {
    s().setActiveView(null);
    const layerId = s().addLayer('Furniture');
    useStore.setState({ hiddenLayerIds: { [layerId]: true } });
    s().setWorkingScale(50);
    const id = s().saveCurrentView(null);
    const v = s().model.views[id];
    expect(v.scale).toBe(50);
    expect(v.hiddenLayers).toEqual([layerId]);
  });

  it('a working scale (a linked view changed to 1:20) is what gets saved', () => {
    const first = s().saveCurrentView(null);
    expect(s().settingsViewId).toBe(first);
    s().setWorkingScale(20);
    const id = s().saveCurrentView(null);
    expect(s().model.views[id].scale).toBe(20);
  });
});

describe('2. The sheet tile Place view button works while its tile is unfocused', () => {
  it('a click focuses the sheet tile and opens the picker for its sheet', () => {
    const level = s().activeLevelId;
    s().addView('plan', 'Plan A', { levelId: level });
    const sheetId = s().addSheet('A1', 'Site');
    s().openSheet(sheetId);
    const sheetTile = s().tiles.focusedTileId;
    expect(s().tiles.tiles[sheetTile].item).toMatchObject({ kind: 'sheet', refId: sheetId });
    const other = s().splitTile(sheetTile, 'down')!;
    s().showInTile(other, { kind: 'plan', refId: null });
    s().focusTile(other);
    expect(s().activeSheetId).toBeNull();

    render(
      <TileIdContext.Provider value={sheetTile}>
        <SheetView sheetId={sheetId} />
      </TileIdContext.Provider>,
    );
    const btn = screen.getByRole('button', { name: 'Place view' });
    expect(btn).toBeEnabled();
    fireEvent.click(btn);
    expect(s().tiles.focusedTileId).toBe(sheetTile);
    expect(s().activeSheetId).toBe(sheetId);
    fireEvent.click(screen.getByRole('menuitem', { name: /Plan A/ }));
    expect(s().sheetPlaceArm).toMatchObject({ kind: 'view' });
  });
});
