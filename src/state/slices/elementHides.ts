/**
 * The Navigator eye's element hides (S4b; UI-97, K-30a A, K-30b A). The eye
 * on a Model lens row hides the element itself, never its layer, in every
 * pane. The hide is temporary: it never reaches the model, the save or the
 * undo history, and it clears when another item opens (`openSignature`, read
 * by the subscription at the end of store.ts). Renderers, picking and snapping
 * read it through the renovation context (`withElementHides`).
 */
import type { Id } from '@core/index';
import type { AppState } from '../store';
import type { StoreSlice } from './types';

type ElementHidesSlice = Pick<AppState, 'hiddenElementIds' | 'setElementsHidden' | 'showAllElements'>;

/**
 * What is open, as one string of keys: the open Space, group and terrain, and
 * every item a tile shows (a storey, view, sheet or 2D drawing). Sheets,
 * storeys and views count by the tiles showing them (S5, S6), not by
 * `activeSheetId` / `activeViewId` / `activeLevelId`, which follow focus:
 * moving between tiles opens nothing. See `opensNew`.
 */
export const openSignature = (s: AppState): string => {
  const items = Object.values(s.tiles?.tiles ?? {}).map(
    (t) => `${t.item.kind}:${t.item.refId ?? ''}:${t.item.levelId ?? ''}`,
  );
  const keys = [`space:${s.activeSpaceId}`, `group:${s.activeGroupId ?? ''}`, `terrain:${s.activeTerrainId ?? ''}`, ...items];
  return [...new Set(keys)].sort().join('|');
};

/**
 * Whether another item opened between two signatures (a key appeared), which
 * drops the eye's hides. Splitting a tile (the same item twice) or closing
 * one adds no key, so it keeps them.
 */
export const opensNew = (before: string, after: string): boolean => {
  if (before === after) return false;
  const had = new Set(before.split('|'));
  return after.split('|').some((k) => !had.has(k));
};

export const createElementHidesSlice: StoreSlice<ElementHidesSlice> = (set, get) => ({
  hiddenElementIds: {},
  setElementsHidden: (ids, hidden) => {
    const next: Record<Id, true> = { ...get().hiddenElementIds };
    for (const id of ids) {
      if (hidden) next[id] = true;
      else delete next[id];
    }
    set({ hiddenElementIds: next });
  },
  showAllElements: () => {
    if (Object.keys(get().hiddenElementIds).length) set({ hiddenElementIds: {} });
  },
});
