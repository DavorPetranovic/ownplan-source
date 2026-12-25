// @vitest-environment jsdom
/**
 * View tiles (S5; K-20 to K-23, M9 B, A8, A9): the pure tile tree (split,
 * close, normalise, the six-tile cap, divider sizes), routing by kind and by
 * the `at` stamp with the focused-tile fallback, and the store side: the
 * sheet follows the focused tile, opening routes, a plan tile keeps its own
 * storey (S6, more in tileViewpoint.test.ts), F2/F3/the splits rebuild the tiles, and the
 * tiles travel through viewspaces, the session file, an item's working copy,
 * the Tab and Esc handlers and the per-tile 3D display bundle.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useStore } from '@state/store';
import {
  MAX_TILES,
  classifyLayout,
  closeOtherTiles,
  closeTile,
  dragSizes,
  normaliseTree,
  presetLayout,
  routeOpen,
  routeTarget,
  setTileItem,
  singleLayout,
  splitTile,
  tileOrder,
  tileRects,
  validLayout,
  type TileItem,
  type TileLayout,
  type TileNode,
} from '@state/tileLayout';
import { registerCameraGetter, registerCamera3dGetter, captureCamera } from '@render/cameraBridge';
import { TileIdContext } from '@render/tileContext';
import { tileOwn3dView, useTilePane3d } from '@render/usePane3dView';
import { pane3dFromView } from '@state/slices/sheets';
import { handleGlobalKey, tabCyclesHover } from '@ui/globalKeys';
import { getCommand } from '@ui/commands';
import { tileTitle, viewpointGroups, applyViewpoint } from '@ui/tiles/tileModel';
import { clickNode } from '@ui/navigator/navActions';
import type { NavNode, NavTarget } from '@ui/navigator/navModel';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
  registerCameraGetter(null);
  registerCamera3dGetter(null);
});

const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));

const PLAN: TileItem = { kind: 'plan', refId: null };
const THREE_D: TileItem = { kind: '3d', refId: null };
const sheet = (id: string): TileItem => ({ kind: 'sheet', refId: id });
/** A storey plan in the store names its storey (S6); the active one by default. */
const storey = (levelId: string = s().activeLevelId): TileItem => ({ ...PLAN, levelId });

let n = 0;
const nid = () => `t${++n}`;

/** Items of the store's tiles in reading order. */
const items = () => tileOrder(s().tiles.tree).map((id) => s().tiles.tiles[id].item);
const focused = () => s().tiles.tiles[s().tiles.focusedTileId];

describe('tile tree (pure)', () => {
  it('split right and split down insert a tile with the same item and focus it', () => {
    const one = singleLayout('a', PLAN);
    const two = splitTile(one, 'a', 'right', 'b')!;
    expect(two.tree).toEqual({ t: 'split', dir: 'row', kids: [{ t: 'leaf', id: 'a' }, { t: 'leaf', id: 'b' }], sizes: [0.5, 0.5] });
    expect(two.tiles.b.item).toEqual(PLAN);
    expect(two.focusedTileId).toBe('b');
    const three = splitTile(two, 'b', 'down', 'c')!;
    expect(tileOrder(three.tree)).toEqual(['a', 'b', 'c']);
    expect(three.tree.t === 'split' && three.tree.kids[1].t).toBe('split');
    // A split along the parent's direction joins it and halves the tile's share.
    const four = splitTile(three, 'a', 'right', 'd')!;
    expect(four.tree.t === 'split' && four.tree.kids.length).toBe(3);
    expect(four.tree.t === 'split' && four.tree.sizes).toEqual([0.25, 0.25, 0.5]);
  });

  it('caps at six tiles and never closes the last one', () => {
    let l: TileLayout = singleLayout('t0', PLAN);
    for (let i = 1; i < MAX_TILES; i++) l = splitTile(l, l.focusedTileId, i % 2 ? 'right' : 'down', `t${i}x`)!;
    expect(Object.keys(l.tiles)).toHaveLength(MAX_TILES);
    expect(splitTile(l, l.focusedTileId, 'right', 'more')).toBeNull();
    expect(closeTile(singleLayout('only', PLAN), 'only')).toBeNull();
    expect(closeOtherTiles(singleLayout('only', PLAN), 'only')).toBeNull();
  });

  it('close gives the share to the neighbour, normalises and moves focus to the tile before', () => {
    const l = splitTile(splitTile(singleLayout('a', PLAN), 'a', 'right', 'b')!, 'b', 'down', 'c')!;
    const closed = closeTile(l, 'c')!;
    expect(closed.tree).toEqual({ t: 'split', dir: 'row', kids: [{ t: 'leaf', id: 'a' }, { t: 'leaf', id: 'b' }], sizes: [0.5, 0.5] });
    expect(closed.focusedTileId).toBe('b');
    const back = closeTile(closed, 'b')!;
    expect(back.tree).toEqual({ t: 'leaf', id: 'a' });
    expect(back.focusedTileId).toBe('a');
  });

  it('normalise flattens a split nested in one of the same direction and drops one-kid splits', () => {
    const tree: TileNode = {
      t: 'split',
      dir: 'row',
      sizes: [0.5, 0.5],
      kids: [
        { t: 'leaf', id: 'a' },
        { t: 'split', dir: 'row', sizes: [0.5, 0.5], kids: [{ t: 'leaf', id: 'b' }, { t: 'split', dir: 'col', sizes: [1], kids: [{ t: 'leaf', id: 'c' }] }] },
      ],
    };
    expect(normaliseTree(tree)).toEqual({
      t: 'split',
      dir: 'row',
      sizes: [0.5, 0.25, 0.25],
      kids: [{ t: 'leaf', id: 'a' }, { t: 'leaf', id: 'b' }, { t: 'leaf', id: 'c' }],
    });
  });

  it('tile boxes and dividers follow the sizes; a divider drag keeps a minimum share', () => {
    const l = splitTile(splitTile(singleLayout('a', PLAN), 'a', 'right', 'b')!, 'b', 'down', 'c')!;
    const { tiles, dividers } = tileRects(l.tree);
    expect(tiles.a).toEqual({ x: 0, y: 0, w: 0.5, h: 1 });
    expect(tiles.c).toEqual({ x: 0.5, y: 0.5, w: 0.5, h: 0.5 });
    expect(dividers.map((d) => [d.dir, d.at]).sort()).toEqual([
      ['col', 0.5],
      ['row', 0.5],
    ]);
    expect(dragSizes([0.5, 0.5], 0, { x: 0, y: 0, w: 1, h: 1 }, 'row', 0.3)).toEqual([0.3, 0.7]);
    expect(dragSizes([0.5, 0.5], 0, { x: 0, y: 0, w: 1, h: 1 }, 'row', 0.01)[0]).toBeCloseTo(0.08);
  });

  it('validLayout accepts a saved layout and rejects broken ones', () => {
    const l = splitTile(singleLayout('a', PLAN), 'a', 'right', 'b', THREE_D)!;
    expect(validLayout(JSON.parse(JSON.stringify(l)))).toEqual(l);
    expect(validLayout({ tree: { t: 'leaf', id: 'x' }, tiles: {}, focusedTileId: 'x' })).toBeNull();
    expect(validLayout({ tree: { t: 'leaf', id: 'x' }, tiles: { x: { item: { kind: 'bogus' } } } })).toBeNull();
    expect(validLayout(null)).toBeNull();
    // A stale focus falls back to the first tile.
    expect(validLayout({ ...l, focusedTileId: 'gone' })!.focusedTileId).toBe('a');
  });
});

describe('routing (K-20)', () => {
  /** Plan | 3D | sheet S1 | plan, with stamps in that order; focus on the 3D tile. */
  const four = (): TileLayout => {
    let l = singleLayout('p1', PLAN);
    l = splitTile(l, 'p1', 'right', 'd3', THREE_D)!;
    l = splitTile(l, 'd3', 'right', 's1', sheet('S1'))!;
    l = splitTile(l, 's1', 'right', 'p2', PLAN)!;
    return { ...l, focusedTileId: 'd3' };
  };

  it('goes to the tile already showing the item', () => {
    expect(routeTarget(four(), sheet('S1'))).toBe('s1');
  });

  it('else to the tile that last showed the same kind (by the at-stamp)', () => {
    const l = four();
    expect(routeTarget(l, sheet('S2'))).toBe('s1');
    // p2 was stamped after p1; restamp p1 and it wins.
    expect(routeTarget(l, { kind: 'cut', refId: 'sec' })).toBe('p2');
    expect(routeTarget(setTileItem(l, 'p1', PLAN), { kind: 'cut', refId: 'sec' })).toBe('p1');
  });

  it('else to the focused tile; a 2D drawing is a kind of its own', () => {
    const l = four();
    expect(routeTarget(l, { kind: 'drawing2d', refId: 'ref' })).toBe('d3');
    const noSheet = closeTile(l, 's1')!;
    expect(routeTarget({ ...noSheet, focusedTileId: 'p1' }, sheet('S9'))).toBe('p1');
  });

  it('routeOpen gives the item, stamps and focuses the target', () => {
    const { layout, tileId } = routeOpen(four(), sheet('S2'));
    expect(tileId).toBe('s1');
    expect(layout.tiles.s1.item).toEqual(sheet('S2'));
    expect(layout.focusedTileId).toBe('s1');
    expect(layout.tiles.s1.at).toBe(layout.stamp);
  });

  it('classic layouts map onto tiles and keep the tiles that fit', () => {
    const l = four();
    expect(classifyLayout(l)).toBe('split-v');
    const solo3d = presetLayout(l, '3d', { newId: nid, item2d: PLAN, canShow3D: true });
    expect(Object.keys(solo3d.tiles)).toEqual(['d3']);
    const split = presetLayout(solo3d, 'split-h', { newId: nid, item2d: PLAN, canShow3D: true });
    expect(classifyLayout(split)).toBe('split-h');
    expect(Object.keys(split.tiles)).toContain('d3');
    // No 3D in a 2D drawing: every layout is one 2D tile.
    const flat = presetLayout(singleLayout('x', { kind: 'drawing2d', refId: 'r' }), 'split-v', {
      newId: nid,
      item2d: { kind: 'drawing2d', refId: 'r' },
      canShow3D: false,
    });
    expect(classifyLayout(flat)).toBe('2d');
    expect(Object.keys(flat.tiles)).toEqual(['x']);
  });
});

describe('tiles in the store', () => {
  /** The demo with two sheets and a section view, on a plan | 3D split. */
  const demo = () => {
    loadDemo();
    s().setViewportLayout('split-v');
    const a = s().addSheet('A1', 'Plans');
    s().setActiveSheet(null);
    const b = s().addSheet('A1', 'Sections');
    s().setActiveSheet(null);
    const sec = s().addView('section', 'Section A');
    return { a, b, sec };
  };

  it('opens on a single 2D plan tile; F2 / F3 / the splits rebuild the tiles', () => {
    expect(classifyLayout(s().tiles)).toBe('2d');
    expect(s().viewportLayout).toBe('2d');
    expect(Object.keys(s().tiles.tiles)).toHaveLength(1);
    const before = Object.keys(s().tiles.tiles);
    s().setViewportLayout('2d');
    expect(s().viewportLayout).toBe('2d');
    expect(items()).toEqual([storey()]);
    expect(before).toContain(s().tiles.focusedTileId); // the plan tile was kept
    s().setViewportLayout('split-v');
    const root = s().tiles.tree;
    expect(root.t === 'split' && root.dir).toBe('row');
    getCommand('window.viewport3d')!.run(s());
    expect(items()).toEqual([THREE_D]);
  });

  it('a sheet opens in the focused tile; the sheet follows focus; the next sheet reuses the sheet tile', () => {
    const { a, b } = demo();
    const planTile = tileOrder(s().tiles.tree)[0];
    s().focusTile(planTile);
    s().openSheet(a);
    expect(focused().item).toEqual(sheet(a));
    expect(s().activeSheetId).toBe(a);
    // Split the sheet tile and put the plan back in the new tile.
    const other = s().splitTile(s().tiles.focusedTileId, 'right')!;
    expect(s().tiles.tiles[other].item).toEqual(sheet(a));
    applyViewpoint(s, other, viewpointGroups(s(), s().tiles.tiles[other])[0].entries[0]);
    expect(s().tiles.tiles[other].item.kind).toBe('plan');
    expect(s().activeSheetId).toBeNull(); // focus is on the plan tile
    // The sheet tile kept its sheet; the next sheet goes there.
    s().openSheet(b);
    const sheetTiles = Object.values(s().tiles.tiles).filter((t) => t.item.kind === 'sheet');
    expect(sheetTiles.map((t) => t.item.refId)).toEqual([b]);
    expect(s().activeSheetId).toBe(b);
    expect(s().tiles.tiles[other].item.kind).toBe('plan');
  });

  it('a Navigator open of an item another tile shows focuses that tile; the focused one is a no-op (UI-18)', () => {
    const { a } = demo();
    const [first, threeD] = tileOrder(s().tiles.tree);
    s().focusTile(first);
    s().openSheet(a);
    expect(s().tiles.tiles[first].item).toEqual(sheet(a));
    s().focusTile(threeD);
    expect(s().activeSheetId).toBeNull();
    const row = (key: string, target: NavTarget): NavNode => ({ key, label: key, action: 'open', target });
    // The sheet row is marked open (its tile shows it), yet the click opens it there and focuses that tile.
    clickNode(row(`sheet:${a}`, { t: 'sheet', id: a }), true);
    expect(s().tiles.focusedTileId).toBe(first);
    expect(s().activeSheetId).toBe(a);
    expect(s().tiles.tiles[threeD].item).toEqual(THREE_D);
    // Again on the focused tile: nothing changes.
    const before = s().tiles;
    clickNode(row(`sheet:${a}`, { t: 'sheet', id: a }), true);
    expect(s().tiles).toBe(before);
    // The 3D row, open in the 3D tile, brings focus back there.
    clickNode(row('3d', { t: '3d' }), true);
    expect(s().tiles.focusedTileId).toBe(threeD);
    expect(s().tiles.tiles[first].item).toEqual(sheet(a));
  });

  it('opening a plan or a cut from a sheet tile routes to the plan tile and leaves the sheet showing', () => {
    const { a, sec } = demo();
    s().focusTile(tileOrder(s().tiles.tree)[0]);
    s().openSheet(a);
    const sheetTile = s().tiles.focusedTileId;
    const planTile = s().splitTile(sheetTile, 'down')!;
    s().showInTile(planTile, PLAN);
    s().focusTile(sheetTile);
    expect(s().activeSheetId).toBe(a);
    s().setActiveView(sec); // e.g. a section from the Navigator
    expect(s().tiles.focusedTileId).toBe(planTile);
    expect(s().tiles.tiles[planTile].item).toEqual({ kind: 'cut', refId: sec });
    expect(s().tiles.tiles[sheetTile].item).toEqual(sheet(a));
    expect(s().activeSheetId).toBeNull();
  });

  it('closing the sheet turns its tile into the plan; a deleted sheet does too', () => {
    const { a, b } = demo();
    s().openSheet(a);
    const t = s().tiles.focusedTileId;
    s().setActiveSheet(null);
    expect(s().tiles.tiles[t].item.kind).toBe('plan');
    s().openSheet(b);
    const t2 = s().tiles.focusedTileId;
    s().deleteSheet(b);
    expect(s().tiles.tiles[t2].item.kind).toBe('plan');
    expect(s().activeSheetId).toBeNull();
  });

  it('a 3D view routes to the 3D tile; a storey picked in one plan tile leaves the other on its own (S6)', () => {
    demo();
    const [plan, threeD] = tileOrder(s().tiles.tree);
    s().focusTile(plan);
    const v3 = s().addView('3d', 'Street');
    s().setActiveView3d(v3);
    expect(s().tiles.focusedTileId).toBe(threeD);
    expect(s().tiles.tiles[threeD].item).toEqual({ kind: '3d', refId: v3 });
    const plan2 = s().splitTile(plan, 'down')!;
    const first = s().activeLevelId;
    const lv = Object.values(s().model.levels).find((l) => l.id !== first)!;
    expect(lv).toBeDefined();
    applyViewpoint(s, plan2, { key: 'x', label: lv.name, item: storey(lv.id), levelId: lv.id, viewId: null, checked: false });
    expect(s().activeLevelId).toBe(lv.id); // the focused tile speaks for the shared storey
    expect(tileTitle(s(), s().tiles.tiles[plan2]).name).toBe(lv.name);
    expect(tileTitle(s(), s().tiles.tiles[plan]).name).toBe(s().model.levels[first].name);
    expect(s().tiles.tiles[plan].item).toEqual(storey(first));
  });

  it('the viewpoint menu lists storeys, sections, elevations and 3D; a 2D drawing has no 3D', () => {
    const { sec } = demo();
    const tile = focused();
    const groups = viewpointGroups(s(), tile);
    const labels = groups.map((g) => g.label);
    expect(labels[0]).toBe('Storeys');
    expect(labels).toContain('Sections');
    expect(labels.at(-1)).toBe('3D');
    expect(labels).not.toContain('Views');
    expect(groups.find((g) => g.label === 'Sections')!.entries.map((e) => e.viewId)).toContain(sec);
    expect(groups.at(-1)!.entries[0]).toMatchObject({ label: '3D', item: THREE_D });
    s().openItem({ id: 'space_reference' });
    const flat = viewpointGroups(s(), focused()).map((g) => g.label);
    expect(flat).not.toContain('3D');
    expect(flat).toContain('Views');
    expect(tileTitle(s(), focused())).toEqual({ icon: 'drafting', name: 'Reference' });
  });

  it('an item parks the model tiles and leaving it brings the same tiles back (A1)', () => {
    const { a } = demo();
    s().openSheet(a);
    const before = structuredClone(s().tiles);
    s().openItem({ id: 'space_reference' });
    expect(Object.keys(s().tiles.tiles)).not.toEqual(Object.keys(before.tiles));
    s().closeItem();
    expect(s().tiles).toEqual(before);
    expect(s().activeSheetId).toBe(a);
  });

  it('the session file keeps the tiles, the focus and each tile its camera', () => {
    const { a } = demo();
    const planTile = tileOrder(s().tiles.tree)[0];
    const sheetTile = s().splitTile(planTile, 'right')!;
    s().showInTile(sheetTile, sheet(a));
    expect(s().activeSheetId).toBe(a);
    const cam = { x: 10, y: 20, zoom: 0.5 };
    registerCameraGetter(() => cam, planTile);
    const json = s().exportJson();
    const saved = JSON.parse(json) as { session: { layout: string; tiles: { layout: TileLayout } } };
    expect(saved.session.layout).toBe('split-v'); // the classic name, for older readers
    registerCameraGetter(null, planTile);
    s().setViewportLayout('2d');
    s().loadJson(json);
    expect(Object.keys(s().tiles.tiles).sort()).toEqual(Object.keys(saved.session.tiles.layout.tiles).sort());
    expect(s().tiles.tiles[sheetTile].item).toEqual(sheet(a));
    expect(s().tiles.focusedTileId).toBe(sheetTile);
    expect(s().activeSheetId).toBe(a);
    expect(s().pendingTileCameras[planTile]?.camera).toEqual(cam);
    expect(s().pendingCamera2d).toBeNull();
  });

  it('a session saved before the tiles keeps its classic arrangement over the views it applies', () => {
    const { sec } = demo();
    const v3 = s().addView('3d', 'Street');
    const legacy = (layout: string, viewId: string | null, view3dId: string | null) => {
      const file = JSON.parse(s().exportJson()) as { session: Record<string, unknown> };
      delete file.session.tiles;
      Object.assign(file.session, { layout, viewId, view3dId });
      return JSON.stringify(file);
    };
    s().loadJson(legacy('2d', null, v3));
    expect(s().viewportLayout).toBe('2d');
    expect(items()).toEqual([storey()]);
    expect(s().activeView3dId).toBe(v3);
    s().loadJson(legacy('3d', sec, null));
    expect(s().viewportLayout).toBe('3d');
    expect(items()).toEqual([THREE_D]);
    expect(s().activeViewId).toBe(sec);
    s().loadJson(legacy('split-v', sec, v3));
    expect(s().viewportLayout).toBe('split-v');
    expect(items()).toEqual([{ kind: 'cut', refId: sec }, { kind: '3d', refId: v3 }]);
  });

  it('only a split records its tile for the viewpoint menu, not a recalled layout', () => {
    demo();
    const added = s().splitTile(s().tiles.focusedTileId, 'right');
    expect(s().lastSplitTileId).toBe(added);
    const saved = structuredClone(s().tiles);
    const id = s().saveViewspace('Three');
    s().setViewportLayout('2d');
    useStore.setState({ lastSplitTileId: null });
    s().applyViewspace(id);
    expect(s().tiles).toEqual(saved);
    expect(s().lastSplitTileId).toBeNull();
    s().deleteViewspace(id);
  });

  it('a viewspace saves and recalls the tiles', () => {
    demo();
    s().splitTile(s().tiles.focusedTileId, 'right');
    s().splitTile(s().tiles.focusedTileId, 'down');
    const saved = structuredClone(s().tiles);
    const id = s().saveViewspace('Four');
    expect(s().viewspaces[id].tiles).toEqual(saved);
    s().setViewportLayout('2d');
    s().applyViewspace(id);
    expect(s().tiles).toEqual(saved);
    s().deleteViewspace(id);
  });

  it('a plain camera capture reads the tile that speaks for the plan', () => {
    demo();
    const [plan] = tileOrder(s().tiles.tree);
    const plan2 = s().splitTile(plan, 'right')!;
    registerCameraGetter(() => ({ x: 1, y: 1, zoom: 1 }), plan);
    registerCameraGetter(() => ({ x: 2, y: 2, zoom: 2 }), plan2);
    s().focusTile(plan);
    expect(captureCamera()).toEqual({ x: 1, y: 1, zoom: 1 });
    s().focusTile(plan2);
    expect(captureCamera()).toEqual({ x: 2, y: 2, zoom: 2 });
    registerCameraGetter(null, plan);
    registerCameraGetter(null, plan2);
  });

  it('moving focus between a sheet tile and a plan tile keeps the eye hides (nothing opened)', () => {
    const { a } = demo();
    s().openSheet(a);
    const sheetTile = s().tiles.focusedTileId;
    const planTile = s().splitTile(sheetTile, 'right')!;
    s().showInTile(planTile, PLAN);
    useStore.setState({ hiddenElementIds: { x: true } });
    s().focusTile(sheetTile);
    s().focusTile(planTile);
    expect(s().hiddenElementIds).toEqual({ x: true });
  });

  // The tiles subscriber writes from inside its listener; zustand hands the
  // later listeners the live state, so the open signature never goes stale.
  it('an eye hide made right after a sheet opens survives the next unrelated change', () => {
    const { a } = demo();
    s().openSheet(a);
    useStore.setState({ hiddenElementIds: { x: true } });
    s().setHoveredTile(s().tiles.focusedTileId);
    expect(s().hiddenElementIds).toEqual({ x: true });
  });

  it('window commands split, cycle and close the focused tile', () => {
    demo();
    const n0 = Object.keys(s().tiles.tiles).length;
    getCommand('window.splitTileRight')!.run(s());
    getCommand('window.splitTileDown')!.run(s());
    expect(Object.keys(s().tiles.tiles)).toHaveLength(n0 + 2);
    const f = s().tiles.focusedTileId;
    getCommand('window.nextTile')!.run(s());
    expect(s().tiles.focusedTileId).not.toBe(f);
    getCommand('window.closeTile')!.run(s());
    expect(Object.keys(s().tiles.tiles)).toHaveLength(n0 + 1);
    getCommand('window.closeOtherTiles')!.run(s());
    expect(Object.keys(s().tiles.tiles)).toHaveLength(1);
    expect(getCommand('window.closeTile')!.enabled!(s())).toBe(false);
  });
});

describe('keys and per-tile display (A8)', () => {
  it('Tab cycles in a hovered 2D or sheet tile, not a 3D one, falling back to the last tile', () => {
    s().setViewportLayout('split-h'); // a plan over 3D split (the default is one 2D tile)
    const [plan, threeD] = tileOrder(s().tiles.tree);
    useStore.setState({ hoveredTileId: threeD });
    expect(tabCyclesHover(s(), plan)).toBe(false);
    useStore.setState({ hoveredTileId: null });
    expect(tabCyclesHover(s(), plan)).toBe(true);
    expect(tabCyclesHover(s(), threeD)).toBe(false);
  });

  it('Esc on a focused sheet tile leaves the plan tiles section open', () => {
    loadDemo();
    s().startSectionLine();
    s().placeSectionPoint([0, 0]);
    s().placeSectionPoint([5000, 0]);
    s().cancelSectionLine();
    const sec = Object.values(s().model.sectionLines).at(-1)!.viewId;
    s().setActiveView(sec);
    s().clearSelection();
    // Without a sheet, Esc steps out of the section (the existing rule) ...
    const plain = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    handleGlobalKey(s(), plain);
    expect(s().activeViewId).toBeNull();
    s().setActiveView(sec);
    const a = s().addSheet('A1', 'Plans');
    expect(s().activeSheetId).toBe(a);
    handleGlobalKey(s(), new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    expect(s().activeViewId).toBe(sec);
  });

  it('a 3D tile draws through the shared working copy; the view another tile names keeps its stored settings', () => {
    loadDemo();
    const layer = Object.keys(s().model.layers)[0];
    const v1 = s().addView('3d', 'One');
    const v2 = s().addView('3d', 'Two');
    s().toggleViewLayer(v2, layer);
    s().setActiveView3d(v1);
    const tile = Object.values(s().tiles.tiles).find((t) => t.item.kind === '3d')!.id;
    expect(s().tiles.tiles[tile].item).toEqual({ kind: '3d', refId: v1 });
    const wrap = ({ children }: { children: ReactNode }) => createElement(TileIdContext.Provider, { value: tile }, children);
    // No bundle of its own: the tile reads the shared working copy (S7, M9 B).
    const shared = renderHook(() => useTilePane3d(), { wrapper: wrap });
    expect(shared.result.current).toBeNull();
    // Outside any tile the hook reads the shared state too (a canvas on its own).
    expect(renderHook(() => useTilePane3d()).result.current).toBeNull();
    // A tile naming another 3D view than the applied one (S6) names it; its
    // stored bundle is there for tiles with settings of their own (later,
    // K-20), while the tile itself draws through the shared copy
    // (tileViewpoint.test.ts).
    const other = { ...s(), tiles: { ...s().tiles, tiles: { ...s().tiles.tiles, [tile]: { ...s().tiles.tiles[tile], item: { kind: '3d' as const, refId: v2 } } } } };
    expect(tileOwn3dView(other, tile)?.id).toBe(v2);
    expect(tileOwn3dView(s(), tile)).toBeUndefined();
    expect(pane3dFromView(tileOwn3dView(other, tile)!, s().model).hiddenLayerIds).toEqual({ [layer]: true });
  });
});
