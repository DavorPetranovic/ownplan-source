// @vitest-environment jsdom
/**
 * Round 7 review: the Window menu's Split Tile Right / Down keep the same
 * pixel floor as the tile's own split icons (both halves at least MIN_TILE_PX).
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { MIN_TILE_PX } from '@state/tileLayout';
import { getCommand, isEnabled } from '@ui/commands/registry';
import '@ui/commands/appCommands';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  document.body.innerHTML = '';
  useStore.setState(INITIAL_STATE, true);
});

const s = () => useStore.getState();

/** Put the focused tile on screen at `w` x `h` CSS px. */
const mountFocused = (w: number, h: number) => {
  const el = document.createElement('div');
  el.setAttribute('data-tile', s().tiles.focusedTileId);
  el.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: w, bottom: h, width: w, height: h, toJSON: () => ({}) }) as DOMRect;
  document.body.appendChild(el);
};

describe('split commands respect the tile minimum', () => {
  it('turn off the split whose halves would be under MIN_TILE_PX', () => {
    mountFocused(MIN_TILE_PX * 2 - 1, MIN_TILE_PX * 2 + 100);
    expect(isEnabled(getCommand('window.splitTileRight')!, s())).toBe(false);
    expect(isEnabled(getCommand('window.splitTileDown')!, s())).toBe(true);
  });

  it('stay on for a tile that is not on screen', () => {
    expect(isEnabled(getCommand('window.splitTileRight')!, s())).toBe(true);
    expect(isEnabled(getCommand('window.splitTileDown')!, s())).toBe(true);
  });
});
