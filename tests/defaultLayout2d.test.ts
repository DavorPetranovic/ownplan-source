// @vitest-environment jsdom
/**
 * Default opening layout (2026-11-08): the 2D plan alone, in one pane.
 * The app starts that way, and a file without saved tiles opens that way. The
 * demo opens on a 3D view instead (demoView.test.ts). A project that saved its
 * own tiles reopens as it was left.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FILE_DEFAULT_LAYOUT, useStore } from '@state/store';
import { tileOrder } from '@state/tileLayout';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
});
const s = () => useStore.getState();
const kinds = () => tileOrder(s().tiles.tree).map((id) => s().tiles.tiles[id].item.kind);

describe('the default opening layout', () => {
  it('is one 2D plan pane', () => {
    expect(FILE_DEFAULT_LAYOUT).toBe('2d');
    expect(INITIAL_STATE.viewportLayout).toBe('2d');
    expect(tileOrder(INITIAL_STATE.tiles.tree).map((id) => INITIAL_STATE.tiles.tiles[id].item.kind)).toEqual(['plan']);
  });

  it('a file without saved tiles opens on it, after any other layout', () => {
    s().setViewportLayout('split-v');
    s().loadJson(readFileSync(join(__dirname, '..', 'examples', 'demo.json'), 'utf8'));
    expect(kinds()).toEqual(['plan']);
    expect(s().viewportLayout).toBe('2d');
  });

  it('a project that saved a split reopens split', () => {
    s().setViewportLayout('split-h');
    const saved = s().exportJson();
    s().setViewportLayout('2d');
    s().loadJson(saved);
    expect(kinds()).toHaveLength(2);
  });
});
