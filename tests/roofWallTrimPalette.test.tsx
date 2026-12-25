// @vitest-environment jsdom
/**
 * Roof palette (v92, stage 5): "Trim walls to roof" links the walls under the
 * roof in one step; "Release walls" shows only while walls are linked.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useStore } from '@state/store';
import { RoofActions } from '@ui/palette/RoofActions';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

describe('roof palette: Trim walls to roof', () => {
  it('trims, then offers Release walls, which undoes the link', () => {
    let roofId = '';
    act(() => {
      roofId = useStore.getState().insertRoofDemo();
    });
    render(<RoofActions roofId={roofId} />);
    expect(screen.queryByLabelText('Release walls')).toBeNull();
    fireEvent.click(screen.getByLabelText('Trim walls to roof'));
    const walls = () => Object.values(useStore.getState().model.walls);
    expect(walls().every((w) => w.topRoofId === roofId)).toBe(true);
    fireEvent.click(screen.getByLabelText('Release walls'));
    expect(walls().some((w) => w.topRoofId)).toBe(false);
    expect(screen.queryByLabelText('Release walls')).toBeNull();
  });
});
