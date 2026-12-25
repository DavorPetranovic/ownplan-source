/**
 * Sheet references (gap G19): where a view is placed in the sheet set, so a
 * section or elevation marker on a plan can say "2/A-201" (drawing 2 on sheet
 * A-201). The first placement in book order wins when a view sits on several
 * sheets. Read from the stored numbers, so a reference never moves when an
 * unrelated drawing is deleted.
 */
import type { Id, SceneModel } from '../types';
import { drawingNumberOf, sheetNumberOf, sheetsInBookOrder } from '../doc/numbering';

export interface DrawingRef {
  sheetId: Id;
  viewportId: Id;
  /** The drawing's number on its sheet. */
  drawing: string;
  /** The sheet's number. */
  sheet: string;
}

/** Where `viewId` is placed (first sheet in book order), or null when it is on no sheet. */
export const placedDrawingRef = (m: SceneModel, viewId: Id): DrawingRef | null => {
  if (!viewId) return null;
  for (const sheet of sheetsInBookOrder(m)) {
    for (const vp of Object.values(sheet.viewports)) {
      if (vp.itemId || vp.viewId !== viewId) continue;
      return { sheetId: sheet.id, viewportId: vp.id, drawing: drawingNumberOf(sheet, vp.id), sheet: sheetNumberOf(m, sheet) };
    }
  }
  return null;
};

/** The reference a marker head prints: drawing number over sheet number, written "2/A-201". */
export const drawingRefLabel = (r: Pick<DrawingRef, 'drawing' | 'sheet'>): string => `${r.drawing}/${r.sheet}`;

/** The printed reference of the view a marker drives, or null when that view is on no sheet. */
export const viewRefLabel = (m: SceneModel, viewId: Id): string | null => {
  const r = placedDrawingRef(m, viewId);
  return r ? drawingRefLabel(r) : null;
};
