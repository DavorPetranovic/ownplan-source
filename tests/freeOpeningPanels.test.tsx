// @vitest-environment jsdom
/**
 * Free doors and windows (v118), the panels: the Host row at the top of the
 * New door card, the rows a free opening's card shows (no Offset), the palette
 * verbs (Detach from wall / Host in wall, Rotate), the commands and the status
 * bar prompt.
 */
import './ui/indexedDBStub'; // must load before @state/store
import '@state/slices/openingCatalog'; // registers the catalog with the store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createWall, emptyModel, isFreeOpening, LEVEL_0_ID } from '@core/index';
import { useStore } from '@state/store';
import { ToolProperties, OpeningProperties } from '@ui/panels/ToolProperties';
import { OpeningActions } from '@ui/palette/OpeningActions';
import { getCommand } from '@ui/commands';
import { commandHint } from '@ui/StatusBar';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();

beforeEach(() => {
  useStore.setState(INITIAL_STATE, true);
  const m = emptyModel();
  createWall(m, [[0, 0], [6000, 0]], 'W', { thickness: 200 });
  useStore.setState({ model: m, history: { past: [], future: [] }, notice: null, activeLevelId: LEVEL_0_ID });
});
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

describe('the New door card', () => {
  it('starts with Host, and None shows the depth and the layer', () => {
    s().startOpeningTool('door');
    render(<ToolProperties />);
    const host = screen.getByRole('group', { name: 'Host' });
    expect(host).toBeTruthy();
    expect(screen.queryByLabelText('Depth')).toBeNull();
    expect(screen.queryByLabelText('Layer')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'None' }));
    expect(s().toolDefaults.door.standalone).toBe(true);
    expect(screen.getByLabelText('Depth')).toBeTruthy();
    expect(screen.getByLabelText('Layer')).toBeTruthy();
    expect(commandHint(s())).toBe('Door (free): click its centre, then the side it opens to');
    fireEvent.click(screen.getByRole('button', { name: 'Wall' }));
    expect(s().toolDefaults.door.standalone).toBe(false);
  });
});

describe('a free opening', () => {
  const placeFreeWindow = (): string => {
    getCommand('model.window.free')!.run(s());
    expect(s().openingTool?.kind).toBe('window');
    s().placeOpeningAt([2000, 2000]);
    expect(commandHint(s())).toBe('Window (free): click its direction');
    const id = s().placeOpeningAt([3000, 2000])!;
    s().cancelOpeningTool();
    return id;
  };

  it('shows its place and storey in Properties, with no Offset', () => {
    const id = placeFreeWindow();
    render(<OpeningProperties openingId={id} />);
    expect(screen.queryByLabelText('Offset')).toBeNull();
    for (const label of ['X', 'Y', 'Angle', 'Depth', 'Storey', 'Layer', 'Renovation']) expect(screen.getByLabelText(label)).toBeTruthy();
  });

  it('the palette hosts it in a wall, and detaches it again', () => {
    const id = placeFreeWindow();
    s().updateOpening(id, { free: { at: [3000, 0] } });
    const view = render(<OpeningActions openingId={id} />);
    for (const label of ['Move', 'Move a copy', 'Move copies', 'Rotate', 'Rotate a copy', 'Rotate copies', 'Mirror', 'Mirror a copy'])
      expect(screen.getByLabelText(label)).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Host in wall'));
    expect(isFreeOpening(s().model.openings![id])).toBe(false);
    view.rerender(<OpeningActions openingId={id} />);
    expect(screen.queryByLabelText('Rotate')).toBeNull();
    fireEvent.click(screen.getByLabelText('Detach from wall'));
    expect(isFreeOpening(s().model.openings![id])).toBe(true);
  });
});
