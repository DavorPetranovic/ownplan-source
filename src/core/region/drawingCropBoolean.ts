/**
 * Apply a 2D region boolean (Add area / Subtract area) to a drawing's crop on
 * a sheet (`Viewport.clip`: an outer ring plus holes, stored in **model**
 * coordinates so it tracks the model through view-scale changes).
 *
 * The base is the crop when set, else the drawing's frame mapped into model
 * space (`viewportBoundaryModelRing`), so a never-cropped drawing can be
 * carved too. The cutter arrives in model coordinates: the sheet converts each
 * drawn paper point through the drawing's placement (`drawingPaperToModel`)
 * before it reaches the draw command, so no scale is applied here. The views
 * of the model take a crop (`drawingTakesCrop`). A crop holds one outer ring and its
 * holes: a result that splits into pieces is refused (`oneRing`), the model
 * left untouched.
 */
import { type SceneModel, type Id } from '../types';
import { type Vec2 } from '../geometry/vec2';
import { unionRegion, subtractRegion, type Ring } from '../geometry/regionBoolean';
import { viewportBoundaryModelRing } from '../layout/drawings';
import { drawingCenter } from '../layout/drawingPlacement';
import { type RegionBooleanOp, type RegionBooleanOutcome } from './types';

const copy = (r: Ring): Vec2[] => r.map((p): Vec2 => [p[0], p[1]]);

export const applyDrawingCropBoolean = (
  m: SceneModel,
  sheetId: Id,
  viewportId: Id,
  op: RegionBooleanOp,
  cutter: Ring,
): RegionBooleanOutcome => {
  const vp = m.sheets[sheetId]?.viewports[viewportId];
  const view = vp ? m.views[vp.viewId] : undefined;
  const outer = vp && view ? viewportBoundaryModelRing(m, view, vp) : null;
  if (!vp || !outer || outer.length < 3) return { ok: false, reason: 'degenerate', createdIds: [] };
  const base = [{ outer, holes: vp.clip?.holes ?? [] }];
  const res = op === 'add' ? unionRegion(base, cutter) : subtractRegion(base, cutter);
  if (!res.ok) return { ok: false, reason: res.reason, createdIds: [] };
  if (res.pieces.length !== 1) return { ok: false, reason: 'oneRing', createdIds: [] };
  const center = view && drawingCenter(m, view, vp);
  if (center) vp.center = center;
  vp.clip = { outer: copy(res.pieces[0].outer), holes: res.pieces[0].holes.map(copy) };
  return { ok: true, createdIds: [] };
};
