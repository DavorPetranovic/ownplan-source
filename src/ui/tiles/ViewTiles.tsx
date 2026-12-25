/**
 * The work area's view tiles (S5; K-20 to K-23, M9 B). Up to six tiles in
 * rows and columns, each showing one item: a plan or cut (the 2D canvas), a
 * 3D view, a sheet (SheetView in its own tile), a document (an issue set, an
 * Issue, the stair editor), or a 2D drawing while one is open. The tile under
 * a click takes focus (the 2 px accent ring when there is more than one); the
 * focused 2D tile carries the tool HUDs. Each tile
 * floats its title (the viewpoint menu) at the top left and its icons (split
 * right, split down, close) at the top right, with no header row.
 *
 * The tiles are drawn flat, each placed from `tileRects`, so splitting or
 * closing moves a tile's box without remounting its canvas: the camera stays.
 * Draggable dividers sit on every split line.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useStore } from '@state/store';
import {
  MAX_TILES,
  canSplitPx,
  canvasOf,
  dragSizes,
  minTileShare,
  primaryTile,
  tileCount,
  tileRects,
  type FracRect,
  type Tile,
  type TileDivider,
} from '@state/tileLayout';
import { planHudTile } from '@state/slices/tiles';
import { TileIdContext } from '@render/tileContext';
import { Viewport2D } from '@render/Viewport2D';
import { Viewport3D } from '@render/Viewport3D';
import { SheetView } from '@ui/SheetView';
import { ViewLoading } from '@ui/tiles/ViewLoading';
import { IssueSetEditor } from '@ui/issues/IssueSetEditor';
import { IssueViewer } from '@ui/issues/IssueViewer';
import { StairEditorView } from '@ui/stairs/StairEditorView';
import { ScheduleView } from '@ui/schedules/ScheduleView';
import { ContextBar } from '@ui/ContextBar';
import { DrawControls } from '@ui/DrawControls';
import { MeasureControls } from '@ui/MeasureControls';
import { TextControls } from '@ui/TextControls';
import { AnnoKitControls } from '@ui/AnnoKitControls';
import { ContourControls } from '@ui/ContourControls';
import { SpotControls } from '@ui/SpotControls';
import { RegionControls } from '@ui/RegionControls';
import { CropControls } from '@ui/CropControls';
import { SetOriginControls } from '@ui/SetOriginControls';
import { RotateRefControls } from '@ui/RotateRefControls';
import { ReassignControls } from '@ui/ReassignControls';
import { JogControls } from '@ui/JogControls';
import { tabCyclesHover, tabStaysInside } from '@ui/globalKeys';
import { hoverEndsOnTileLeave } from '@state/slices/hover';
import { Popover, MenuItem, anchorOf, type PopAnchor } from '../navigator/Popover';
import { TileChrome } from './TileChrome';
import { applyViewpoint, viewpointGroups } from './tileModel';
import '../navigator/navigator.css';
import './tiles.css';

const st = () => useStore.getState();

/** Gaps between tiles (px): a tile gives up half the gutter on each inner edge. */
const GUTTER = 3;

/**
 * The plan tool HUDs (typed X/Y entry, tool option bars). They sit in the
 * plan HUD tile (`planHudTile`), which in an object editor is a Top tile even
 * while an elevation tile has focus: a typed plan delta is never offered
 * inside an elevation.
 */
const PlanToolHuds = () => (
  <>
    <DrawControls />
    <MeasureControls />
    <TextControls />
    <AnnoKitControls />
    <ContourControls />
    <SpotControls />
    <RegionControls />
    <CropControls />
    <SetOriginControls />
    <RotateRefControls />
    <ReassignControls />
    <JogControls />
  </>
);

/** The hints and context bar of the focused 2D tile (they were the plan pane's). */
const PlanHuds = () => {
  const linkSourceId = useStore((s) => s.linkSourceId);
  const linkMode = useStore((s) => s.linkMode);
  const cancelLink = useStore((s) => s.cancelLink);
  const solidOpDraft = useStore((s) => s.solidOpDraft);
  const cancelSolidOp = useStore((s) => s.cancelSolidOp);
  const regionCombine = useStore((s) => s.regionCombine);
  const cancelRegionCombine = useStore((s) => s.cancelRegionCombine);
  return (
    <>
      {linkSourceId && (
        <div className="link-hint">
          Click a target edge to {linkMode === 'rigid' ? 'rigid-link' : 'parallel-link'} ·{' '}
          <button onClick={cancelLink}>Cancel</button>
        </div>
      )}
      {solidOpDraft && (
        <div className="link-hint">
          Click a solid to {solidOpDraft.operation}
          {solidOpDraft.extrude ? ` (extended ${solidOpDraft.extrude}ward)` : ''} with ·{' '}
          <button onClick={cancelSolidOp}>Cancel</button>
        </div>
      )}
      {regionCombine && (
        <div className="link-hint">
          {regionCombine.op === 'union' ? 'Union' : regionCombine.op === 'subtract' ? 'Subtract' : 'Intersect'}: click the other{' '}
          {regionCombine.kind === 'filledRegion' ? 'fill' : 'slab'} · <button onClick={cancelRegionCombine}>Cancel</button>
        </div>
      )}
      <ContextBar />
    </>
  );
};

/** Inner edges give up half the gutter; edges on the work area's border none. */
const boxStyle = (r: FracRect) => {
  const eps = 1e-6;
  const l = r.x > eps ? GUTTER / 2 : 0;
  const t = r.y > eps ? GUTTER / 2 : 0;
  const rr = r.x + r.w < 1 - eps ? GUTTER / 2 : 0;
  const b = r.y + r.h < 1 - eps ? GUTTER / 2 : 0;
  return {
    left: `calc(${r.x * 100}% + ${l}px)`,
    top: `calc(${r.y * 100}% + ${t}px)`,
    width: `calc(${r.w * 100}% - ${l + rr}px)`,
    height: `calc(${r.h * 100}% - ${t + b}px)`,
  };
};

const TileView = ({
  tile,
  rect,
  focused,
  ring,
  hud,
  toolHud,
  full,
  last,
  menuOpen,
  onMenu,
  onHover,
  work,
}: {
  tile: Tile;
  rect: FracRect;
  /** The work area's size on screen (CSS px; 0 before it is measured). */
  work: { w: number; h: number };
  focused: boolean;
  ring: boolean;
  hud: boolean;
  /** Carries the plan tool HUDs (`planHudTile`). */
  toolHud: boolean;
  full: boolean;
  last: boolean;
  menuOpen: boolean;
  onMenu: (tileId: string, el: Element) => void;
  onHover: (tileId: string) => void;
}) => {
  const canvas = canvasOf(tile.item.kind);
  let body: ReactNode = null;
  if (canvas === '2d') body = <Viewport2D tileId={tile.id} />;
  else if (canvas === '3d') body = <Viewport3D tileId={tile.id} />;
  else if (tile.item.kind === 'issueSet' && tile.item.refId) body = <IssueSetEditor setId={tile.item.refId} />;
  else if (tile.item.kind === 'issue' && tile.item.refId) body = <IssueViewer issueId={tile.item.refId} />;
  else if (tile.item.kind === 'stair') body = tile.item.refId ? <StairEditorView stairId={tile.item.refId} /> : null;
  else if (tile.item.kind === 'schedule') body = tile.item.refId ? <ScheduleView scheduleId={tile.item.refId} /> : null;
  else if (tile.item.refId) body = <SheetView sheetId={tile.item.refId} />;
  return (
    <TileIdContext.Provider value={tile.id}>
      <div
        className={`vt-tile${ring ? ' focus' : ''}${focused ? ' is-focused' : ''}${canvas === 'sheet' ? ' sheet' : ''}`}
        style={boxStyle(rect)}
        data-tile={tile.id}
        data-kind={tile.item.kind}
        // The tile under a press takes focus before the canvas sees the press.
        onPointerDownCapture={() => {
          if (!focused) st().focusTile(tile.id);
        }}
        onPointerEnter={() => {
          onHover(tile.id);
          st().setHoveredTile(tile.id);
          st().setHoveredViewport(canvas === '3d' ? '3d' : '2d');
        }}
        onPointerLeave={(e) => {
          st().setHoveredTile(null);
          st().setHoveredViewport(null);
          // The hover this tile made ends with the pointer leaving it (the
          // canvas keeps no leave handler, so the candidate list can open).
          if (hoverEndsOnTileLeave(st().hover, tile.id, e.relatedTarget)) st().clearHover();
        }}
        // Right-click mirrors the contextual palette (PU-T3): open the same
        // actions on the hovered pick candidate, reusing pick.ts results.
        onContextMenu={(e) => {
          if (canvas === '3d' || canvas === 'doc') return;
          const s = st();
          if (s.hover && s.hover.candidates.length > 0) {
            e.preventDefault();
            s.commitPick(false, e.clientX, e.clientY);
          }
        }}
      >
        <TileChrome
          tile={tile}
          full={full}
          last={last}
          menuOpen={menuOpen}
          onMenu={onMenu}
          narrow={{ right: !canSplitPx(rect.w * work.w), down: !canSplitPx(rect.h * work.h) }}
        />
        {hud && <PlanHuds />}
        {toolHud && <PlanToolHuds />}
        {body}
        {canvas === '3d' && <ViewLoading />}
      </div>
    </TileIdContext.Provider>
  );
};

const Divider = ({ d, workRef }: { d: TileDivider; workRef: React.RefObject<HTMLDivElement> }) => {
  const dragging = useRef(false);
  const row = d.dir === 'row';
  const style = row
    ? { left: `calc(${d.at * 100}% - 3px)`, top: `${d.box.y * 100}%`, height: `${d.box.h * 100}%`, width: 6 }
    : { top: `calc(${d.at * 100}% - 3px)`, left: `${d.box.x * 100}%`, width: `${d.box.w * 100}%`, height: 6 };
  return (
    <div
      className={`vt-divider ${row ? 'row' : 'col'}`}
      role="separator"
      aria-orientation={row ? 'vertical' : 'horizontal'}
      style={style}
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        dragging.current = true;
      }}
      onPointerMove={(e) => {
        const el = workRef.current;
        if (!dragging.current || !el) return;
        const r = el.getBoundingClientRect();
        const at = row ? (e.clientX - r.left) / r.width : (e.clientY - r.top) / r.height;
        let n = st().tiles.tree;
        for (const i of d.path) if (n.t === 'split') n = n.kids[i];
        if (n.t !== 'split') return;
        // The split's own length on screen sets the pixel minimum.
        const splitPx = row ? d.box.w * r.width : d.box.h * r.height;
        st().setTileSizes(d.path, dragSizes(n.sizes, d.index, d.box, d.dir, at, minTileShare(splitPx)));
      }}
      onPointerUp={(e) => {
        dragging.current = false;
        try {
          e.currentTarget.releasePointerCapture(e.pointerId);
        } catch {
          // Pointer already released — nothing to free.
        }
      }}
    />
  );
};

/**
 * Whether a press lands on the title of tile `tileId` (its viewpoint menu
 * button). A press there leaves that tile's open menu to the title's own
 * click, which toggles it closed, so the press and the click never close and
 * reopen it in turn.
 */
export const pressOnTileTitle = (target: Element, tileId: string): boolean => {
  const title = target.closest('.vt-vpsel');
  return !!title && title.closest('[data-tile]')?.getAttribute('data-tile') === tileId;
};

/** The viewpoint menu of one tile: Storeys / Sections / Elevations / 3D. */
const ViewpointMenu = ({ tileId, anchor, onClose }: { tileId: string; anchor: PopAnchor; onClose: () => void }) => {
  const s = useStore();
  const tile = s.tiles.tiles[tileId];
  if (!tile) return null;
  const groups = viewpointGroups(s, tile);
  return (
    <Popover
      anchor={anchor}
      onClose={onClose}
      label="Viewpoint"
      keepOpenOn={(t) => pressOnTileTitle(t, tileId)}
    >
      {groups.map((g) => (
        <div key={g.label}>
          <div className="dn-pop-h">{g.label}</div>
          {g.entries.map((e) => (
            <MenuItem
              key={e.key}
              label={e.label}
              checked={e.checked}
              onClick={() => {
                onClose();
                applyViewpoint(st, tileId, e);
              }}
            />
          ))}
        </div>
      ))}
    </Popover>
  );
};

export const ViewTiles = () => {
  const layout = useStore((s) => s.tiles);
  const hudTile = useStore((s) => primaryTile(s.tiles, '2d'));
  const toolHudTile = useStore(planHudTile);
  const workRef = useRef<HTMLDivElement>(null);
  // The last tile the cursor was over, so Tab keeps cycling that tile even
  // when the cursor strays onto the contextual palette / chrome (which clears
  // the live hovered tile). "Tab resumes where the mouse was."
  const lastTileRef = useRef<string | null>(null);
  const [menu, setMenu] = useState<{ tileId: string; anchor: PopAnchor } | null>(null);
  // A split opens the new tile's viewpoint menu (M9 B), from the chrome
  // buttons and the Window menu alike: only the tile `splitTile` recorded,
  // never one a viewspace recall or a restored layout happens to add.
  const lastSplit = useStore((s) => s.lastSplitTileId);
  const seenSplit = useRef(lastSplit);
  const pendingSplit = useRef<string | null>(null);
  // The work area's size, so a split that would leave tiles under the pixel
  // minimum is off (the split itself only halves shares).
  const [work, setWork] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = workRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      setWork((cur) => (cur.w === r.width && cur.h === r.height ? cur : { w: r.width, h: r.height }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // In a layout effect of the commit that adds the tile: the menu is open,
  // and its Escape listener armed, before the browser handles the next key,
  // so an Escape right after the split closes it. A title not yet on screen
  // waits for the next commit.
  useLayoutEffect(() => {
    if (lastSplit !== seenSplit.current) {
      seenSplit.current = lastSplit;
      pendingSplit.current = lastSplit;
    }
    const id = pendingSplit.current;
    if (!id) return;
    if (!layout.tiles[id]) {
      pendingSplit.current = null;
      return;
    }
    const el = workRef.current?.querySelector(`[data-tile="${id}"] .vt-vpsel`);
    if (!el) return;
    pendingSplit.current = null;
    setMenu({ tileId: id, anchor: anchorOf(el) });
  }, [lastSplit, layout]);

  // Tab belongs to the tile under the cursor (cycle overlapping pick
  // candidates) by default — it does NOT traverse the surrounding UI chrome.
  // It yields only to a short allowlist of surfaces that legitimately need
  // Tab inside them, so a selection's contextual palette (which is not on the
  // list) never steals it:
  //   • a real modal dialog while focus is inside it (FloatingPalette windows,
  //     the command palette, the shortcuts sheet) — Tab is scoped to it;
  //   • the stair editor while focus is inside it: Tab walks its controls and
  //     dimension values and stays in the tile (`tabStaysInside`);
  //   • a focused text field (typing);
  //   • an active command HUD (draw/split/push-pull/…).
  // Otherwise Tab cycles in the hovered tile, falling back to the last one
  // the cursor was over (`tabCyclesHover`). On close/deselect, focus returns
  // to the page and Tab resumes where the mouse is.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const el = document.activeElement as HTMLElement | null;
      if (tabStaysInside(el)) return;
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el?.isContentEditable) return;
      const s = st();
      if (s.move || s.draw || s.split || s.pushpull || s.moveDim || s.contour || s.spot || s.annoDim || s.textTool)
        return;
      e.preventDefault(); // keep Tab inside the tiles; never hop into the chrome
      if (tabCyclesHover(s, lastTileRef.current)) s.cycleHover(); // no-op unless ≥2 candidates
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const { tiles: rects, dividers } = tileRects(layout.tree);
  const n = tileCount(layout);
  // Any close (a pick, Escape, a press elsewhere) leaves the title free for
  // the next click; a press on the open menu's own title is kept open by the
  // popover (`pressOnTileTitle`) and its click toggles the menu closed.
  const closeMenu = () => setMenu(null);
  const onMenu = (tileId: string, el: Element) => {
    setMenu((cur) => (cur?.tileId === tileId ? null : { tileId, anchor: anchorOf(el) }));
  };

  return (
    <div className="vt-work" ref={workRef}>
      {Object.values(layout.tiles).map((t) => (
        <TileView
          key={t.id}
          tile={t}
          rect={rects[t.id] ?? { x: 0, y: 0, w: 1, h: 1 }}
          focused={t.id === layout.focusedTileId}
          ring={n > 1 && t.id === layout.focusedTileId}
          hud={t.id === hudTile}
          toolHud={t.id === toolHudTile}
          full={n >= MAX_TILES}
          last={n < 2}
          menuOpen={menu?.tileId === t.id}
          onMenu={onMenu}
          work={work}
          onHover={(id) => {
            lastTileRef.current = id;
          }}
        />
      ))}
      {dividers.map((d) => (
        <Divider key={`${d.path.join('.')}:${d.index}`} d={d} workRef={workRef} />
      ))}
      {menu && layout.tiles[menu.tileId] && (
        <ViewpointMenu tileId={menu.tileId} anchor={menu.anchor} onClose={closeMenu} />
      )}
    </div>
  );
};
