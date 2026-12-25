/**
 * Contextual action palette. Replaces the global tool buttons: clicking an
 * element (edge or link) in the plan view opens this popup at the cursor with
 * actions specific to that element. The header bar lets the user drag the
 * palette to reposition it.
 *
 * The plan and the palette are live together: there is no click-away
 * backdrop. A primary press anywhere outside the palette closes it and still
 * reaches whatever it landed on (the plan selects, deselects or starts a
 * gesture with that same press), and a press inside the palette never moves
 * keyboard focus off the page unless it lands in a text field, so shortcuts,
 * Tab hover-cycling and Escape keep going to the plan.
 *
 * Each `PaletteTarget` kind's action list lives in its own file under
 * `src/ui/palette/`; this file is just the palette shell (backdrop, header/drag/close)
 * plus the dispatch through the palette registry (`src/ui/selection/palettes.tsx`).
 */

import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useStore } from '@state/store';
import {
  PAPER_SIZES_MM,
  effectiveSheetSize,
  drawingOrigin,
  ringsPaperBounds,
  titleLineIndex,
  viewportBoundaryPaperRings,
  TITLE_LINE_STEP,
  type Id,
  type SceneModel,
  type Sheet,
  drawingFrameRect,
} from '@core/index';
import { DRAWING_TITLE_SIZE, TITLE_LINE_OFFSET } from '@core/layout/drawings';

import { renderPalette } from './selection/palettes';
import { PalHeadSlot } from './palette/PalHead';
import { Icon } from './Icon';
import { DOUBLE_CLICK_SLOP_PX } from './palette/paletteDoubleClick';

/** Offset (px) of the palette from its anchor point: matches `.palette`'s translate in global.css. */
export const PALETTE_OFFSET = 8;
/** Gap (px) kept between the palette and the viewport edge. */
const EDGE_GAP = 4;
/** Gap (px) kept between the palette and the target it leaves clear. */
const TARGET_GAP = 6;

export type Rect = { left: number; top: number; right: number; bottom: number };

const overlaps = (a: Rect, b: Rect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/**
 * Where a palette of `size` opened from `anchor` sits (its `left`/`top`
 * before the CSS offset). It opens below-right of the point; when that would
 * cover one of `controls` (the controls of the tile it opened in, such as a
 * sheet tile's Reset view / Place view bar) it flips above the point, then
 * to the left. In a tile too small for any of those, it moves to the clear
 * spot nearest the point (beside or past the controls), and when no spot is
 * clear, to the one covering the fewest. It always stays inside the viewport.
 */
export const placePalette = (
  anchor: { x: number; y: number },
  size: { w: number; h: number },
  viewport: { w: number; h: number },
  controls: Rect[] = [],
  /**
   * The target's own screen rect (a drawing's frame and title lines). When
   * one side of it has room, the palette sits just outside that side, the
   * side nearest the anchor; else the rules above apply.
   */
  target?: Rect | null,
): { x: number; y: number } => {
  // The anchor point itself stays clear too: the second press of a
  // double-click lands there and must reach the canvas, which
  // a palette clamped back over the point (near a viewport edge) would swallow.
  const avoid: Rect[] = [
    ...controls,
    {
      left: anchor.x - DOUBLE_CLICK_SLOP_PX,
      top: anchor.y - DOUBLE_CLICK_SLOP_PX,
      right: anchor.x + DOUBLE_CLICK_SLOP_PX,
      bottom: anchor.y + DOUBLE_CLICK_SLOP_PX,
    },
  ];
  const clampX = (x: number) =>
    Math.max(EDGE_GAP - PALETTE_OFFSET, Math.min(x, viewport.w - EDGE_GAP - size.w - PALETTE_OFFSET));
  const clampY = (y: number) =>
    Math.max(EDGE_GAP - PALETTE_OFFSET, Math.min(y, viewport.h - EDGE_GAP - size.h - PALETTE_OFFSET));
  const rectAt = (x: number, y: number): Rect => ({
    left: x + PALETTE_OFFSET,
    top: y + PALETTE_OFFSET,
    right: x + PALETTE_OFFSET + size.w,
    bottom: y + PALETTE_OFFSET + size.h,
  });
  const hits = (x: number, y: number) => avoid.filter((r) => overlaps(rectAt(x, y), r)).length;
  if (target) {
    // Just past each side of the target, slid along that side: level with the
    // anchor (opening down / right of it, or up / left), or flush with an end
    // of the side, so a tile control on one stretch of it does not rule the side out.
    const alongY = [
      clampY(anchor.y),
      clampY(anchor.y - size.h - 2 * PALETTE_OFFSET),
      clampY(target.top - PALETTE_OFFSET),
      clampY(target.bottom - size.h - PALETTE_OFFSET),
    ];
    const alongX = [
      clampX(anchor.x),
      clampX(anchor.x - size.w - 2 * PALETTE_OFFSET),
      clampX(target.left - PALETTE_OFFSET),
      clampX(target.right - size.w - PALETTE_OFFSET),
    ];
    const sides: [number, number][] = [
      ...alongY.map((y): [number, number] => [clampX(target.right + TARGET_GAP - PALETTE_OFFSET), y]),
      ...alongY.map((y): [number, number] => [clampX(target.left - TARGET_GAP - size.w - PALETTE_OFFSET), y]),
      ...alongX.map((x): [number, number] => [x, clampY(target.bottom + TARGET_GAP - PALETTE_OFFSET)]),
      ...alongX.map((x): [number, number] => [x, clampY(target.top - TARGET_GAP - size.h - PALETTE_OFFSET)]),
    ];
    let pick: { x: number; y: number } | null = null;
    let pickDist = Infinity;
    for (const [x, y] of sides) {
      const r = rectAt(x, y);
      if (overlaps(r, target) || hits(x, y)) continue;
      const dx = Math.max(r.left - anchor.x, 0, anchor.x - r.right);
      const dy = Math.max(r.top - anchor.y, 0, anchor.y - r.bottom);
      const d = Math.hypot(dx, dy);
      if (d < pickDist) {
        pickDist = d;
        pick = { x, y };
      }
    }
    if (pick) return pick;
  }
  const right = clampX(anchor.x);
  const below = clampY(anchor.y);
  // Above / left of the point: the palette's far edge sits a gap short of the anchor.
  const above = clampY(anchor.y - size.h - 2 * PALETTE_OFFSET);
  const left = clampX(anchor.x - size.w - 2 * PALETTE_OFFSET);
  const corners: [number, number][] = [
    [right, below],
    [right, above],
    [left, below],
    [left, above],
  ];
  for (const [x, y] of corners) if (!hits(x, y)) return { x, y };
  // Every corner covers a control: try the spots just past each control.
  const xs = [right, left, ...avoid.flatMap((r) => [clampX(r.left - size.w - PALETTE_OFFSET), clampX(r.right - PALETTE_OFFSET)])];
  const ys = [below, above, ...avoid.flatMap((r) => [clampY(r.top - size.h - PALETTE_OFFSET), clampY(r.bottom - PALETTE_OFFSET)])];
  let best = { x: right, y: below };
  let bestScore = Infinity;
  for (const x of xs)
    for (const y of ys) {
      const score = hits(x, y) * 1e9 + Math.hypot(x - right, y - below);
      if (score < bestScore) {
        bestScore = score;
        best = { x, y };
      }
    }
  return best;
};

/** The controls of the tile under `(x, y)` that a palette opened there must leave clear. */
export const tileControlRects = (x: number, y: number): Rect[] => {
  if (typeof document === 'undefined' || typeof document.elementsFromPoint !== 'function') return [];
  const tile = document
    .elementsFromPoint(x, y)
    .map((el) => el.closest('[data-tile]'))
    .find((el): el is Element => !!el);
  if (!tile) return [];
  return [...tile.querySelectorAll('button')]
    .map((b) => b.getBoundingClientRect())
    .filter((r) => r.width > 0 && r.height > 0)
    .map((r) => ({ left: r.left - 4, top: r.top - 4, right: r.right + 4, bottom: r.bottom + 4 }));
};

/**
 * A drawing's frame on paper (paper-mm, y-up) with its title lines below it:
 * the crop boundary's bounds when it has one, else the frame rect.
 */
export const drawingPaperBounds = (m: SceneModel, sheet: Sheet, vpId: Id): Rect | null => {
  const vp = sheet.viewports[vpId];
  if (!vp) return null;
  const view = m.views[vp.viewId];
  const origin = view ? drawingOrigin(m, view, vp) : null;
  const rings = view && origin ? viewportBoundaryPaperRings(m, view, vp, origin) : null;
  const r = drawingFrameRect(m, vp);
  const bb = rings ? ringsPaperBounds(rings) : { min: [r.x, r.y], max: [r.x + r.w, r.y + r.h] };
  // The title baseline sits TITLE_LINE_OFFSET (+ a step per stacked line) under the frame; a little more for descenders.
  // A schedule prints its title inside its frame.
  const titleDrop = vp.scheduleId ? 0 : TITLE_LINE_OFFSET + TITLE_LINE_STEP * titleLineIndex(m, sheet, vp) + DRAWING_TITLE_SIZE * 0.3;
  return { left: bb.min[0], right: bb.max[0], top: bb.max[1], bottom: bb.min[1] - titleDrop };
};

/**
 * The screen rect of drawing `vpId` on sheet `sheetId`, read from the sheet
 * tile under `(x, y)` (its page group's screen transform), or null when no
 * sheet tile is there.
 */
export const drawingScreenRect = (sheetId: Id, vpId: Id, x: number, y: number): Rect | null => {
  if (typeof document === 'undefined' || typeof document.elementsFromPoint !== 'function') return null;
  const s = useStore.getState();
  const sheet = s.model.sheets[sheetId];
  if (!sheet) return null;
  const tile = document
    .elementsFromPoint(x, y)
    .map((el) => el.closest('[data-tile]'))
    .find((el): el is Element => !!el);
  const g = tile?.querySelector('svg.sheet-svg > g') as SVGGraphicsElement | null | undefined;
  const ctm = g && typeof g.getScreenCTM === 'function' ? g.getScreenCTM() : null;
  const paper = drawingPaperBounds(s.model, sheet, vpId);
  if (!ctm || !paper) return null;
  const pageH = PAPER_SIZES_MM[effectiveSheetSize(sheet, s.mastersForRender())].height;
  return paperRectToScreen(paper, pageH, ctm);
};

/** Paper bounds (y-up) to a screen rect through the page group's transform (SVG user space is y-down). */
export const paperRectToScreen = (
  paper: Rect,
  pageH: number,
  ctm: { a: number; b: number; c: number; d: number; e: number; f: number },
): Rect => {
  const pts = [
    [paper.left, paper.top],
    [paper.right, paper.top],
    [paper.left, paper.bottom],
    [paper.right, paper.bottom],
  ].map(([px, py]) => {
    const sy = pageH - py;
    return [ctm.a * px + ctm.c * sy + ctm.e, ctm.b * px + ctm.d * sy + ctm.f];
  });
  return {
    left: Math.min(...pts.map((p) => p[0])),
    right: Math.max(...pts.map((p) => p[0])),
    top: Math.min(...pts.map((p) => p[1])),
    bottom: Math.max(...pts.map((p) => p[1])),
  };
};

/** True for an element that takes typed input (keeps its focus-on-press). */
const isTextEntry = (t: EventTarget | null): boolean =>
  t instanceof HTMLElement &&
  (t instanceof HTMLInputElement ||
    t instanceof HTMLTextAreaElement ||
    t instanceof HTMLSelectElement ||
    t.isContentEditable ||
    !!t.closest('input, textarea, select, [contenteditable="true"], label'));

export const ContextPalette = () => {
  const palette = useStore((s) => s.palette);
  const closePalette = useStore((s) => s.closePalette);
  // A press outside does not close the palette while a move, split or
  // push-pull command is running: its controls live in the palette and the
  // command takes its points from the plan. A drawing's palette behaves the
  // same way: the boundary's edges/vertices drag directly (the sheet closes
  // the palette on an empty-page press instead).
  const moving = useStore(
    (s) =>
      s.move !== null ||
      s.rotate !== null ||
      s.mirror !== null ||
      s.split !== null ||
      s.pushpull !== null ||
      s.moveDim !== null ||
      // Object tilt takes its pivot and angle from plan clicks while its HUD
      // (Tab/Enter, Apply tilt) stays in the palette.
      s.objectTilt !== null ||
      s.palette?.target.kind === 'drawing' ||
      s.palette?.target.kind === 'drawingEdge' ||
      s.palette?.target.kind === 'drawingVertex',
  );

  // Local position so the palette can be dragged independently of where it
  // first opened. Re-syncs whenever a new palette opens (target / coords).
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const dragOffset = useRef<{ dx: number; dy: number } | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  // The header's name slot: each palette's PalHead renders its title and note into it.
  const [headSlot, setHeadSlot] = useState<HTMLElement | null>(null);
  // Set when a palette opens: the next layout pass places it (it needs the
  // rendered size), then drags move it freely.
  const needsPlace = useRef(false);

  // Stable identity for the current target (vertices have no id, just a point;
  // boundary points are keyed by their terrain + vertex index).
  const targetKey = palette
    ? palette.target.kind === 'selection'
      ? 'selection'
      : palette.target.kind === 'vertex'
      ? palette.target.point.join(',')
      : palette.target.kind === 'boundaryPoint'
        ? `${palette.target.terrainId}:${palette.target.index}`
        : palette.target.kind === 'boundaryEdge'
          ? `${palette.target.terrainId}:e${palette.target.index}`
        : palette.target.kind === 'contourVertex'
          ? `${palette.target.contourId}:${palette.target.index}`
          : palette.target.kind === 'wallVertex'
            ? `${palette.target.wallId}:${palette.target.index}`
            : palette.target.kind === 'beamEnd'
            ? `${palette.target.id}:${palette.target.end}`
            : palette.target.kind === 'wallSegment'
              ? `${palette.target.wallId}:s${palette.target.segIndex}`
              : palette.target.kind === 'drawingEdge'
                ? `${palette.target.id}:be${palette.target.index}`
                : palette.target.kind === 'drawingVertex'
                  ? `${palette.target.id}:bv${palette.target.index}`
                  : palette.target.kind === 'freeformFace'
                    ? `${palette.target.id}:f${palette.target.face}`
                    : palette.target.kind === 'freeformEdge'
                      ? `${palette.target.id}:e${palette.target.a}-${palette.target.b}`
                      : palette.target.id
    : null;

  useEffect(() => {
    if (!palette) return;
    setPos({ x: palette.x, y: palette.y });
    needsPlace.current = true;
  }, [palette?.target.kind, targetKey, palette?.x, palette?.y]);

  // Place a freshly opened palette from its measured size: inside the
  // viewport and clear of the controls of the tile it opened in.
  // It waits for the header slot: until the name has moved into the title row, the box
  // measures one row taller (and possibly wider) than the palette it becomes.
  useLayoutEffect(() => {
    if (!palette || !pos || !needsPlace.current || !boxRef.current || !headSlot) return;
    needsPlace.current = false;
    const r = boxRef.current.getBoundingClientRect();
    const t = palette.target;
    // A drawing's palette leaves the drawing itself in view.
    const target =
      t.kind === 'drawing' || t.kind === 'drawingEdge' || t.kind === 'drawingVertex'
        ? drawingScreenRect(t.sheetId, t.id, palette.x, palette.y)
        : null;
    const next = placePalette(
      { x: palette.x, y: palette.y },
      { w: r.width, h: r.height },
      { w: window.innerWidth, h: window.innerHeight },
      tileControlRects(palette.x, palette.y),
      target,
    );
    if (next.x !== pos.x || next.y !== pos.y) setPos(next);
  }, [palette, pos, headSlot]);

  // A palette that grows while open (an expanded sub-list) stays inside the viewport.
  const isOpen = !!palette && !!pos;
  useEffect(() => {
    const el = boxRef.current;
    if (!isOpen || !el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (dragOffset.current || needsPlace.current) return;
      const over = el.getBoundingClientRect().bottom - (window.innerHeight - EDGE_GAP);
      if (over > 0) setPos((p) => (p ? { x: p.x, y: Math.max(EDGE_GAP - PALETTE_OFFSET, p.y - over) } : p));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [isOpen]);

  // Click-away without a backdrop: a primary press outside the palette closes
  // it in the capture phase and is left alone, so the same press goes on to
  // the plan (or the chrome) it landed on. Middle (pan) and right presses keep
  // the palette open.
  useEffect(() => {
    if (!isOpen || moving) return;
    const onDown = (e: PointerEvent) => {
      if (e.button > 0) return;
      const box = boxRef.current;
      if (box && e.target instanceof Node && box.contains(e.target)) return;
      useStore.getState().closePalette();
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [isOpen, moving]);

  if (!palette || !pos) return null;

  const startDrag = (e: ReactPointerEvent) => {
    e.stopPropagation();
    dragOffset.current = { dx: e.clientX - pos.x, dy: e.clientY - pos.y };

    const onMove = (ev: PointerEvent) => {
      if (!dragOffset.current) return;
      setPos({
        x: ev.clientX - dragOffset.current.dx,
        y: ev.clientY - dragOffset.current.dy,
      });
    };
    const onUp = () => {
      dragOffset.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  return (
    <>
      <div
        ref={boxRef}
        className="palette"
        style={{ left: pos.x, top: pos.y }}
        // The whole title row drags the palette, its name included (the name is portalled
        // into the header, so a press on it reaches here through the React tree, not the
        // header's own handler). Controls in the row keep their press.
        onPointerDown={(e) => {
          const t = e.target;
          const header = boxRef.current?.querySelector('.palette-header');
          if (!(t instanceof Element) || !header?.contains(t)) return;
          if (t.closest('button, input, select, textarea, a, [tabindex]')) return;
          startDrag(e);
        }}
        onMouseDown={(e) => {
          e.stopPropagation();
          // A button press acts on its click without taking keyboard focus,
          // so keys keep going to the plan; a text field still focuses.
          // A field typed in before loses focus here as it did when the
          // button took it (it commits on blur, and the global keys, which
          // skip a focused text field, see Escape and Delete again).
          if (!isTextEntry(e.target)) {
            e.preventDefault();
            const active = document.activeElement;
            if (active instanceof HTMLElement && active !== document.body && isTextEntry(active)) active.blur();
          }
        }}
      >
        <div className="palette-header">
          <span className="palette-grip" />
          <span className="palette-head-slot" ref={setHeadSlot} />
          <button
            className="palette-close"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={closePalette}
            title="Close"
            aria-label="Close"
          >
            <Icon name="close" size={13} />
          </button>
        </div>
        <PalHeadSlot.Provider value={headSlot}>{renderPalette(palette)}</PalHeadSlot.Provider>
      </div>
    </>
  );
};
