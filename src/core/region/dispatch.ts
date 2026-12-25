/**
 * The one entry point the UI calls to apply an Add area / Subtract area gesture:
 * `applyRegionBoolean(model, target, op, cutter)` fans out on the target's kind to
 * the matching mapper, each of which reads the target's base rings, runs the pure
 * `regionBoolean` core, and writes the result back (largest piece in place, extras
 * → siblings). A rejected gesture leaves the model untouched (`ok: false`).
 */
import { type SceneModel } from '../types';
import { type Ring } from '../geometry/regionBoolean';
import { type RegionBooleanOp, type RegionBooleanOutcome, type RegionTarget } from './types';
import { applyExtrusionBoolean } from './extrusionBoolean';
import { applyFilledRegionBoolean } from './filledRegionBoolean';
import { applyTerrainBoolean, applyTerrainRegionBoolean } from './terrainBoolean';
import { applyTextBoxBoolean } from './textBoxBoolean';
import { applyColumnBoolean } from './columnBoolean';
import { applyPlanRegionBoolean } from './planRegionBoolean';
import { applyRoomBoolean } from './roomBoolean';
import { applyPlantingAreaBoolean } from './plantingAreaBoolean';
import { applyReferenceCropBoolean } from './referenceCropBoolean';
import { applyDrawingCropBoolean } from './drawingCropBoolean';

export const applyRegionBoolean = (
  m: SceneModel,
  target: RegionTarget,
  op: RegionBooleanOp,
  cutter: Ring,
): RegionBooleanOutcome => {
  switch (target.kind) {
    case 'extrusion':
      return applyExtrusionBoolean(m, target.id, op, cutter);
    case 'filledRegion':
      return applyFilledRegionBoolean(m, target.id, op, cutter);
    case 'terrain':
      return applyTerrainBoolean(m, target.id, op, cutter);
    case 'terrainRegion':
      return applyTerrainRegionBoolean(m, target.terrainId, target.id, op, cutter);
    case 'textBox':
      return applyTextBoxBoolean(m, target.id, op, cutter);
    case 'column':
      return applyColumnBoolean(m, target.id, op, cutter);
    case 'planRegion':
      return applyPlanRegionBoolean(m, target.id, op, cutter);
    case 'room':
      return applyRoomBoolean(m, target.id, op, cutter);
    case 'plantingArea':
      return applyPlantingAreaBoolean(m, target.id, op, cutter);
    case 'referenceCrop':
      return applyReferenceCropBoolean(m, target.id, op, cutter, target.bounds);
    case 'drawingCrop':
      return applyDrawingCropBoolean(m, target.sheetId, target.viewportId, op, cutter);
  }
};
