/**
 * Paper-space sheet renderer (P4-T4). A sheet tile (S5) shows one sheet as an
 * **SVG page** drawn in paper-mm (`viewBox` in mm): the page outline, each
 * viewport's frame with its content drawn from the SVG exporter's own chunks
 * (sheetDrawing.tsx: walls, fills, poché, projections, annotations, marks, as
 * print draws them), and the title block.
 *
 * Several sheet tiles can be on screen, each with its own pan and zoom. The
 * one in the focused tile is live (its sheet is `activeSheetId`): it takes the
 * keyboard, the hover-pick and the drawing selection; the others draw only
 * until a click focuses their tile.
 *
 * Because the SVG is in paper-mm and pen weights are paper-mm, this is the same
 * description the P8 vector emitter will stream — screen and print share it.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStore, projectItems } from '@state/store';
import { buildItemDrawings } from '@state/itemDrawings';
import { useDxfDrawings } from '@state/dxf/dxfDrawings';
import { draggedKind, readNavPayload } from '@ui/navigator/NavRowDoc';
import { dropOnSheet } from '@ui/navigator/navActions';
import { placeMenuLines } from '@ui/navigator/placeMenu';
import { anchorOf, MenuItem, MenuSep, Popover, type PopAnchor } from '@ui/navigator/Popover';
import '@ui/navigator/navigator.css';
import { attachMiddleDoubleClick } from '@render/useMiddleDoubleClick';
import { onFitRequest } from '@render/fitRequest';
import { useTileId } from '@render/tileContext';
import { registerHome, registerPaperMover, registerPaperViewGetter, type PaperView } from '@render/cameraBridge';
import { PHONE } from '@state/phone';
import { COLORS } from '@render/edgeStyle';
import { SheetDrawing } from './sheetDrawing';
import { SheetReviewMarks } from '@ui/review/SheetReviewMarks';
import { DrawControls } from '@ui/DrawControls';
import { drawClick, drawOwnsDoubleClick } from '@render/scene2d/DrawOverlay';
import { driveSheetRegionDraw, sheetRegionDrawOf, SheetRegionDrawPreview } from './sheetRegionDraw';
import {
  PAPER_SIZES_MM,
  sheetNumberOf,
  viewNaturalPaperSize,
  itemNaturalPaperSize,
  drawingItemIdOf,
  drawingTitleLine,
  drawingStack,
  titleLineIndex,
  TITLE_LINE_STEP,
  dropRectAt,
  drawingOrigin,
  drawingPaperToModel,
  frameEditOf,
  movedPictureRing,
  viewportBoundaryPaperRings,
  ringsPaperBounds,
  offsetBoundaryEdge,
  offsetBoundaryVertex,
  boundaryEdgeOutwardNormal,
  emitMasterSvg,
  sheetMaster,
  effectiveSheetSize,
  layoutResolver,
  currentRevision,
  draftIssueContexts,
  sheetPickCandidatesAt,
  sameCandidate,
  type PickCandidate,
  type View,
  type Viewport,
  scheduleTablePaperSize,
  projectScheduleData,
  scheduleDrawingRect,
} from '@core/index';
import {
  titleStripRect,
  TITLE_LINE_OFFSET,
  DRAWING_TITLE_SIZE,
  plainTitleStripLines,
} from '@core/layout/drawings';
import { PictureNote } from './PictureNote';

/** SVG path (page coords, y-down) for a set of paper-mm (y-up) rings. */
const ringsPathD = (rings: [number, number][][], pageH: number): string => {
  let d = '';
  for (const ring of rings) {
    if (ring.length < 3) continue;
    ring.forEach((p, i) => {
      d += `${i === 0 ? 'M' : 'L'}${p[0].toFixed(3)} ${(pageH - p[1]).toFixed(3)}`;
    });
    d += 'Z';
  }
  return d;
};

const clampZoom = (k: number) => Math.min(40, Math.max(0.1, k));

/** Pan + zoom of the paper page: a transform applied to all sheet content. */
interface SheetView2D {
  k: number;
  x: number;
  y: number;
}
const IDENTITY_VIEW: SheetView2D = { k: 1, x: 0, y: 0 };
/** The page view as the tile camera stores it, and back. */
export const paperOfSheetView = (v: SheetView2D): PaperView => ({ x: v.x, y: v.y, zoom: v.k });
export const sheetViewOfPaper = (p: PaperView): SheetView2D => ({ k: clampZoom(p.zoom), x: p.x, y: p.y });

/**
 * The sheet svg's viewBox (paper mm): the page plus a margin of grey around it.
 * The svg fills the whole tile, so the zoom group (page, title block and
 * drawings together) can grow past the page box without being clipped there;
 * at the identity view the page sits centred with this margin around it.
 */
export const sheetViewBox = (page: { width: number; height: number }) => {
  const m = 0.04 * Math.max(page.width, page.height);
  return { x: -m, y: -m, w: page.width + 2 * m, h: page.height + 2 * m };
};

/** A viewBox user-space point to page coords (paper mm, y down): the pan/zoom inverted. */
export const userToPage = (u: [number, number], v: SheetView2D): [number, number] => [
  (u[0] - v.x) / v.k,
  (u[1] - v.y) / v.k,
];

/** One wheel step about the viewBox point `u`: the page point under it stays put. */
export const zoomViewAt = (v: SheetView2D, u: [number, number], zoomIn: boolean): SheetView2D => {
  const k = clampZoom(v.k * (zoomIn ? 1.1 : 1 / 1.1));
  const ratio = k / v.k;
  return { k, x: u[0] - ratio * (u[0] - v.x), y: u[1] - ratio * (u[1] - v.y) };
};

/** The page point under the viewBox point `from` comes under `to`, `grow` times as large. */
export const moveViewBy = (v: SheetView2D, from: readonly [number, number], to: readonly [number, number], grow: number): SheetView2D => {
  const k = clampZoom(v.k * grow);
  const ratio = k / v.k;
  return { k, x: to[0] - ratio * (from[0] - v.x), y: to[1] - ratio * (from[1] - v.y) };
};

/** A frame drag's page travel (paper mm, y down) in the frame's own mm, y up. */
const dragDelta = (d: { startPage: [number, number]; curPage: [number, number] }, scale: number): [number, number] => [
  (d.curPage[0] - d.startPage[0]) * scale,
  -(d.curPage[1] - d.startPage[1]) * scale,
];

export const SheetView = ({ sheetId }: { sheetId: string }) => {
  const model = useStore((s) => s.model);
  // The sheet this tile shows; the store calls it `activeSheetId` while the tile has focus.
  const activeSheetId = sheetId;
  const live = useStore((s) => s.activeSheetId === sheetId);
  const tileId = useTileId();
  // The reviewer's marker tool (G37): armed, it owns the primary press.
  const reviewArmed = useStore((s) => !!s.reviewTool);
  const sheet = useStore((s) => s.model.sheets[sheetId] ?? null);
  // The revision this sheet last went out at (S9): {{Revision}} prints it on the draft.
  const issues = useStore((s) => s.issues);
  const draftIssue = useMemo(() => currentRevision(sheetId, issues), [sheetId, issues]);
  const issueBySheet = useMemo(() => draftIssueContexts(issues), [issues]);
  const setActiveSheet = useStore((s) => s.setActiveSheet);
  const removeViewport = useStore((s) => s.removeViewport);
  // Master layouts: while a sheet displays, every master Space is parked, so the
  // map only changes when spaces or their parked models do (stable snapshot).
  const spaces = useStore((s) => s.spaces);
  const inactiveSpaceData = useStore((s) => s.inactiveSpaceData);
  const masters = useMemo(
    () => useStore.getState().mastersForRender(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [spaces, inactiveSpaceData],
  );
  // 2D drawings placed on this sheet (A4): their parked models and parsed DXF
  // underlays, rebuilt when either changes. Built only when the sheet holds one.
  const dxfEntries = useDxfDrawings((s) => s.entries);
  const hasItems = !!sheet && Object.values(sheet.viewports).some((vp) => drawingItemIdOf(model, vp));
  const items = useMemo(
    () => (hasItems ? buildItemDrawings(useStore.getState(), false) : {}),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hasItems, spaces, inactiveSpaceData, dxfEntries],
  );
  // A DXF underlay not parsed yet starts loading here (never during render).
  useEffect(() => {
    if (hasItems) useStore.getState().itemsForRender();
  }, [hasItems, spaces, inactiveSpaceData]);

  // Pan/zoom of the page (paper-mm user space), applied as a wrapping transform.
  const svgRef = useRef<SVGSVGElement>(null);
  const [view, setView] = useState<SheetView2D>(IDENTITY_VIEW);
  const pan = useRef<{ px: number; py: number; x: number; y: number } | null>(null);
  // Drawing selection lives in the store (a `selected*` sibling), so the
  // Properties panel and the palette see it too. Selection happens on
  // POINTERDOWN, not click — the pan handler captures the pointer, which
  // retargets the click away from the drawing (the "can't select" bug).
  const selectedDrawing = useStore((s) => s.selectedDrawing);
  const selectDrawing = useStore((s) => s.selectDrawing);
  const selectedViewportId =
    selectedDrawing && selectedDrawing.sheetId === activeSheetId ? selectedDrawing.viewportId : null;
  const setViewportClip = useStore((s) => s.setViewportClip);
  const moveFrameHandle = useStore((s) => s.moveFrameHandle);
  const openPalette = useStore((s) => s.openPalette);
  const closePalette = useStore((s) => s.closePalette);
  // The shared hover-pick machine (Tab list, commitPick) fed from paper space:
  // a drawing, its boundary edges and its corners rank like the fill-region
  // family, so the sheet picks exactly like the plan.
  const hover = useStore((s) => s.hover);
  const updateSheetHoverAt = useStore((s) => s.updateSheetHoverAt);
  const clearHover = useStore((s) => s.clearHover);
  const commitPick = useStore((s) => s.commitPick);
  // Crop (armed from the drawing's palette): the next drag rubber-bands a
  // rectangle that replaces the boundary. Esc cancels.
  const sheetTool = useStore((s) => s.sheetTool);
  // Add / Subtract area on a drawing of this sheet: the shared region draw,
  // fed from paper space (sheetRegionDraw.tsx); its HUD owns the keys.
  const regionDraw = useStore((s) => sheetRegionDrawOf(s, sheetId));
  const lastDrawClickAt = useRef(0);
  const cancelSheetTool = useStore((s) => s.cancelSheetTool);
  // Armed boundary command (palette Push/pull… / Move): the cursor drives the
  // live value, a click commits, Esc cancels — the plan's command grammar.
  const sheetBoundaryOp = useStore((s) => s.sheetBoundaryOp);
  const setSheetBoundaryOpValue = useStore((s) => s.setSheetBoundaryOpValue);
  const commitSheetBoundaryOp = useStore((s) => s.commitSheetBoundaryOp);
  const cancelSheetBoundaryOp = useStore((s) => s.cancelSheetBoundaryOp);
  const toolDrag = useRef<{ start: [number, number] } | null>(null);
  const [toolCur, setToolCur] = useState<[number, number] | null>(null);
  // Direct boundary editing (the polyline grammar): grab anywhere on an EDGE
  // to push/pull it along its normal, or grab a VERTEX to drag the corner —
  // the modified ring previews dashed and commits on release. A press that
  // never moves (a click) opens the edge/vertex palette instead, with numeric
  // push/pull, Add vertex and Delete vertex — like clicking a model polyline.
  const [boundaryDrag, setBoundaryDrag] = useState<{
    kind: 'edge' | 'vertex';
    vpId: string;
    index: number;
    startPage: [number, number];
    curPage: [number, number];
    startClient: [number, number];
    moved: boolean;
  } | null>(null);
  // Place-drawing mode (armed by a Place view picker, UI-60 / UI-61): a ghost
  // frame at the natural size follows the cursor; a click drops it centred.
  // Only the focused tile's sheet takes the arm.
  const addViewport = useStore((s) => s.addViewport);
  const placeArm = useStore((s) => (live ? s.sheetPlaceArm : null));
  const armSheetPlace = useStore((s) => s.armSheetPlace);
  const setPlaceArm = (arm: null) => armSheetPlace(arm);
  const [placeCursor, setPlaceCursor] = useState<[number, number] | null>(null);
  const [pickAnchor, setPickAnchor] = useState<PopAnchor | null>(null);
  // Moving a drawing by drag (UI-63): a press on a drawing that travels past a
  // few px moves it (and its stack) on release, as one undo step; a press that
  // stays put is a click (select + palette).
  const nudgeDrawing = useStore((s) => s.nudgeDrawing);
  const [moveDrag, setMoveDrag] = useState<{
    vpId: string;
    startPage: [number, number];
    curPage: [number, number];
    startClient: [number, number];
    moved: boolean;
    shift: boolean;
  } | null>(null);

  // Reset the view + selection when the tile's sheet changes (each sheet opens
  // fresh). Only the live tile owns the selection and the hover to clear.
  useEffect(() => {
    setView(IDENTITY_VIEW);
    toolDrag.current = null;
    setToolCur(null);
    setBoundaryDrag(null);
    setMoveDrag(null);
    setPlaceCursor(null);
    if (useStore.getState().activeSheetId === sheetId) {
      selectDrawing(null);
      clearHover();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSheetId]);

  // The page pan/zoom is the tile's camera (session.tiles.cameras[tile].paper):
  // a parked one (a loaded session, this tile's sheet view remounting) is
  // applied after the reset above and then used up; a save reads the live one.
  const parkedPaper = useStore((s) => (tileId ? s.pendingTileCameras[tileId]?.paper ?? null : null));
  useEffect(() => {
    if (!tileId || !parkedPaper) return;
    setView(sheetViewOfPaper(parkedPaper));
    useStore.getState().clearTileCamera(tileId, 'paper');
  }, [parkedPaper, tileId, activeSheetId]);
  const viewRef = useRef(view);
  viewRef.current = view;
  useEffect(() => {
    if (!tileId) return;
    registerPaperViewGetter(() => paperOfSheetView(viewRef.current), tileId);
    return () => {
      registerPaperViewGetter(null, tileId);
      // Unmounted while the tile still shows this sheet (a layout change
      // remounts it): park the view so the remount takes it back. A view
      // already parked is newer (a load or a viewspace in the same render,
      // never applied here), so it wins over the live one.
      const g = useStore.getState();
      const t = g.tiles.tiles[tileId];
      if (t && t.item.kind === 'sheet' && t.item.refId === sheetId && !g.pendingTileCameras[tileId]?.paper) {
        useStore.getState().parkTilePaper(tileId, paperOfSheetView(viewRef.current));
      }
    };
  }, [tileId, sheetId]);

  // Sheet keyboard, mirroring the model: Escape clears the viewport selection
  // first, then (nothing selected) closes the sheet in its tile so a sheet
  // never traps you (TODO #22); Delete removes the selected viewport (TODO
  // #23). Skipped while typing in a field, and in a sheet tile without focus.
  useEffect(() => {
    if (!live) return;
    const onKey = (e: KeyboardEvent) => {
      if (sheetRegionDrawOf(useStore.getState(), sheetId)) return; // the draw HUD owns the keys
      const el = document.activeElement;
      // A focused select (the Drawing rail's Line up with, Sheet group) owns the arrows.
      if (
        el instanceof HTMLInputElement ||
        el instanceof HTMLTextAreaElement ||
        el instanceof HTMLSelectElement ||
        (el instanceof HTMLElement && el.isContentEditable)
      )
        return;
      if (e.key === 'Escape') {
        // Already spent (a menu or dialog closed on it): leave the sheet open.
        if (e.defaultPrevented) return;
        if (useStore.getState().sheetBoundaryOp) {
          cancelSheetBoundaryOp();
        } else if (placeArm) {
          setPlaceArm(null);
          setPlaceCursor(null);
        } else if (useStore.getState().sheetTool) {
          cancelSheetTool();
          toolDrag.current = null;
          setToolCur(null);
        } else if (boundaryDrag) {
          setBoundaryDrag(null);
        } else if (moveDrag) {
          setMoveDrag(null);
        } else if (selectedViewportId) selectDrawing(null);
        else setActiveSheet(null);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedViewportId) {
        e.preventDefault();
        removeViewport(activeSheetId, selectedViewportId);
        selectDrawing(null);
      } else if (e.key.startsWith('Arrow') && selectedViewportId && !e.ctrlKey && !e.metaKey && !e.altKey) {
        // Nudge (UI-63): 1 mm, Shift 10 mm; each press is one undo step.
        if (e.defaultPrevented || useStore.getState().sheetBoundaryOp) return;
        const step = e.shiftKey ? 10 : 1;
        const d: Record<string, [number, number]> = {
          ArrowLeft: [-step, 0],
          ArrowRight: [step, 0],
          ArrowUp: [0, step],
          ArrowDown: [0, -step],
        };
        const v = d[e.key];
        if (!v) return;
        e.preventDefault();
        nudgeDrawing(activeSheetId, selectedViewportId, v[0], v[1]);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [live, activeSheetId, selectedViewportId, boundaryDrag, moveDrag, placeArm, setActiveSheet, removeViewport, cancelSheetTool, cancelSheetBoundaryOp, nudgeDrawing]);

  // Map a client point into the SVG's viewBox user space (handles the
  // preserveAspectRatio letterboxing) so wheel-zoom can anchor on the cursor.
  const toUser = (clientX: number, clientY: number): [number, number] | null => {
    const svg = svgRef.current;
    const ctm = svg?.getScreenCTM();
    if (!svg || !ctm) return null;
    const p = svg.createSVGPoint();
    p.x = clientX;
    p.y = clientY;
    const u = p.matrixTransform(ctm.inverse());
    return [u.x, u.y];
  };

  // Wheel zoom toward the cursor. A native non-passive listener so preventDefault
  // works (React's onWheel is passive in some setups).
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const u = toUser(e.clientX, e.clientY);
      if (!u) return;
      // Keep the content point under the cursor fixed.
      setView((v) => zoomViewAt(v, u, e.deltaY < 0));
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, [activeSheetId]);

  // Middle-button double-click = zoom extents, consistent with the plan + 3D
  // viewspaces. For a sheet, "extents" is the whole page (the viewBox fits it
  // with a margin via preserveAspectRatio), so it resets the pan/zoom to identity.
  // The `view.fit` command (Ctrl+') does the same on this sheet's tile.
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const detachDbl = attachMiddleDoubleClick(svg, () => setView(IDENTITY_VIEW));
    const detachFit = onFitRequest('2d', () => setView(IDENTITY_VIEW), tileId);
    return () => {
      detachDbl();
      detachFit();
    };
  }, [activeSheetId, tileId]);

  // The fingers on a phone (ui/phone/TouchPlane.tsx) move the page from outside.
  useEffect(() => {
    if (!PHONE || !tileId) return;
    registerPaperMover((from, to, grow) => {
      const a = toUser(...from);
      const b = toUser(...to);
      if (a && b) setView((v) => moveViewBy(v, a, b, grow));
    }, tileId);
    registerHome(() => setView(IDENTITY_VIEW), tileId);
    return () => {
      registerPaperMover(null, tileId);
      registerHome(null, tileId);
    };
  }, [tileId]);

  // Master content (titleblock linework/fills/autotext) as one SVG string,
  // re-emitted only when the sheet, a master, or the host model changes — not
  // per pan/zoom frame. Same chunks the SVG/PDF exporters stream.
  const masterHtml = useMemo(() => {
    if (!sheet) return null;
    const master = sheetMaster(sheet, masters);
    if (!master) return null;
    const size = effectiveSheetSize(sheet, masters);
    const layoutNumber = sheetNumberOf(model, sheet);
    const chunks: string[] = [];
    const issue = draftIssue ? { revision: draftIssue.revision, revisionDate: draftIssue.date } : undefined;
    emitMasterSvg(master.model, PAPER_SIZES_MM[size].height, layoutResolver(model, sheet, layoutNumber, size, issue, master.model), chunks);
    return chunks.join('');
  }, [sheet, masters, model, draftIssue]);

  if (!sheet) return null;

  // Master assigned (even a still-blank one) ⇒ the master IS the titleblock;
  // the legacy strip only renders for master-less sheets.
  const hasMaster = !!sheetMaster(sheet, masters);
  const paperSize = effectiveSheetSize(sheet, masters);
  const page = PAPER_SIZES_MM[paperSize];
  const strip = titleStripRect(page, sheet); // shared with the exporters and the placement rule
  const viewports = Object.values(sheet.viewports) as Viewport[];

  /** The armed item's natural frame (the ghost and the drop share it). */
  const armSize = (): { w: number; h: number } | null => {
    if (!placeArm) return null;
    if (placeArm.kind === 'view') {
      const v = model.views[placeArm.id];
      return v ? viewNaturalPaperSize(model, v, page, v.itemId ? buildItemDrawings(useStore.getState(), false) : undefined) : null;
    }
    if (placeArm.kind === 'schedule') {
      const sc = model.schedules?.[placeArm.id];
      return sc ? scheduleTablePaperSize(projectScheduleData(model, sc)) : null;
    }
    const src = buildItemDrawings(useStore.getState(), false)[placeArm.id];
    return src ? itemNaturalPaperSize(src, 100, page) : null;
  };
  // The drawings a move drag carries (the drawing and its stack), and the paper offset (y-up).
  const moving =
    moveDrag && moveDrag.moved && sheet.viewports[moveDrag.vpId]
      ? {
          ids: new Set(drawingStack(model, sheet, sheet.viewports[moveDrag.vpId])),
          dx: moveDrag.curPage[0] - moveDrag.startPage[0],
          dy: -(moveDrag.curPage[1] - moveDrag.startPage[1]),
        }
      : null;

  // Client → page coords (paper-mm, SVG y-down): viewBox user space with the
  // pan/zoom transform inverted.
  const toPage = (clientX: number, clientY: number): [number, number] | null => {
    const u = toUser(clientX, clientY);
    return u ? userToPage(u, view) : null;
  };

  /**
   * The pick under a press. The hover machine is fed by pointer moves, so a
   * press with no move before it (the click that focuses the tile, touch, a
   * pen, a click right after the page changed) would find no candidate and
   * deselect. The press point is ranked here instead: the hover's
   * (Tab-cycled) candidate wins while it is under the press, else the top
   * candidate here, which also becomes the hover so the release commits it.
   */
  const pressPick = (clientX: number, clientY: number): PickCandidate | null => {
    const pt = toPage(clientX, clientY);
    const ctm = svgRef.current?.getScreenCTM();
    if (!pt || !ctm) return null;
    const here = sheetPickCandidatesAt(model, sheet, [pt[0], page.height - pt[1]], 8 / (ctm.a * view.k)).map(
      (r) => r.candidate,
    );
    const h = useStore.getState().hover;
    if (!here.length) {
      // A pick left over from another tile or an old pointer spot is not under this press.
      if (h) clearHover();
      return null;
    }
    const active = h?.candidates[h.index];
    if (active && here.some((c) => sameCandidate(c, active))) return active;
    useStore.setState({ hover: { candidates: here, index: 0, screen: [clientX, clientY], listVisible: false } });
    return here[0];
  };

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (reviewArmed && e.button === 0) {
      const p = toPage(e.clientX, e.clientY);
      if (p) useStore.getState().reviewToolClick({ sheetId }, [p[0], page.height - p[1]]);
      return;
    }
    if (sheetBoundaryOp) {
      // A click commits the armed boundary command (Enter does too, in the HUD).
      if (e.button === 0) commitSheetBoundaryOp();
      return;
    }
    if (regionDraw && e.button === 0) return; // the click places the point (onClick)
    if (placeArm) {
      // Drop the drawing centred on the click, frame clamped onto the page.
      const p = toPage(e.clientX, e.clientY);
      const size = armSize();
      if (p && size && e.button === 0) {
        const rect = dropRectAt([p[0], page.height - p[1]], size, page);
        const vpId =
          placeArm.kind === 'view'
            ? addViewport(activeSheetId, placeArm.id, rect)
            : placeArm.kind === 'schedule'
              ? useStore.getState().placeScheduleDrawing(activeSheetId, placeArm.id, rect)
              : useStore.getState().placeItemDrawing(activeSheetId, placeArm.id, { rect });
        if (vpId) selectDrawing({ sheetId: activeSheetId, viewportId: vpId });
      }
      setPlaceArm(null);
      setPlaceCursor(null);
      return;
    }
    if (sheetTool) {
      // Boundary tool: the drag rubber-bands a rectangle instead of panning.
      const p = toPage(e.clientX, e.clientY);
      if (p) {
        toolDrag.current = { start: p };
        setToolCur(p);
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // synthetic events have no active pointer
        }
      }
      return;
    }
    // Hover-pick routing (the plan-canvas grammar): a primary press commits
    // the ACTIVE candidate. A boundary edge/vertex arms a pending drag —
    // direct manipulation past a few px of travel, else a click that opens its
    // palette on release. A drawing pick commits immediately (selects + opens
    // its palette). Tab cycles the candidate before pressing, as in the model.
    // A secondary press on a drawing (its body, a boundary edge or a corner)
    // picks that drawing and opens its action palette at the pointer, the
    // same palette a click opens. It ranks the press point like a click does,
    // so it works with no move before it (right after a click cleared the hover).
    if (e.button === 2) {
      const hit = pressPick(e.clientX, e.clientY);
      if (hit && (hit.kind === 'drawing' || hit.kind === 'drawingEdge' || hit.kind === 'drawingVertex')) {
        clearHover();
        openPalette({ kind: 'drawing', sheetId: hit.sheetId, id: hit.id }, e.clientX, e.clientY);
        return;
      }
    }
    const active = e.button === 0 ? pressPick(e.clientX, e.clientY) : null;
    if (e.button === 0 && active) {
      if (active.kind === 'drawingEdge' || active.kind === 'drawingVertex') {
        const p = toPage(e.clientX, e.clientY);
        if (p)
          setBoundaryDrag({
            kind: active.kind === 'drawingEdge' ? 'edge' : 'vertex',
            vpId: active.id,
            index: active.index,
            startPage: p,
            curPage: p,
            startClient: [e.clientX, e.clientY],
            moved: false,
          });
        return;
      }
      if (active.kind === 'drawing') {
        // A press that travels moves the drawing; one that stays put picks it (on release).
        const p = toPage(e.clientX, e.clientY);
        if (p) {
          setMoveDrag({
            vpId: active.id,
            startPage: p,
            curPage: p,
            startClient: [e.clientX, e.clientY],
            moved: false,
            shift: e.shiftKey,
          });
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // synthetic events have no active pointer
          }
        }
        return;
      }
    }
    // Any button starts a pan; capture so the drag tracks outside the page too.
    pan.current = { px: e.clientX, py: e.clientY, x: view.x, y: view.y };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // synthetic events have no active pointer
    }
  };
  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (reviewArmed && !pan.current) {
      const p = toPage(e.clientX, e.clientY);
      useStore.getState().reviewToolCursor({ sheetId }, p ? [p[0], page.height - p[1]] : null);
      return;
    }
    if (regionDraw && !pan.current) {
      driveRegionDraw(e);
      return;
    }
    if (placeArm) {
      const p = toPage(e.clientX, e.clientY);
      if (p) setPlaceCursor(p);
      return;
    }
    if (sheetBoundaryOp) {
      // The cursor drives the armed command's live value (model mm), unless
      // the user is typing an exact one (`keyboard`).
      if (sheetBoundaryOp.keyboard) return;
      const vp = sheet.viewports[sheetBoundaryOp.viewportId];
      const v = vp ? model.views[vp.viewId] : undefined;
      const pg = toPage(e.clientX, e.clientY);
      if (!vp || !v || !pg) return;
      const frame = frameEditOf(model, v, vp);
      if (!frame || sheetBoundaryOp.index >= frame.ring.length) return;
      const { ring } = frame;
      const cursor = frame.toRing([pg[0], page.height - pg[1]]);
      if (sheetBoundaryOp.kind === 'pushpull') {
        const n = boundaryEdgeOutwardNormal(ring, sheetBoundaryOp.index);
        const a = ring[sheetBoundaryOp.index];
        if (n) setSheetBoundaryOpValue({ distance: (cursor[0] - a[0]) * n[0] + (cursor[1] - a[1]) * n[1] });
      } else {
        const p0 = ring[sheetBoundaryOp.index];
        setSheetBoundaryOpValue({ dx: cursor[0] - p0[0], dy: cursor[1] - p0[1] });
      }
      return;
    }
    if (moveDrag) {
      const p = toPage(e.clientX, e.clientY);
      const moved =
        moveDrag.moved || Math.hypot(e.clientX - moveDrag.startClient[0], e.clientY - moveDrag.startClient[1]) > 4;
      if (p) setMoveDrag({ ...moveDrag, curPage: p, moved });
      return;
    }
    if (boundaryDrag) {
      const p = toPage(e.clientX, e.clientY);
      // A few screen px of travel promotes the press into a drag; less stays a
      // click (which opens the edge/vertex palette on release).
      const moved =
        boundaryDrag.moved ||
        Math.hypot(e.clientX - boundaryDrag.startClient[0], e.clientY - boundaryDrag.startClient[1]) > 4;
      if (p) setBoundaryDrag({ ...boundaryDrag, curPage: p, moved });
      return;
    }
    if (toolDrag.current) {
      const p = toPage(e.clientX, e.clientY);
      if (p) setToolCur(p);
      return;
    }
    const p = pan.current;
    const ctm = svgRef.current?.getScreenCTM();
    if (!ctm) return;
    if (p) {
      // Convert the screen-px drag into viewBox user units via the CTM scale.
      setView((v) => ({ ...v, x: p.x + (e.clientX - p.px) / ctm.a, y: p.y + (e.clientY - p.py) / ctm.d }));
      return;
    }
    // Idle hover: feed the shared hover machine (page coords, paper y-up), with
    // an ~8-screen-px pick tolerance whatever the zoom.
    const pt = toPage(e.clientX, e.clientY);
    // Only the focused tile's sheet feeds it (the machine reads `activeSheetId`).
    if (pt && live) updateSheetHoverAt([pt[0], page.height - pt[1]], 8 / (ctm.a * view.k), [e.clientX, e.clientY]);
  };
  // Drive the region draw's cursor from the pointer (paper → model, snapped).
  const pxPerPaperMm = () => (svgRef.current?.getScreenCTM()?.a ?? 1) * view.k;
  const driveRegionDraw = (e: React.MouseEvent) => {
    const pg = toPage(e.clientX, e.clientY);
    return pg ? driveSheetRegionDraw(useStore.getState(), [pg[0], page.height - pg[1]], pxPerPaperMm(), e.shiftKey) : null;
  };
  // A primary click places the region draw's next point (the plan's step grammar).
  const onRegionDrawClick = (e: React.MouseEvent) => {
    if (!sheetRegionDrawOf(useStore.getState(), sheetId) || e.button !== 0) return;
    lastDrawClickAt.current = e.timeStamp;
    const hit = driveRegionDraw(e);
    if (hit) drawClick(hit.cursor, e.detail, hit.zoom);
  };

  // Page point → the point of the drawing under it, through its placement.
  const pageToModel = (vp: Viewport, v: View, p: [number, number]): [number, number] | null =>
    drawingPaperToModel(model, v, vp, [p[0], page.height - p[1]]) as [number, number] | null;

  // Commit a boundary drag: an edge shifts by the cursor delta projected on
  // its normal; a vertex moves by the whole delta. The first edit materializes
  // an uncropped frame into a crop polygon; a picture's frame stays a rectangle.
  const commitBoundaryDrag = (drag: NonNullable<typeof boundaryDrag>) => {
    const vp = sheet.viewports[drag.vpId];
    const v = vp ? model.views[vp.viewId] : undefined;
    const e = vp && v ? frameEditOf(model, v, vp) : null;
    if (e) moveFrameHandle(activeSheetId, drag.vpId, drag.kind, drag.index, dragDelta(drag, e.scale));
  };

  const onPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (moveDrag) {
      const drag = moveDrag;
      setMoveDrag(null);
      if (drag.moved) {
        // Page delta (y-down) to paper (y-up); one undo step for the whole stack.
        const dx = drag.curPage[0] - drag.startPage[0];
        const dy = -(drag.curPage[1] - drag.startPage[1]);
        nudgeDrawing(activeSheetId, drag.vpId, Math.round(dx * 10) / 10, Math.round(dy * 10) / 10);
        selectDrawing({ sheetId: activeSheetId, viewportId: drag.vpId });
        clearHover();
      } else commitPick(drag.shift, e.clientX, e.clientY);
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // already released
      }
      return;
    }
    if (boundaryDrag) {
      if (boundaryDrag.moved) commitBoundaryDrag(boundaryDrag);
      // A stationary press is a click: open the edge/vertex palette, the
      // keyboard-precision path (numeric push/pull, Add/Delete vertex).
      else
        openPalette(
          {
            kind: boundaryDrag.kind === 'edge' ? 'drawingEdge' : 'drawingVertex',
            sheetId: activeSheetId,
            id: boundaryDrag.vpId,
            index: boundaryDrag.index,
          },
          e.clientX,
          e.clientY,
        );
      setBoundaryDrag(null);
      clearHover(); // the ring changed (or a palette opened) — recompute on next move
    } else if (toolDrag.current && sheetTool) {
      const start = toolDrag.current.start;
      const end = toPage(e.clientX, e.clientY) ?? start;
      toolDrag.current = null;
      setToolCur(null);
      const { kind, viewportId } = sheetTool;
      cancelSheetTool();
      const vp = sheet.viewports[viewportId];
      const v = vp ? model.views[vp.viewId] : undefined;
      if (vp && v && Math.abs(end[0] - start[0]) > 2 && Math.abs(end[1] - start[1]) > 2) {
        const a = pageToModel(vp, v, start);
        const b = pageToModel(vp, v, end);
        if (a && b) {
          const [x0, x1] = [Math.min(a[0], b[0]), Math.max(a[0], b[0])];
          const [y0, y1] = [Math.min(a[1], b[1]), Math.max(a[1], b[1])];
          const ring: [number, number][] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
          if (kind === 'crop') setViewportClip(activeSheetId, viewportId, { outer: ring, holes: [] });
        }
      }
    }
    pan.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // already released
    }
  };

  // A Navigator row dropped on the page (4.2.5): a view or 2D drawing lands
  // centred at the drop point; a drawing from another sheet moves here.
  const acceptsDrop = (dt: DataTransfer): boolean => {
    const kind = draggedKind(dt);
    return kind === 'view' || kind === 'item2d' || kind === 'drawing' || kind === 'schedule';
  };

  return (
    <div
      className="sheet-overlay"
      onDragOver={(e) => {
        if (!acceptsDrop(e.dataTransfer)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = draggedKind(e.dataTransfer) === 'drawing' ? 'move' : 'copy';
      }}
      onDrop={(e) => {
        const p = readNavPayload(e.dataTransfer);
        if (!p) return;
        e.preventDefault();
        const pt = toPage(e.clientX, e.clientY);
        dropOnSheet(sheetId, p, pt ? [pt[0], page.height - pt[1]] : undefined);
      }}
    >
      {/* The Place view picker, portalled: a tile is its own stacking context,
          so the picker must sit above the other tiles. */}
      {pickAnchor &&
        createPortal(
          <Popover anchor={pickAnchor} onClose={() => setPickAnchor(null)} label="Place view">
            {placeMenuLines(model, sheet, projectItems(useStore.getState())).map((it, i) =>
              'sep' in it ? (
                <MenuSep key={`sep${i}`} />
              ) : (
                <MenuItem
                  key={`${it.label}${i}`}
                  label={it.label}
                  icon={it.icon}
                  datum={it.datum}
                  title={it.title}
                  disabled={it.disabled}
                  onClick={() => {
                    setPickAnchor(null);
                    it.onClick();
                  }}
                />
              ),
            )}
          </Popover>,
          document.body,
        )}
      {/* Paper size + view reset chip, at the foot of the tile (the tile's
          floating title names the sheet). The way back to the model is
          CAD-like: click a level / view / context in the Navigator (which
          brings the plan to a tile), or press Esc — no dedicated "back" button.
          Inline-styled to stay independent of concurrent global.css edits. */}
      <div
        style={{
          position: 'absolute',
          bottom: 10,
          left: '50%',
          transform: 'translateX(-50%)',
          zIndex: 9,
          display: PHONE ? 'none' : 'flex',
          alignItems: 'center',
          // Centred with left 50%, its shrink-to-fit width is capped at half
          // the tile: size it to its content so the buttons never wrap.
          width: 'max-content',
          whiteSpace: 'nowrap',
          gap: 8,
          padding: '4px 8px',
          background: 'var(--panel)',
          border: '1px solid var(--border)',
          borderRadius: 'var(--ui-radius)',
          boxShadow: '0 4px 14px rgba(0,0,0,0.18)',
        }}
      >
        <span className="muted small" style={{ fontVariantNumeric: 'tabular-nums' }}>
          {effectiveSheetSize(sheet, masters)}
        </span>
        <button className="tool-btn" onClick={() => setView(IDENTITY_VIEW)} title="Reset zoom / pan (double-click)">
          Reset view
        </button>
        {/* Place a view as a drawing: pick (the shared picker, UI-60), then a
            ghost frame follows the cursor and a click drops it (Esc cancels). */}
        {placeArm ? (
          <span className="muted small">Click to place</span>
        ) : (
          <button
            className="tool-btn"
            title="Place a view or a 2D drawing on this sheet"
            onClick={(e) => {
              // An unfocused sheet tile works like the Navigator's Place view:
              // the click focuses this tile first (sheet tools and the arm
              // follow the focused tile), then opens the picker for its sheet.
              if (!live) {
                if (tileId) useStore.getState().focusTile(tileId);
                else setActiveSheet(sheetId);
              }
              cancelSheetTool();
              toolDrag.current = null;
              setToolCur(null);
              selectDrawing(null);
              clearHover();
              setPickAnchor(anchorOf(e.currentTarget));
            }}
          >
            Place view
          </button>
        )}
        {/* Boundary tools live in the drawing's action palette (click a
            drawing); the chip just narrates the armed gesture. */}
        {sheetTool && (
          <span className="muted small">
            drag the crop rectangle…
          </span>
        )}
      </div>
      <svg
        ref={svgRef}
        className="sheet-svg"
        viewBox={(({ x, y, w, h }) => `${x} ${y} ${w} ${h}`)(sheetViewBox(page))}
        preserveAspectRatio="xMidYMid meet"
        style={{
          // The svg covers the whole tile (the overlay's padding included), so
          // a zoomed page is clipped by the tile, never by the unzoomed page box.
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          maxWidth: 'none',
          maxHeight: 'none',
          cursor:
            sheetTool || placeArm || sheetBoundaryOp || reviewArmed || regionDraw
              ? 'crosshair'
              : hover?.candidates.length
                ? 'pointer'
                : 'grab',
          touchAction: 'none',
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => live && clearHover()}
        // The secondary press opens the drawing palette (onPointerDown): the
        // browser's own menu would cover it.
        onContextMenu={(e) => e.preventDefault()}
        onClick={onRegionDrawClick}
        // A double-click while drawing is two placing clicks: it never resets the view.
        onDoubleClick={(e) => {
          if (!drawOwnsDoubleClick(!!regionDraw, e.timeStamp, lastDrawClickAt.current)) setView(IDENTITY_VIEW);
        }}
      >
        <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
        {/* Page — pressing empty page space clears the drawing selection (on
            POINTERDOWN: the pan capture retargets click, so click never lands
            on children; the press still bubbles to the svg and starts the pan). */}
        <rect
          x={0}
          y={0}
          width={page.width}
          height={page.height}
          fill="#ffffff"
          stroke={sheet.pageBorder === false ? '#cbd5e1' : '#1e293b'}
          strokeWidth={sheet.pageBorder === false ? 0.15 : 0.4}
          onPointerDown={(e) => {
            if (placeArm || sheetTool || regionDraw) return;
            // A press with a pick candidate under it routes to it (the svg
            // handler): only a truly empty press deselects and closes a
            // (backdrop-less) drawing palette. An armed boundary command owns
            // the press entirely (it commits in the svg handler). The press
            // point is ranked here, not the last hover (a click inside a
            // drawing with no move before it selects the drawing). Only a
            // primary press deselects: a secondary press opens a drawing's
            // palette in the svg handler, a middle press pans.
            const s = useStore.getState();
            if (e.button !== 0 || s.sheetBoundaryOp || pressPick(e.clientX, e.clientY)) return;
            selectDrawing(null);
            if (s.palette?.target.kind.startsWith('drawing')) closePalette();
          }}
        />
        {/* Master-layout content (titleblock) under the drawings, 1:1. */}
        {masterHtml && <g pointerEvents="none" dangerouslySetInnerHTML={{ __html: masterHtml }} />}
        {/* Place-drawing ghost: the natural frame centred under the cursor. */}
        {placeArm &&
          placeCursor &&
          (() => {
            const size = armSize();
            if (!size) return null;
            const rect = dropRectAt([placeCursor[0], page.height - placeCursor[1]], size, page);
            return (
              <rect
                x={rect.x}
                y={page.height - (rect.y + rect.h)}
                width={rect.w}
                height={rect.h}
                fill="rgba(2,132,199,0.05)"
                stroke="#0284c7"
                strokeWidth={0.5}
                strokeDasharray="3 2"
                pointerEvents="none"
              />
            );
          })()}
        {/* Boundary-tool rubber band (page coords, drawn while dragging). */}
        {toolDrag.current && toolCur && (
          <rect
            x={Math.min(toolDrag.current.start[0], toolCur[0])}
            y={Math.min(toolDrag.current.start[1], toolCur[1])}
            width={Math.abs(toolCur[0] - toolDrag.current.start[0])}
            height={Math.abs(toolCur[1] - toolDrag.current.start[1])}
            fill="rgba(2,132,199,0.06)"
            stroke="#0284c7"
            strokeWidth={0.5}
            strokeDasharray="2 1.5"
            pointerEvents="none"
          />
        )}
        {/* Drawings: the boundary IS the frame — a cropped drawing draws (and
            clips, and hit-tests) its crop polygon; an uncropped one its rect.
            Clicking one selects it and opens its action palette. */}
        {viewports.map((vp) => {
          const view = model.views[vp.viewId];
          // A schedule's frame follows its table (v111).
          const r = vp.scheduleId ? scheduleDrawingRect(model, vp) : vp.sheetRect;
          const svgY = page.height - (r.y + r.h);
          const isSel = vp.id === selectedViewportId;
          const origin = view && vp.clip ? drawingOrigin(model, view, vp) : null;
          const boundary = view && origin ? viewportBoundaryPaperRings(model, view, vp, origin) : null;
          const boundaryD = boundary ? ringsPathD(boundary, page.height) : null;
          const bb = boundary ? ringsPaperBounds(boundary) : null;
          // Anchor: the bottom-left of the boundary (or the rect).
          const left = bb ? bb.min[0] : r.x;
          const bottomY = bb ? page.height - bb.min[1] : svgY + r.h;
          // The hover-pick outer ring (same source + index order as
          // sheetPickCandidatesAt): the crop outer on paper, else the rect.
          const outerPaper: [number, number][] = boundary
            ? (boundary[0] as [number, number][])
            : [
                [r.x, r.y],
                [r.x + r.w, r.y],
                [r.x + r.w, r.y + r.h],
                [r.x, r.y + r.h],
              ];
          const activeC = hover?.candidates[hover.index];
          const hoverHere =
            activeC &&
            (activeC.kind === 'drawing' || activeC.kind === 'drawingEdge' || activeC.kind === 'drawingVertex') &&
            activeC.id === vp.id
              ? activeC
              : null;
          // Live preview ring: a direct drag OR an armed palette command
          // (Push/pull / Move) shows the offset boundary dashed while it runs.
          const dragPreview =
            view && (boundaryDrag?.moved ? boundaryDrag.vpId : sheetBoundaryOp?.viewportId) === vp.id
              ? (() => {
                  const e = frameEditOf(model, view, vp);
                  if (!e) return null;
                  let kind: 'edge' | 'vertex';
                  let index: number;
                  let d: [number, number];
                  if (boundaryDrag) {
                    ({ kind, index } = boundaryDrag);
                    d = dragDelta(boundaryDrag, e.scale);
                  } else {
                    const op = sheetBoundaryOp!;
                    const n = op.kind === 'pushpull' ? boundaryEdgeOutwardNormal(e.ring, op.index) : null;
                    if (op.kind === 'pushpull' && !n) return null;
                    kind = n ? 'edge' : 'vertex';
                    index = op.index;
                    d = n ? [n[0] * op.distance, n[1] * op.distance] : [op.dx, op.dy];
                  }
                  if (index >= e.ring.length) return null;
                  const off = e.picture
                    ? movedPictureRing(e.ring, kind, index, d)
                    : kind === 'edge'
                      ? offsetBoundaryEdge(e.ring, index, d)
                      : offsetBoundaryVertex(e.ring, index, d);
                  return ringsPathD([off.map(e.toPaper) as [number, number][]], page.height);
                })()
              : null;
          const titleLine = drawingTitleLine(model, sheet, vp, items, ' · ', paperSize);
          return (
            <g key={vp.id}>
              {/* The boundary frame. Picking is hover-based (the svg handler
                  routes the active candidate), so no hit shapes are needed. */}
              {boundaryD ? (
                <path
                  d={boundaryD}
                  fill="none"
                  stroke={isSel ? COLORS.selected : '#94a3b8'}
                  strokeWidth={isSel ? 0.8 : 0.3}
                  pointerEvents="none"
                />
              ) : (
                <rect
                  x={r.x}
                  y={svgY}
                  width={r.w}
                  height={r.h}
                  fill="none"
                  stroke={isSel ? COLORS.selected : '#94a3b8'}
                  strokeWidth={isSel ? 0.8 : 0.3}
                  pointerEvents="none"
                />
              )}
              {dragPreview && (
                <path d={dragPreview} fill="none" stroke="#0284c7" strokeWidth={0.5} strokeDasharray="2 1.5" pointerEvents="none" />
              )}
              {/* The drawing as print draws it: the exporter's chunks (clip,
                  content, scale bar and north point), cached per content. */}
              <SheetDrawing model={model} sheet={sheet} vp={vp} pageH={page.height} items={items} issueBySheet={issueBySheet} />

              {view && <PictureNote model={model} sheetId={activeSheetId} vp={vp} pageH={page.height} />}

              {/* The title line BELOW the frame, as in print (UI-69): number,
                  title, scale; stacked drawings take the next line down. */}
              {titleLine && (
                <text
                  x={left + 1}
                  y={bottomY + TITLE_LINE_OFFSET + TITLE_LINE_STEP * titleLineIndex(model, sheet, vp)}
                  fontSize={DRAWING_TITLE_SIZE}
                  fill="#64748b"
                  pointerEvents="none"
                >
                  {titleLine}
                </text>
              )}
              {moving && moving.ids.has(vp.id) && (
                <rect
                  x={r.x + moving.dx}
                  y={svgY - moving.dy}
                  width={r.w}
                  height={r.h}
                  fill="none"
                  stroke="#0284c7"
                  strokeWidth={0.5}
                  strokeDasharray="3 2"
                  pointerEvents="none"
                />
              )}
              {/* Hover-pick pre-highlight (the plan-canvas grammar, no handle
                  graphics): the active candidate lights up — whole boundary
                  for a drawing, the one segment for an edge, a small marker
                  for a corner. A press then drags it (edge/vertex) or opens
                  its palette; Tab cycles / lists the candidates. */}
              {hoverHere && !boundaryDrag && !sheetTool && !sheetBoundaryOp && (
                <>
                  {hoverHere.kind === 'drawing' && (
                    <path
                      d={ringsPathD([outerPaper], page.height)}
                      fill="none"
                      stroke={COLORS.preselect}
                      strokeWidth={0.9}
                      pointerEvents="none"
                    />
                  )}
                  {hoverHere.kind === 'drawingEdge' &&
                    outerPaper[hoverHere.index] &&
                    (() => {
                      const a = outerPaper[hoverHere.index];
                      const b = outerPaper[(hoverHere.index + 1) % outerPaper.length];
                      return (
                        <line
                          x1={a[0]}
                          y1={page.height - a[1]}
                          x2={b[0]}
                          y2={page.height - b[1]}
                          stroke={COLORS.preselect}
                          strokeWidth={1.1}
                          pointerEvents="none"
                        />
                      );
                    })()}
                  {hoverHere.kind === 'drawingVertex' && outerPaper[hoverHere.index] && (
                    <rect
                      x={outerPaper[hoverHere.index][0] - 1.3}
                      y={page.height - outerPaper[hoverHere.index][1] - 1.3}
                      width={2.6}
                      height={2.6}
                      fill={COLORS.preselect}
                      pointerEvents="none"
                    />
                  )}
                </>
              )}
            </g>
          );
        })}
        {/* Legacy title block strip (bottom-right) — master-less sheets only;
            with a master assigned, the master IS the titleblock. */}
        {!hasMaster && (
        <g>
          <rect
            x={strip.x}
            y={page.height - strip.y - strip.h}
            width={strip.w}
            height={strip.h}
            fill="none"
            stroke="#1e293b"
            strokeWidth={0.4}
          />
          {/* The same lines the SVG and PDF print; the revision is the sheet's current one. */}
          {plainTitleStripLines(model, sheet, draftIssue && { revision: draftIssue.revision, revisionDate: draftIssue.date }).map((l) => (
            <text
              key={l.y}
              x={strip.x + 4}
              y={page.height - strip.y - strip.h + l.y}
              fontSize={l.size}
              fill={l.heading ? '#1e293b' : '#64748b'}
            >
              {l.text}
            </text>
          ))}
        </g>
        )}
        {/* Reviewer correction markers (G37), over everything on the page. */}
        <SheetReviewMarks sheetId={sheetId} pageHeight={page.height} />
        {regionDraw && (
          <SheetRegionDrawPreview draw={regionDraw} model={model} pageHeight={page.height} pxPerPaperMm={pxPerPaperMm()} />
        )}
        </g>
      </svg>
      {live && <DrawControls host="sheet" />}
    </div>
  );
};
