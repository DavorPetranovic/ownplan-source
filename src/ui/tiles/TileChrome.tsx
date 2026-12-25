/**
 * A view tile's floating chrome (M9 B, with A's and C's floating title and
 * right-hand icons): the title over the top left (icon, bold name, chevron;
 * a press opens the tile's viewpoint menu) and the icons over the top right
 * (the link badge, split right, split down, close), one row over the drawing
 * with no header taking height. Split is off at six tiles and where the
 * halves would be narrower than `MIN_TILE_PX`, close on the last tile.
 *
 * The link badge (S7, K-21) opens the one View settings card that draws every
 * tile; it names the settings view only on the tile showing that view (other
 * tiles carry the icon, the name in the tooltip), and a dot shows the settings
 * differ from the stored view. Sheet tiles draw no view settings, so they
 * carry no badge.
 */
import { useEffect, useRef, useState } from 'react';
import { hostModel, useStore, type AppState } from '@state/store';
import { drawsViews, MAX_TILES, type Tile } from '@state/tileLayout';
import { hasDrift, settingsViewOf } from '@state/workingCopy';
import { NavIcon } from '../navigator/navIcons';
import { tileTitle } from './tileModel';

/**
 * A split button's tooltip; when the button is off it gives the reason (the
 * tile limit, or halves too small: too narrow for right, too short for down).
 */
export const splitTitle = (side: 'right' | 'down', full: boolean, narrow = false): string =>
  full
    ? `Split ${side} (${MAX_TILES_WORD} tiles at most: close one first)`
    : narrow
      ? side === 'down'
        ? 'Too short to split'
        : 'Too narrow to split'
      : `Split ${side}`;
const MAX_TILES_WORD = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'][MAX_TILES] ?? String(MAX_TILES);

/** Under this tile width (px) the title drops its kind icon so the name gets the room. */
export const TITLE_ICON_MIN_PX = 360;

/**
 * Whether a tile title shows its leading kind icon: not on a narrow tile (one
 * too narrow to split right, or measured under `TITLE_ICON_MIN_PX`). An
 * unmeasured tile (0) keeps it.
 */
export const showTitleIcon = (tilePx: number, tooNarrowToSplit = false): boolean =>
  !tooNarrowToSplit && !(tilePx > 0 && tilePx < TITLE_ICON_MIN_PX);

const R = <rect x="2" y="2.5" width="12" height="11" rx=".6" />;

/** Split glyphs, after the approved mockup's (clash-view-tiles.js). */
const SplitIcon = ({ side }: { side: 'right' | 'down' }) => (
  <svg
    className="dn-ic"
    width={15}
    height={15}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.2}
    strokeLinejoin="round"
    strokeLinecap="round"
    aria-hidden="true"
  >
    {R}
    {side === 'right' ? <path d="M8 2.5v11M11 6.5v3M9.5 8h3" /> : <path d="M2 8h12M8 9.5v3M6.5 11h3" />}
  </svg>
);

/**
 * The link badge's tooltip. The tile showing the settings view itself names
 * it; every other tile (a 3D tile, another storey, a plain plan) carries the
 * icon only, and its tooltip says the settings are shared and whose they are.
 */
/**
 * The tiles drawn through the shared view settings, in words: only view tiles
 * (plan, section and 3D tiles) count, since a sheet tile draws no view
 * settings. Two read 'both tiles'; more read 'all N view tiles', which never
 * suggests the N are all of one kind.
 */
export const viewTilesPhrase = (tiles: number): string =>
  tiles === 2 ? 'both tiles' : `all ${tiles} view tiles`;

export const linkBadgeTitle = (name: string | null, ownView: boolean, tiles: number, tileView: string | null = null): string => {
  const shared = tiles > 1 ? `shared by ${viewTilesPhrase(tiles)}` : 'shared';
  if (ownView && name) return `Drawn with the settings of ${name}${tiles > 1 ? `, ${shared}` : ''}`;
  if (name) return `View settings (${shared}): ${name}`;
  // Unlinked (K-20): a tile showing a saved view names it, since a view is open there.
  return tileView ? unlinkedViewText(tileView) : 'View settings (shared): no view open';
};

/**
 * The link badge's accessible name, by the tooltip's rule: the tile showing
 * the settings view names it; every other tile says the settings are shared
 * and whose they are; unlinked, a tile showing a saved view names that view.
 */
export const linkBadgeLabel = (
  name: string | null,
  ownView: boolean,
  tileView: string | null = null,
  drift = false,
): string => {
  const what = name
    ? ownView
      ? name
      : `shared, ${name}`
    : tileView
      ? `${tileView}, not linked`
      : 'no view open';
  return `View settings: ${what}${drift ? ', changed' : ''}`;
};

/** What a tile showing a saved view says while the shared settings are not linked to any view (K-20). */
export const unlinkedViewText = (view: string): string => `${view}: settings not linked, open it from the Navigator to link`;

/** The saved view a tile shows (its item's view), or null. */
export const tileSavedViewName = (s: AppState, tileId: string): string | null => {
  const ref = s.tiles.tiles[tileId]?.item.refId;
  return ref ? (hostModel(s).views[ref]?.name ?? null) : null;
};

/**
 * The link badge: the Changed dot, and the settings view's name (hidden on a
 * narrow tile) only on the tile whose item is that view.
 */
const LinkBadge = ({ tileId }: { tileId: string }) => {
  const name = useStore((s) => settingsViewOf(s)?.name ?? null);
  const ownView = useStore((s) => {
    const v = settingsViewOf(s);
    return !!v && s.tiles.tiles[tileId]?.item.refId === v.id;
  });
  const drift = useStore(hasDrift);
  const open = useStore((s) => s.viewSettingsCardTileId === tileId);
  const tiles = useStore((s) => Object.values(s.tiles.tiles).filter((t) => drawsViews(t.item.kind)).length);
  const tileView = useStore((s) => tileSavedViewName(s, tileId));
  const title = linkBadgeTitle(name, ownView, tiles, tileView);
  return (
    <button
      type="button"
      className={`vt-lnk${open ? ' open' : ''}`}
      title={drift ? `${title}. Changed, not saved to the view` : title}
      aria-label={linkBadgeLabel(name, ownView, tileView, drift)}
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={() => useStore.getState().openViewSettingsCard(tileId)}
    >
      <NavIcon name="link" size={12} />
      {ownView && name && <span className="v">{name}</span>}
      {drift && <span className="vt-wdot" />}
    </button>
  );
};

export const TileChrome = ({
  tile,
  full,
  last,
  menuOpen,
  onMenu,
  narrow,
}: {
  tile: Tile;
  /** Six tiles already: no more splits. */
  full: boolean;
  /** Halves of a split right / down would be under `MIN_TILE_PX`: that split is off. */
  narrow?: { right: boolean; down: boolean };
  /** The only tile: it cannot close. */
  last: boolean;
  menuOpen: boolean;
  onMenu: (tileId: string, el: Element) => void;
}) => {
  // Primitive selectors: the title is rebuilt from them, not from a whole-store read.
  const name = useStore((s) => tileTitle(s, tile).name);
  const icon = useStore((s) => tileTitle(s, tile).icon);
  const st = useStore.getState;
  // The chrome row spans the tile, so its width is the tile's.
  const rowRef = useRef<HTMLDivElement>(null);
  const [rowPx, setRowPx] = useState(0);
  useEffect(() => {
    const el = rowRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setRowPx(el.getBoundingClientRect().width));
    ro.observe(el);
    setRowPx(el.getBoundingClientRect().width);
    return () => ro.disconnect();
  }, []);
  const withIcon = showTitleIcon(rowPx, !!narrow?.right);
  return (
    <div className="vt-tov" ref={rowRef}>
      <div className={`vt-plabel${menuOpen ? ' open' : ''}`}>
        <button
          type="button"
          className={`vt-vpsel${menuOpen ? ' open' : ''}`}
          title={name}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={(e) => onMenu(tile.id, e.currentTarget)}
        >
          {withIcon && <NavIcon name={icon} size={14} />}
          <b>{name}</b>
          <NavIcon name="chevd" size={10} />
        </button>
      </div>
      <span className="vt-grow" />
      <div className="vt-tbar">
        {drawsViews(tile.item.kind) && (
          <>
            <LinkBadge tileId={tile.id} />
            <span className="vt-sep" />
          </>
        )}
        <button
          type="button"
          className="vt-ib vt-split"
          title={splitTitle('right', full, !!narrow?.right)}
          aria-label="Split right"
          disabled={full || !!narrow?.right}
          onClick={() => st().splitTile(tile.id, 'right')}
        >
          <SplitIcon side="right" />
        </button>
        <button
          type="button"
          className="vt-ib vt-split"
          title={splitTitle('down', full, !!narrow?.down)}
          aria-label="Split down"
          disabled={full || !!narrow?.down}
          onClick={() => st().splitTile(tile.id, 'down')}
        >
          <SplitIcon side="down" />
        </button>
        <button
          type="button"
          className="vt-ib"
          title="Close tile"
          aria-label="Close tile"
          disabled={last}
          onClick={() => st().closeTile(tile.id)}
        >
          <NavIcon name="close" size={12} />
        </button>
      </div>
    </div>
  );
};
