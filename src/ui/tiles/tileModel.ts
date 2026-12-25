/**
 * What a view tile says about itself (S5, M9 B): its floating title (icon and
 * name) and the entries of its viewpoint menu (Storeys / Sections /
 * Elevations / 3D, and a 2D drawing's own views). Pure over the store state,
 * so the chrome and the tests read the same thing.
 */
import { isElevationView, itemHas3D, itemKindOfSpace, sheetNumberOf, viewOf, viewListOf, type Id, type SketchPlane, type View } from '@core/index';
import type { AppState } from '@state/store';
import { canvasOf, type Tile, type TileItem } from '@state/tileLayout';
import { tileSketchPlane, tileViewpoint } from '@state/slices/tiles';
import type { NavIconName } from '../navigator/navModel';

/** The state a title or a menu reads. */
export type TileReadState = Pick<
  AppState,
  'model' | 'spaces' | 'activeSpaceId' | 'activeViewId' | 'activeLevelId' | 'activeView3dId' | 'issues' | 'tiles'
> &
  Partial<Pick<AppState, 'objectSketchPlane' | 'spaceOrder' | 'inactiveSpaceData'>>;

/**
 * What an object editor calls the view along each sketch plane. The Side
 * plane draws world +Y to the right, which is the object seen from +X: a
 * Right view; Left is seen from -X, world +Y to the left.
 */
export const SKETCH_PLANE_NAMES: Record<SketchPlane, string> = { top: 'Top', front: 'Front', left: 'Left', side: 'Right' };

/** The sketch planes in the order an object editor offers them. */
export const SKETCH_PLANE_ORDER: readonly SketchPlane[] = ['top', 'front', 'left', 'side'];

/**
 * The plan tile's title in an object or revolve editor (an object definition
 * has no storeys, so the title never names one, Dev Notes 5beb54bf): the view
 * an object editor's tile looks along, the definition's name in a revolve
 * editor. Null outside a definition.
 */
const definitionPlanTitle = (s: TileReadState, tile: Tile): TileTitle | null => {
  const sp = s.spaces[s.activeSpaceId];
  if (sp?.object) {
    const plane = tileSketchPlane(s, tile.id);
    return { icon: plane === 'top' ? 'plan' : 'elevation', name: SKETCH_PLANE_NAMES[plane] };
  }
  if (sp?.revolve) return { icon: 'plan', name: sp.name };
  return null;
};

export interface TileTitle {
  icon: NavIconName;
  name: string;
}

/** The tile's floating title: what it shows, named as the Navigator names it. */
export const tileTitle = (s: TileReadState, tile: Tile): TileTitle => {
  const { item } = tile;
  const m = s.model;
  switch (item.kind) {
    case 'sheet': {
      const sh = item.refId ? m.sheets[item.refId] : undefined;
      if (!sh) return { icon: 'sheet', name: 'Sheet' };
      const no = sheetNumberOf(m, sh);
      return { icon: 'sheet', name: no ? `${no} ${sh.name}` : sh.name };
    }
    case '3d': {
      const v = item.refId ? m.views[item.refId] : undefined;
      return { icon: 'cube', name: v ? v.name : '3D' };
    }
    case 'issueSet': {
      const set = item.refId ? m.issueSets[item.refId] : undefined;
      return { icon: 'set', name: set ? set.name : 'Issue set' };
    }
    case 'issue': {
      const iss = item.refId ? s.issues.find((i) => i.id === item.refId) : undefined;
      return { icon: 'issue', name: iss ? `Issue ${iss.revision} ${iss.purpose}` : 'Issue' };
    }
    case 'schedule': {
      const sc = item.refId ? m.schedules?.[item.refId] : undefined;
      return { icon: 'schedule', name: sc ? sc.name : 'Schedule' };
    }
    case 'stair': {
      // The stair editor: the stair's name is the title.
      const stair = item.refId ? m.stairs?.[item.refId] : undefined;
      return { icon: 'stair', name: stair ? stair.name : 'Stair' };
    }
    case 'drawing2d': {
      // Its own view (the live tile's is the shared one), else the drawing.
      const viewId = tileViewpoint(s, tile.id).viewId;
      const v = viewId ? viewOf(s, viewId) : undefined;
      const sp = s.spaces[s.activeSpaceId];
      const icon: NavIconName = itemKindOfSpace(sp) === 'sheet-template' ? 'template' : 'drafting';
      return { icon, name: v ? v.name : sp?.name ?? '2D drawing' };
    }
    case 'cut': {
      const v = item.refId ? m.views[item.refId] : undefined;
      return { icon: v && isElevationView(m, v) ? 'elevation' : 'section', name: v ? v.name : 'Section' };
    }
    default: {
      const def = definitionPlanTitle(s, tile);
      if (def) return def;
      // Its own storey or view (S6): the live tile's is the shared one.
      const vp = tileViewpoint(s, tile.id);
      const v = vp.viewId ? m.views[vp.viewId] : undefined;
      if (v) return { icon: 'plan', name: v.name };
      return { icon: 'storey', name: m.levels[vp.levelId]?.name ?? 'Plan' };
    }
  }
};

/** One viewpoint menu entry: what it gives the tile, and the view it opens. */
export interface ViewpointEntry {
  key: string;
  label: string;
  item: TileItem;
  /** The storey it opens (plans), the view (cuts, a 2D drawing's views, 3D views). */
  levelId?: Id;
  viewId?: Id | null;
  checked: boolean;
}

export interface ViewpointGroup {
  label: string;
  entries: ViewpointEntry[];
}

/**
 * The viewpoint menu of a tile: the open model's storeys (highest first),
 * its sections and elevations, and 3D (the plain model and the saved 3D
 * views) where the open item has 3D. A 2D drawing lists only itself and its
 * own views. Empty groups are left out.
 */
export const viewpointGroups = (s: TileReadState, tile: Tile): ViewpointGroup[] => {
  const m = s.model;
  const sp = s.spaces[s.activeSpaceId];
  const kind = itemKindOfSpace(sp);
  const flat = kind === 'drawing-2d' || kind === 'sheet-template';
  const canvas = canvasOf(tile.item.kind);
  const on2d = canvas === '2d';
  // What this tile shows (S6): its own viewpoint, the shared one when live.
  const vp = tileViewpoint(s, tile.id);
  // A 2D drawing's views are in the model's one list (v115), naming it; the
  // model's own views are the rest.
  const listed: View[] = Object.values(viewListOf(s)).filter((v) => (flat ? v.itemId === s.activeSpaceId : !v.itemId));
  const views = listed.sort((a, b) => a.name.localeCompare(b.name));
  const groups: ViewpointGroup[] = [];

  if (flat) {
    // A 2D drawing has no model storeys (its own per-Space 'Level 0' is
    // internal), sections or 3D: the plain drawing is one entry above its
    // own views.
    groups.push({
      label: 'Views',
      entries: [
        {
          key: 'drawing',
          label: sp?.name ?? '2D drawing',
          item: { kind: 'drawing2d', refId: s.activeSpaceId },
          viewId: null,
          checked: on2d && !vp.viewId,
        },
        ...views
          .filter((v) => v.kind === 'plan')
          .map((v) => ({
            key: `view:${v.id}`,
            label: v.name,
            item: { kind: 'drawing2d', refId: v.id } as TileItem,
            viewId: v.id,
            checked: on2d && vp.viewId === v.id,
          })),
      ],
    });
    return groups;
  }
  if (kind === 'definition') {
    // An object or revolve editor has no storeys, sections or elevations of
    // its own (Dev Notes 5beb54bf): an object editor lists its sketch planes,
    // a revolve editor its profile, then 3D.
    const plane = tileSketchPlane(s, tile.id);
    const entries: ViewpointEntry[] = sp?.object
      ? SKETCH_PLANE_ORDER.map((p) => ({
          key: `plane:${p}`,
          label: SKETCH_PLANE_NAMES[p],
          item: { kind: 'plan', refId: null, levelId: vp.levelId, ...(p === 'top' ? {} : { plane: p }) } as TileItem,
          levelId: vp.levelId,
          viewId: null,
          checked: on2d && plane === p,
        }))
      : [
          {
            key: 'profile',
            label: sp?.name ?? 'Profile',
            item: { kind: 'plan', refId: null, levelId: vp.levelId },
            levelId: vp.levelId,
            viewId: null,
            checked: on2d,
          },
        ];
    groups.push({ label: 'Views', entries });
    groups.push({
      label: '3D',
      entries: [{ key: '3d', label: '3D', item: { kind: '3d', refId: null }, viewId: null, checked: canvas === '3d' }],
    });
    return groups;
  }
  groups.push({
    label: 'Storeys',
    entries: Object.values(m.levels)
      .sort((a, b) => b.elevation - a.elevation)
      .map((l) => ({
        key: `storey:${l.id}`,
        label: l.name,
        item: { kind: 'plan', refId: null, levelId: l.id } as TileItem,
        levelId: l.id,
        viewId: null,
        checked: on2d && !vp.viewId && vp.levelId === l.id,
      })),
  });
  // Elevations are section-engine views (v84): grouped by their marker, not their kind.
  const cutViews = views.filter((v) => v.kind === 'section' || v.kind === 'elevation');
  for (const [elevation, label] of [
    [false, 'Sections'],
    [true, 'Elevations'],
  ] as const) {
    groups.push({
      label,
      entries: cutViews
        .filter((v) => isElevationView(m, v) === elevation)
        .map((v) => ({
          key: `view:${v.id}`,
          label: v.name,
          item: { kind: 'cut', refId: v.id },
          viewId: v.id,
          checked: on2d && vp.viewId === v.id,
        })),
    });
  }
  if (itemHas3D(kind)) {
    const on3d = canvas === '3d';
    groups.push({
      label: '3D',
      entries: [
        { key: '3d', label: '3D', item: { kind: '3d', refId: null }, viewId: null, checked: on3d && !tile.item.refId },
        ...views
          .filter((v) => v.kind === '3d')
          .map((v) => ({
            key: `view:${v.id}`,
            label: v.name,
            item: { kind: '3d', refId: v.id } as TileItem,
            viewId: v.id,
            checked: on3d && tile.item.refId === v.id,
          })),
      ],
    });
  }
  return groups.filter((g) => g.entries.length > 0);
};

/**
 * Show a viewpoint menu entry in its tile (the tile menu sets the viewpoint
 * in that tile and leaves the view settings alone, K-20: the working copy and
 * the link badge stay as they are). The tile takes the item and focus, and
 * its viewpoint becomes the shared one (S6: the focused tile mirrors), so the
 * other tiles keep theirs. A 2D drawing's tiles work the same way: each keeps
 * its own view of the drawing.
 */
export const applyViewpoint = (st: () => AppState, tileId: string, e: ViewpointEntry): void => {
  st().showInTile(tileId, e.item);
};
