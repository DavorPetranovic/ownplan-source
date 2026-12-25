/**
 * Read recorder fixture (incremental scale, stage 3 review fix): the medium
 * stress project with the derive inputs it does not carry, so the recorded
 * baselines of today's 2D and 3D consumers (tests/readRecorder.test.ts) see
 * them read. Medium has no wall types, no wall linked to a roof, no extrusion
 * height parameter and no wall thickness parameter, so on medium alone
 * wallSkinGeometry returns null for every wall and those inputs are never read.
 *
 * Added on a copy, deterministically:
 * - a three-skin wall type with materials on its skins, on every even wall;
 * - a wall thickness parameter on every odd wall (a plain wall: the type
 *   would override it);
 * - the medium roof as `topRoofId` on every wall;
 * - an extrusion height parameter on every even extrusion.
 */
import type { Id, SceneModel } from '@core/index';

export const RECORDER_WALL_TYPE = 'wt_recorder';
export const RECORDER_THICKNESS_PARAM = 'param_recorder_thickness';
export const RECORDER_HEIGHT_PARAM = 'param_recorder_height';

export const withRecorderInputs = (base: SceneModel): SceneModel => {
  const m = structuredClone(base);
  const materials = Object.keys(m.materials ?? {}).sort();
  const mat = (i: number): Id | undefined => materials[i % Math.max(1, materials.length)];
  m.wallTypes = {
    ...(m.wallTypes ?? {}),
    [RECORDER_WALL_TYPE]: {
      id: RECORDER_WALL_TYPE,
      name: 'Recorder cavity wall',
      mark: 'WT9',
      skins: [
        { name: 'Brick', thickness: 110, function: 'structure', materialId: mat(1) },
        { name: 'Cavity', thickness: 50, function: 'cavity' },
        { name: 'Block', thickness: 140, function: 'structure', materialId: mat(2) },
        { name: 'Plaster', thickness: 10, function: 'finish', materialId: mat(3) },
      ],
      core: [2, 2],
    },
  };
  m.parameters[RECORDER_THICKNESS_PARAM] = { id: RECORDER_THICKNESS_PARAM, name: 'Recorder wall thickness', value: 230, unit: 'mm' };
  m.parameters[RECORDER_HEIGHT_PARAM] = { id: RECORDER_HEIGHT_PARAM, name: 'Recorder slab height', value: 240, unit: 'mm' };
  const roofId = Object.keys(m.roofs ?? {}).sort()[0];
  Object.keys(m.walls).forEach((id, i) => {
    const w = m.walls[id];
    if (i % 2 === 0) w.wallTypeId = RECORDER_WALL_TYPE;
    else w.thicknessParameterId = RECORDER_THICKNESS_PARAM;
    if (roofId) w.topRoofId = roofId;
  });
  Object.keys(m.extrusions).forEach((id, i) => {
    if (i % 2 === 0) m.extrusions[id].heightParameterId = RECORDER_HEIGHT_PARAM;
  });
  return m;
};
