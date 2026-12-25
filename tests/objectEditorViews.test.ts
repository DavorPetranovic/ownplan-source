// @vitest-environment jsdom
/**
 * Object editor views (Dev Notes 37a4cc11 and 5beb54bf):
 * 1. a new object editor opens on four tiles: Top, Front, Left and 3D;
 * 2. each plan tile keeps its own sketch plane: hover in a Front tile builds
 *    elevation candidates while the focused tile is Top, and the shared
 *    `objectSketchPlane` follows the focused tile;
 * 3. the object editor names no storey: the tile chips name the view, the
 *    tile menu has no Storeys group, and the storey commands gray out;
 * 4. a stored layout keeps a tile's plane, and old items without one still load.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { tileOrder, validLayout, type TileItem } from '@state/tileLayout';
import { defaultTilesFor, tileSketchPlane, tileViewpoint } from '@state/slices/tiles';
import { applyViewpoint, tileTitle, viewpointGroups } from '@ui/tiles/tileModel';
import { cursorAxes, cursorWorld } from '@ui/StatusBar';
import { getCommand, isEnabled } from '@ui/commands';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const s = () => useStore.getState();

/** The open tiles in reading order. */
const ordered = () => tileOrder(s().tiles.tree).map((id) => s().tiles.tiles[id]);

const enabled = (id: string) => {
  const cmd = getCommand(id);
  expect(cmd, `command ${id} must exist`).toBeTruthy();
  return isEnabled(cmd!, s());
};

/** An extruded member spanning x 0..1000, y 5000..6000. */
const drawMember = (): string => {
  const before = new Set(Object.keys(s().model.extrusions));
  s().startDrawRegion('polygon');
  for (const p of [
    [0, 5000],
    [1000, 5000],
    [1000, 6000],
    [0, 6000],
  ] as [number, number][])
    s().addDrawPoint(p);
  s().closeDraw();
  return Object.keys(s().model.extrusions).filter((id) => !before.has(id))[0];
};

/** Hover as the PickOverlay of `tileId` does: with that tile's viewpoint and plane. */
const hoverIn = (tileId: string, at: [number, number]) => {
  const vp = tileViewpoint(s(), tileId);
  s().updateHoverAt(at, 20, [0, 0], { levelId: vp.levelId, viewId: vp.viewId, plane: tileSketchPlane(s(), tileId) });
};

describe('1. an object editor opens on Top, Front, Left and 3D', () => {
  it('a new object editor has four tiles in a 2x2 grid, Top focused', () => {
    s().addObjectSpace();
    const tiles = ordered();
    expect(tiles).toHaveLength(4);
    expect(tiles.map((t) => [t.item.kind, t.item.plane ?? null])).toEqual([
      ['plan', null],
      ['plan', 'front'],
      ['plan', 'left'],
      ['3d', null],
    ]);
    const tree = s().tiles.tree;
    expect(tree.t === 'split' && tree.dir === 'col' && tree.kids.every((k) => k.t === 'split' && k.dir === 'row')).toBe(true);
    expect(s().tiles.focusedTileId).toBe(tiles[0].id);
    expect(s().objectSketchPlane).toBe('top');
    expect(tiles.map((t) => tileSketchPlane(s(), t.id))).toEqual(['top', 'front', 'left', 'top']);
  });

  it('the four views are the default for any object Space opened without saved tiles', () => {
    const l = defaultTilesFor({ kind: '2d3d', object: { targetSpaceId: 'x' } }, 'obj', '2d');
    expect(Object.keys(l.tiles)).toHaveLength(4);
    // A plain model Space keeps the classic layout.
    expect(Object.keys(defaultTilesFor({ kind: '2d3d' }, 'm', '2d').tiles)).toHaveLength(1);
  });

  it('a revolve editor keeps its plain layout', () => {
    s().addRevolveSpace();
    expect(Object.values(s().tiles.tiles).every((t) => !t.item.plane)).toBe(true);
    expect(Object.keys(s().tiles.tiles).length).toBeLessThan(4);
  });

  it('reentering the editor keeps the tiles it was left with', () => {
    const host = s().activeSpaceId;
    const obj = s().addObjectSpace();
    const front = ordered()[1].id;
    s().closeTile(front);
    expect(Object.keys(s().tiles.tiles)).toHaveLength(3);
    s().switchSpace(host);
    s().switchSpace(obj);
    expect(Object.keys(s().tiles.tiles)).toHaveLength(3);
    expect(ordered().some((t) => t.item.plane === 'left')).toBe(true);
  });
});

describe('2. each tile looks along its own plane', () => {
  it('hover in a Front tile builds elevation candidates while the focused tile is Top', () => {
    s().addObjectSpace();
    const ex = drawMember();
    const [top, front, left] = ordered();
    expect(s().tiles.focusedTileId).toBe(top.id);
    expect(s().objectSketchPlane).toBe('top');

    // Front draws X across, Z up: the member spans h 0..1000.
    hoverIn(front.id, [500, 100]);
    const fc = s().hover?.candidates[s().hover!.index];
    expect(fc).toMatchObject({ kind: 'elevMember', id: ex });

    // Left draws -Y across (seen from -X): the member (y 5000..6000) sits at
    // h -6000..-5000, so h 5500 misses it and -5500 hits it.
    hoverIn(left.id, [5500, 100]);
    expect(s().hover?.candidates.some((c) => c.kind === 'elevMember') ?? false).toBe(false);
    hoverIn(left.id, [-5500, 100]);
    expect(s().hover?.candidates[s().hover!.index]).toMatchObject({ kind: 'elevMember', id: ex });

    // The Top tile picks the plan, never an elevation member.
    hoverIn(top.id, [500, 5500]);
    expect(s().hover?.candidates.some((c) => c.kind === 'elevMember') ?? false).toBe(false);
    // Hovering changed no tile and no focus.
    expect(s().tiles.focusedTileId).toBe(top.id);
    expect(s().objectSketchPlane).toBe('top');
  });

  it('focusing a tile brings its plane to the shared sketch plane', () => {
    s().addObjectSpace();
    const [top, front, left] = ordered();
    s().focusTile(front.id);
    expect(s().objectSketchPlane).toBe('front');
    s().focusTile(left.id);
    expect(s().objectSketchPlane).toBe('left');
    s().focusTile(top.id);
    expect(s().objectSketchPlane).toBe('top');
  });

  it("the panel's switch turns the focused tile only", () => {
    s().addObjectSpace();
    const [top, front, left] = ordered();
    s().focusTile(front.id);
    s().setObjectSketchPlane('top');
    expect(s().tiles.tiles[front.id].item.plane).toBeUndefined();
    expect(s().tiles.tiles[top.id].item.plane).toBeUndefined();
    expect(s().tiles.tiles[left.id].item.plane).toBe('left');
    s().setObjectSketchPlane('side');
    expect(s().tiles.tiles[front.id].item.plane).toBe('side');
    expect(s().tiles.tiles[left.id].item.plane).toBe('left');
  });

  it("a tile menu's plane entry turns that tile and focuses it", () => {
    s().addObjectSpace();
    const [, , leftTile] = ordered();
    const entry = viewpointGroups(s(), s().tiles.tiles[leftTile.id])
      .find((g) => g.label === 'Views')!
      .entries.find((e) => e.key === 'plane:front')!;
    applyViewpoint(s, leftTile.id, entry);
    expect(s().tiles.focusedTileId).toBe(leftTile.id);
    expect(s().tiles.tiles[leftTile.id].item.plane).toBe('front');
    expect(s().objectSketchPlane).toBe('front');
  });

  it('focusing a member snaps only the focused tile to Top', () => {
    s().addObjectSpace();
    const ex = drawMember();
    const [, front, left] = ordered();
    s().focusTile(front.id);
    s().focusObjectMember(ex, 'extrusion');
    expect(s().objectSketchPlane).toBe('top');
    expect(s().tiles.tiles[front.id].item.plane).toBeUndefined();
    expect(s().tiles.tiles[left.id].item.plane).toBe('left');
  });

  it('the cursor readout names the axes of the plane', () => {
    expect(cursorAxes('top')).toEqual(['X', 'Y']);
    expect(cursorAxes('front')).toEqual(['X', 'Z']);
    expect(cursorAxes('side')).toEqual(['Y', 'Z']);
    expect(cursorAxes('left')).toEqual(['Y', 'Z']);
    // A Left tile draws +Y to the left: its screen horizontal reads back negated.
    expect(cursorWorld('left', [-5500, 100])).toEqual([5500, 100]);
    expect(cursorWorld('side', [5500, 100])).toEqual([5500, 100]);
  });
});

describe('3. the object editor names no storey', () => {
  it('the tile chips name the views, never a storey', () => {
    s().addObjectSpace();
    const levelNames = Object.values(s().model.levels).map((l) => l.name);
    const names = ordered().map((t) => tileTitle(s(), t).name);
    expect(names).toEqual(['Top', 'Front', 'Left', '3D']);
    for (const n of names) expect(levelNames).not.toContain(n);
  });

  it('the tile menu lists the views and 3D, no Storeys, Sections or Elevations', () => {
    s().addObjectSpace();
    const groups = viewpointGroups(s(), ordered()[0]);
    expect(groups.map((g) => g.label)).toEqual(['Views', '3D']);
    expect(groups[0].entries.map((e) => e.label)).toEqual(['Top', 'Front', 'Left', 'Right']);
    expect(groups[0].entries.find((e) => e.checked)?.label).toBe('Top');
  });

  it('a building plan tile still names its storey', () => {
    const t = ordered().find((x) => x.item.kind === 'plan')!;
    expect(tileTitle(s(), t).name).toBe(s().model.levels[s().activeLevelId].name);
  });

  it('the storey commands gray out in an object editor', () => {
    s().addLevel('Upper');
    expect(enabled('model.addLevel')).toBe(true);
    expect(enabled('view.levelUp') || enabled('view.levelDown')).toBe(true);
    s().addObjectSpace();
    s().addLevel('Stray'); // even with a second storey in the object model
    expect(enabled('model.addLevel')).toBe(false);
    expect(enabled('view.levelUp')).toBe(false);
    expect(enabled('view.levelDown')).toBe(false);
  });
});

describe('4. stored layouts and the tile plane', () => {
  const stored = (items: unknown[]) => ({
    tree: { t: 'split', dir: 'row', kids: items.map((_, i) => ({ t: 'leaf', id: `t${i}` })), sizes: items.map(() => 1) },
    tiles: Object.fromEntries(items.map((item, i) => [`t${i}`, { id: `t${i}`, item, at: i + 1 }])),
    focusedTileId: 't0',
    stamp: items.length,
  });

  it('an old item without a plane loads as before', () => {
    const l = validLayout(stored([{ kind: 'plan', refId: null, levelId: 'L0' }, { kind: '3d', refId: null }]))!;
    expect(l).not.toBeNull();
    expect(l.tiles.t0.item).toEqual({ kind: 'plan', refId: null, levelId: 'L0' });
  });

  it('a plan item keeps its plane; a bogus plane, Top, or a plane on another kind is dropped', () => {
    const l = validLayout(
      stored([
        { kind: 'plan', refId: null, plane: 'front' },
        { kind: 'plan', refId: null, plane: 'side' },
        { kind: 'plan', refId: null, plane: 'top' },
        { kind: 'plan', refId: null, plane: 'diagonal' },
        { kind: '3d', refId: null, plane: 'front' },
        { kind: 'plan', refId: null, plane: 'left' },
      ]),
    )!;
    expect(l).not.toBeNull();
    const planes = ['t0', 't1', 't2', 't3', 't4', 't5'].map((id) => (l.tiles[id].item as TileItem).plane ?? null);
    expect(planes).toEqual(['front', 'side', null, null, null, 'left']);
  });

  it('an object editor reloads its four views from a saved session layout', () => {
    s().addObjectSpace();
    const raw = JSON.parse(JSON.stringify(s().tiles));
    expect(s().applyTileLayout(raw)).toBe(true);
    expect(ordered().map((t) => t.item.plane ?? null)).toEqual([null, 'front', 'left', null]);
  });
});
