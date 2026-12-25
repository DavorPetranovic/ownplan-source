// @vitest-environment jsdom
/**
 * Browser-test round 32, tiles:
 * 1. a 2D drawing's tiles each keep their own view, as plan tiles do: after a
 *    split, picking another view in one tile leaves the other tile on its
 *    view; the focused tile's view still drives the shared view state.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { hostModelOf, viewOf } from '@core/index';
import { tileViewpoint } from '@state/slices/tiles';
import { applyViewpoint, tileTitle, viewpointGroups } from '@ui/tiles/tileModel';
import { clickNode, openTarget } from '@ui/navigator/navActions';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const s = () => useStore.getState();

/** The demo with the Reference drawing open on its first view; returns two of its views. */
const openReference = (): { a: string; b: string; tile: string } => {
  s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));
  expect(s().openItem({ kind: 'drawing-2d', id: 'space_reference' })).toBe(true);
  const views = Object.values(hostModelOf(s()).views).filter((v) => v.itemId === 'space_reference');
  expect(views.length).toBeGreaterThan(1);
  s().setActiveView(views[0].id, { keepSettings: true });
  const tile = Object.values(s().tiles.tiles).find((t) => t.item.kind === 'drawing2d')!.id;
  return { a: views[0].id, b: views[1].id, tile };
};

const itemOf = (id: string) => s().tiles.tiles[id].item;

describe('1. a 2D drawing tile keeps its own view', () => {
  it('a view picked in the new tile after a split leaves the other tile on its view', () => {
    const { a, b, tile } = openReference();
    expect(itemOf(tile)).toEqual({ kind: 'drawing2d', refId: a });
    const right = s().splitTile(tile, 'right')!;
    expect(itemOf(right)).toEqual({ kind: 'drawing2d', refId: a });

    const entry = viewpointGroups(s(), s().tiles.tiles[right])
      .flatMap((g) => g.entries)
      .find((e) => e.viewId === b)!;
    applyViewpoint(s, right, entry);

    expect(itemOf(right)).toEqual({ kind: 'drawing2d', refId: b });
    expect(itemOf(tile)).toEqual({ kind: 'drawing2d', refId: a });
    // The focused tile drives the shared view; the other tile draws its own.
    expect(s().tiles.focusedTileId).toBe(right);
    expect(s().activeViewId).toBe(b);
    expect(tileViewpoint(s(), tile)).toMatchObject({ viewId: a, live: false });
    expect(tileViewpoint(s(), right)).toMatchObject({ viewId: b, live: true });
    expect(tileTitle(s(), s().tiles.tiles[tile]).name).toBe(viewOf(s(), a)!.name);
    expect(tileTitle(s(), s().tiles.tiles[right]).name).toBe(viewOf(s(), b)!.name);
    const checked = viewpointGroups(s(), s().tiles.tiles[tile])
      .flatMap((g) => g.entries)
      .filter((e) => e.checked);
    expect(checked.map((e) => e.viewId)).toEqual([a]);
  });

  it('focusing the other tile brings its view into the shared state, and both tiles stay', () => {
    const { a, b, tile } = openReference();
    const right = s().splitTile(tile, 'right')!;
    s().showInTile(right, { kind: 'drawing2d', refId: b });
    s().focusTile(tile);
    expect(s().activeViewId).toBe(a);
    expect(itemOf(tile)).toEqual({ kind: 'drawing2d', refId: a });
    expect(itemOf(right)).toEqual({ kind: 'drawing2d', refId: b });
  });

  it('the plain drawing entry in one tile leaves the other tile on its view', () => {
    const { a, tile } = openReference();
    const right = s().splitTile(tile, 'right')!;
    const plain = viewpointGroups(s(), s().tiles.tiles[right])
      .flatMap((g) => g.entries)
      .find((e) => e.key === 'drawing')!;
    applyViewpoint(s, right, plain);
    expect(itemOf(right)).toEqual({ kind: 'drawing2d', refId: 'space_reference' });
    expect(s().activeViewId).toBeNull();
    expect(itemOf(tile)).toEqual({ kind: 'drawing2d', refId: a });
  });

  it('a view opened from outside the tiles goes to the focused tile only', () => {
    const { a, b, tile } = openReference();
    const right = s().splitTile(tile, 'right')!;
    s().setActiveView(b, { keepSettings: true });
    expect(itemOf(right)).toEqual({ kind: 'drawing2d', refId: b });
    expect(itemOf(tile)).toEqual({ kind: 'drawing2d', refId: a });
  });

  it('a view another drawing tile shows, opened from the Navigator, takes focus to that tile', () => {
    const { a, b, tile } = openReference();
    const right = s().splitTile(tile, 'right')!;
    s().showInTile(right, { kind: 'drawing2d', refId: b });
    expect(s().tiles.focusedTileId).toBe(right);
    // The row of view a is not marked (only the focused tile's view is), so a click opens it.
    clickNode(
      { key: `view:${a}`, label: 'a', action: 'open', target: { t: 'view', id: a } },
      false,
    );
    expect(s().tiles.focusedTileId).toBe(tile);
    expect(s().activeViewId).toBe(a);
    expect(itemOf(tile)).toEqual({ kind: 'drawing2d', refId: a });
    expect(itemOf(right)).toEqual({ kind: 'drawing2d', refId: b });
  });

  it('leaving the drawing and opening it again from the Navigator keeps each tile on its view', () => {
    const { a, b, tile } = openReference();
    const right = s().splitTile(tile, 'right')!;
    s().showInTile(right, { kind: 'drawing2d', refId: b });
    s().closeItem();
    expect(s().activeSpaceId).not.toBe('space_reference');
    expect(Object.values(s().tiles.tiles).some((t) => t.item.kind === 'drawing2d')).toBe(false);
    openTarget({ t: 'drawing2d', id: 'space_reference' });
    expect(s().activeSpaceId).toBe('space_reference');
    expect(itemOf(tile)).toEqual({ kind: 'drawing2d', refId: a });
    expect(itemOf(right)).toEqual({ kind: 'drawing2d', refId: b });
    expect(s().activeViewId).toBe(s().tiles.tiles[s().tiles.focusedTileId].item.refId);
  });

  it('a tile whose view is deleted falls back to the plain drawing', () => {
    const { a, b, tile } = openReference();
    const right = s().splitTile(tile, 'right')!;
    s().showInTile(right, { kind: 'drawing2d', refId: b });
    s().deleteView(a);
    expect(itemOf(tile)).toEqual({ kind: 'drawing2d', refId: 'space_reference' });
    expect(itemOf(right)).toEqual({ kind: 'drawing2d', refId: b });
  });

  it('a split drawing comes back with each tile on its own view after save and reload', () => {
    const { a, b, tile } = openReference();
    const right = s().splitTile(tile, 'right')!;
    s().showInTile(right, { kind: 'drawing2d', refId: b });
    const json = s().exportJson();
    useStore.setState(INITIAL_STATE, true);
    s().loadJson(json);
    expect(s().activeSpaceId).toBe('space_reference');
    expect(s().activeViewId).toBe(b);
    const refs = Object.values(s().tiles.tiles)
      .filter((t) => t.item.kind === 'drawing2d')
      .map((t) => t.item.refId)
      .sort();
    expect(refs).toEqual([a, b].sort());
  });
});
