// @vitest-environment jsdom
/**
 * Round 26 follow-up: clicking back into a view tile shows its view in
 * Properties. The press moves focus (the rail follows the tile), and the same
 * click is an empty-canvas click whose pointer-up clears the selection and the
 * rail; the follow waits for that release so the clear cannot undo it.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useStore } from '@state/store';
import { useRailFollowsFocus } from '@ui/panels/DocRail';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const pointer = (type: string) => window.dispatchEvent(new Event(type));

describe('the rail follows a refocused view tile through an empty-canvas click', () => {
  it('shows the view after the click that focused its tile cleared the selection', async () => {
    const v = s().addView('plan', 'GROUND FLOOR', { levelId: s().activeLevelId });
    const tiles = s().tiles;
    const f = tiles.focusedTileId;
    renderHook(() => useRailFollowsFocus());
    s().setRailItem(null);

    // The press: focus lands on a tile showing the view.
    pointer('pointerdown');
    act(() => {
      useStore.setState({
        tiles: { ...tiles, tiles: { ...tiles.tiles, [f]: { ...tiles.tiles[f], item: { kind: 'plan', refId: v } } } },
      });
    });
    // The canvas clears the selection on its pointer-up, before the follow runs.
    s().setRailItem(null);
    pointer('pointerup');
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
    expect(s().railItem).toEqual({ kind: 'view', id: v });
  });

  it('follows at once when no pointer is held (keyboard or programmatic focus)', () => {
    const v = s().addView('plan', 'GROUND FLOOR', { levelId: s().activeLevelId });
    const tiles = s().tiles;
    const f = tiles.focusedTileId;
    renderHook(() => useRailFollowsFocus());
    s().setRailItem(null);
    act(() => {
      useStore.setState({
        tiles: { ...tiles, tiles: { ...tiles.tiles, [f]: { ...tiles.tiles[f], item: { kind: 'plan', refId: v } } } },
      });
    });
    expect(s().railItem).toEqual({ kind: 'view', id: v });
  });
});
