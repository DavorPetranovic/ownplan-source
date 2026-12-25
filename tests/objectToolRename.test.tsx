// @vitest-environment jsdom
/**
 * Dev Notes e3fd12e7 and 4d4b3726: the Objects box right-click reads "New
 * object" / "New revolve object" (and so do the command palette and the
 * Project tab's New menu); the Place command is now "Object" (id kept as
 * 'insert.place') and it lists and places both plain and revolve objects
 * (since Dev Note 33840ea1 from its card in Properties, not a panel of its own).
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { emptyModel } from '@core/index';
import { useStore } from '@state/store';
import { getCommand } from '../src/ui/commands';
import { menuFor, type NavNode } from '@ui/navigator/navModel';
import { ToolProperties } from '@ui/panels/ToolProperties';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});
const s = () => useStore.getState();

describe('New object wording (e3fd12e7)', () => {
  it('the Objects box menu says New object and New revolve object', () => {
    const node = { creates: 'definition', target: { t: 'box', id: 'pk:objects' } } as unknown as NavNode;
    const items = menuFor(node, { sheetOpen: false, host: emptyModel() });
    expect(items.map((i) => [i.id, i.label])).toEqual([
      ['newObject', 'New object'],
      ['newRevolve', 'New revolve object'],
    ]);
  });

  it('the command palette uses the same words, ids unchanged', () => {
    expect(getCommand('space.newObject')?.label).toBe('New Object');
    expect(getCommand('space.newRevolve')?.label).toBe('New Revolve Object');
  });
});

describe('Place is now Object (4d4b3726)', () => {
  it('keeps the insert.place id under the Object label', () => {
    const cmd = getCommand('insert.place');
    expect(cmd?.label).toBe('Object');
    expect(cmd?.description).toMatch(/plain or revolve/);
  });

  it('the card lists plain and revolve objects and places either kind', () => {
    const objSid = s().addObjectSpace();
    const revSid = s().addRevolveSpace();
    s().ensureHostActive();
    const host = s().activeSpaceId;
    expect(host).not.toBe(objSid);
    expect(host).not.toBe(revSid);
    const placeObject = vi.fn(() => null);
    const placeRevolve = vi.fn(() => null);
    useStore.setState({ placeObject, placeRevolve, placePanelOpen: true });
    render(<ToolProperties />);
    expect(screen.getByText('New object')).toBeInTheDocument();
    fireEvent.click(screen.getByText(s().spaces[objSid].name));
    fireEvent.click(screen.getByText(s().spaces[revSid].name));
    expect(placeObject).toHaveBeenCalledWith(objSid);
    expect(placeRevolve).toHaveBeenCalledWith(revSid);
  });
});
