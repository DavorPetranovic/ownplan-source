/**
 * The frames of drawings on a sheet (v129), part of the documentation slice
 * (doc.ts): placing a 2D drawing, fitting a frame to what it prints, and the
 * picture a 3D view prints as.
 */
import {
  makeId,
  docOps,
  viewOf,
  PAPER_SIZES_MM,
  effectiveSheetSize,
  freeDrawingRect,
  dropRectAt,
  drawingFrameRect,
  fitItemDrawing,
  fitDrawing,
  setDrawingPictures,
  clearDrawingPicture,
  isHostActiveOf,
  type Id,
  type SceneModel,
  type TakenPicture,
} from '@core/index';
import type { StoreGet } from './types';

export interface DrawingFrameSlice {
  /**
   * Place a whole 2D drawing on a sheet (A4): at `rect`, lined up with a plan
   * drawing (`alignWith`), or in the first free spot. Returns the drawing id.
   */
  placeItemDrawing: (
    sheetId: Id,
    itemId: Id,
    opts?: { rect?: { x: number; y: number; w: number; h: number }; alignWith?: Id; scale?: number },
  ) => Id | null;
  /** Size a drawing's frame to what it prints now, centred, in place and without its crop. One undo step. */
  fitDrawingFrame: (sheetId: Id, viewportId: Id) => boolean;
  /** Print 3D views as these pictures, just taken of them (v129; render/picture takes them). One undo step; returns how many took theirs. */
  setDrawingPictures: (taken: readonly TakenPicture[]) => number;
  /** Print a 3D view as lines again; its picture goes too. */
  clearDrawingPicture: (sheetId: Id, viewportId: Id) => boolean;
}

interface Deps {
  get: StoreGet;
  /** One op on the documentation, refused ops leaving no undo step (doc.ts). */
  tryCommit: <T>(label: string, op: (m: SceneModel) => T) => T;
  /** The same on the model while another item is open. */
  commitHost: <T>(label: string, op: (m: SceneModel) => T) => T;
}

export const drawingFrameActions = ({ get, tryCommit, commitHost }: Deps): DrawingFrameSlice => ({
  placeItemDrawing: (sheetId, itemId, opts = {}) => {
    const s = get();
    const sheet = s.model.sheets[sheetId];
    const src = s.itemsForRender()[itemId];
    if (!sheet || !src) return null;
    const page = PAPER_SIZES_MM[effectiveSheetSize(sheet, s.mastersForRender())];
    const scale = opts.scale ?? 100;
    const { size, center } = fitItemDrawing(src, scale, page);
    const rect = opts.rect ?? freeDrawingRect(Object.values(sheet.viewports).map((o) => drawingFrameRect(s.model, o)), size, page);
    const id = makeId('vp');
    return tryCommit('doc.placeItemDrawing', (m) =>
      docOps.placeItemDrawing(m, sheetId, id, itemId, rect, { alignWith: opts.alignWith, scale, center }),
    )
      ? id
      : null;
  },
  fitDrawingFrame: (sheetId, viewportId) => {
    const s = get();
    const sheet = s.model.sheets[sheetId];
    const vp = sheet?.viewports[viewportId];
    if (!sheet || !vp || vp.scheduleId || vp.alignWith) return false;
    const page = PAPER_SIZES_MM[effectiveSheetSize(sheet, s.mastersForRender())];
    const items = s.itemsForRender();
    const view = viewOf(s, vp.viewId);
    const src = vp.itemId ? items[vp.itemId] : undefined;
    const fit = src ? fitItemDrawing(src, vp.scale ?? 100, page) : view ? fitDrawing(s.model, view, page, items) : null;
    if (!fit) return false;
    const f = drawingFrameRect(s.model, vp);
    const sheetRect = dropRectAt([f.x + f.w / 2, f.y + f.h / 2], fit.size, page);
    return tryCommit('doc.fitDrawingFrame', (m) => {
      const d = m.sheets[sheetId]?.viewports[viewportId];
      if (!d) return false;
      d.sheetRect = sheetRect;
      if (fit.center) d.center = fit.center;
      delete d.clip;
      // The 2D drawings lined up with it keep its frame.
      for (const o of Object.values(m.sheets[sheetId].viewports)) if (o.alignWith === viewportId) o.sheetRect = { ...sheetRect };
      return true;
    });
  },
  // Taking it takes a while: the user may have opened an item meanwhile, and it stays open.
  setDrawingPictures: (taken) => {
    const op = (m: SceneModel): number | false => setDrawingPictures(m, taken);
    return (isHostActiveOf(get()) ? tryCommit('doc.setDrawingPictures', op) : commitHost('doc.setDrawingPictures', op)) || 0;
  },
  clearDrawingPicture: (sheetId, viewportId) =>
    tryCommit('doc.clearDrawingPicture', (m) => clearDrawingPicture(m, sheetId, viewportId)),
});
