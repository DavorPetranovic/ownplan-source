/**
 * What the Navigator's rows are made from, read from the store: the lists of
 * the host model and the rows that are open. The Navigator and the drawer of
 * a phone (ui/phone) list the same.
 */
import { useMemo } from 'react';
import { openItemOf, projectItemsOf, type Id } from '@core/index';
import { hostModel, useStore, type AppState } from '@state/store';
import { primaryTile, tileOrder } from '@state/tileLayout';
import { tileViewpoint } from '@state/slices/tiles';
import { useIssueNavData } from './IssuesTab';
import { openKeysOf, type NavInput, type ShownTile } from './navModel';

/**
 * What every view tile shows (S6), in reading order, as one string so
 * unrelated tile changes do not re-render: per tile its kind, item, storey,
 * whether it is its canvas's live tile and whether it has focus. A plan or cut
 * tile that is not live names the view and storey it draws (`tileViewpoint`).
 */
export const shownTilesSig = (s: AppState): string => {
  const l = s.tiles;
  const live3d = primaryTile(l, '3d');
  return tileOrder(l.tree)
    .flatMap((id) => {
      const t = l.tiles[id];
      if (!t) return [];
      const { kind } = t.item;
      let refId = t.item.refId ?? '';
      let levelId = '';
      let live = false;
      if (kind === 'plan' || kind === 'cut') {
        const vp = tileViewpoint(s, id);
        live = vp.live;
        if (!live) {
          refId = vp.viewId ?? '';
          levelId = vp.levelId;
        }
      } else if (kind === '3d') live = live3d === id;
      return [`${kind},${refId},${levelId},${live ? 1 : 0},${l.focusedTileId === id ? 1 : 0}`];
    })
    .join(';');
};

/** The tiles `shownTilesSig` encodes. */
export const shownTilesOf = (sig: string): ShownTile[] =>
  sig
    .split(';')
    .filter(Boolean)
    .map((part) => {
      const [kind, refId, levelId, live, focused] = part.split(',');
      return {
        kind: kind as ShownTile['kind'],
        refId: refId || null,
        levelId: levelId || null,
        live: live === '1',
        focused: focused === '1',
      };
    });

/** The lists the row builders read (navModel.ts). */
export const useNavInput = (): NavInput => {
  const host = useStore(hostModel);
  const spaces = useStore((s) => s.spaces);
  const spaceOrder = useStore((s) => s.spaceOrder);
  const activeSpaceId = useStore((s) => s.activeSpaceId);
  const activeModel = useStore((s) => s.model);
  const inactiveSpaceData = useStore((s) => s.inactiveSpaceData);
  // The saved views the tiles show, for the Unused lens (a view open in a tile is never pre-ticked).
  const tileViewSig = useStore((s) =>
    Object.values(s.tiles.tiles)
      .filter((t) => (t.item.kind === 'plan' || t.item.kind === 'cut' || t.item.kind === '3d') && t.item.refId)
      .map((t) => t.item.refId)
      .sort()
      .join(','),
  );
  const issueData = useIssueNavData();
  return useMemo<NavInput>(() => {
    const items = projectItemsOf({ spaces, spaceOrder, activeSpaceId });
    const templateSizes: Record<Id, string> = {};
    for (const it of items.sheetTemplates) {
      const size = spaces[it.id]?.master?.size;
      if (size) templateSizes[it.id] = size;
    }
    return {
      host,
      items,
      itemModel: (id) => (id === activeSpaceId ? activeModel : inactiveSpaceData[id]?.model ?? null),
      templateSizes,
      ...issueData,
      tileViewIds: new Set(tileViewSig.split(',').filter(Boolean)),
    };
  }, [host, spaces, spaceOrder, activeSpaceId, activeModel, inactiveSpaceData, issueData, tileViewSig]);
};

/** The keys of the rows that are open, and with several tiles those of the focused one (else null). */
export const useOpenKeys = (): readonly [Set<string>, Set<string> | null] => {
  const host = useStore(hostModel);
  const spaces = useStore((s) => s.spaces);
  const spaceOrder = useStore((s) => s.spaceOrder);
  const activeSpaceId = useStore((s) => s.activeSpaceId);
  const activeSheetId = useStore((s) => s.activeSheetId);
  const activeViewId = useStore((s) => s.activeViewId);
  const activeView3dId = useStore((s) => s.activeView3dId);
  const activeLevelId = useStore((s) => s.activeLevelId);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const activeTerrainId = useStore((s) => s.activeTerrainId);
  const layout = useStore((s) => s.viewportLayout);
  // What the view tiles show (S5, S6): every tile's item marks in the list.
  const tileSig = useStore(shownTilesSig);
  return useMemo(() => {
    const base = {
      host,
      openItem: openItemOf({ spaces, spaceOrder, activeSpaceId }),
      activeSheetId,
      activeViewId,
      activeView3dId,
      activeLevelId,
      activeGroupId,
      activeTerrainId,
      layout,
    };
    const shown = shownTilesOf(tileSig);
    const all = openKeysOf({ ...base, tiles: { has2d: false, has3d: false, sheetIds: [], shown } });
    // With several tiles marked, only the focused tile's rows read as current.
    const focused = shown.filter((t) => t.focused);
    const cur = shown.length > 1 && focused.length
      ? openKeysOf({ ...base, tiles: { has2d: false, has3d: false, sheetIds: [], shown: focused } })
      : null;
    return [all, cur] as const;
  }, [host, spaces, spaceOrder, activeSpaceId, activeSheetId, activeViewId, activeView3dId, activeLevelId, activeGroupId, activeTerrainId, layout, tileSig]);
};
