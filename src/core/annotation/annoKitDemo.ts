/**
 * The annotation kit demo (dev, `?demo=annotations`, v97): the rooms demo
 * plan with three windows, a door and a stair, a keynote list with keynote
 * tags and leaders, a note with a leader, element tags (every opening and
 * room tagged, a wall and the stair by hand), a legend, a revision cloud and
 * the keynote legend, plus a section through the plan carrying a hosted
 * keynote and a hosted cloud. Mutates the model; returns the new ids.
 */
import { LEVEL_0_ID, type Id, type SceneModel } from '../types';
import { makeId } from '../model';
import { insertRoomsDemo } from '../roomsDemo';
import { createOpening } from '../wall/openings';
import { createStair } from '../stair';
import { tagAllPoint, tagAllTargets } from './annoKit';

export const insertAnnoKitDemo = (m: SceneModel): { sectionLineId: Id; viewId: Id } => {
  const { wallIds } = insertRoomsDemo(m);
  const [south, , , , partition] = wallIds;
  createOpening(m, { wallId: south, segIndex: 0, distance: 1200, width: 1200, kind: 'window', sillHeight: 900 });
  createOpening(m, { wallId: south, segIndex: 0, distance: 3600, width: 1200, kind: 'window', sillHeight: 900 });
  createOpening(m, { wallId: south, segIndex: 0, distance: 7400, width: 1800, kind: 'window', sillHeight: 600 });
  createOpening(m, { wallId: partition, segIndex: 0, distance: 1400, width: 820, kind: 'door' });
  const stairId = createStair(m, { position: [7000, 600], rotation: Math.PI / 2, risers: 16, width: 900, going: 250, levelId: LEVEL_0_ID });

  // A fill on the outer walls and a dashed partition, for the legend.
  const fill = Object.values(m.fills).find((f) => f.pattern !== 'solid') ?? Object.values(m.fills)[0];
  const dashed = Object.values(m.lineTypes).find((l) => l.segments.length > 0);
  for (const id of wallIds.slice(0, 4)) if (fill) m.walls[id].fillId = fill.id;
  if (dashed) m.walls[partition].lineTypeId = dashed.id;

  const kn = (code: string, text: string): Id => {
    const id = makeId('kn');
    m.keynotes = { ...(m.keynotes ?? {}), [id]: { id, code, text } };
    return id;
  };
  const k1 = kn('1', 'Paint finish to plasterboard');
  const k2 = kn('2', 'Timber skirting, 90 mm');
  kn('3', 'Waterproof membrane');

  const add = (a: SceneModel['annotations'][string]): Id => {
    m.annotations[a.id] = a;
    return a.id;
  };
  add({ id: makeId('keynote'), kind: 'keynote', keynoteId: k1, position: [1800, 3000], levelId: LEVEL_0_ID, leaders: [{ points: [[600, 3000], [100, 2500]] }] });
  add({ id: makeId('keynote'), kind: 'keynote', keynoteId: k2, position: [4200, 6200], levelId: LEVEL_0_ID, leaders: [{ points: [[4200, 6900]], end: 'dot' }] });
  add({
    id: makeId('text'),
    kind: 'text',
    text: 'Existing slab retained',
    position: [3000, -2200],
    levelId: LEVEL_0_ID,
    leaders: [{ points: [[3000, -900], [2400, 0]] }],
  });
  add({ id: makeId('etag'), kind: 'elementTag', target: { kind: 'wall', id: wallIds[1] }, position: [11200, 5200], levelId: LEVEL_0_ID, leaders: [{ points: [[10100, 5200]] }] });
  add({ id: makeId('etag'), kind: 'elementTag', target: { kind: 'stair', id: stairId }, position: [8600, 2600], levelId: LEVEL_0_ID });
  for (const t of tagAllTargets(m, LEVEL_0_ID)) {
    const at = tagAllPoint(m, t, 100);
    if (at) add({ id: makeId('etag'), kind: 'elementTag', target: t, position: at, levelId: LEVEL_0_ID });
  }
  add({ id: makeId('legend'), kind: 'legend', position: [11000, 3000], levelId: LEVEL_0_ID });
  add({
    id: makeId('cloud'),
    kind: 'revisionCloud',
    points: [[6300, 300], [9700, 300], [9700, 4400], [6300, 4400]],
    revision: 'B',
    position: [10200, 4900],
    levelId: LEVEL_0_ID,
  });
  add({ id: makeId('sched'), kind: 'schedule', position: [11000, -1000], title: 'Keynotes', table: 'keynotes' });

  // A section across the plan, looking north, with a hosted keynote and cloud.
  const sectionLineId = makeId('secline');
  const viewId = makeId('view');
  m.views[viewId] = { id: viewId, name: 'Section A', kind: 'section', scale: 50, sectionLineId };
  m.sectionLines[sectionLineId] = { id: sectionLineId, name: 'Section A', a: [-1000, 2000], b: [11000, 2000], side: 1, viewId };
  add({ id: makeId('keynote'), kind: 'keynote', keynoteId: k1, position: [3500, 3600], hostViewId: viewId, leaders: [{ points: [[2400, 2000]] }] });
  add({ id: makeId('cloud'), kind: 'revisionCloud', points: [[7000, 200], [10800, 200], [10800, 2600], [7000, 2600]], revision: 'B', position: [11300, 3100], hostViewId: viewId });
  return { sectionLineId, viewId };
};
