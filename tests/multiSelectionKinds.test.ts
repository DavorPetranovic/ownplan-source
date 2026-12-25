/**
 * Move, Rotate, Mirror, Copy and Delete act on every kind a box selection
 * holds (2026-11-28 review: a boxed house left its doors, stairs, roofs,
 * beams, columns and railings behind). A box over a small house picks them
 * all; each command then carries every one, as one undo step. A mirrored
 * element draws as the reflection of the original (stairs turn the other way,
 * an angle column flips), checked on the outline its plan draws.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import {
  cloneAndTransform,
  createOpening,
  createRailing,
  createRoof,
  createRoom,
  createStair,
  createStructuralMember,
  createWall,
  emptyModel,
  entitiesInRect,
  railingOnStairSpec,
  resolveRailingPath,
  resolveRoof,
  resolveRoomBoundary,
  resolveStair,
  roofPlanRing,
  structuralPlan,
  transformSelection,
  LEVEL_0_ID,
  type Id,
  type SceneModel,
} from '@core/index';
import { useStore } from '@state/store';
import { selectionCounts } from '@ui/panels/SelectionPanel';

type Vec2 = [number, number];
const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

interface House {
  m: SceneModel;
  wall: Id;
  opening: Id;
  stair: Id;
  stairRail: Id;
  column: Id;
  beam: Id;
  room: Id;
  roof: Id;
  rail: Id;
}

const house = (): House => {
  const m = emptyModel();
  m.sectionProfiles.ang = { id: 'ang', name: 'L 150x90', shape: 'angle', dims: { d: 150, b: 90, t: 10 } };
  const wall = createWall(m, [[0, 0], [6000, 0]], 'South', { levelId: LEVEL_0_ID });
  const opening = createOpening(m, { wallId: wall, segIndex: 0, distance: 1000, width: 900, kind: 'door' })!;
  const stair = createStair(m, {
    position: [1000, 1000],
    rotation: 0.3,
    builder: 'quarter',
    params: { direction: 'left' } as never,
    levelId: LEVEL_0_ID,
  });
  m.stairs![stair].anchor = [200, 150];
  const stairRail = createRailing(m, railingOnStairSpec(m, stair, 'left')!);
  const column = createStructuralMember(m, {
    kind: 'column', position: [5000, 3000], rotation: 0.4, sectionProfileId: 'ang', anchor: 1, roll: 0.2, levelId: LEVEL_0_ID,
  });
  const beam = createStructuralMember(m, {
    kind: 'beam', start: [4000, 4000], end: [5500, 4500], startZ: 2400, endZ: 2600, sectionProfileId: 'ang', levelId: LEVEL_0_ID,
  });
  const room = createRoom(m, { boundary: [[100, 100], [3000, 100], [3000, 2500], [100, 2500]], levelId: LEVEL_0_ID });
  const roof = createRoof(m, { footprint: [[0, 0], [6000, 0], [6000, 5000], [0, 5000]], levelId: LEVEL_0_ID });
  m.roofs![roof].downpipes = [{ id: 'dp', at: [6000, 0] }];
  const rail = createRailing(m, { path: [[3500, 1000], [4500, 1000], [4500, 2000]], levelId: LEVEL_0_ID });
  return { m, wall, opening, stair, stairRail, column, beam, room, roof, rail };
};

/** Load the house and box-select all of it. */
const boxAll = (): House => {
  const h = house();
  useStore.setState({ model: h.m, activeLevelId: LEVEL_0_ID, hiddenLayerIds: {} });
  s().selectEntities(entitiesInRect(h.m, [-10_000, -10_000], [20_000, 20_000], 'window', null, LEVEL_0_ID), false);
  return h;
};

/**
 * Two outlines hold the same points, each within 2 mm of one in the other: a
 * sloped beam's plan outline is a union whose near-coincident corners (1.3 mm
 * apart) come out in either order. A wrong placement is off by a section width.
 */
const expectSame = (got: Vec2[][], want: Vec2[][], label: string) => {
  const a = got.flat();
  const b = want.flat();
  const near = (p: Vec2, list: Vec2[]) => list.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 2);
  for (const p of b) expect(near(p, a), `${label}: no point at ${p}`).toBe(true);
  for (const p of a) expect(near(p, b), `${label}: extra point ${p}`).toBe(true);
};
const reflectY = (p: Vec2): Vec2 => [-p[0], p[1]];

/** What each element draws in plan: the outline its renderer uses. */
const outlines = (m: SceneModel, h: House): Record<string, Vec2[][]> => ({
  stair: resolveStair(m, m.stairs![h.stair]).plan.footprint,
  stairRail: [resolveRailingPath(m, m.railings![h.stairRail])!.path],
  column: structuralPlan(m, m.structuralMembers![h.column])!.rings,
  beam: structuralPlan(m, m.structuralMembers![h.beam])!.rings,
  room: [resolveRoomBoundary(m, m.rooms![h.room]).outer],
  roof: [roofPlanRing(resolveRoof(m, m.roofs![h.roof]), m.roofs![h.roof])],
  rail: [resolveRailingPath(m, m.railings![h.rail])!.path],
});

describe('a box selection holds every kind it picks', () => {
  it('doors, stairs, railings, beams, columns, rooms and roofs join the multi-selection and the command refs', () => {
    const h = boxAll();
    const kinds = new Set(s().multiSelection.map((r) => r.kind));
    for (const k of ['wall', 'opening', 'stair', 'railing', 'structural', 'room', 'roof'] as const) expect(kinds).toContain(k);
    const refs = s().currentSelectionRefs();
    expect(refs.stairIds).toEqual([h.stair]);
    expect(new Set(refs.railingIds)).toEqual(new Set([h.stairRail, h.rail]));
    expect(new Set(refs.structuralIds)).toEqual(new Set([h.column, h.beam]));
    expect(refs.roomIds).toEqual([h.room]);
    expect(refs.roofIds).toEqual([h.roof]);
    expect(refs.openingIds).toEqual([h.opening]);
    // The Selection panel counts them.
    expect(Object.fromEntries(selectionCounts(s()))).toMatchObject({
      Walls: 1, Openings: 1, Stairs: 1, Railings: 2, 'Beams and columns': 2, Rooms: 1, Roofs: 1,
    });
  });
});

describe('Shift-click builds the same selection', () => {
  it('a stair, then Shift on a column and a roof, holds all three; Shift again takes one out', () => {
    const h = house();
    useStore.setState({ model: h.m, activeLevelId: LEVEL_0_ID, hiddenLayerIds: {} });
    const click = (p: Vec2, kind: string, shift: boolean) => {
      s().updateHoverAt(p, 50, [0, 0]);
      const i = s().hover!.candidates.findIndex((c) => c.kind === kind);
      expect(i, `${kind} under ${p}`).toBeGreaterThanOrEqual(0);
      useStore.setState({ hover: { ...s().hover!, index: i } });
      s().commitPick(shift, 0, 0);
    };
    const stairAt = resolveStair(h.m, h.m.stairs![h.stair]).plan.footprint[0][0];
    const inStair: Vec2 = [stairAt[0] + 1, stairAt[1] + 1];
    click(inStair, 'stair', false);
    expect(s().selection).toEqual({ kind: 'stair', id: h.stair });
    click([5000, 3000], 'structural', true);
    click([6000, 2500], 'roof', true);
    const held = () => s().multiSelection.map((r) => `${r.kind}:${r.id}`).sort();
    expect(held()).toEqual([`roof:${h.roof}`, `stair:${h.stair}`, `structural:${h.column}`].sort());
    click([5000, 3000], 'structural', true);
    expect(held()).toEqual([`roof:${h.roof}`, `stair:${h.stair}`].sort());
  });
});

describe('Move, Rotate and Mirror carry every kind', () => {
  it('Move shifts each one by the same offset, as one undo step', () => {
    const h = boxAll();
    const before = outlines(s().model, h);
    s().startSelectionMove();
    s().setMoveBase([0, 0]);
    s().setMoveDelta('x', 1000);
    s().setMoveDelta('y', 500);
    s().commitMove();
    const m = s().model;
    const after = outlines(m, h);
    for (const [k, rings] of Object.entries(before))
      expectSame(after[k], rings.map((r) => r.map((p): Vec2 => [p[0] + 1000, p[1] + 500])), k);
    expect(m.roofs![h.roof].downpipes![0].at).toEqual([7000, 500]);
    // The door rides its wall.
    expect(m.openings![h.opening]).toMatchObject({ wallId: h.wall, distance: 1000 });
    expect(m.walls[h.wall].baseline[0]).toEqual([1000, 500]);
    s().undo();
    expectSame(outlines(s().model, h).stair, before.stair, 'undo');
    expectSame(outlines(s().model, h).roof, before.roof, 'undo');
  });

  it('Rotate turns each one about the pivot', () => {
    const h = boxAll();
    const before = outlines(s().model, h);
    s().startSelectionRotate();
    s().addRotatePoint([0, 0]);
    s().setRotateAngle(90);
    s().commitRotate();
    const after = outlines(s().model, h);
    for (const [k, rings] of Object.entries(before))
      expectSame(after[k], rings.map((r) => r.map((p): Vec2 => [-p[1], p[0]])), k);
  });

  it('Mirror draws each one as the reflection of the original', () => {
    const h = boxAll();
    const before = outlines(s().model, h);
    s().startSelectionMirror();
    s().addMirrorPoint([0, 0]);
    s().addMirrorPoint([0, 1000]);
    const m = s().model;
    const after = outlines(m, h);
    for (const [k, rings] of Object.entries(before))
      expectSame(after[k], rings.map((r) => r.map(reflectY)), k);
    // The quarter stair turns the other way; its railing keeps to the reflected side.
    expect((m.stairs![h.stair].params as { direction: string }).direction).toBe('right');
    expect(m.railings![h.stairRail].host).toMatchObject({ kind: 'stair', side: 'right' });
  });
});

describe('Copy and Delete take every kind', () => {
  it('a copy duplicates each one, re-hosts the stair railing on the copied stair and selects the copies', () => {
    const h = boxAll();
    s().copySelection();
    s().pasteClipboard();
    const m = s().model;
    expect(Object.keys(m.stairs!)).toHaveLength(2);
    expect(Object.keys(m.structuralMembers!)).toHaveLength(4);
    expect(Object.keys(m.rooms!)).toHaveLength(2);
    expect(Object.keys(m.roofs!)).toHaveLength(2);
    expect(Object.keys(m.railings!)).toHaveLength(4);
    expect(Object.keys(m.openings!)).toHaveLength(2);
    const newStair = Object.keys(m.stairs!).find((id) => id !== h.stair)!;
    const hosted = Object.values(m.railings!).filter((r) => r.host?.kind === 'stair');
    expect(hosted.map((r) => (r.host as { stairId: Id }).stairId).sort()).toEqual([h.stair, newStair].sort());
    const sel = new Set(s().multiSelection.map((r) => r.id));
    expect(sel.has(newStair)).toBe(true);
    expect(sel.has(h.stair)).toBe(false);
  });

  it('a move copy lands the copies at the offset and leaves the originals', () => {
    const h = house();
    const m = structuredClone(h.m);
    const refs = { edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], stairIds: [h.stair], roofIds: [h.roof], structuralIds: [h.column], railingIds: [h.rail] };
    const pasted = cloneAndTransform(m, refs, { kind: 'translate', dx: 10_000, dy: 0 }, LEVEL_0_ID);
    expect(m.stairs![h.stair].position).toEqual(h.m.stairs![h.stair].position);
    expect(m.stairs![pasted.stairIds![0]].position).toEqual([11_000, 1000]);
    expect(m.roofs![pasted.roofIds![0]].footprint[0]).toEqual([10_000, 0]);
    expect((m.structuralMembers![pasted.structuralIds![0]] as { position: Vec2 }).position).toEqual([15_000, 3000]);
    // The free railing and the one on the copied stair.
    expect(pasted.railingIds).toHaveLength(2);
    const free = pasted.railingIds!.map((id) => m.railings![id]).find((r) => !r.host)!;
    expect(free.path[0]).toEqual([13_500, 1000]);
  });

  it('Delete removes each one in one undo step; the stair takes its railing, the roof frees its walls', () => {
    const h = boxAll();
    useStore.setState({ model: { ...s().model, walls: { ...s().model.walls, [h.wall]: { ...s().model.walls[h.wall], topRoofId: h.roof } } } });
    s().selectEntities(entitiesInRect(s().model, [-10_000, -10_000], [20_000, 20_000], 'window', null, LEVEL_0_ID), false);
    // Keep the wall: Delete everything else the box took.
    useStore.setState({ multiSelection: s().multiSelection.filter((r) => r.kind !== 'wall') });
    s().deleteSelection();
    const m = s().model;
    expect(Object.keys(m.stairs ?? {})).toEqual([]);
    expect(Object.keys(m.railings ?? {})).toEqual([]);
    expect(Object.keys(m.structuralMembers ?? {})).toEqual([]);
    expect(Object.keys(m.rooms ?? {})).toEqual([]);
    expect(Object.keys(m.roofs ?? {})).toEqual([]);
    expect(Object.keys(m.openings ?? {})).toEqual([]);
    expect(m.walls[h.wall].topRoofId).toBeUndefined();
    s().undo();
    expect(Object.keys(s().model.stairs!)).toEqual([h.stair]);
    expect(Object.keys(s().model.roofs!)).toEqual([h.roof]);
    expect(Object.keys(s().model.openings!)).toEqual([h.opening]);
  });

  it('deleting a boxed wall takes its door with it', () => {
    const h = boxAll();
    useStore.setState({ multiSelection: [{ kind: 'wall', id: h.wall }] });
    s().deleteSelection();
    expect(s().model.openings?.[h.opening]).toBeUndefined();
  });
});

describe('transformSelection keeps a lone column and beam exact under a mirror line at an angle', () => {
  it('reflects across a slanted line', () => {
    const h = house();
    const m = structuredClone(h.m);
    const a: Vec2 = [1000, -500];
    const b: Vec2 = [3000, 2500];
    const before = outlines(m, h);
    transformSelection(m, { edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], structuralIds: [h.column, h.beam], stairIds: [h.stair] }, { kind: 'mirror', a, b });
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const L = dx * dx + dy * dy;
    const refl = (p: Vec2): Vec2 => {
      const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L;
      const f: Vec2 = [a[0] + t * dx, a[1] + t * dy];
      return [2 * f[0] - p[0], 2 * f[1] - p[1]];
    };
    const after = outlines(m, h);
    for (const k of ['column', 'beam', 'stair'])
      expectSame(after[k], before[k].map((r) => r.map(refl)), k);
  });
});
