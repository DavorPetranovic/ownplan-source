/**
 * View tiles (S5; K-20 to K-23, M9 B): the work area is a tree of rows and
 * columns over up to six tiles, each showing one item (a storey plan, a cut,
 * a 3D view, a 2D drawing or a sheet). One tile has focus; opening an item
 * routes it to the tile already showing it, else to the tile that last showed
 * the same kind, else to the focused tile (the owner's routing rule, 2026-10-28).
 *
 * Pure and side-effect free like `viewportLayout.ts`: the store slice
 * (`slices/tiles.ts`) wraps these with ids, focus and the shared view state.
 *
 * Viewpoints per tile (S6, LEG-29): each tile keeps its own viewpoint (a
 * storey plan names its storey, a cut its view) and its own camera. The
 * shared view state (`activeViewId` / `activeLevelId`, `activeView3dId`)
 * speaks for the live tile of each canvas (`primaryTile`: the focused tile,
 * else the one of that canvas focused last), so every tool keeps working on
 * the tile in hand. A plan and a cut route by kind first, then share the 2D
 * model canvas as a fallback group.
 */
import type { Id } from '@core/index';
import { DEFAULT_SPLIT_FRACTION, type SplitFraction, type ViewportLayout } from './viewportLayout';

/** At most six tiles share the work area. */
export const MAX_TILES = 6;

/** What a tile shows. */
export type TileItemKind = 'plan' | 'cut' | '3d' | 'drawing2d' | 'sheet' | 'issueSet' | 'issue' | 'stair' | 'schedule';

/**
 * A tile's item. `refId` names it: the view (plan, cut, 3D; null = the storey
 * plan or the plain 3D model), the 2D drawing's id, the sheet's id, the issue
 * set's id (its editor, S9), the Issue record's id (its viewer, S9) or the
 * stair's id (the stair editor).
 * `levelId` names the storey a storey plan shows (S6); a saved view carries
 * its own. Absent on items saved before S6: the tile then shows the shared
 * storey.
 */
export interface TileItem {
  kind: TileItemKind;
  refId: Id | null;
  levelId?: Id;
  /**
   * The sketch plane an object editor's plan tile looks along (absent = Top,
   * the plan): Front (XZ), Left (YZ seen from -X) or Side (YZ seen from +X: a
   * Right view). Each tile keeps its own, so Top, Front, Left and 3D show at once. Only
   * read in an object editor; absent on items saved before it.
   */
  plane?: TilePlane;
}

/** An elevation sketch plane a plan tile can look along (Top is no plane). */
export type TilePlane = 'front' | 'side' | 'left';

/** Whether a stored value names a tile plane. */
export const isTilePlane = (v: unknown): v is TilePlane => v === 'front' || v === 'side' || v === 'left';

export interface Tile {
  id: string;
  item: TileItem;
  /** Stamp of when the tile last received an item, so routing finds the tile that last showed a kind. */
  at: number;
  /**
   * The plan, cut or 3D view the tile showed before it took a sheet or a document, so
   * closing the sheet brings that viewpoint back (`backItem`); on a cut tile,
   * the plan it showed before the cut (Escape goes back to it). A stair editor
   * remembers whatever it took over, a sheet or a document too. Kept for the
   * session file and a saved viewspace too (checked by `validLayout`).
   */
  back?: TileItem;
  /**
   * The tile was opened beside the plan for the item it shows (the stair
   * editor, `openBeside`), so closing that item closes the tile. Gone once the
   * tile shows another kind of item. Any other tile outlives its item.
   */
  beside?: true;
}

/** The layout tree: a leaf names a tile; a split lays its kids in a row or a column. */
export type TileNode =
  | { t: 'leaf'; id: string }
  | { t: 'split'; dir: 'row' | 'col'; kids: TileNode[]; sizes: number[] };

export interface TileLayout {
  tree: TileNode;
  tiles: Record<string, Tile>;
  focusedTileId: string;
  /** Last `at` handed out. */
  stamp: number;
  /**
   * The tile of each canvas that had focus last (S6): it keeps speaking for
   * the shared view state while focus sits on another canvas, so a storey
   * changed from a 3D or sheet tile lands in the plan tile used last.
   */
  live?: Partial<Record<TileCanvas, string>>;
}

/** The canvas a tile mounts for its item. */
export type TileCanvas = '2d' | '3d' | 'sheet' | 'doc';

export const canvasOf = (kind: TileItemKind): TileCanvas =>
  kind === '3d' ? '3d' : kind === 'sheet' ? 'sheet' : kind === 'issueSet' || kind === 'issue' || kind === 'stair' || kind === 'schedule' ? 'doc' : '2d';

/**
 * The coordinate space a tile's 2D camera lives in: every plan shares the
 * model's plan space, each cut has its own (section h/v), and a 2D drawing
 * its own. A camera only carries over between items of the same space.
 */
export const itemCoordSpace = (item: TileItem): string =>
  item.kind === 'plan' ? (item.plane ? `plan:${item.plane}` : 'plan') : item.kind === 'cut' || item.kind === 'drawing2d' ? `${item.kind}:${item.refId ?? ''}` : item.kind;

/** Whether a tile draws views (a plan, a cut, 3D): it then follows the view settings and carries the link badge. */
export const drawsViews = (kind: TileItemKind): boolean => {
  const c = canvasOf(kind);
  return c === '2d' || c === '3d';
};

/**
 * The group an item falls back to when no tile shows its kind (see
 * `routeTarget`). A plan and a cut share the 2D model canvas; a 2D drawing is
 * a kind of its own (UI-1 B).
 */
export const routeGroupOf = (kind: TileItemKind): string => (kind === 'plan' || kind === 'cut' ? 'model2d' : kind);

/**
 * Whether two items show the same thing (a storey plan also by its storey,
 * when both name one, and by its object-editor sketch plane).
 */
export const sameItem = (a: TileItem, b: TileItem): boolean =>
  a.kind === b.kind &&
  a.refId === b.refId &&
  (a.kind !== 'plan' || (a.plane ?? null) === (b.plane ?? null)) &&
  (a.kind !== 'plan' || a.refId !== null || (a.levelId ?? null) === (b.levelId ?? null));

/**
 * Record the focused tile as its canvas's live tile (see `TileLayout.live`).
 * An entry whose tile is gone or now mounts another canvas (a plan tile
 * turned into a sheet no longer speaks for the plan) moves to the other tile
 * of that canvas that received an item last, else it is dropped, so `live`
 * always names an open tile of its canvas.
 */
const withLive = (l: TileLayout): TileLayout => {
  const f = l.tiles[l.focusedTileId];
  const live: Partial<Record<TileCanvas, string>> = {};
  let changed = false;
  for (const [c, id] of Object.entries(l.live ?? {}) as [TileCanvas, string][]) {
    const t = l.tiles[id];
    if (t && canvasOf(t.item.kind) === c) {
      live[c] = id;
      continue;
    }
    changed = true;
    const next = Object.values(l.tiles)
      .filter((o) => o.id !== id && canvasOf(o.item.kind) === c)
      .sort((a, b) => b.at - a.at)[0];
    if (next) live[c] = next.id;
  }
  if (f) {
    const c = canvasOf(f.item.kind);
    if (live[c] !== f.id) {
      live[c] = f.id;
      changed = true;
    }
  }
  if (!changed) return l;
  const out: TileLayout = { ...l, live };
  if (!Object.keys(live).length) delete out.live;
  return out;
};

/** The tile ids in reading order (left to right, top to bottom). */
export const tileOrder = (n: TileNode, out: string[] = []): string[] => {
  if (n.t === 'leaf') out.push(n.id);
  else for (const k of n.kids) tileOrder(k, out);
  return out;
};

export const tileCount = (l: TileLayout): number => Object.keys(l.tiles).length;

const leaf = (id: string): TileNode => ({ t: 'leaf', id });

const evenSizes = (n: number): number[] => Array.from({ length: n }, () => 1 / n);

/** Scale sizes so they sum to 1 (an all-zero or malformed list becomes even). */
const normSizes = (sizes: number[], n: number): number[] => {
  const s = sizes.length === n ? sizes.map((x) => (Number.isFinite(x) && x > 0 ? x : 0)) : evenSizes(n);
  const sum = s.reduce((a, b) => a + b, 0);
  return sum > 0 ? s.map((x) => x / sum) : evenSizes(n);
};

/**
 * Tidy a tree: a split with one kid becomes that kid, and a split nested in a
 * split of the same direction is flattened into it (its sizes scaled by the
 * share it had).
 */
export const normaliseTree = (n: TileNode): TileNode => {
  if (n.t === 'leaf') return n;
  const kids: TileNode[] = [];
  const sizes: number[] = [];
  const own = normSizes(n.sizes, n.kids.length);
  n.kids.forEach((k0, i) => {
    const k = normaliseTree(k0);
    if (k.t === 'split' && k.dir === n.dir) {
      k.kids.forEach((kk, j) => {
        kids.push(kk);
        sizes.push(own[i] * k.sizes[j]);
      });
    } else {
      kids.push(k);
      sizes.push(own[i]);
    }
  });
  if (kids.length === 1) return kids[0];
  return { t: 'split', dir: n.dir, kids, sizes: normSizes(sizes, kids.length) };
};

/** A layout of one tile. */
export const singleLayout = (id: string, item: TileItem): TileLayout =>
  withLive({
    tree: leaf(id),
    tiles: { [id]: { id, item, at: 1 } },
    focusedTileId: id,
    stamp: 1,
  });

/**
 * A 2x2 layout of four tiles (reading order: top left, top right, bottom
 * left, bottom right), the first one focused. An object editor opens on it
 * (Top, Front, Left, 3D).
 */
export const quadLayout = (ids: [string, string, string, string], items: [TileItem, TileItem, TileItem, TileItem]): TileLayout => {
  const row = (a: number, b: number): TileNode => ({ t: 'split', dir: 'row', kids: [leaf(ids[a]), leaf(ids[b])], sizes: [0.5, 0.5] });
  const tiles: Record<string, Tile> = {};
  ids.forEach((id, i) => {
    tiles[id] = { id, item: { ...items[i] }, at: i + 1 };
  });
  // The focused tile is stamped last, so routing by kind finds it first too.
  tiles[ids[0]].at = ids.length + 1;
  return withLive({
    tree: { t: 'split', dir: 'col', kids: [row(0, 1), row(2, 3)], sizes: [0.5, 0.5] },
    tiles,
    focusedTileId: ids[0],
    stamp: ids.length + 1,
  });
};

/** Where a tile sits: its parent split and index there (null for the root leaf). */
const findParent = (
  n: TileNode,
  id: string,
): { parent: Extract<TileNode, { t: 'split' }>; index: number } | null => {
  if (n.t === 'leaf') return null;
  for (let i = 0; i < n.kids.length; i++) {
    const k = n.kids[i];
    if (k.t === 'leaf' && k.id === id) return { parent: n, index: i };
    const r = findParent(k, id);
    if (r) return r;
  }
  return null;
};

const cloneTree = (n: TileNode): TileNode =>
  n.t === 'leaf' ? { ...n } : { t: 'split', dir: n.dir, kids: n.kids.map(cloneTree), sizes: [...n.sizes] };

/**
 * Split a tile: a new tile beside it (right) or under it (down) showing the
 * same item, or `item` when given. The new tile takes focus. Null at six tiles
 * or for an unknown tile.
 */
export const splitTile = (
  l: TileLayout,
  id: string,
  side: 'right' | 'down',
  newId: string,
  item?: TileItem,
): TileLayout | null => {
  const src = l.tiles[id];
  if (!src || tileCount(l) >= MAX_TILES || l.tiles[newId]) return null;
  const dir = side === 'right' ? 'row' : 'col';
  const tree = cloneTree(l.tree);
  const stamp = l.stamp + 1;
  const nt: Tile = { id: newId, item: { ...(item ?? src.item) }, at: stamp };
  const at = findParent(tree, id);
  let root = tree;
  if (at && at.parent.dir === dir) {
    // Same direction as the parent: insert after it and halve its share.
    const half = at.parent.sizes[at.index] / 2;
    at.parent.kids.splice(at.index + 1, 0, leaf(newId));
    at.parent.sizes.splice(at.index, 1, half, half);
  } else {
    const pair: TileNode = { t: 'split', dir, kids: [leaf(id), leaf(newId)], sizes: [0.5, 0.5] };
    if (at) at.parent.kids[at.index] = pair;
    else root = pair;
  }
  return withLive({ ...l, tree: normaliseTree(root), tiles: { ...l.tiles, [newId]: nt }, focusedTileId: newId, stamp });
};

/**
 * Close a tile; its share goes to its neighbour. Focus moves to the tile
 * before it in reading order. Null on the last tile.
 */
export const closeTile = (l: TileLayout, id: string): TileLayout | null => {
  if (!l.tiles[id] || tileCount(l) < 2) return null;
  const order = tileOrder(l.tree);
  const tree = cloneTree(l.tree);
  const at = findParent(tree, id);
  if (!at) return null;
  const share = at.parent.sizes[at.index];
  at.parent.kids.splice(at.index, 1);
  at.parent.sizes.splice(at.index, 1);
  const gets = Math.max(0, at.index - 1);
  if (at.parent.sizes.length) at.parent.sizes[gets] += share;
  const tiles = { ...l.tiles };
  delete tiles[id];
  let focusedTileId = l.focusedTileId;
  if (focusedTileId === id) {
    const i = order.indexOf(id);
    const rest = order.filter((t) => t !== id);
    focusedTileId = rest[Math.max(0, Math.min(i - 1, rest.length - 1))];
  }
  return withLive({ ...l, tree: normaliseTree(tree), tiles, focusedTileId, stamp: l.stamp });
};

/** Keep only one tile (Close other tiles). */
export const closeOtherTiles = (l: TileLayout, id: string): TileLayout | null => {
  const t = l.tiles[id];
  if (!t || tileCount(l) < 2) return null;
  return withLive({ tree: leaf(id), tiles: { [id]: t }, focusedTileId: id, stamp: l.stamp });
};

/** Give one tile an item (stamped) and focus it. */
export const setTileItem = (l: TileLayout, id: string, item: TileItem): TileLayout => {
  const t = l.tiles[id];
  if (!t) return l;
  const stamp = l.stamp + 1;
  const next: Tile = { id: t.id, item: { ...item }, at: stamp };
  // A plan, cut or 3D view giving way to a sheet or a document is remembered
  // (a sheet after a sheet keeps the view from before the first one).
  const paper = (k: TileItemKind) => canvasOf(k) === 'sheet' || canvasOf(k) === 'doc';
  if (paper(item.kind)) {
    if (t.item.kind === 'plan' || t.item.kind === 'cut' || t.item.kind === '3d') next.back = { ...t.item };
    // The stair editor is a visit: it gives back whatever it took over, a
    // sheet, a document or a 2D drawing as well.
    else if (item.kind === 'stair' && t.item.kind !== 'stair') next.back = { ...t.item };
    else if (paper(t.item.kind) && t.back) next.back = t.back;
  } else if (item.kind === 'cut') {
    // A plan giving way to a cut is remembered too, so Escape on the cut
    // brings that plan back (a cut after a cut keeps the plan from before).
    if (t.item.kind === 'plan') next.back = { ...t.item };
    else if (t.item.kind === 'cut' && t.back) next.back = t.back;
  }
  // A tile opened beside the plan stays one while it shows the same kind (another stair in the editor).
  if (t.beside && item.kind === t.item.kind) next.beside = true;
  return withLive({ ...l, tiles: { ...l.tiles, [id]: next }, focusedTileId: id, stamp });
};

/**
 * The plan a cut tile goes back to on Escape: the plan it showed before the
 * cut (`Tile.back`), else null (the cut stays).
 */
export const cutBackItem = (l: TileLayout, id: string): TileItem | null => {
  const t = l.tiles[id];
  return t && t.item.kind === 'cut' && t.back?.kind === 'plan' ? { ...t.back } : null;
};

/** Focus a tile (no stamp: focusing shows nothing new). */
export const focusTile = (l: TileLayout, id: string): TileLayout =>
  !l.tiles[id] || l.focusedTileId === id ? l : withLive({ ...l, focusedTileId: id });

/**
 * Which tile an opened item goes to (K-20): the tile already showing it, else
 * the tile that last showed the same kind, else (a plan or a cut with no tile
 * of its kind) the 2D model tile in hand or used last, else the focused tile.
 * The focused tile wins each step it qualifies for, so opening never moves
 * away from the tile in hand when that tile can take the item (S6). Next
 * comes the tile of the item's canvas focused last (`live`), so a storey
 * opened while a 3D or sheet tile has focus lands in the plan tile used
 * last, and only then the tile whose content changed last (`at`).
 */
export const routeTarget = (l: TileLayout, item: TileItem): string => {
  const f = l.tiles[l.focusedTileId];
  const liveId = l.live?.[canvasOf(item.kind)];
  const live = liveId ? l.tiles[liveId] : undefined;
  const latest = (pred: (t: Tile) => boolean): string | null => {
    if (f && pred(f)) return f.id;
    if (live && pred(live)) return live.id;
    const t = Object.values(l.tiles)
      .filter(pred)
      .sort((a, b) => b.at - a.at)[0];
    return t ? t.id : null;
  };
  const group = routeGroupOf(item.kind);
  return (
    latest((t) => sameItem(t.item, item)) ??
    latest((t) => t.item.kind === item.kind) ??
    latest((t) => routeGroupOf(t.item.kind) === group) ??
    (f ? f.id : tileOrder(l.tree)[0])
  );
};

/** Route an item (see `routeTarget`), give it to that tile and focus it. */
export const routeOpen = (l: TileLayout, item: TileItem): { layout: TileLayout; tileId: string } => {
  const tileId = routeTarget(l, item);
  return { layout: setTileItem(l, tileId, item), tileId };
};

/**
 * The tile that speaks for a canvas: the focused tile when it has that
 * canvas, else the one of that canvas focused last (`live`), else the one
 * stamped last; null when none shows. The 2D one carries the tool HUDs and
 * follows the shared viewpoint (S6).
 */
export const primaryTile = (l: TileLayout, canvas: TileCanvas): string | null => {
  const f = l.tiles[l.focusedTileId];
  if (f && canvasOf(f.item.kind) === canvas) return f.id;
  const live = l.live?.[canvas];
  if (live && l.tiles[live] && canvasOf(l.tiles[live].item.kind) === canvas) return live;
  const best = Object.values(l.tiles)
    .filter((t) => canvasOf(t.item.kind) === canvas)
    .sort((a, b) => b.at - a.at)[0];
  return best ? best.id : null;
};

/**
 * The plan tile whose camera is the shared plan camera of a save: the focused
 * tile when it shows a plan, else the live 2D tile when it shows a plan, else
 * the plan tile stamped last; null when no tile shows a plan. A cut or a 2D
 * drawing shares the 2D canvas but has its own coordinate space, so its
 * camera never stands in for the plan's.
 */
export const planTile = (l: TileLayout): string | null => {
  // An object editor's Front or Side tile has its own coordinate space too.
  const isPlan = (t: Tile | undefined) => !!t && t.item.kind === 'plan' && !t.item.plane;
  const f = l.tiles[l.focusedTileId];
  if (f && isPlan(f)) return f.id;
  const live = l.live?.['2d'];
  if (live && isPlan(l.tiles[live])) return live;
  const best = Object.values(l.tiles)
    .filter((t) => isPlan(t))
    .sort((a, b) => b.at - a.at)[0];
  return best ? best.id : null;
};

/**
 * The classic Window ▸ Viewport name closest to the tiles (kept for F2/F3,
 * the session file and older readers): one canvas kind alone is 2D or 3D;
 * 2D and 3D together split along the root direction. A sheet counts as 2D,
 * as it did when it covered the plan pane.
 */
export const classifyLayout = (l: TileLayout): ViewportLayout => {
  const kinds = Object.values(l.tiles).map((t) => canvasOf(t.item.kind));
  const has3 = kinds.includes('3d');
  const has2 = kinds.some((k) => k !== '3d');
  if (!has3) return '2d';
  if (!has2) return '3d';
  return l.tree.t === 'split' && l.tree.dir === 'row' ? 'split-v' : 'split-h';
};

/**
 * Rebuild the tiles for a classic layout (F2, F3, Split horizontal, Split
 * vertical), keeping the tiles that fit so their cameras stay: the 2D one is
 * the focused tile when it is not 3D, else the last 2D-side tile; the 3D one
 * likewise. Without 3D (`canShow3D` false) every layout is 2D only.
 */
export const presetLayout = (
  l: TileLayout,
  preset: ViewportLayout,
  opts: { newId: () => string; item2d: TileItem; canShow3D: boolean; fraction?: SplitFraction },
): TileLayout => {
  const want = opts.canShow3D ? preset : '2d';
  const tiles = Object.values(l.tiles).sort((a, b) => b.at - a.at);
  const focused = l.tiles[l.focusedTileId];
  const pick = (is3d: boolean): Tile | undefined =>
    focused && (canvasOf(focused.item.kind) === '3d') === is3d
      ? focused
      : tiles.find((t) => (canvasOf(t.item.kind) === '3d') === is3d);
  let stamp = l.stamp;
  const fresh = (item: TileItem): Tile => ({ id: opts.newId(), item, at: ++stamp });
  const two = want !== '3d' ? pick(false) ?? fresh(opts.item2d) : null;
  const three = want !== '2d' ? pick(true) ?? fresh({ kind: '3d', refId: null }) : null;
  const kept = [two, three].filter((t): t is Tile => !!t);
  const f = opts.fraction ?? DEFAULT_SPLIT_FRACTION;
  const tree: TileNode =
    kept.length === 1
      ? leaf(kept[0].id)
      : {
          t: 'split',
          dir: want === 'split-v' ? 'row' : 'col',
          kids: kept.map((t) => leaf(t.id)),
          sizes: want === 'split-v' ? [f.v, 1 - f.v] : [f.h, 1 - f.h],
        };
  const focusedTileId = kept.some((t) => t.id === l.focusedTileId) ? l.focusedTileId : kept[0].id;
  return withLive({ ...l, tree, tiles: Object.fromEntries(kept.map((t) => [t.id, t])), focusedTileId, stamp });
};

/** Resize the kids of the split at `path` (kid indexes from the root). */
export const setSplitSizes = (l: TileLayout, path: number[], sizes: number[]): TileLayout => {
  const tree = cloneTree(l.tree);
  let n: TileNode = tree;
  for (const i of path) {
    if (n.t !== 'split' || !n.kids[i]) return l;
    n = n.kids[i];
  }
  if (n.t !== 'split' || sizes.length !== n.kids.length) return l;
  n.sizes = normSizes(sizes, n.kids.length);
  return { ...l, tree };
};

/** A box in work-area fractions (0..1). */
export interface FracRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A divider between kid `index` and `index + 1` of the split at `path`. */
export interface TileDivider {
  path: number[];
  index: number;
  dir: 'row' | 'col';
  /** The divider line: x for a row split, y for a column split (fraction). */
  at: number;
  /** The split's own box, for turning a drag back into sizes. */
  box: FracRect;
}

/**
 * Where every tile and divider sits, in work-area fractions. The tiles are
 * drawn flat and placed from this, so a split or a close moves a tile's box
 * without remounting its canvas (its camera stays).
 */
export const tileRects = (tree: TileNode): { tiles: Record<string, FracRect>; dividers: TileDivider[] } => {
  const tiles: Record<string, FracRect> = {};
  const dividers: TileDivider[] = [];
  const walk = (n: TileNode, box: FracRect, path: number[]) => {
    if (n.t === 'leaf') {
      tiles[n.id] = box;
      return;
    }
    let off = 0;
    n.kids.forEach((k, i) => {
      const share = n.sizes[i];
      const kid =
        n.dir === 'row'
          ? { x: box.x + off * box.w, y: box.y, w: share * box.w, h: box.h }
          : { x: box.x, y: box.y + off * box.h, w: box.w, h: share * box.h };
      walk(k, kid, [...path, i]);
      off += share;
      if (i < n.kids.length - 1)
        dividers.push({ path, index: i, dir: n.dir, at: n.dir === 'row' ? box.x + off * box.w : box.y + off * box.h, box });
    });
  };
  walk(tree, { x: 0, y: 0, w: 1, h: 1 }, []);
  return { tiles, dividers };
};

/** No tile narrower than this share of its split when a divider is dragged. */
export const MIN_TILE_SHARE = 0.08;

/** Nor narrower than this on screen (CSS px): its title and icon bar stay readable. */
export const MIN_TILE_PX = 140;

/**
 * Whether a tile `tilePx` CSS px long along a split can be split there: both
 * halves keep at least `MIN_TILE_PX`. An unmeasured tile (0) can.
 */
export const canSplitPx = (tilePx: number): boolean => !(tilePx > 0) || tilePx / 2 >= MIN_TILE_PX;

/**
 * The smallest share a tile keeps in a split that is `splitPx` CSS px long
 * along the drag: the share minimum, raised to the pixel minimum.
 */
export const minTileShare = (splitPx: number): number =>
  splitPx > 0 ? Math.max(MIN_TILE_SHARE, MIN_TILE_PX / splitPx) : MIN_TILE_SHARE;

/**
 * The sizes of a split after its divider `index` is dragged to `at` (a work-
 * area fraction): the two tiles beside it trade space, each kept above the
 * minimum share (`minShare`, see `minTileShare`; when the two together are
 * smaller than twice that, the divider stays at their middle).
 */
export const dragSizes = (
  sizes: number[],
  index: number,
  box: FracRect,
  dir: 'row' | 'col',
  at: number,
  minShare: number = MIN_TILE_SHARE,
): number[] => {
  const local = dir === 'row' ? (at - box.x) / box.w : (at - box.y) / box.h;
  const before = sizes.slice(0, index).reduce((a, b) => a + b, 0);
  const pair = sizes[index] + sizes[index + 1];
  const min = Math.min(minShare, pair / 2);
  const first = Math.min(pair - min, Math.max(min, local - before));
  const next = [...sizes];
  next[index] = first;
  next[index + 1] = pair - first;
  return next;
};

const ITEM_KINDS: TileItemKind[] = ['plan', 'cut', '3d', 'drawing2d', 'sheet', 'issueSet', 'issue', 'stair', 'schedule'];

/** A stored tile item rebuilt from its known fields, or null when it is not one. */
const storedItem = (raw: unknown): TileItem | null => {
  const x = raw as Partial<TileItem> | undefined;
  if (!x || typeof x !== 'object' || !ITEM_KINDS.includes(x.kind as TileItemKind)) return null;
  const item: TileItem = { kind: x.kind as TileItemKind, refId: typeof x.refId === 'string' ? x.refId : null };
  if (typeof x.levelId === 'string') item.levelId = x.levelId;
  // An object editor's sketch plane (Top is stored as no plane).
  if (item.kind === 'plan' && isTilePlane(x.plane)) item.plane = x.plane;
  return item;
};

/**
 * Whether a tile showing `kind` can keep a `back` item of `backKind` (see
 * `Tile.back`): a sheet or document goes back to a plan, cut or 3D view, a
 * cut to a plan, and a stair editor to anything it took over.
 */
const backFits = (kind: TileItemKind, backKind: TileItemKind): boolean => {
  if (kind === 'stair') return backKind !== 'stair';
  const c = canvasOf(kind);
  if (c === 'sheet' || c === 'doc') return backKind === 'plan' || backKind === 'cut' || backKind === '3d';
  return kind === 'cut' && backKind === 'plan';
};

/**
 * Check a stored layout (a saved session or viewspace): every leaf names a
 * tile, every tile has a leaf, at most six, a known item kind, a live focus.
 * Null when it cannot be used.
 */
export const validLayout = (raw: unknown): TileLayout | null => {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<TileLayout>;
  if (!r.tree || !r.tiles || typeof r.tiles !== 'object') return null;
  const check = (n: unknown): TileNode | null => {
    const x = n as Partial<TileNode> & { kids?: unknown[]; sizes?: unknown[] };
    if (x?.t === 'leaf' && typeof (x as { id?: unknown }).id === 'string') return { t: 'leaf', id: (x as { id: string }).id };
    if (x?.t === 'split' && (x.dir === 'row' || x.dir === 'col') && Array.isArray(x.kids) && x.kids.length) {
      const kids = x.kids.map(check);
      if (kids.some((k) => !k)) return null;
      const sizes = Array.isArray(x.sizes) ? x.sizes.map((v) => (typeof v === 'number' ? v : 0)) : [];
      return { t: 'split', dir: x.dir, kids: kids as TileNode[], sizes: normSizes(sizes, kids.length) };
    }
    return null;
  };
  const tree = check(r.tree);
  if (!tree) return null;
  const ids = tileOrder(tree);
  if (!ids.length || ids.length > MAX_TILES || new Set(ids).size !== ids.length) return null;
  const tiles: Record<string, Tile> = {};
  let stamp = typeof r.stamp === 'number' ? r.stamp : 0;
  for (const id of ids) {
    const t = (r.tiles as Record<string, Partial<Tile>>)[id];
    if (!t?.item || !storedItem(t.item)) return null;
    const at = typeof t.at === 'number' ? t.at : 0;
    stamp = Math.max(stamp, at);
    const item = storedItem(t.item)!;
    tiles[id] = { id, item, at };
    // The viewpoint a sheet, document or cut tile came from survives the
    // round trip, so its Escape still goes back there (refs the model lost
    // are mended where it is used, `backItem`).
    const back = storedItem(t.back);
    if (back && backFits(item.kind, back.kind)) tiles[id].back = back;
    if (t.beside === true) tiles[id].beside = true;
  }
  const focusedTileId = typeof r.focusedTileId === 'string' && tiles[r.focusedTileId] ? r.focusedTileId : ids[0];
  const live: Partial<Record<TileCanvas, string>> = {};
  if (r.live && typeof r.live === 'object')
    for (const [c, id] of Object.entries(r.live))
      if (typeof id === 'string' && tiles[id]) live[c as TileCanvas] = id;
  const out: TileLayout = { tree: normaliseTree(tree), tiles, focusedTileId, stamp };
  if (Object.keys(live).length) out.live = live;
  return withLive(out);
};
