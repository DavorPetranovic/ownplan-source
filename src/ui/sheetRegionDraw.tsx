/**
 * Add area / Subtract area on a drawing's crop, drawn on its sheet: the shared
 * region draw (`startRegionAdd` / `startRegionSubtract` on a `drawingCrop`
 * RegionTarget, the same point-to-point / rectangle / rotated-rectangle steps
 * and HUD as the plan) fed from paper space.
 *
 * The crop is stored in **model** coordinates, so the draw runs in model
 * coordinates too: each cursor point on the paper (paper-mm, y-up) is mapped
 * through the drawing's placement (`drawingPaperToModel`: its origin and the
 * view's scale) before it reaches the command, typed X / Y are model mm (as the
 * sheet's Push/pull is), and the preview maps the points back onto the paper.
 * The cursor snaps to the drawing boundary's corners and to the path's own
 * points, so a cut can start on a corner and close on its first point.
 */
import {
  drawingModelToPaper,
  drawingPaperToModel,
  viewportBoundaryModelRing,
  viewScaleOf,
  type Id,
  type SceneModel,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import type { AppState, DrawState } from '@state/store';
import { lockToAxis } from '@state/axisLock';
import { drawPreview } from '@render/scene2d/DrawOverlay';
import { COLORS } from '@render/edgeStyle';

/** Snap radius, screen px (the sheet's pick tolerance). */
const SNAP_PX = 8;
/** Placed-vertex marker size, screen px (the plan's). */
const MARKER_PX = 9;

/** The running draw when it is a crop area of a drawing on `sheetId`, else null. */
export const sheetRegionDrawOf = (s: Pick<AppState, 'draw'>, sheetId: Id): DrawState | null => {
  const t = s.draw?.regionTarget;
  return t?.kind === 'drawingCrop' && t.sheetId === sheetId ? s.draw : null;
};

/** The target drawing's paper ↔ model mapping and snap corners (model), or null when it is gone or takes no crop. */
export const sheetRegionDrawFrame = (m: SceneModel, d: DrawState) => {
  const t = d.regionTarget;
  if (t?.kind !== 'drawingCrop') return null;
  const vp = m.sheets[t.sheetId]?.viewports[t.viewportId];
  const view = vp ? m.views[vp.viewId] : undefined;
  if (!vp || !view) return null;
  const outer = viewportBoundaryModelRing(m, view, vp);
  if (!outer) return null;
  return {
    scale: viewScaleOf(view, m),
    toModel: (paper: Vec2) => drawingPaperToModel(m, view, vp, paper),
    toPaper: (p: Vec2) => drawingModelToPaper(m, view, vp, p),
    corners: [...outer, ...(vp.clip?.holes ?? []).flat()],
  };
};

/**
 * Drive the draw cursor from a paper point: map it to model, snap it to the
 * nearest boundary corner or own point within SNAP_PX, then `setDrawCursor`
 * (Shift locks an axis unless snapped). Returns the cursor (model) and the
 * zoom (screen px per model mm) that `drawClick` measures with, or null.
 */
export const driveSheetRegionDraw = (
  s: Pick<AppState, 'model' | 'draw' | 'setDrawCursor'> & Partial<Pick<AppState, 'axisLock'>>,
  paper: Vec2,
  pxPerPaperMm: number,
  shift: boolean,
): { cursor: Vec2; zoom: number } | null => {
  const d = s.draw;
  const frame = d ? sheetRegionDrawFrame(s.model, d) : null;
  const raw = frame?.toModel(paper);
  if (!d || !frame || !raw) return null;
  const zoom = pxPerPaperMm / frame.scale;
  let best: Vec2 | null = null;
  let bestD = SNAP_PX / zoom;
  for (const c of [...frame.corners, ...d.points.slice(0, -1)]) {
    const dd = Math.hypot(c[0] - raw[0], c[1] - raw[1]);
    if (dd <= bestD) {
      bestD = dd;
      best = [c[0], c[1]];
    }
  }
  // The arrow-key axis lock holds the point, as it does in the plan.
  const lock = d.shape === 'polygon' && d.points.length ? (s.axisLock ?? null) : null;
  const cursor = lockToAxis(best ?? raw, lock ? d.points[d.points.length - 1] : null, lock);
  const noShift = !!best || !!lock || (d.shape === 'rotatedRectangle' && d.points.length === 2);
  s.setDrawCursor(cursor, noShift ? false : shift, zoom);
  return { cursor, zoom };
};

/** The live preview of a sheet's crop-area draw, in page coordinates (SVG y-down). */
export const SheetRegionDrawPreview = ({
  draw,
  model,
  pageHeight,
  pxPerPaperMm,
}: {
  draw: DrawState;
  model: SceneModel;
  pageHeight: number;
  pxPerPaperMm: number;
}) => {
  const frame = sheetRegionDrawFrame(model, draw);
  if (!frame) return null;
  const pv = drawPreview(draw);
  const page = (pts: Vec2[]): string =>
    pts
      .map((p) => frame.toPaper(p))
      .filter((q): q is Vec2 => !!q)
      .map((q) => `${q[0]},${pageHeight - q[1]}`)
      .join(' ');
  const mm = (px: number) => px / Math.max(pxPerPaperMm, 1e-6);
  const tint = pv.boolTint ?? COLORS.reference;
  const line = { fill: 'none', strokeWidth: mm(2), pointerEvents: 'none' as const };
  const dashed = `${mm(6)} ${mm(4)}`;
  return (
    <g data-testid="sheet-region-draw">
      {pv.placed.length >= 2 && <polyline points={page(pv.placed)} stroke={tint} {...line} />}
      {pv.rubber.length >= 2 && <polyline points={page(pv.rubber)} stroke={COLORS.reference} strokeDasharray={dashed} {...line} />}
      {pv.close.length === 2 && (
        <polyline points={page(pv.close)} stroke={COLORS.gridMajor} strokeDasharray={dashed} {...line} strokeWidth={mm(1)} />
      )}
      {pv.baseLine && <polyline points={page(pv.baseLine)} stroke={COLORS.reference} strokeDasharray={dashed} {...line} />}
      {pv.rectLoop && <polygon points={page(pv.rectLoop)} stroke={tint} {...line} />}
      {draw.points.map((p, i) => {
        const q = frame.toPaper(p);
        if (!q) return null;
        const size = mm(MARKER_PX) * (i === 0 ? 1.8 : 1);
        return (
          <rect
            key={i}
            x={q[0] - size / 2}
            y={pageHeight - q[1] - size / 2}
            width={size}
            height={size}
            fill={i === 0 ? COLORS.selected : COLORS.plain}
            pointerEvents="none"
          />
        );
      })}
    </g>
  );
};
