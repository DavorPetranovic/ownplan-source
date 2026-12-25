import './ui/indexedDBStub'; // must load before @state/store
/**
 * Weekly review 2026-11-28, rooms and tags: room areas after a wall is
 * deleted, one mark rule for the plan tag and the schedule, the wall type mark
 * on a wall tag, annotations pasted to another storey, and tags that travel
 * with the element they name.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  LEVEL_0_ID,
  emptyModel,
  emptySelectionRefs,
  createWall,
  createOpening,
  createStructuralMember,
  createRoof,
  createRoom,
  collectClipboard,
  cloneInto,
  cloneAndTransform,
  elementTagText,
  openingDocRows,
  openingMarks,
  resolveRoomBoundary,
  roomAreaMm2,
  roomAreaText,
  roomConflict,
  roomScheduleColumns,
  roomScheduleRows,
  roomTagLines,
  annotationPrintSet,
  tagAllTargets,
  transformSelection,
  type Annotation,
  type ElementTagAnno,
  type Id,
  type Level,
  type Room,
  type SceneModel,
  type View,
} from '@core/index';
import { useStore } from '@state/store';

type Vec2 = [number, number];

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

/** An 8 x 3 m box of 200 mm walls with a divider at x = 4000. */
const dividedBox = (): { m: SceneModel; divider: Id; south: Id; walls: Id[] } => {
  const m = emptyModel();
  const c: Vec2[] = [[0, 0], [8000, 0], [8000, 3000], [0, 3000]];
  const walls = c.map((p, i) => createWall(m, [p, c[(i + 1) % 4]], `W${i}`, { thickness: 200 }));
  const divider = createWall(m, [[4000, 0], [4000, 3000]], 'Divider', { thickness: 200 });
  return { m, divider, south: walls[0], walls };
};

const load = (m: SceneModel): void => useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, history: { past: [], future: [] } });

const placeRoom = (p: Vec2): Id => {
  s().startRoomTool();
  const id = s().clickRoomTool(p)!;
  s().cancelRoomTool();
  return id;
};
const room = (id: Id): Room => s().model.rooms![id];

const tag = (m: SceneModel, id: Id, kind: ElementTagAnno['target']['kind'], target: Id, position: Vec2, extra: Partial<ElementTagAnno> = {}): Id => {
  m.annotations[id] = { id, kind: 'elementTag', target: { kind, id: target }, position, levelId: LEVEL_0_ID, ...extra } as ElementTagAnno;
  return id;
};

describe('A: room areas after a wall is deleted', () => {
  it('two rooms in one region: the conflict shows and the area counts once', () => {
    const { m, divider } = dividedBox();
    load(m);
    const a = placeRoom([2000, 1500]);
    const b = placeRoom([6000, 1500]);
    expect(roomScheduleRows(s().model).map((r) => r.areaMm2 / 1e6)).toEqual([expect.closeTo(10.64, 6), expect.closeTo(10.64, 6)]);
    expect(roomConflict(s().model, room(a))).toBeNull();
    s().deleteWall(divider);
    const model = s().model;
    // Each still resolves to the merged outline (the fill and selection draw it).
    expect(roomAreaMm2(model, room(b))).toBeCloseTo(21.84e6, 0);
    const rows = roomScheduleRows(model);
    expect(rows.reduce((t, r) => t + r.areaMm2, 0)).toBeCloseTo(21.84e6, 0);
    expect(rows.map((r) => r.note)).toEqual(['shared region', 'shared region']);
    expect(rows.map((r) => r.area)).toEqual(['21.84 m2', '']);
    expect(roomTagLines(model, room(a))).toEqual(['Room', '1', '21.84 m2', 'shared region']);
    expect(roomTagLines(model, room(b))).toEqual(['Room', '2', 'shared region']);
    expect(roomAreaText(model, room(b))).toBe('');
    // Undo: the wall is back, so is each area.
    s().undo();
    expect(roomConflict(s().model, room(a))).toBeNull();
    expect(roomScheduleRows(s().model).map((r) => r.area)).toEqual(['10.64 m2', '10.64 m2']);
  });

  it('the printed schedule and tags carry the note; a clean plan prints no Note column', () => {
    const { m, divider } = dividedBox();
    load(m);
    placeRoom([2000, 1500]);
    placeRoom([6000, 1500]);
    const withTable = (): SceneModel => ({
      ...s().model,
      annotations: { ...s().model.annotations, sch: { id: 'sch', kind: 'schedule', table: 'rooms', position: [0, -5000] } as Annotation },
    });
    const texts = (x: SceneModel): string[] => annotationPrintSet(x, { id: 'v', name: 'Plan', kind: 'plan', levelId: LEVEL_0_ID, scale: 100 } as View, LEVEL_0_ID).texts.map((t) => t.text);
    expect(texts(withTable())).not.toContain('Note');
    expect(roomScheduleColumns(roomScheduleRows(s().model)).map((c) => c.label)).not.toContain('Note');
    s().deleteWall(divider);
    const after = texts(withTable());
    expect(after).toContain('Note');
    expect(after.filter((t) => t === 'shared region')).toHaveLength(4); // two tags, two rows
    expect(after.filter((t) => t === '21.84 m2')).toHaveLength(2); // one tag, one row
  });

  it('a room whose enclosure opens keeps its last outline and reads "not enclosed"', () => {
    const { m, divider, south } = dividedBox();
    load(m);
    const a = placeRoom([2000, 1500]);
    s().deleteWall(divider);
    expect(roomAreaMm2(s().model, room(a))).toBeCloseTo(21.84e6, 0);
    s().deleteWall(south);
    expect(resolveRoomBoundary(s().model, room(a)).source).toBe('kept');
    expect(roomAreaMm2(s().model, room(a))).toBeCloseTo(21.84e6, 0);
    expect(roomTagLines(s().model, room(a))).toEqual(['Room', '1', '21.84 m2', 'not enclosed']);
    expect(roomScheduleRows(s().model)[0]).toMatchObject({ area: '21.84 m2', note: 'not enclosed' });
    // One undo step: the wall and the stored outline go back together.
    s().undo();
    expect(resolveRoomBoundary(s().model, room(a)).source).toBe('walls');
    expect(room(a).boundary.every((p) => p[0] < 4000)).toBe(true);
  });

  it('two rooms that shared a region keep counting it once after it opens', () => {
    const { m, divider, south } = dividedBox();
    load(m);
    placeRoom([2000, 1500]);
    placeRoom([6000, 1500]);
    s().deleteWall(divider);
    s().deleteWall(south);
    const rows = roomScheduleRows(s().model);
    expect(rows.reduce((t, r) => t + r.areaMm2, 0)).toBeCloseTo(21.84e6, 0);
    expect(rows.map((r) => r.note)).toEqual(['not enclosed', 'shared region']);
  });

  it('an edit that leaves the walls alone, and a room moved with its walls, write no outline', () => {
    const { m, divider, walls } = dividedBox();
    load(m);
    const a = placeRoom([2000, 1500]);
    const rec = room(a);
    s().renameWall(divider, 'D2');
    expect(room(a)).toBe(rec);
    // The whole box slides: the outline travels with the walls, in the moved place.
    const refs = { ...emptySelectionRefs(), wallIds: [...walls, divider] };
    s().startSelectionMove(refs);
    s().setMoveBase([0, 0]);
    s().setMoveDelta('x', 50000);
    s().commitMove();
    expect(Math.min(...room(a).boundary.map((p) => p[0]))).toBeCloseTo(50100, 3);
  });

  it('a drawn room inside a wall-bound room is no conflict', () => {
    const { m } = dividedBox();
    load(m);
    const a = placeRoom([2000, 1500]);
    const m2 = structuredClone(s().model);
    const d = createRoom(m2, { boundary: [[500, 500], [3500, 500], [3500, 2500], [500, 2500]], name: 'Zone' });
    expect(roomConflict(m2, m2.rooms![a])).toBeNull();
    expect(roomConflict(m2, m2.rooms![d])).toBeNull();
  });
});

describe('B: one mark rule for the plan tag and the schedule', () => {
  const doors = () => {
    const m = emptyModel();
    const w = createWall(m, [[0, 0], [12000, 0]], 'W', { thickness: 200 });
    const door = (distance: number, width: number) => createOpening(m, { wallId: w, segIndex: 0, distance, width, kind: 'door' })!;
    return { m, w, ids: [door(500, 820), door(2000, 820), door(4000, 920)] };
  };
  const marksMatch = (m: SceneModel): void => {
    const rows = openingDocRows(m);
    for (const o of Object.values(m.openings ?? {})) {
      const row = rows.find((r) => r.openingIds.includes(o.id))!;
      expect(elementTagText(m, { kind: 'opening', id: o.id })).toBe(row.mark);
      expect(openingMarks(m)[o.id]).toBe(row.mark);
    }
  };

  it('remarks, frame and wall height give the tag the mark of its schedule row', () => {
    const { m, w, ids } = doors();
    m.openings![ids[1]].remarks = 'Fire rated';
    expect(ids.map((id) => openingMarks(m)[id])).toEqual(['D1', 'D2', 'D3']);
    marksMatch(m);
    m.openings![ids[0]].spec = { frame: 'Steel' };
    marksMatch(m);
    // A full-height head in a taller wall is another row.
    const w2 = createWall(m, [[0, 5000], [8000, 5000]], 'Tall', { thickness: 200 });
    m.walls[w2].height = 3600;
    m.openings![ids[0]].headHeight = undefined;
    const tall = createOpening(m, { wallId: w2, segIndex: 0, distance: 500, width: 920, kind: 'door' })!;
    delete m.openings![tall].headHeight;
    delete m.openings![ids[2]].headHeight;
    expect(openingMarks(m)[tall]).not.toBe(openingMarks(m)[ids[2]]);
    marksMatch(m);
    expect(w).toBeTruthy();
  });

  it('through the store: a remark, then a wall height, moves tag and row together', () => {
    const { m, w, ids } = doors();
    const w2 = createWall(m, [[0, 5000], [8000, 5000]], 'Other', { thickness: 200 });
    const far = createOpening(m, { wallId: w2, segIndex: 0, distance: 500, width: 920, kind: 'door' })!;
    for (const id of [...ids, far]) delete m.openings![id].headHeight;
    load(m);
    s().setOpeningScheduleData(ids[1], { remarks: 'Fire rated' });
    marksMatch(s().model);
    expect(openingMarks(s().model)[far]).toBe(openingMarks(s().model)[ids[2]]);
    s().setWallHeight(w2, 3600);
    expect(openingMarks(s().model)[far]).not.toBe(openingMarks(s().model)[ids[2]]);
    marksMatch(s().model);
    expect(w).toBeTruthy();
  });
});

describe('C: wall tag text and Tag all', () => {
  it('a wall with a wall type is tagged with the type mark', () => {
    const m = emptyModel();
    const w = createWall(m, [[0, 0], [4000, 0]], 'W', { thickness: 250 });
    m.walls[w].materialId = Object.keys(m.materials)[0];
    m.wallTypes = { wt: { id: 'wt', name: 'Brick veneer', mark: 'WT1', skins: [{ materialId: '', thickness: 110 } as never], core: [0, 0] } };
    m.walls[w].wallTypeId = 'wt';
    expect(elementTagText(m, { kind: 'wall', id: w })).toBe('WT1');
    m.tagTemplates = { wall: '{mark} {thickness}' };
    expect(elementTagText(m, { kind: 'wall', id: w })).toBe('WT1 110');
    delete m.tagTemplates;
    // A type with no mark falls back to the material.
    m.wallTypes.wt.mark = '';
    expect(elementTagText(m, { kind: 'wall', id: w })).toBe(Object.values(m.materials)[0].name);
  });

  it('Tag all leaves rooms out', () => {
    const { m } = dividedBox();
    load(m);
    placeRoom([2000, 1500]);
    expect(tagAllTargets(s().model, LEVEL_0_ID)).toEqual([]);
  });
});

describe('D: paste to another storey', () => {
  const storeys = (m: SceneModel): void => {
    m.levels.L1 = { id: 'L1', name: 'Level 1', elevation: 3000 } as Level;
  };

  it('notes, keynotes, clouds, spot levels, site marks and tags land on the target storey', () => {
    const m = emptyModel();
    storeys(m);
    const w = createWall(m, [[0, 0], [8000, 0]], 'W', { thickness: 200, levelId: LEVEL_0_ID });
    const o = createOpening(m, { wallId: w, segIndex: 0, distance: 1000, width: 900, kind: 'door' })!;
    const base = { levelId: LEVEL_0_ID };
    m.keynotes = { k: { id: 'k', code: '1', text: 'Brick' } };
    const add = (a: object): void => {
      m.annotations[(a as { id: Id }).id] = a as Annotation;
    };
    add({ id: 'text', kind: 'text', position: [0, 0], text: 'N', ...base });
    add({ id: 'key', kind: 'keynote', position: [0, 0], keynoteId: 'k', ...base });
    add({ id: 'cloud', kind: 'revisionCloud', position: [0, 0], points: [[0, 0], [1, 0], [1, 1]], revision: 'A', ...base });
    add({ id: 'spot', kind: 'spotLevel', position: [0, 0], ...base });
    add({ id: 'pit', kind: 'siteMark', mark: 'pit', points: [[0, 0]], ...base });
    add({ id: 'legend', kind: 'legend', position: [0, 0], ...base });
    // No storey = every storey: stays that way.
    add({ id: 'all', kind: 'text', position: [0, 0], text: 'ALL' });
    tag(m, 'wtag', 'wall', w, [4000, 0]);
    tag(m, 'otag', 'opening', o, [1400, 500]);
    const data = collectClipboard(m, { ...emptySelectionRefs(), wallIds: [w], annotationIds: Object.keys(m.annotations) }, LEVEL_0_ID);
    const before = new Set(Object.keys(m.annotations));
    const pasted = cloneInto(m, data, 'L1');
    const fresh = Object.values(m.annotations).filter((a) => !before.has(a.id));
    expect(fresh).toHaveLength(9);
    for (const a of fresh) {
      const lv = (a as { levelId?: Id }).levelId;
      if (a.kind === 'text' && a.text === 'ALL') expect(lv).toBeUndefined();
      else expect(lv, a.kind).toBe('L1');
    }
    const tags = fresh.filter((a): a is ElementTagAnno => a.kind === 'elementTag');
    const wall = pasted.wallIds[0];
    const opening = Object.values(m.openings!).find((x) => x.wallId === wall)!;
    expect(tags.map((t) => t.target)).toEqual([
      { kind: 'wall', id: wall },
      { kind: 'opening', id: opening.id },
    ]);
    expect(pasted.annotationIds).toHaveLength(9);
  });

  it('a tag copied without its element: kept on that storey, left out on another', () => {
    const m = emptyModel();
    storeys(m);
    const w = createWall(m, [[0, 0], [8000, 0]], 'W', { thickness: 200, levelId: LEVEL_0_ID });
    tag(m, 't', 'wall', w, [4000, 0]);
    const data = collectClipboard(m, { ...emptySelectionRefs(), annotationIds: ['t'] }, LEVEL_0_ID);
    const same = cloneInto(m, data, LEVEL_0_ID);
    expect((m.annotations[same.annotationIds[0]] as ElementTagAnno).target.id).toBe(w);
    expect(cloneInto(m, data, 'L1').annotationIds).toEqual([]);
  });

  it('a section note keeps its view, and a level marker the storey it follows', () => {
    const m = emptyModel();
    storeys(m);
    m.sectionLines.sl = { id: 'sl', name: 'A', a: [0, 0], b: [1, 0] } as never;
    m.views.v = { id: 'v', name: 'A', kind: 'section', sectionLineId: 'sl' } as never;
    m.annotations.mk = { id: 'mk', kind: 'levelMarker', hostViewId: 'v', position: [0, 0], levelId: LEVEL_0_ID } as Annotation;
    const data = collectClipboard(m, { ...emptySelectionRefs(), annotationIds: ['mk'] }, LEVEL_0_ID);
    const id = cloneInto(m, data, 'L1').annotationIds[0];
    expect((m.annotations[id] as { levelId?: Id }).levelId).toBe(LEVEL_0_ID);
  });

  it('Move + Copy of a tagged wall: the copy is tagged, once moved, with the copied wall', () => {
    const m = emptyModel();
    const w = createWall(m, [[0, 0], [8000, 0]], 'W', { thickness: 200 });
    tag(m, 't', 'wall', w, [4000, 300]);
    const pasted = cloneAndTransform(m, { ...emptySelectionRefs(), wallIds: [w], annotationIds: ['t'] }, { kind: 'translate', dx: 0, dy: 5000 }, LEVEL_0_ID);
    const copy = m.annotations[pasted.annotationIds[0]] as ElementTagAnno;
    expect(copy.target.id).toBe(pasted.wallIds[0]);
    expect(copy.position).toEqual([4000, 5300]);
    expect((m.annotations.t as ElementTagAnno).position).toEqual([4000, 300]);
  });
});

describe('E: tags move with the element they name', () => {
  const pos = (m: SceneModel, id: Id): Vec2 => (m.annotations[id] as ElementTagAnno).position as Vec2;

  it('a selection move carries the tags of its walls, their openings and the rooms they bound', () => {
    const { m, walls, divider } = dividedBox();
    load(m);
    const r = placeRoom([2000, 1500]);
    const m2 = structuredClone(s().model);
    const o = createOpening(m2, { wallId: walls[0], segIndex: 0, distance: 1000, width: 900, kind: 'window' })!;
    tag(m2, 'tw', 'wall', walls[0], [4000, -300], { leaders: [{ points: [[4000, 0]] }] });
    tag(m2, 'to', 'opening', o, [1400, -600]);
    tag(m2, 'tr', 'room', r, [2000, 900]);
    tag(m2, 'sec', 'wall', walls[0], [10, 20], { hostViewId: 'v' });
    load(m2);
    s().startSelectionMove({ ...emptySelectionRefs(), wallIds: [...walls, divider] });
    s().setMoveBase([0, 0]);
    s().setMoveDelta('x', 50000);
    s().commitMove();
    const after = s().model;
    expect(pos(after, 'tw')).toEqual([54000, -300]);
    expect((after.annotations.tw as ElementTagAnno).leaders![0].points[0]).toEqual([54000, 0]);
    expect(pos(after, 'to')).toEqual([51400, -600]);
    expect(pos(after, 'tr')).toEqual([52000, 900]);
    // A tag in a section view lives in that view's plane.
    expect(pos(after, 'sec')).toEqual([10, 20]);
    expect(s().history.past).toHaveLength(1);
    s().undo();
    expect(pos(s().model, 'tw')).toEqual([4000, -300]);
  });

  it('a tag that is itself selected moves once; a tag of another wall stays; rotation turns it', () => {
    const m = emptyModel();
    const a = createWall(m, [[0, 0], [4000, 0]], 'A', { thickness: 200 });
    const b = createWall(m, [[0, 5000], [4000, 5000]], 'B', { thickness: 200 });
    tag(m, 'ta', 'wall', a, [2000, 300]);
    tag(m, 'tb', 'wall', b, [2000, 5300]);
    transformSelection(m, { ...emptySelectionRefs(), wallIds: [a], annotationIds: ['ta'] }, { kind: 'translate', dx: 100, dy: 0 });
    expect(pos(m, 'ta')).toEqual([2100, 300]);
    expect(pos(m, 'tb')).toEqual([2000, 5300]);
    transformSelection(m, { ...emptySelectionRefs(), wallIds: [b] }, { kind: 'rotate', pivot: [0, 5000], deg: 90 });
    expect(pos(m, 'tb')[0]).toBeCloseTo(-300, 6);
    expect(pos(m, 'tb')[1]).toBeCloseTo(7000, 6);
  });

  it('Move of a single room, roof, column and door carries its tag, in one undo step', () => {
    const { m, walls } = dividedBox();
    const o = createOpening(m, { wallId: walls[0], segIndex: 0, distance: 1000, width: 900, kind: 'door' })!;
    const col = createStructuralMember(m, { kind: 'column', position: [20000, 0] });
    const roof = createRoof(m, { footprint: [[30000, 0], [34000, 0], [34000, 3000], [30000, 3000]] });
    const rm = createRoom(m, { boundary: [[40000, 0], [43000, 0], [43000, 3000], [40000, 3000]] });
    tag(m, 'to', 'opening', o, [1450, 500]);
    tag(m, 'tc', 'structural', col, [20000, 500]);
    tag(m, 'tf', 'roof', roof, [32000, 1500]);
    tag(m, 'tr', 'room', rm, [41500, 1500]);
    load(m);
    const move = (start: () => void, dx: number): void => {
      const n = s().history.past.length;
      start();
      s().setMoveBase([0, 0]);
      s().setMoveDelta('x', dx);
      s().commitMove();
      expect(s().history.past).toHaveLength(n + 1);
    };
    move(() => s().startMoveRoom(rm), 700);
    expect(pos(s().model, 'tr')).toEqual([42200, 1500]);
    move(() => s().startMoveStructural(col), 700);
    expect(pos(s().model, 'tc')).toEqual([20700, 500]);
    move(() => s().startMoveRoof(roof), 700);
    expect(pos(s().model, 'tf')).toEqual([32700, 1500]);
    move(() => s().startMoveOpening(o), 600);
    expect(pos(s().model, 'to')).toEqual([2050, 500]);
  });
});
