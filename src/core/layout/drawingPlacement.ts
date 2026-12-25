/**
 * Where a drawing's content sits on its sheet.
 *
 * Every drawing on a sheet puts one point of its drawing plane at the middle
 * of its frame: `Viewport.center` (v129), in the drawing's own coordinates
 * (model XY on a plan, `(h, v)` on a section or elevation). It is set when the
 * drawing is placed, so a model that grows later never slides the drawing
 * across the paper. A drawing from before v129 has none and follows the older
 * rule, the lower left corner of its content at the frame's lower left corner,
 * until the first edit of the model: that edit stores the point the drawing
 * then had ({@link pinDrawingsW}). A 3D view needs none, its picture's middle
 * is its camera's.
 */
import type { Id, SceneModel, SectionLine, Sheet, View, Viewport } from '../types';
import type { Vec2 } from '../geometry/vec2';
import type { Writes } from '../modelWriter';
import { sameModelData } from '../changeSet';
import { placeModelPointOnPaper, type PaperRect } from '../paper/scale';
import { hiddenLayerMap, resolveViewSettings, viewScaleOf } from '../doc/viewSettings';
import { renoContext } from '../renovation';
import { buildSectionDrawingContent, sectionPlaneOf } from '../view/sectionScene';
import { elevationDrawingExtent } from '../view/project';
import { view3dPlacementOrigin } from '../view/view3dDrawing';
import { sectionAnnotationPrintSet, withAnnotationBounds } from '../export/annoPrint';
import { scheduleDrawingRect } from '../schedule/project';
import { pictureViewOf } from '../doc/pictures';
import { planPlacementOrigin } from './contentBounds';

type Size = Pick<PaperRect, 'w' | 'h'>;

/** Bounds (drawing mm) of what a section or elevation view draws, its annotations included; null when empty. */
export const cutContentBounds = (m: SceneModel, view: View): { min: Vec2; max: Vec2 } | null => {
  const line = view.sectionLineId ? m.sectionLines[view.sectionLineId] : undefined;
  if (line) {
    const resolved = resolveViewSettings(view, m);
    const content = buildSectionDrawingContent(m, line, hiddenLayerMap(resolved), undefined, resolved.openingLines, renoContext(m, resolved.renovationFilterId));
    if (!content) return null;
    const { bounds: b } = withAnnotationBounds(content, sectionAnnotationPrintSet(m, view), viewScaleOf(view, m));
    return { min: [b.hMin, b.vMin], max: [b.hMax, b.vMax] };
  }
  if (view.kind !== 'elevation' && view.kind !== 'section') return null;
  const e = elevationDrawingExtent(m, view.elevationAxis ?? 'x', view.groundAt);
  return e ? { min: [e.minH, e.minV], max: [e.maxH, e.maxV] } : null;
};

/** The drawing point at the frame's lower left corner when `center` is at its middle. */
export const originOfCenter = (center: Vec2, scale: number, rect: Size): Vec2 => [center[0] - (rect.w / 2) * scale, center[1] - (rect.h / 2) * scale];

/** The inverse of {@link originOfCenter}. */
export const centerOfOrigin = (origin: Vec2, scale: number, rect: Size): Vec2 => [origin[0] + (rect.w / 2) * scale, origin[1] + (rect.h / 2) * scale];

/**
 * The drawing point at a placed view's lower left frame corner, as stored: its
 * centre point's, a 3D view's from its camera, an unpinned plan's from its
 * content. Null for an unpinned section or elevation, whose renderer measures
 * the content it draws anyway ({@link drawingOrigin} measures it here).
 */
export const storedOrigin = (m: SceneModel, view: View, vp: Viewport): Vec2 | null => {
  const scale = viewScaleOf(view, m);
  if (view.kind === '3d') return view3dPlacementOrigin(view, scale, vp.sheetRect);
  if (vp.center) return originOfCenter(vp.center, scale, vp.sheetRect);
  return view.kind === 'plan' ? planPlacementOrigin(m, view) : null;
};

/** Content corners of settled models, by view: a hover asks for the same one many times. */
const corners = new WeakMap<SceneModel, Map<Id, Vec2 | null>>();

/** The content's lower left corner of an unpinned drawing. `m` must be a settled model, never an edit's draft. */
const contentCorner = (m: SceneModel, view: View): Vec2 | null => {
  let byView = corners.get(m);
  if (!byView) corners.set(m, (byView = new Map()));
  const known = byView.get(view.id);
  if (known !== undefined) return known;
  const at = view.kind === 'plan' ? planPlacementOrigin(m, view) : (cutContentBounds(m, view)?.min ?? null);
  byView.set(view.id, at);
  return at;
};

/** The drawing point at a placed view's lower left frame corner, measured when nothing stores it. `m` is a settled model. */
export const drawingOrigin = (m: SceneModel, view: View, vp: Viewport): Vec2 | null =>
  vp.center || view.kind === '3d' ? storedOrigin(m, view, vp) : contentCorner(m, view);

/** The centre point a placed view has now, to store before its content or its crop changes. `m` is a settled model. */
export const drawingCenter = (m: SceneModel, view: View, vp: Viewport): Vec2 | null => {
  if (vp.center) return vp.center;
  if (view.kind === '3d') return null;
  const o = drawingOrigin(m, view, vp);
  return o && centerOfOrigin(o, viewScaleOf(view, m), vp.sheetRect);
};

/** Whether a placed drawing can be cropped: a view of the model, unless it prints as a picture (its frame is its crop). */
export const drawingTakesCrop = (m: SceneModel, vp: Viewport): boolean => {
  const view = vp.itemId || vp.scheduleId ? undefined : m.views[vp.viewId];
  return !!view && !view.itemId && !(view.kind === '3d' && vp.picture);
};

/** The paper box of a ring. */
const ringBox = (ring: readonly Vec2[]): PaperRect => {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of ring) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
};

/**
 * The frame a drawing is emitted into and the drawing point at its corner. A
 * cropped section or elevation is emitted into its crop's box, so the storey
 * names written at the frame's left edge stay inside the crop. A plan and a 3D
 * view write nothing at their frame and keep the stored one, whose middle a 3D
 * view is centred on. The content lands on the same paper either way.
 */
export const emittedFrame = (m: SceneModel, view: View, vp: Viewport, origin: Vec2 | null): { rect: PaperRect; origin: Vec2 | null } => {
  const rect = vp.sheetRect;
  if (!origin || view.kind === 'plan' || view.kind === '3d' || !vp.clip || vp.clip.outer.length < 3) return { rect, origin };
  const scale = viewScaleOf(view, m);
  const box = ringBox(vp.clip.outer.map((p) => placeModelPointOnPaper(p, origin, scale, rect)));
  return { rect: box, origin: [origin[0] + (box.x - rect.x) * scale, origin[1] + (box.y - rect.y) * scale] };
};

/**
 * The frame a drawing takes on its sheet (paper mm, y up): its crop's box when
 * it has one, a schedule's live frame, else the placed rectangle.
 */
export const drawingFrameRect = (m: SceneModel, vp: Viewport): PaperRect => {
  if (vp.scheduleId) return scheduleDrawingRect(m, vp);
  const view = vp.clip && vp.clip.outer.length >= 3 && drawingTakesCrop(m, vp) ? m.views[vp.viewId] : undefined;
  const origin = view ? storedOrigin(m, view, vp) : null;
  if (!view || !origin) return vp.sheetRect;
  const scale = viewScaleOf(view, m);
  return ringBox(vp.clip!.outer.map((p) => placeModelPointOnPaper(p, origin, scale, vp.sheetRect)));
};

// --- Dragging a frame --------------------------------------------------------

/** The smallest side a picture's frame is dragged to, paper mm. */
const MIN_FRAME = 10;

/**
 * A drawing's frame as the edge and corner handles edit it: the crop of a
 * cropped or croppable drawing, in the drawing's mm, or a picture's rectangle,
 * in paper mm, which stays a rectangle.
 */
export interface FrameEdit {
  ring: Vec2[];
  /** Ring mm per paper mm. */
  scale: number;
  toRing: (paper: Vec2) => Vec2;
  toPaper: (p: Vec2) => Vec2;
  picture: boolean;
}

/** {@link FrameEdit} of a placed view; null for one whose frame takes no edit. `m` is a settled model. */
export const frameEditOf = (m: SceneModel, view: View, vp: Viewport): FrameEdit | null => {
  const r = vp.sheetRect;
  if (pictureViewOf(m, vp)) {
    const same = (p: Vec2): Vec2 => p;
    return { ring: [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]], scale: 1, toRing: same, toPaper: same, picture: true };
  }
  const origin = drawingTakesCrop(m, vp) ? drawingOrigin(m, view, vp) : null;
  if (!origin) return null;
  const scale = viewScaleOf(view, m);
  const toRing = (p: Vec2): Vec2 => [origin[0] + (p[0] - r.x) * scale, origin[1] + (p[1] - r.y) * scale];
  const ring = vp.clip && vp.clip.outer.length >= 3 ? vp.clip.outer : ([[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]] as Vec2[]).map(toRing);
  return { ring, scale, toRing, toPaper: (p) => placeModelPointOnPaper(p, origin, scale, r), picture: false };
};

/** A picture's rectangle with one edge or corner moved by `d` (ring order: bottom, right, top, left edge). */
export const movedPictureRing = (ring: readonly Vec2[], kind: 'edge' | 'vertex', index: number, d: Vec2): Vec2[] => {
  let [x0, y0, x1, y1] = [ring[0][0], ring[0][1], ring[2][0], ring[2][1]];
  const left = kind === 'edge' ? index === 3 : index === 0 || index === 3;
  const right = kind === 'edge' ? index === 1 : index === 1 || index === 2;
  const bottom = kind === 'edge' ? index === 0 : index <= 1;
  const top = kind === 'edge' ? index === 2 : index >= 2;
  if (left) x0 = Math.min(x0 + d[0], x1 - MIN_FRAME);
  if (right) x1 = Math.max(x1 + d[0], x0 + MIN_FRAME);
  if (bottom) y0 = Math.min(y0 + d[1], y1 - MIN_FRAME);
  if (top) y1 = Math.max(y1 + d[1], y0 + MIN_FRAME);
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
};

/** The frame rectangle of an edited picture ring. */
export const ringFrame = ringBox;

// --- Keeping placed drawings still ------------------------------------------

/** Tables an edit may change without changing where an unpinned drawing's content sits. */
const NOT_CONTENT: ReadonlySet<string> = new Set([
  'sheets', 'sheetOrder', 'sheetGroups', 'views', 'viewFolders', 'viewPresets', 'layerPresets', 'docSettings', 'issueSets',
  'projectInfo', 'schedules', 'textures', 'pictures', 'materials', 'parameters',
]);

const contentChanged = (a: SceneModel, b: SceneModel): boolean => {
  const x = a as unknown as Record<string, unknown>;
  const y = b as unknown as Record<string, unknown>;
  // By value: a full clone commit (the commit's own check) holds no table of the model before.
  return Object.keys(y).some((k) => !NOT_CONTENT.has(k) && !sameModelData(x[k], y[k]));
};

/** The same place of the building in a moved or turned line's coordinates, and whether across now runs the other way. */
const followLine = (was: SectionLine, now: SectionLine, center: Vec2): { center: Vec2; flip: boolean } | null => {
  const a = sectionPlaneOf(was);
  const b = sectionPlaneOf(now);
  if (!a || !b) return null;
  const x = a.origin[0] + a.h[0] * center[0] - b.origin[0];
  const y = a.origin[1] + a.h[1] * center[0] - b.origin[1];
  return { center: [x * b.h[0] + y * b.h[1], center[1]], flip: a.h[0] * b.h[0] + a.h[1] * b.h[1] < 0 };
};

const sameLine = (a: SectionLine, b: SectionLine): boolean =>
  a === b || (a.side === b.side && a.a[0] === b.a[0] && a.a[1] === b.a[1] && a.b[0] === b.b[0] && a.b[1] === b.b[1]);

/**
 * The commit pass that keeps placed drawings still on their sheets. On the
 * first edit of the model's content, a drawing with no centre point stores the
 * one it had (`before` is the model the edit started from). A drawing of a
 * section line that moved stays on the part of the building it showed.
 */
export const pinDrawingsW = (before: SceneModel, w: Writes): void => {
  const m = w.model;
  const linesChanged = m.sectionLines !== before.sectionLines;
  let changed: boolean | undefined;
  for (const sheet of Object.values(m.sheets)) {
    const next: Record<Id, Viewport> = {};
    for (const vp of Object.values(sheet.viewports)) {
      const view = vp.itemId || vp.scheduleId ? undefined : m.views[vp.viewId];
      if (!view || view.itemId || view.kind === '3d') continue;
      let at = vp;
      if (!vp.center) {
        const old = before.sheets[sheet.id]?.viewports[vp.id];
        const oldView = before.views[vp.viewId];
        if (!old || !oldView || !(changed ??= contentChanged(before, m))) continue;
        const center = drawingCenter(before, oldView, old);
        if (!center) continue;
        at = { ...vp, center };
      }
      const was = linesChanged && view.sectionLineId ? before.sectionLines[view.sectionLineId] : undefined;
      const now = was && m.sectionLines[was.id];
      const moved = was && now && !sameLine(was, now) ? followLine(was, now, at.center!) : null;
      if (moved) {
        const from = at.center![0];
        const follow = (p: Vec2): Vec2 => [moved.center[0] + (moved.flip ? from - p[0] : p[0] - from), p[1]];
        at = { ...at, center: moved.center, ...(at.clip ? { clip: { outer: at.clip.outer.map(follow), holes: at.clip.holes.map((r) => r.map(follow)) } } : {}) };
      }
      if (at !== vp) next[vp.id] = at;
    }
    if (Object.keys(next).length) w.put('sheets', sheet.id, { ...sheet, viewports: { ...sheet.viewports, ...next } } as Sheet);
  }
};
