/**
 * Sheets tab action row (S4, UI-21 / UI-25): `+ New ▾` (Sheet, Sheet group,
 * Sheet template), the Placed and Issued chips, and the primary button, Place
 * view, enabled while any tile shows a sheet: its picker (placeMenu.ts) arms
 * that sheet (focusing its tile first) so the next click drops the view there. The rows (templates, groups and
 * sheets in book order, drawings as children) come from `sheetsNodes`.
 */
import { useStore, isHostActive, projectItems } from '@state/store';
import { placeMenuLines } from './placeMenu';
import { freshName, newSheetGroupFor } from './navActions';
import type { NavShell } from './DocNavigator';
import type { ReactNode } from 'react';
import { NavIcon } from './navIcons';
import { CHIP_WORDS, cycleChip, type Chips } from './navModel';

const st = () => useStore.getState();

type TilesState = Pick<ReturnType<typeof st>, 'tiles' | 'model'>;

/**
 * The tile Place view targets: the focused tile when it shows a sheet, else
 * the sheet tile used last (the sheet canvas's live tile), else the sheet
 * tile that took its sheet most recently. Null when no tile shows a sheet.
 * Sheet tools follow the focused tile, so the button focuses this tile first.
 */
export const placeTargetTileId = (s: TilesState): string | null => {
  const { tiles, focusedTileId, live } = s.tiles;
  const shows = (id: string | undefined): id is string => {
    const t = id ? tiles[id] : undefined;
    return !!t && t.item.kind === 'sheet' && !!t.item.refId && !!s.model.sheets[t.item.refId];
  };
  if (shows(focusedTileId)) return focusedTileId;
  if (shows(live?.sheet)) return live!.sheet!;
  let best: string | null = null;
  for (const id of Object.keys(tiles)) if (shows(id) && (!best || tiles[id].at > tiles[best].at)) best = id;
  return best;
};

/** The filter chips: each click cycles all, yes, no (UI-25). */
export const ChipButtons = ({
  shell,
  which,
  what,
}: {
  shell: NavShell;
  which: (keyof Chips)[];
  /** Which rows the chips judge (the title explains "placed" for them); 'both' in the Tree's Documentation lens. */
  what: 'view' | 'sheet' | 'both';
}) => (
  <>
    {which.map((c) => {
      const v = shell.chips[c];
      const title =
        c === 'placed'
          ? `Cycle: all, placed, not placed. ${
              what === 'view'
                ? 'A view is placed when it is on a sheet.'
                : what === 'sheet'
                  ? 'A sheet is placed when it holds a drawing.'
                  : 'A view is placed when it is on a sheet; a sheet when it holds a drawing.'
            }`
          : 'Cycle: all, issued, not issued. On a sheet that went out in an issue.';
      return (
        <button
          key={c}
          type="button"
          className={`dn-chip${v ? ' on' : ''}`}
          title={title}
          onClick={() => shell.setChips({ ...shell.chips, [c]: cycleChip(v) })}
        >
          {CHIP_WORDS[c][v]}
        </button>
      );
    })}
  </>
);

export const SheetsActions = ({ shell, search }: { shell: NavShell; search: ReactNode }) => {
  const host = shell.host;
  const onModel = useStore(isHostActive);
  const targetTile = useStore((s) => (isHostActive(s) ? placeTargetTileId(s) : null));
  const targetSheetId = useStore((s) => (targetTile ? (s.tiles.tiles[targetTile]?.item.refId ?? null) : null));
  const sheetOpen = onModel && !!targetSheetId && !!host.sheets[targetSheetId];
  const newItems = () => [
    {
      label: 'Sheet',
      onClick: () => {
        st().ensureHostActive();
        // The selected group takes the new sheet, else the selected (or open) sheet's group.
        const groupId = newSheetGroupFor(host, shell.selKey, st().activeSheetId);
        const id = st().addSheet('A1', undefined, groupId ? { groupId } : undefined);
        st().openSheet(id);
        shell.afterCreate(`sheet:${id}`, groupId ? [`sgroup:${groupId}`] : []);
      },
    },
    {
      label: 'Sheet group',
      onClick: () => {
        st().ensureHostActive();
        const id = st().addSheetGroup(freshName('Sheet group', Object.values(host.sheetGroups).map((g) => g.name)));
        if (id) shell.afterCreate(`sgroup:${id}`, []);
      },
    },
    {
      label: 'Sheet template',
      onClick: () => {
        const id = st().addItem('sheet-template');
        shell.afterCreate(`tpl:${id}`, ['sk:templates']);
      },
    },
  ];
  return (
    <>
      {/* Top row: the filter, and the tab's New on its right (Dev Note 2026-11-10). */}
      <div className="dn-act dn-top">
        {search}
        <button
          type="button"
          className={`dn-btn${shell.newOpen ? ' on' : ''}`}
          aria-haspopup="menu"
          onClick={(e) => shell.openNew(e.currentTarget, newItems())}
        >
          <NavIcon name="plus" size={14} />
          New
          <NavIcon name="chevd" size={10} />
        </button>
      </div>
      {/* Second row: filters on the left, the main action on the right. */}
      <div className="dn-act">
        <ChipButtons shell={shell} which={['placed', 'issued']} what="sheet" />
        <span className="dn-grow" />
        <button
          type="button"
          className="dn-btn primary"
          disabled={!sheetOpen}
          aria-haspopup="menu"
          title={sheetOpen ? 'Place a view on the open sheet' : 'Open a sheet to place a view on it'}
          onClick={(e) => {
            if (!targetTile || !targetSheetId || !host.sheets[targetSheetId]) return;
            // The picker arms the active sheet, which follows the focused tile.
            if (st().tiles.focusedTileId !== targetTile) st().focusTile(targetTile);
            const items = projectItems(st());
            shell.openNew(e.currentTarget, placeMenuLines(host, host.sheets[targetSheetId], items), 'Place view');
          }}
        >
          Place view
        </button>
      </div>
    </>
  );
};
