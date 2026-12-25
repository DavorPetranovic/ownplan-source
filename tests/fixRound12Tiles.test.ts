/**
 * Browser-test round 12, tiles:
 * 1. picking 3D in a plan tile's menu keeps focus on that tile when the live
 *    2D tile hands over to another plan tile;
 * 2. a plan tile that comes back to the linked view takes the view's scale
 *    again (focus, and setActiveView with the settings kept);
 * 3. a stored layout keeps a tile's `back` item (sheet and cut tiles);
 * 4. inside a 2D drawing the tile menu has no Storeys group.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { setTileItem, singleLayout, splitTile, validLayout, type TileLayout } from '@state/tileLayout';
import { backItem } from '@state/slices/tiles';
import { applyViewpoint, viewpointGroups } from '@ui/tiles/tileModel';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));
const planTileId = () => Object.values(s().tiles.tiles).find((t) => t.item.kind === 'plan')!.id;

describe('1. picking 3D in a tile menu keeps focus on that tile', () => {
  it('the live 2D tile hands over without moving focus or other tiles', () => {
    loadDemo();
    s().setViewportLayout('2d');
    const levels = Object.keys(s().model.levels);
    const a = planTileId();
    const b = s().splitTile(a, 'right')!;
    const c = s().splitTile(b, 'right')!;
    const l1 = levels.find((id) => id !== s().activeLevelId)!;
    const l2 = levels.find((id) => id !== s().activeLevelId && id !== l1)!;
    s().showInTile(c, { kind: 'plan', refId: null, levelId: l2 });
    s().showInTile(b, { kind: 'plan', refId: null, levelId: l1 });
    expect(s().tiles.focusedTileId).toBe(b);
    expect(s().activeLevelId).toBe(l1);
    const aBefore = s().tiles.tiles[a].item;
    const cBefore = s().tiles.tiles[c].item;

    const entry = viewpointGroups(s(), s().tiles.tiles[b])
      .find((g) => g.label === '3D')!
      .entries.find((e) => e.key === '3d')!;
    applyViewpoint(s, b, entry);

    expect(s().tiles.tiles[b].item).toEqual({ kind: '3d', refId: null });
    expect(s().tiles.focusedTileId).toBe(b);
    expect(s().tiles.tiles[a].item).toEqual(aBefore);
    expect(s().tiles.tiles[c].item).toEqual(cBefore);
    // The shared storey speaks for the plan tile that is live now.
    expect(s().activeLevelId).toBe(l2);
  });
});

describe('2. the linked view takes its scale again when a tile shows it', () => {
  const setup = () => {
    loadDemo();
    s().setViewportLayout('2d');
    useStore.setState({ workingScale: 200 });
    const a = planTileId();
    const view = s().saveCurrentView(null);
    expect(s().settingsViewId).toBe(view);
    expect(s().tiles.tiles[a].item).toMatchObject({ kind: 'plan', refId: view });
    return { a, view };
  };

  it('focus back on the view tile restores the view scale', () => {
    const { a, view } = setup();
    const b = s().splitTile(a, 'down')!;
    const other = Object.keys(s().model.levels).find((id) => id !== s().activeLevelId)!;
    const entry = viewpointGroups(s(), s().tiles.tiles[b])
      .find((g) => g.label === 'Storeys')!
      .entries.find((e) => e.levelId === other)!;
    applyViewpoint(s, b, entry);
    expect(s().activeViewId).toBeNull();
    expect(s().workingScale).toBeNull();

    s().focusTile(a);

    expect(s().activeViewId).toBe(view);
    expect(s().settingsViewId).toBe(view);
    expect(s().workingScale).toBe(200);
  });

  it('setActiveView with the settings kept restores the linked view scale', () => {
    const { view } = setup();
    s().setActiveView(null);
    expect(s().workingScale).toBeNull();
    s().setActiveView(view, { keepSettings: true });
    expect(s().workingScale).toBe(200);
  });
});

describe('3. a stored layout keeps the tile back item', () => {
  const build = (): TileLayout => {
    let l = singleLayout('p', { kind: 'plan', refId: 'view_ff' });
    l = splitTile(l, 'p', 'right', 'q')!;
    l = setTileItem(l, 'q', { kind: 'sheet', refId: 'sheet_a' });
    l = splitTile(l, 'q', 'down', 'r')!;
    l = setTileItem(l, 'r', { kind: 'plan', refId: null, levelId: 'L1' });
    l = setTileItem(l, 'r', { kind: 'cut', refId: 'sec_1' });
    return l;
  };

  it('round trips through JSON', () => {
    const l = build();
    expect(l.tiles.q.back).toEqual({ kind: 'plan', refId: 'view_ff' });
    expect(l.tiles.r.back).toEqual({ kind: 'plan', refId: null, levelId: 'L1' });
    const back = validLayout(JSON.parse(JSON.stringify(l)))!;
    expect(back.tiles.q.back).toEqual({ kind: 'plan', refId: 'view_ff' });
    expect(back.tiles.r.back).toEqual({ kind: 'plan', refId: null, levelId: 'L1' });
    expect(back.tiles.p.back).toBeUndefined();
  });

  it('drops a back item that is malformed or does not fit the tile', () => {
    const raw = JSON.parse(JSON.stringify(build()));
    raw.tiles.q.back = { kind: 'sheet', refId: 'sheet_b' }; // a sheet does not go back to a sheet
    raw.tiles.r.back = { kind: '3d', refId: null }; // a cut goes back to a plan only
    raw.tiles.p.back = { kind: 'plan', refId: null }; // a plan has nothing to go back to
    const l = validLayout(raw)!;
    expect(l.tiles.q.back).toBeUndefined();
    expect(l.tiles.r.back).toBeUndefined();
    expect(l.tiles.p.back).toBeUndefined();
    raw.tiles.q.back = { kind: 'bogus', refId: 7 };
    expect(validLayout(raw)!.tiles.q.back).toBeUndefined();
  });

  it('store: a restored sheet tile still goes back to the view it came from', () => {
    loadDemo();
    s().setViewportLayout('2d');
    const levels = Object.keys(s().model.levels);
    const a = planTileId();
    const other = levels.find((id) => id !== s().activeLevelId)!;
    const b = s().splitTile(a, 'right')!;
    s().showInTile(b, { kind: 'plan', refId: null, levelId: other });
    const sheet = s().addSheet();
    s().showInTile(b, { kind: 'sheet', refId: sheet });
    expect(s().tiles.tiles[b].item).toEqual({ kind: 'sheet', refId: sheet });
    const stored = JSON.parse(JSON.stringify(s().tiles));
    expect(s().applyTileLayout(stored)).toBe(true);
    expect(s().tiles.tiles[b].back).toEqual({ kind: 'plan', refId: null, levelId: other });
    expect(backItem(s(), s().tiles.tiles[b])).toEqual({ kind: 'plan', refId: null, levelId: other });
  });
});

describe('4. a 2D drawing tile menu has no model storeys', () => {
  it('lists the drawing itself and its views only', () => {
    loadDemo();
    expect(s().openItem({ id: 'space_reference' })).toBe(true);
    const tile = s().tiles.tiles[s().tiles.focusedTileId];
    const groups = viewpointGroups(s(), tile);
    expect(groups.map((g) => g.label)).toEqual(['Views']);
    const first = groups[0].entries[0];
    expect(first).toMatchObject({ key: 'drawing', label: 'Reference', viewId: null });
    expect(groups[0].entries.every((e) => e.item.kind === 'drawing2d')).toBe(true);
    // A view, then the plain drawing again.
    const view = groups[0].entries[1];
    if (view) {
      applyViewpoint(s, tile.id, view);
      expect(s().activeViewId).toBe(view.viewId);
      applyViewpoint(s, tile.id, viewpointGroups(s(), s().tiles.tiles[tile.id])[0].entries[0]);
      expect(s().activeViewId).toBeNull();
    }
    expect(first.checked || !!s().activeViewId).toBe(true);
  });
});
