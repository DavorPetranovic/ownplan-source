/**
 * Stair editor (transient): opening and closing the editor tile, and the draft
 * a handle drag shows before it commits.
 *
 * The editor is a tile of kind 'stair' naming its stair (`TileItem.refId`), on
 * the document canvas. Opening takes over the whole work area with that one tile
 * (as the object editor does) and keeps the windows as they were in
 * `stairEditorBack`; closing puts them back. Otherwise the edit context is that
 * tile: nothing else records that an editor is open, so a deleted stair, the
 * session file and a Space switch come from the tile code (`slices/tiles.ts`).
 * The other piece of state here is `stairDraft`: the parameters a running drag
 * draws in place of the stored ones. It is never written to the model or a file; the
 * release commits it as one `updateStairParams`.
 *
 * Opening and closing change tiles and selection only: no `commit`, no undo step.
 */
import { patchStairSeed, readStairSeed, stairEditor, stairSite, type Id, type SceneModel } from '@core/index';
import { singleLayout, tileCount, type TileItem, type TileLayout } from '@state/tileLayout';
import type { AppState } from '../store';
import type { StoreSlice } from './types';
import { clearedSelection } from './clearTransient';
import { backItem, tilesPatch } from './tiles';

type StairEditSlice = Pick<
  AppState,
  'stairDraft' | 'stairEditorBack' | 'openStairEditor' | 'closeStairEditor' | 'setStairDraft' | 'commitStairDraft'
>;

/**
 * Whether the stair editor can open on a stair: the stair exists, this build
 * reads its seed, and its builder has an editor. Other stairs are edited in
 * Properties only.
 */
export const stairEditable = (m: Pick<SceneModel, 'stairs'>, id: Id | null | undefined): boolean => {
  const stair = id ? m.stairs?.[id] : undefined;
  if (!stair) return false;
  return readStairSeed(stair).status === 'ok' && !!stairEditor(stair.builder);
};

/** The tiles showing the stair editor (of one stair when `id` is given), in no particular order. */
export const stairEditorTiles = (l: TileLayout, id?: Id): string[] =>
  Object.values(l.tiles)
    .filter((t) => t.item.kind === 'stair' && (id === undefined || t.item.refId === id))
    .map((t) => t.id);

/** The id of the tile the stair editor takes over the work area with. */
const STAIR_EDITOR_TILE = 'stair-editor';

export const createStairEditSlice: StoreSlice<StairEditSlice> = (set, get) => ({
  stairDraft: null,
  stairEditorBack: null,

  openStairEditor: (id) => {
    if (!stairEditable(get().model, id)) return;
    // The stair in the editor is the selected one, so Properties shows it; its palette closes.
    set({ ...clearedSelection(), selectedStairId: id, palette: null });
    const item: TileItem = { kind: 'stair', refId: id };
    const l = get().tiles;
    const all = Object.values(l.tiles);
    const showing = all.find((t) => t.item.kind === 'stair' && t.item.refId === id);
    if (showing) {
      get().focusTile(showing.id);
      return;
    }
    // The editor takes over the whole work area, as the object editor does: the
    // windows as they are now are kept and come back when it closes. An editor
    // already open (a session restored one too) just switches to this stair.
    const open = all.find((t) => t.item.kind === 'stair');
    if (open) {
      get().showInTile(open.id, item);
      return;
    }
    const s = get();
    set({
      ...tilesPatch(s, singleLayout(STAIR_EDITOR_TILE, item)),
      stairEditorBack: { spaceId: s.activeSpaceId, layout: l },
    });
  },

  closeStairEditor: (id) => {
    const draft = get().stairDraft;
    if (draft && (id === undefined || draft.id === id)) set({ stairDraft: null });
    // An editor that took over the windows puts them back as they were. Its
    // edits are already in the model (each one an undo step), so they stay.
    const back = get().stairEditorBack;
    if (back && stairEditorTiles(get().tiles, id).length > 0) {
      const s = get();
      set({
        ...(back.spaceId === s.activeSpaceId ? tilesPatch(s, back.layout) : {}),
        stairEditorBack: null,
      });
      return;
    }
    for (const tileId of stairEditorTiles(get().tiles, id)) {
      const s = get();
      const t = s.tiles.tiles[tileId];
      if (!t || t.item.kind !== 'stair') continue;
      if (t.beside && tileCount(s.tiles) > 1) {
        // Opened beside the plan: the tile goes and its share returns to its neighbour.
        s.closeTile(tileId);
      } else if (s.tiles.focusedTileId === tileId) {
        // The view it replaced comes back (the shared viewpoint on the last tile).
        s.showInTile(tileId, backItem(s, t));
      } else {
        // The same, for a tile out of hand: focus stays where it is.
        const tiles = { ...s.tiles.tiles, [tileId]: { id: t.id, item: backItem(s, t), at: t.at } };
        set(tilesPatch(s, { ...s.tiles, tiles }));
      }
    }
  },

  setStairDraft: (id, patch) => {
    if (patch === null) {
      if (get().stairDraft?.id === id) set({ stairDraft: null });
      return;
    }
    const stair = get().model.stairs?.[id];
    // The draft is the stored seed with the patch, through the builder's gate.
    const next = stair ? patchStairSeed(stair, patch) : null;
    if (!next) return; // refused: the last draft stays on screen
    // A value that follows the stair height (an automatic riser count) is fitted
    // as the commit will fit it, so the release does not jump.
    const seed = readStairSeed(next);
    const fit = seed.status === 'ok' ? seed.builder.fitToSite?.(seed.params, stairSite(get().model, stair!)) : null;
    set({ stairDraft: { id, params: fit && seed.status === 'ok' && seed.builder.valid(fit) ? { ...next.params, ...fit } : next.params } });
  },

  commitStairDraft: () => {
    const draft = get().stairDraft;
    if (!draft) return;
    set({ stairDraft: null });
    get().updateStairParams(draft.id, draft.params);
  },
});
