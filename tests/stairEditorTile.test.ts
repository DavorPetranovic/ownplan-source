// @vitest-environment jsdom
/**
 * The stair editor tile (store side): a tile of kind 'stair' on the document
 * canvas, named by its stair. Opening takes over the whole work area with that
 * one tile and keeps the layout it replaced; closing gives that layout back
 * whole (a tile with no layout kept falls back to its own earlier view); a stair that
 * is deleted or undone away takes its editor with it; the tile travels through
 * a saved layout; opening and closing are no undo steps; Escape in the focused
 * editor closes it and keeps the stair selected. Also the drag draft's contract
 * (drawn from the stored seed, committed as one step).
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { MAX_TILES, canvasOf, primaryTile, tileCount, validLayout, type Tile } from '@state/tileLayout';
import { stairEditable, stairEditorTiles } from '@state/slices/stairEdit';
import { handleGlobalKey } from '@ui/globalKeys';
import { getCommand, isEnabled } from '@ui/commands';
import { tileTitle } from '@ui/tiles/tileModel';
import type { Stair } from '@core/index';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
});

const s = () => useStore.getState();
const addStair = (): string => s().addStair({ position: [1_000, 500] });
const stairTiles = (): Tile[] => Object.values(s().tiles.tiles).filter((t) => t.item.kind === 'stair');
const escape = (): KeyboardEvent => {
  const e = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
  handleGlobalKey(s(), e);
  return e;
};

/** Split the tile in hand until the work area holds six. */
const fillToSix = (): void => {
  for (let i = tileCount(s().tiles); i < MAX_TILES; i++) s().splitTile(s().tiles.focusedTileId, i % 2 ? 'right' : 'down');
  expect(tileCount(s().tiles)).toBe(MAX_TILES);
};

/** The layout's shape: its tree, each tile's item and the focus (what closing must give back). */
const shape = () => ({
  tree: s().tiles.tree,
  items: Object.fromEntries(Object.values(s().tiles.tiles).map((t) => [t.id, t.item])),
  focus: s().tiles.focusedTileId,
});

describe('stair editor tile: opening', () => {
  it('open takes over the work area with one stair tile and keeps the layout it replaced', () => {
    const id = addStair();
    const plan = s().tiles.focusedTileId;
    const other = s().splitTile(plan, 'right')!;
    s().focusTile(plan);
    const before = s().tiles;
    s().openStairEditor(id);

    const l = s().tiles;
    expect(tileCount(l)).toBe(1);
    const editor = l.tiles[l.focusedTileId];
    expect(editor.id).not.toBe(plan);
    expect(editor.id).not.toBe(other);
    expect(editor.item).toEqual({ kind: 'stair', refId: id });
    expect(canvasOf(editor.item.kind)).toBe('doc');
    expect(l.tree).toEqual({ t: 'leaf', id: editor.id });
    expect(s().stairEditorBack).toEqual({ spaceId: s().activeSpaceId, layout: before });
    // The stair is the selection, its palette is closed, and no viewpoint menu opens on the new tile.
    expect(s().selectedStairId).toBe(id);
    expect(s().palette).toBeNull();
    expect(s().lastSplitTileId).not.toBe(editor.id);
    // The tile is titled with the stair's name.
    expect(tileTitle(s(), editor)).toEqual({ icon: 'stair', name: s().model.stairs![id].name });
  });

  it('the storey and the sheet stay as they were', () => {
    const id = addStair();
    const level = s().activeLevelId;
    s().openStairEditor(id);
    expect(s().activeLevelId).toBe(level);
    expect(s().activeSheetId).toBeNull();
  });

  it('open twice reuses the tile; another stair takes the editor that is open', () => {
    const id = addStair();
    s().openStairEditor(id);
    const editor = s().tiles.focusedTileId;
    const back = s().stairEditorBack;

    s().openStairEditor(id);
    expect(tileCount(s().tiles)).toBe(1);
    expect(s().tiles.focusedTileId).toBe(editor);

    const second = addStair();
    s().openStairEditor(second);
    expect(tileCount(s().tiles)).toBe(1);
    expect(s().tiles.focusedTileId).toBe(editor);
    expect(s().tiles.tiles[editor].item).toEqual({ kind: 'stair', refId: second });
    expect(s().selectedStairId).toBe(second);
    // The layout kept is still the one from before the FIRST open.
    expect(s().stairEditorBack).toBe(back);
  });

  it('does nothing for a stair this build cannot edit, and the command says so', () => {
    const model = structuredClone(s().model);
    const future = { id: 'stair_future', name: 'Spiral', position: [0, 0], rotation: 0, builder: 'spiral', params: { radius: 900 } };
    model.stairs = { ...(model.stairs ?? {}), [future.id]: future as unknown as Stair };
    useStore.setState({ model });
    const before = s().tiles;

    expect(stairEditable(s().model, future.id)).toBe(false);
    s().openStairEditor(future.id);
    s().openStairEditor('no-such-stair');
    expect(s().tiles).toBe(before);
    expect(s().stairEditorBack).toBeNull();

    const cmd = getCommand('stair.edit')!;
    expect(isEnabled(cmd, s())).toBe(false);
    s().selectStair(future.id);
    expect(isEnabled(cmd, s())).toBe(false);

    const id = addStair();
    s().selectStair(id);
    expect(isEnabled(cmd, s())).toBe(true);
    cmd.run(s());
    expect(stairTiles().map((t) => t.item.refId)).toEqual([id]);
  });
});

describe('stair editor tile: closing', () => {
  it('close gives the layout back as it was', () => {
    const id = addStair();
    const plan = s().tiles.focusedTileId;
    const before = shape();
    s().openStairEditor(id);
    s().closeStairEditor(id);

    expect(shape()).toEqual(before);
    expect(Object.keys(s().tiles.tiles)).toEqual([plan]);
    expect(s().selectedStairId).toBe(id);
    expect(s().stairEditorBack).toBeNull();
  });

  it('a split layout comes back whole: tree, items and focus', () => {
    const id = addStair();
    const plan = s().tiles.focusedTileId;
    const other = s().splitTile(plan, 'right')!;
    s().showInTile(other, { kind: '3d', refId: null });
    s().focusTile(other);
    const before = shape();
    s().openStairEditor(id);
    s().closeStairEditor(id);
    expect(shape()).toEqual(before);
    expect(primaryTile(s().tiles, '2d')).toBe(plan);
  });

  it('six tiles with a sheet among them come back whole', () => {
    const id = addStair();
    const p0 = s().tiles.focusedTileId;
    const sheetId = s().addSheet('A1', 'Plans');
    s().setActiveSheet(null);
    const sheetTile = s().splitTile(p0, 'right')!;
    s().showInTile(sheetTile, { kind: 'sheet', refId: sheetId });
    fillToSix();
    s().focusTile(p0);
    const before = shape();

    s().openStairEditor(id);
    expect(tileCount(s().tiles)).toBe(1);
    s().closeStairEditor(id);
    expect(tileCount(s().tiles)).toBe(MAX_TILES);
    expect(shape()).toEqual(before);
    expect(s().tiles.tiles[sheetTile].item).toEqual({ kind: 'sheet', refId: sheetId });
  });

  it('closing after switching to another stair gives back the layout from before the first open', () => {
    const id = addStair();
    const plan = s().tiles.focusedTileId;
    s().splitTile(plan, 'down');
    const before = shape();
    s().openStairEditor(id);
    const second = addStair();
    s().openStairEditor(second);
    s().closeStairEditor(second);
    expect(shape()).toEqual(before);
    expect(s().stairEditorBack).toBeNull();
  });

  it('a stair tile with no layout kept (a restored session) turns back into the plan', () => {
    const id = addStair();
    s().openStairEditor(id);
    const editor = s().tiles.focusedTileId;
    // As after a reload: the tile is in the saved layout, the layout it replaced is not.
    useStore.setState({ stairEditorBack: null });

    s().closeStairEditor();
    expect(tileCount(s().tiles)).toBe(1);
    expect(s().tiles.tiles[editor].item).toMatchObject({ kind: 'plan', refId: null, levelId: s().activeLevelId });
  });

  it('a layout kept in another Space is not put back over this one', () => {
    const id = addStair();
    s().openStairEditor(id);
    const editor = s().tiles.focusedTileId;
    const back = s().stairEditorBack!;
    useStore.setState({ stairEditorBack: { ...back, spaceId: 'some-other-space' } });

    s().closeStairEditor(id);
    expect(s().stairEditorBack).toBeNull();
    expect(s().tiles.tiles[editor]?.item).toEqual({ kind: 'stair', refId: id });
  });

  it('Delete and Backspace in the focused stair editor leave the stair alone', () => {
    const id = addStair();
    s().openStairEditor(id);
    expect(s().selectedStairId).toBe(id);
    for (const key of ['Backspace', 'Delete']) {
      const e = new KeyboardEvent('keydown', { key, cancelable: true });
      handleGlobalKey(s(), e);
      expect(e.defaultPrevented).toBe(false);
      expect(s().model.stairs?.[id]).toBeDefined();
      expect(stairTiles()).toHaveLength(1);
    }
    // Back on the plan the selection is the plan's again: Delete removes the stair.
    s().closeStairEditor(id);
    s().selectStair(id);
    handleGlobalKey(s(), new KeyboardEvent('keydown', { key: 'Delete', cancelable: true }));
    expect(s().model.stairs?.[id]).toBeUndefined();
    expect(stairTiles()).toHaveLength(0);
  });

  it('deleting the stair closes the editor and gives the layout back', () => {
    const id = addStair();
    const plan = s().tiles.focusedTileId;
    const before = shape();
    s().openStairEditor(id);

    s().deleteStair(id);
    expect(s().model.stairs?.[id]).toBeUndefined();
    expect(Object.keys(s().tiles.tiles)).toEqual([plan]);
    expect(shape()).toEqual(before);
    expect(s().selectedStairId).toBeNull();
  });

  it('undo past creation gives the layout back, as a close does', () => {
    const id = addStair();
    s().openBeside({ kind: '3d', refId: null });
    const before = shape();
    s().openStairEditor(id);
    expect(Object.keys(s().tiles.tiles)).toHaveLength(1);

    s().undo();
    expect(s().model.stairs?.[id]).toBeUndefined();
    expect(stairTiles()).toHaveLength(0);
    expect(shape()).toEqual(before);
    expect(s().stairEditorBack).toBeNull();
    // The next editor keeps that layout, not a one-tile plan.
    const again = addStair();
    s().openStairEditor(again);
    expect(s().stairEditorBack!.layout.tree).toEqual(before.tree);
  });

  it('Esc in the focused stair tile closes it, gives the layout back and keeps the selection', () => {
    const id = addStair();
    const plan = s().tiles.focusedTileId;
    s().openStairEditor(id);

    const e = escape();
    expect(e.defaultPrevented).toBe(true);
    expect(stairTiles()).toHaveLength(0);
    expect(Object.keys(s().tiles.tiles)).toEqual([plan]);
    expect(s().selectedStairId).toBe(id);

    // The next Escape is the usual one: it clears the selection.
    escape();
    expect(s().selectedStairId).toBeNull();
  });

  it('Esc with another tile in hand leaves the editor open', () => {
    const id = addStair();
    s().openStairEditor(id);
    // A tile the user split off the editor, in hand.
    const mine = s().splitTile(s().tiles.focusedTileId, 'down')!;
    s().showInTile(mine, { kind: 'plan', refId: null, levelId: s().activeLevelId });
    s().focusTile(mine);

    escape();
    expect(stairTiles()).toHaveLength(1);
    expect(s().selectedStairId).toBeNull();
  });
});

describe('stair editor tile: history and saved layouts', () => {
  it('enter and exit add no history', () => {
    const id = addStair();
    const { model, history } = s();
    s().openStairEditor(id);
    s().closeStairEditor(id);
    s().openStairEditor(id);
    escape();

    expect(s().model).toBe(model);
    expect(s().history).toBe(history);
  });

  it('a saved layout with a stair tile round-trips through validLayout', () => {
    const id = addStair();
    s().openStairEditor(id);
    const live = s().tiles;
    const saved: unknown = JSON.parse(JSON.stringify(live));
    expect(validLayout(saved)).toEqual(live);

    // Restored into the store, the editor is back on its stair.
    s().closeStairEditor(id);
    expect(stairTiles()).toHaveLength(0);
    expect(s().applyTileLayout(saved)).toBe(true);
    expect(stairEditorTiles(s().tiles, id)).toEqual([live.focusedTileId]);
    expect(s().tiles.tiles[live.focusedTileId].item).toEqual({ kind: 'stair', refId: id });
  });

  it('keeps the view a stair tile replaced through the round trip, and mends a stair that is gone', () => {
    const id = addStair();
    const first = s().tiles.focusedTileId;
    s().showInTile(first, { kind: 'stair', refId: id });
    const saved: unknown = JSON.parse(JSON.stringify(s().tiles));
    expect(validLayout(saved)!.tiles[first]).toMatchObject({ item: { kind: 'stair', refId: id }, back: { kind: 'plan' } });

    // The layout applied to a model without that stair: the tile shows its earlier view.
    s().deleteStair(id);
    expect(s().applyTileLayout(saved)).toBe(true);
    expect(stairTiles()).toHaveLength(0);
    expect(s().tiles.tiles[first].item.kind).toBe('plan');
  });

  it('keeps a sheet a stair tile replaced through the round trip; a stair tile never goes back to a stair', () => {
    const id = addStair();
    const p0 = s().tiles.focusedTileId;
    const sheetId = s().addSheet('A1', 'Plans');
    s().setActiveSheet(null);
    const other = s().splitTile(p0, 'right')!;
    s().showInTile(other, { kind: 'sheet', refId: sheetId });
    s().showInTile(other, { kind: 'stair', refId: id });
    const overSheet = validLayout(JSON.parse(JSON.stringify(s().tiles)))!;
    expect(overSheet.tiles[other]).toMatchObject({ item: { kind: 'stair', refId: id }, back: { kind: 'sheet', refId: sheetId } });
    expect(overSheet.tiles[other].beside).toBeUndefined();

    // With no layout kept, closing gives the tile its sheet back.
    s().closeStairEditor(id);
    expect(s().tiles.tiles[other].item).toEqual({ kind: 'sheet', refId: sheetId });

    const raw = JSON.parse(JSON.stringify(overSheet));
    raw.tiles[other].back = { kind: 'stair', refId: id };
    expect(validLayout(raw)!.tiles[other].back).toBeUndefined();
  });
});

describe('stair editor: the drag draft', () => {
  it('is the stored seed with the patch, keeps the last draft when a patch is refused, and commits as one step', () => {
    const id = addStair();
    const stored = s().model.stairs![id].params;
    s().setStairDraft(id, { width: 1_200 });
    expect(s().stairDraft).toEqual({ id, params: { ...stored, width: 1_200 } });
    expect(s().model.stairs![id].params).toBe(stored);

    s().setStairDraft(id, { going: -5 });
    expect(s().stairDraft!.params).toMatchObject({ width: 1_200, going: 250 });

    const past = s().history.past.length;
    s().commitStairDraft();
    expect(s().stairDraft).toBeNull();
    expect(s().model.stairs![id].params).toMatchObject({ width: 1_200, going: 250 });
    expect(s().history.past.length).toBe(past + 1);
    s().undo();
    expect(s().model.stairs![id].params).toMatchObject({ width: 900 });
  });

  it('ends with its editor and with its stair', () => {
    const id = addStair();
    s().openStairEditor(id);
    s().setStairDraft(id, { width: 1_200 });
    s().closeStairEditor(id);
    expect(s().stairDraft).toBeNull();

    s().setStairDraft(id, { width: 1_200 });
    s().setStairDraft(id, null);
    expect(s().stairDraft).toBeNull();

    const past = s().history.past.length;
    s().commitStairDraft();
    expect(s().history.past.length).toBe(past);
  });

  it('Esc with a draft running drops the draft first: the editor stays open and the stair selected', () => {
    const id = addStair();
    s().openStairEditor(id);
    const { model, history } = s();
    s().setStairDraft(id, { width: 1_200 });

    const e = escape();
    expect(e.defaultPrevented).toBe(true);
    expect(s().stairDraft).toBeNull();
    expect(stairTiles()).toHaveLength(1);
    expect(s().selectedStairId).toBe(id);
    expect(s().model).toBe(model);
    expect(s().history).toBe(history);

    // With no draft left, Escape is the editor's again.
    escape();
    expect(stairTiles()).toHaveLength(0);
  });
});
