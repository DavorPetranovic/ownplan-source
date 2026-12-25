/**
 * Rooms (v85, gap G10): the element (create, patch, derived outline), the tag,
 * the room schedule, load normalisation, and printing through annoPrint into
 * both sheet emitters.
 */
import { describe, expect, it } from 'vitest';
import {
  emptyModel,
  createWall,
  createRoom,
  patchedRoom,
  resolveRoomBoundary,
  roomAreaMm2,
  roomTagLines,
  roomTagPoint,
  roomScheduleRows,
  nextRoomNumber,
  enclosedRegionAt,
  insertRoomsDemo,
  ROOMS_DEMO_FREE_POINT,
  makeId,
  serializeModel,
  deserializeModel,
  sheetToSvg,
  sheetsToPdf,
  LEVEL_0_ID,
  SCHEMA_VERSION,
  RENO_FILTER_AFTER_DEMO_ID,
  RENO_FILTER_DEMOLITION_ID,
  transformSelection,
  emptySelectionRefs,
  type SceneModel,
  type View,
  type Id,
} from '../src/core/index';
import { annotationPrintSet } from '../src/core/export/annoPrint';

type Vec2 = [number, number];

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

/** A 4 x 3 m box of 200 mm walls; returns the model and the wall ids. */
const box = (): { m: SceneModel; walls: Id[] } => {
  const m = emptyModel();
  const c = rect(0, 0, 4000, 3000);
  const walls = c.map((p, i) => createWall(m, [p, c[(i + 1) % 4]], `W${i}`, { thickness: 200 }));
  return { m, walls };
};

/** A wall-bound room placed at (2000, 1500) in the box. */
const boundRoom = (m: SceneModel): Id => {
  const r = enclosedRegionAt(m, LEVEL_0_ID, [2000, 1500]);
  if (!r.ok) throw new Error(r.reason);
  return createRoom(m, { boundary: r.outer, holes: r.holes, seed: [2000, 1500], name: 'Living' });
};

describe('room element', () => {
  it('creates a numbered room with a CCW outline; refuses an empty outline', () => {
    const m = emptyModel();
    const id = createRoom(m, { boundary: [...rect(0, 0, 3000, 2000)].reverse() });
    const r = m.rooms![id];
    expect(r.name).toBe('Room');
    expect(r.number).toBe('1');
    expect(r.seed).toBeUndefined();
    expect(roomAreaMm2(m, r)).toBeCloseTo(6e6, 0);
    expect(createRoom(m, { boundary: rect(5000, 0, 6000, 1000) })).toBeTruthy();
    expect(nextRoomNumber(m)).toBe('3');
    expect(() => createRoom(m, { boundary: [[0, 0], [1000, 0], [2000, 0]] })).toThrow();
  });

  it('a wall-bound room follows its walls; a drawn room keeps its outline', () => {
    const { m } = box();
    const id = boundRoom(m);
    const drawn = createRoom(m, { boundary: rect(500, 500, 1500, 1500) });
    expect(resolveRoomBoundary(m, m.rooms![id]).source).toBe('walls');
    expect(roomAreaMm2(m, m.rooms![id])).toBeCloseTo(3800 * 2800, 0);
    // Thicker walls on a fresh model (models are replaced on every commit).
    const m2 = structuredClone(m);
    for (const w of Object.values(m2.walls)) w.thickness = 400;
    expect(roomAreaMm2(m2, m2.rooms![id])).toBeCloseTo(3600 * 2600, 0);
    expect(resolveRoomBoundary(m2, m2.rooms![drawn]).source).toBe('drawn');
    expect(roomAreaMm2(m2, m2.rooms![drawn])).toBeCloseTo(1e6, 0);
  });

  it('keeps the stored outline when the walls no longer enclose the room', () => {
    const { m, walls } = box();
    const id = boundRoom(m);
    const m2 = structuredClone(m);
    delete m2.walls[walls[0]];
    const b = resolveRoomBoundary(m2, m2.rooms![id]);
    expect(b.source).toBe('kept');
    expect(roomAreaMm2(m2, m2.rooms![id])).toBeCloseTo(3800 * 2800, 0);
  });

  it('patches name, number, finishes and fill; detaching stores the outline in use', () => {
    const { m } = box();
    const id = boundRoom(m);
    const r = m.rooms![id];
    const p1 = patchedRoom(m, r, { name: ' Kitchen ', number: 'G.01', finishes: { floor: 'Tiles' }, fill: false })!;
    expect(p1).toMatchObject({ name: 'Kitchen', number: 'G.01', finishes: { floor: 'Tiles' }, fill: false });
    const p2 = patchedRoom(m, p1, { finishes: { floor: '', walls: 'Paint' }, fill: true })!;
    expect(p2.finishes).toEqual({ walls: 'Paint' });
    expect(p2.fill).toBeUndefined();
    const m2 = structuredClone(m);
    for (const w of Object.values(m2.walls)) w.thickness = 400;
    const det = patchedRoom(m2, m2.rooms![id], { seed: null })!;
    expect(det.seed).toBeUndefined();
    m2.rooms![id] = det;
    expect(resolveRoomBoundary(m2, det).source).toBe('drawn');
    expect(roomAreaMm2(m2, det)).toBeCloseTo(3600 * 2600, 0);
    // An outline under the minimum area is refused.
    expect(patchedRoom(m, r, { boundary: [[0, 0], [10, 0], [10, 10]] })).toBeNull();
  });

  it('tags with name, number and the area to two decimals, at the seed', () => {
    const { m } = box();
    const id = boundRoom(m);
    const r = m.rooms![id];
    expect(roomTagLines(m, r)).toEqual(['Living', '1', '10.64 m2']);
    expect(roomTagPoint(m, r)).toEqual([2000, 1500]);
    // A seed outside the outline (a drawn room has none) tags at the centroid.
    const d = createRoom(m, { boundary: rect(10000, 0, 12000, 2000), name: '' });
    expect(roomTagPoint(m, m.rooms![d])).toEqual([11000, 1000]);
    expect(roomTagLines(m, m.rooms![d])).toEqual(['2', '4.00 m2']);
  });

  it('lists the room schedule by storey, then number', () => {
    const m = emptyModel();
    m.levels['level-1'] = { ...m.levels[LEVEL_0_ID], id: 'level-1', name: 'Level 1', elevation: 3000 };
    createRoom(m, { boundary: rect(0, 0, 1000, 1000), name: 'Bed', number: '10', levelId: 'level-1' });
    createRoom(m, { boundary: rect(0, 0, 2000, 1000), name: 'Hall', number: '2', finishes: { floor: 'Tiles', walls: 'Paint', ceiling: 'Plaster' } });
    createRoom(m, { boundary: rect(0, 0, 1000, 1000), name: 'Bath', number: '10' });
    const rows = roomScheduleRows(m);
    expect(rows.map((r) => `${r.level}:${r.number}:${r.name}`)).toEqual(['Level 0:2:Hall', 'Level 0:10:Bath', 'Level 1:10:Bed'].map((s) => s.replace('Level 0', m.levels[LEVEL_0_ID].name)));
    expect(rows[0]).toMatchObject({ floor: 'Tiles', walls: 'Paint', ceiling: 'Plaster' });
    expect(rows[0].areaMm2).toBeCloseTo(2e6, 0);
  });
});

describe('room persistence', () => {
  it('round-trips rooms at the current schema version', () => {
    const { m } = box();
    const id = boundRoom(m);
    m.rooms![id].finishes = { floor: 'Timber' };
    const json = serializeModel(m);
    const back = deserializeModel(json);
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(120);
    expect(back.rooms![id]).toEqual(m.rooms![id]);
  });

  it('drops a broken record and a missing storey on load', () => {
    const m = emptyModel();
    const good = createRoom(m, { boundary: rect(0, 0, 1000, 1000), levelId: 'level-gone' });
    (m.rooms as Record<string, unknown>).bad = { id: 'bad', name: 'x', number: '1', boundary: [[0, 0]] };
    const back = deserializeModel(serializeModel(m));
    expect(back.rooms!.bad).toBeUndefined();
    expect(back.rooms![good].levelId).toBeUndefined();
    // An older file has no rooms.
    const old = JSON.parse(serializeModel(emptyModel()));
    delete old.rooms;
    expect(deserializeModel(JSON.stringify(old)).rooms).toEqual({});
  });
});

const planView = (levelId = LEVEL_0_ID): View => ({ id: 'view_t', name: 'Plan', kind: 'plan', levelId, scale: 100 }) as View;

describe('room printing', () => {
  it('prints the tag lines of the plan storey only, centred on the tag point', () => {
    const { m } = box();
    boundRoom(m);
    m.levels['level-1'] = { ...m.levels[LEVEL_0_ID], id: 'level-1', name: 'L1', elevation: 3000 };
    createRoom(m, { boundary: rect(0, 0, 1000, 1000), name: 'Upstairs', levelId: 'level-1' });
    const set = annotationPrintSet(m, planView(), LEVEL_0_ID);
    const texts = set.texts.map((t) => t.text);
    expect(texts).toEqual(['Living', '1', '10.64 m2']);
    for (const t of set.texts) {
      expect(t.at[0]).toBe(2000);
      expect(t.anchor).toBe('middle');
    }
    // Top line above the tag point, bottom line below it.
    expect(set.texts[0].at[1]).toBeGreaterThan(1500);
    expect(set.texts[2].at[1]).toBeLessThan(1500);
    expect(annotationPrintSet(m, planView('level-1'), 'level-1').texts.map((t) => t.text)).toEqual(['Upstairs', '2', '1.00 m2']);
  });

  it('prints the room schedule table', () => {
    const { m } = box();
    const id = boundRoom(m);
    m.rooms![id].finishes = { floor: 'Timber', ceiling: 'Plaster' };
    const sid = makeId('sched');
    m.annotations[sid] = { id: sid, kind: 'schedule', position: [10000, 0], table: 'rooms' };
    const texts = annotationPrintSet(m, planView(), LEVEL_0_ID).texts.map((t) => t.text);
    expect(texts).toContain('Room schedule');
    for (const h of ['No.', 'Name', 'Level', 'Area', 'Floor', 'Walls', 'Ceiling']) expect(texts).toContain(h);
    expect(texts).toContain('Timber');
    expect(texts).toContain('Plaster');
    expect(texts.filter((t) => t === '10.64 m2').length).toBe(2); // the tag and the schedule row
  });

  it('reaches both sheet emitters', () => {
    const { m } = box();
    boundRoom(m);
    const viewId = makeId('view');
    m.views[viewId] = { id: viewId, name: 'Plan', kind: 'plan', levelId: LEVEL_0_ID, scale: 100 };
    const sheetId = makeId('sheet');
    m.sheets[sheetId] = {
      id: sheetId,
      name: 'A-101',
      size: 'A1',
      viewports: { vp1: { id: 'vp1', viewId, sheetRect: { x: 20, y: 60, w: 500, h: 350 } } },
      titleBlock: { project: 'Test', drawingNo: 'A-101' },
    } as SceneModel['sheets'][string];
    const svg = sheetToSvg(m, sheetId);
    expect(svg).toContain('>Living<');
    expect(svg).toContain('>10.64 m2<');
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId]));
    expect(pdf).toContain('(Living)');
    expect(pdf).toContain('(10.64 m2)');
  });
});

describe('rooms demo', () => {
  it('places two rooms and leaves the east room free for the Room tool', () => {
    const m = emptyModel();
    const { roomIds, scheduleId } = insertRoomsDemo(m);
    expect(roomIds.length).toBe(2);
    expect(m.annotations[scheduleId]).toMatchObject({ kind: 'schedule', table: 'rooms' });
    const free = enclosedRegionAt(m, LEVEL_0_ID, ROOMS_DEMO_FREE_POINT);
    expect(free.ok).toBe(true);
    if (!free.ok) return;
    // East room 3.9 x 6.8 m minus the 100 x 1300 wardrobe stub notch.
    const a = Math.abs(free.outer.reduce((s, p, i) => {
      const q = free.outer[(i + 1) % free.outer.length];
      return s + p[0] * q[1] - q[0] * p[1];
    }, 0)) / 2;
    expect(a).toBeCloseTo(3850 * 6800 - 100 * 1300, -3);
  });
});

describe('room review fixes', () => {
  it('leaves a room the view renovation filter hides off the print, and inks an override', () => {
    const { m } = box();
    const id = boundRoom(m);
    m.rooms![id].name = 'Old';
    m.rooms![id].renovation = 'demolition';
    const view = (filterId: string): View => ({ ...planView(), renovationFilterId: filterId }) as View;
    expect(annotationPrintSet(m, view(RENO_FILTER_AFTER_DEMO_ID), LEVEL_0_ID).texts).toEqual([]);
    const demo = annotationPrintSet(m, view(RENO_FILTER_DEMOLITION_ID), LEVEL_0_ID).texts;
    expect(demo.map((t) => t.text)).toEqual(['Old', '1', '10.64 m2']);
    for (const t of demo) expect(t.color).toBe(m.renovationStyles.demolition.color);
  });

  it('demolished walls bound only demolished rooms', () => {
    const { m } = box();
    const part = createWall(m, [[2000, 0], [2000, 3000]], 'P', { thickness: 100 });
    m.walls[part].renovation = 'demolition';
    // Before the works the partition halves the box; after them it is gone.
    expect(roomAreaMm2(m, m.rooms![createRoom(m, { boundary: rect(100, 100, 1900, 2900), seed: [1000, 1500], renovation: 'demolition' })])).toBeCloseTo(1850 * 2800, 0);
    expect(roomAreaMm2(m, m.rooms![createRoom(m, { boundary: rect(100, 100, 1900, 2900), seed: [1000, 1500] })])).toBeCloseTo(3800 * 2800, 0);
    // A proposed wall bounds the rooms after the works only (a fresh model, as a commit makes).
    const next = structuredClone(m);
    next.walls[part].renovation = 'proposed';
    const ids = Object.keys(next.rooms!);
    expect(roomAreaMm2(next, next.rooms![ids[0]])).toBeCloseTo(3800 * 2800, 0);
    expect(roomAreaMm2(next, next.rooms![ids[1]])).toBeCloseTo(1850 * 2800, 0);
  });

  it('carries a wall-bound room with its walls; a room an unmoved wall bounds stays', () => {
    const { m: m0, walls } = box();
    const id = boundRoom(m0);
    // Each transform runs on a fresh model, as a store commit does.
    const step = (prev: SceneModel, op: Parameters<typeof transformSelection>[2], wallIds: Id[]): SceneModel =>
      transformSelection(structuredClone(prev), { ...emptySelectionRefs(), wallIds }, op);
    let m = step(m0, { kind: 'translate', dx: 20000, dy: 0 }, walls);
    const r = m.rooms![id];
    expect(r.seed).toEqual([22000, 1500]);
    expect(resolveRoomBoundary(m, r).source).toBe('walls');
    expect(roomTagPoint(m, r)).toEqual([22000, 1500]);
    expect(roomAreaMm2(m, r)).toBeCloseTo(3800 * 2800, 0);
    // Moving one wall of the four leaves the room where it is (the box opens, so it keeps its outline).
    m = step(m, { kind: 'translate', dx: 500, dy: 0 }, [walls[1]]);
    expect(m.rooms![id].seed).toEqual([22000, 1500]);
    expect(resolveRoomBoundary(m, m.rooms![id]).source).toBe('kept');
    m = step(m, { kind: 'translate', dx: -500, dy: 0 }, [walls[1]]);
    expect(resolveRoomBoundary(m, m.rooms![id]).source).toBe('walls');
    // A mirror keeps the stored outline counter-clockwise.
    m = step(m, { kind: 'mirror', a: [0, 0], b: [0, 1] }, walls);
    expect(m.rooms![id].seed).toEqual([-22000, 1500]);
    const ring = m.rooms![id].boundary;
    const signed = ring.reduce((s, p, i) => s + p[0] * ring[(i + 1) % ring.length][1] - ring[(i + 1) % ring.length][0] * p[1], 0);
    expect(signed).toBeGreaterThan(0);
  });
});
