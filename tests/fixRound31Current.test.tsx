// @vitest-environment jsdom
/**
 * Round 31 follow-up: with several tiles shown, every shown item is marked in
 * the Navigator, but only the focused tile's row reads as current (bar, bold,
 * aria-current); the others are marked as shown.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, render } from '@testing-library/react';
import { useStore } from '@state/store';
import { DocNavigator } from '@ui/navigator/DocNavigator';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

describe('the focused tile reads as current in the Navigator', () => {
  it('marks both storeys but gives aria-current only to the focused tile', () => {
    const levels = Object.keys(s().model.levels);
    const a = levels[0];
    const b = s().addLevel ? (s().addLevel('Upper'), Object.keys(s().model.levels).find((id) => !levels.includes(id))!) : levels[1];
    // The app opens on one 2D tile; build the two-tile split this test needs.
    act(() => s().setViewportLayout('split-h'));
    const tiles = s().tiles;
    const ids = Object.keys(tiles.tiles);
    const [t1, t2] = ids;
    act(() => {
      useStore.setState({
        tiles: {
          ...tiles,
          tiles: {
            ...tiles.tiles,
            [t1]: { ...tiles.tiles[t1], item: { kind: 'plan', refId: null, levelId: a } },
            [t2]: { ...tiles.tiles[t2], item: { kind: 'plan', refId: null, levelId: b } },
          },
          focusedTileId: t1,
        },
        activeLevelId: a,
      });
    });
    const { container } = render(<DocNavigator />);
    const row = (id: string) => container.querySelector(`[data-key="storey:${id}"]`) as HTMLElement | null;
    const ra = row(a);
    const rb = row(b);
    expect(ra?.className).toContain('on');
    expect(rb?.className).toContain('on');
    expect(ra?.getAttribute('aria-current')).toBe('true');
    expect(rb?.getAttribute('aria-current')).toBeNull();
    expect(rb?.className).toContain('shown');
    expect(ra?.className).not.toContain('shown');
  });

  it('styles a shown-only row without the current bar', () => {
    const css = readFileSync(resolve(__dirname, '../src/ui/navigator/navigator.css'), 'utf8');
    expect(css).toMatch(/\.dn-row\.on\.shown\s*\{[^}]*background:\s*transparent/);
  });
});
