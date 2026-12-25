/**
 * The building parts demo (dev, `?demo=parts`): the rooms demo plan under a
 * first floor, a ceiling over each placed room, a column in the open east
 * room, strip and pad footings generated from the walls and the column, an
 * entry ramp at 1:15, a reflected ceiling plan, a footing plan and a section
 * through the footings and ceilings. The curtain wall goes on the north wall
 * (`curtainWallId`) through the store, since its type is built there.
 * Mutates the model; returns the new ids.
 */
import { LEVEL_0_ID, type Id, type SceneModel } from './types';
import { makeId } from './model';
import { insertRoomsDemo } from './roomsDemo';
import { createStructuralMember } from './structural';
import { createCeilingFromRoom } from './parts/ceiling';
import { createRamp } from './parts/ramp';
import { syncFootings } from './parts/footing';

export const insertPartsDemo = (
  m: SceneModel,
): { ceilingIds: Id[]; rampId: Id; footingIds: Id[]; curtainWallId: Id; views: { ceiling: Id; footing: Id }; sectionLineId: Id } => {
  if (!Object.values(m.levels).some((l) => l.elevation === 3000)) {
    const id = makeId('level');
    m.levels[id] = { id, name: 'First floor', elevation: 3000 };
  }
  const { wallIds, roomIds } = insertRoomsDemo(m, LEVEL_0_ID);
  const ceilingIds = roomIds.map((r) => createCeilingFromRoom(m, r)).filter((id): id is Id => !!id);
  createStructuralMember(m, { kind: 'column', position: [8000, 2000], name: 'C1', levelId: LEVEL_0_ID });
  const footingIds = syncFootings(m, LEVEL_0_ID).created;
  const rampId = createRamp(m, {
    outline: [
      [10500, 500],
      [11700, 500],
      [11700, 6500],
      [10500, 6500],
    ],
    dir: [0, 1],
    from: -400,
    to: 0,
    name: 'Entry ramp',
  })!;
  const view = (name: string, partsPlan: 'ceiling' | 'footing'): Id => {
    const id = makeId('view');
    m.views[id] = { id, name, kind: 'plan', levelId: LEVEL_0_ID, scale: 100, partsPlan };
    return id;
  };
  const views = { ceiling: view('Reflected Ceiling Plan', 'ceiling'), footing: view('Footing Plan', 'footing') };
  const sectionLineId = makeId('secline');
  const viewId = makeId('view');
  m.views[viewId] = { id: viewId, name: 'Parts section', kind: 'section', scale: 50, sectionLineId };
  m.sectionLines[sectionLineId] = { id: sectionLineId, name: 'Parts section', a: [-1000, 3000], b: [12500, 3000], side: 1, viewId };
  // The north wall (the third wall of the rooms demo) takes the curtain wall.
  return { ceilingIds, rampId, footingIds, curtainWallId: wallIds[2], views, sectionLineId };
};
