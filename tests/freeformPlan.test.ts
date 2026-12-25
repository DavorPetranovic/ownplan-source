// @vitest-environment jsdom
import './ui/indexedDBStub'; // must load before @state/store
/**
 * The free form in plan and on its storey (review 2026-12-12): it draws in the
 * default plan as a loft does (projected lines over a pick area), the pick is
 * the drawn area, it follows its home storey (elevation edit, storey removal,
 * paste onto another storey), Zoom Extents frames it, and while one is open
 * for editing nothing else picks in plan and the other creating tools are off.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  cloneAndTransform,
  createWall,
  emptyModel,
  freeformPlanHit,
  freeformPlanTriangles,
  freeformRecordMesh,
  modelPlanBounds,
  pickCandidatesAt,
  planFitBounds,
  planProjectionJobs,
  renoContext,
  withElementHides,
  entitiesInRect,
  LEVEL_0_ID,
  type Freeform,
  type Id,
  type SceneModel,
} from '@core/index';
import { useStore } from '@state/store';
import { modelBox3 } from '@render/cameraBridge';
import { getCommand, isEnabled } from '@ui/commands';
import { FREEFORM_EDIT_REASON } from '@ui/commands/appCommands';
import { PLAN_DRAW_TOOLS } from '@ui/commands/planTools';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

/** A closed box from z0 up, faces counter-clockwise seen from outside. */
const box = (id: Id, x: number, y: number, z0 = 0, levelId: Id = LEVEL_0_ID, size = 1000, height = 2000): Freeform => ({
  id,
  name: `Box ${id}`,
  levelId,
  vertices: [
    [x, y, z0], [x + size, y, z0], [x + size, y + size, z0], [x, y + size, z0],
    [x, y, z0 + height], [x + size, y, z0 + height], [x + size, y + size, z0 + height], [x, y + size, z0 + height],
  ],
  faces: [
    { loop: [3, 2, 1, 0] }, { loop: [4, 5, 6, 7] }, { loop: [0, 1, 5, 4] },
    { loop: [1, 2, 6, 5] }, { loop: [2, 3, 7, 6] }, { loop: [3, 0, 4, 7] },
  ],
});

/** A closed L-shaped prism: its notch (around 1500, 1500) is inside the convex hull and outside the body. */
const ell = (id: Id): Freeform => {
  const ring: [number, number][] = [[0, 0], [2000, 0], [2000, 1000], [1000, 1000], [1000, 2000], [0, 2000]];
  const n = ring.length;
  return {
    id,
    name: 'L',
    levelId: LEVEL_0_ID,
    vertices: [...ring.map(([x, y]): [number, number, number] => [x, y, 0]), ...ring.map(([x, y]): [number, number, number] => [x, y, 1000])],
    faces: [
      { loop: [5, 4, 3, 2, 1, 0] },
      { loop: [6, 7, 8, 9, 10, 11] },
      ...ring.map((_, i) => ({ loop: [i, (i + 1) % n, ((i + 1) % n) + n, i + n] })),
    ],
  };
};

/** One upright face: a line in plan. */
const upright = (id: Id): Freeform => ({
  id,
  name: 'Upright',
  levelId: LEVEL_0_ID,
  vertices: [[0, 0, 0], [1000, 0, 0], [1000, 0, 2000], [0, 0, 2000]],
  faces: [{ loop: [0, 1, 2, 3] }],
});

const zs = (ff: Freeform): [number, number] => [Math.min(...ff.vertices.map((v) => v[2])), Math.max(...ff.vertices.map((v) => v[2]))];

const twoStoreys = (): SceneModel => {
  const m = emptyModel();
  m.levels.up = { id: 'up', name: 'Upper', elevation: 3000 };
  m.freeforms = { a: box('a', 0, 0), u: box('u', 5000, 0, 3000, 'up') };
  return m;
};

const step = (run: () => void) => {
  const past = s().history.past.length;
  run();
  expect(s().history.past.length).toBe(past + 1);
};

describe('finding 12: the default plan draws it and picks what it draws', () => {
  it('it is a plan projection job like a loft, on its storey, and the plan cut keeps it to itself', () => {
    const m = twoStoreys();
    const ids = (opts: Partial<Parameters<typeof planProjectionJobs>[1]> = {}, levelId: Id | null = LEVEL_0_ID) =>
      planProjectionJobs(m, { levelId, reno: null, hidden: {}, ...opts }).top.map((j) => j.id);
    expect(ids()).toEqual(['a']);
    expect(ids({}, 'up')).toEqual(['u']);
    const job = planProjectionJobs(m, { levelId: LEVEL_0_ID, reno: null, hidden: {} }).top[0];
    expect(job.meshes).toEqual([freeformRecordMesh(m.freeforms!.a)]);
    // Beside the plan cut only the elements set to Projection draw here: the cut draws the free form.
    expect(ids({ only: 'projection' })).toEqual([]);
  });

  it('a hidden layer, the renovation filter and the eye each take it out', () => {
    const m = twoStoreys();
    m.renovationFilters.f = { id: 'f', name: 'f', perStatus: { existing: 'show', demolition: 'hide', proposed: 'show' } };
    const ids = (hidden: Record<Id, boolean>, reno: ReturnType<typeof renoContext> | null) =>
      planProjectionJobs(m, { levelId: LEVEL_0_ID, reno, hidden }).top.map((j) => j.id);
    m.freeforms!.a = { ...m.freeforms!.a, layerId: 'L' };
    expect(ids({ L: true }, null)).toEqual([]);
    expect(ids({}, null)).toEqual(['a']);
    m.freeforms!.a = { ...m.freeforms!.a, renovation: 'demolition' };
    expect(ids({}, renoContext(m, 'f'))).toEqual([]);
    expect(ids({}, withElementHides(null, m.renovationStyles, { a: true }))).toEqual([]);
  });

  it('the drawn area is the body seen from above, once: the notch of an L is not part of it', () => {
    const l = ell('l');
    expect(freeformRecordMesh(l)!.closed).toBe(true);
    const tris = freeformPlanTriangles(l);
    let area = 0;
    for (let i = 0; i < tris.length; i += 6)
      area += Math.abs((tris[i + 2] - tris[i]) * (tris[i + 5] - tris[i + 1]) - (tris[i + 3] - tris[i + 1]) * (tris[i + 4] - tris[i])) / 2;
    expect(area).toBeCloseTo(3_000_000, 3); // the L, not twice it (top and bottom) and not its hull
    expect(freeformPlanTriangles(l)).toBe(tris); // kept per record
    expect(freeformPlanHit(l, [500, 500])).toBe(true);
    expect(freeformPlanHit(l, [1500, 500])).toBe(true);
    expect(freeformPlanHit(l, [500, 1500])).toBe(true);
    expect(freeformPlanHit(l, [1500, 1500])).toBe(false);
  });

  it('a click picks inside the drawn area only; an upright face picks along its line', () => {
    const m = emptyModel();
    m.freeforms = { l: ell('l') };
    const at = (p: [number, number]) => pickCandidatesAt(m, p, 20, null, null, LEVEL_0_ID).map((c) => c.candidate);
    expect(at([500, 1500])).toEqual([{ kind: 'freeform', id: 'l' }]);
    expect(at([1500, 1500])).toEqual([]);
    m.freeforms = { w: upright('w') };
    expect(freeformPlanTriangles(m.freeforms.w)).toHaveLength(0);
    expect(at([500, 10])).toEqual([{ kind: 'freeform', id: 'w' }]);
    expect(at([500, 100])).toEqual([]);
  });
});

describe('finding 15: a storey that moves takes its free forms with it', () => {
  it('setLevelElevation shifts the ones homed there, in the same undo step', () => {
    useStore.setState({ model: twoStoreys() });
    const before = s().model.freeforms!;
    step(() => s().setLevelElevation('up', 3400));
    const after = s().model.freeforms!;
    expect(zs(after.u)).toEqual([3400, 5400]);
    expect(after.u.faces).toEqual(before.u.faces);
    expect(zs(after.a)).toEqual([0, 2000]);
    // The moved one is a new record, so its mesh is rebuilt at the new height.
    expect(after.u).not.toBe(before.u);
    expect(freeformRecordMesh(after.u)!.positions[2]).toBe(3400);
    s().undo();
    expect(s().model.levels.up.elevation).toBe(3000);
    expect(zs(s().model.freeforms!.u)).toEqual([3000, 5000]);
  });

  it('a storey height that pushes the storeys above up moves their free forms; the Levels window does too', () => {
    useStore.setState({ model: twoStoreys() });
    step(() => s().setLevelHeight(LEVEL_0_ID, 3500));
    expect(s().model.levels.up.elevation).toBe(3500);
    expect(zs(s().model.freeforms!.u)).toEqual([3500, 5500]);
    expect(zs(s().model.freeforms!.a)).toEqual([0, 2000]);
    step(() => s().applyLevels(Object.values(s().model.levels).map((l) => (l.id === 'up' ? { ...l, elevation: 2800 } : l))));
    expect(zs(s().model.freeforms!.u)).toEqual([2800, 4800]);
  });
});

describe('finding 14: a removed storey hands its free forms to the storey below', () => {
  it('deleteLevel re-homes it, at the same height above the floor, in one undo step', () => {
    useStore.setState({ model: twoStoreys() });
    step(() => s().deleteLevel('up'));
    const u = s().model.freeforms!.u;
    expect(u.levelId).toBe(LEVEL_0_ID);
    expect(zs(u)).toEqual([0, 2000]);
    expect(pickCandidatesAt(s().model, [5500, 500], 20, null, null, LEVEL_0_ID).map((c) => c.candidate)).toContainEqual({ kind: 'freeform', id: 'u' });
    s().undo();
    expect(s().model.freeforms!.u.levelId).toBe('up');
    expect(zs(s().model.freeforms!.u)).toEqual([3000, 5000]);
  });

  it('the Levels window removing a storey does the same', () => {
    useStore.setState({ model: twoStoreys() });
    step(() => s().applyLevels(Object.values(s().model.levels).filter((l) => l.id !== 'up')));
    const u = s().model.freeforms!.u;
    expect(u.levelId).toBe(LEVEL_0_ID);
    expect(zs(u)).toEqual([0, 2000]);
  });
});

describe('finding 13: a paste onto another storey lands on that storey', () => {
  it('the copy is raised by the difference between the storeys; a copy in place keeps its storey and height', () => {
    const m = twoStoreys();
    delete m.freeforms!.u;
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, hiddenLayerIds: {} });
    s().selectEntities(entitiesInRect(s().model, [-100, -100], [1100, 1100], 'window', null, LEVEL_0_ID), false);
    s().copySelection();
    s().setActiveLevel('up');
    step(() => s().pasteClipboard());
    const all = s().model.freeforms!;
    const copyId = Object.keys(all).find((id) => id !== 'a')!;
    expect(all[copyId].levelId).toBe('up');
    expect(zs(all[copyId])).toEqual([3000, 5000]);
    expect(zs(all.a)).toEqual([0, 2000]);

    // Move + Copy made from another storey's plan: the clone stays where its source is.
    const m2 = twoStoreys();
    const pasted = cloneAndTransform(
      m2,
      { edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], freeformIds: ['a'] },
      { kind: 'translate', dx: 3000, dy: 0 },
      'up',
    );
    const clone = m2.freeforms![pasted.freeformIds![0]];
    expect(clone.levelId).toBe(LEVEL_0_ID);
    expect(zs(clone)).toEqual([0, 2000]);
  });
});

describe('finding 16: Zoom Extents frames it', () => {
  it('a model holding only a free form has its plan box, and the first 3D fit reaches its top', () => {
    const m = emptyModel();
    expect(modelPlanBounds(m)).toBeNull();
    m.freeforms = { a: box('a', 40_000, -20_000, 0, LEVEL_0_ID, 1000, 9000) };
    expect(modelPlanBounds(m)).toEqual({ minX: 40_000, minY: -20_000, maxX: 41_000, maxY: -19_000 });
    expect(planFitBounds(m)).toEqual({ minX: 40_000, minY: -20_000, maxX: 41_000, maxY: -19_000 });
    const b3 = modelBox3(m)!;
    expect(b3.min[0]).toBe(40_000);
    expect(b3.max[2]).toBe(9000);
  });
});

describe('finding 17: a free form in edit owns the plan too', () => {
  const withWall = (): { m: SceneModel; wall: Id } => {
    const m = emptyModel();
    m.freeforms = { a: box('a', 0, 0), b: box('b', 3000, 0) };
    const wall = createWall(m, [[0, 5000], [4000, 5000]], 'W', { thickness: 110 });
    return { m, wall };
  };

  it('only the free form in edit picks', () => {
    const { m, wall } = withWall();
    const at = (p: [number, number], freeformEditId: Id | null) =>
      pickCandidatesAt(m, p, 20, null, null, LEVEL_0_ID, { freeformEditId }).map((c) => c.candidate);
    expect(at([2000, 5000], null).some((c) => 'id' in c && c.id === wall)).toBe(true);
    expect(at([3500, 500], null)).toContainEqual({ kind: 'freeform', id: 'b' });
    expect(at([2000, 5000], 'a')).toEqual([]);
    expect(at([3500, 500], 'a')).toEqual([]);
    expect(at([500, 500], 'a')).toEqual([{ kind: 'freeform', id: 'a' }]);
  });

  it('the plan hover follows the edit mode of the store', () => {
    const { m } = withWall();
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, hiddenLayerIds: {} });
    s().updateHoverAt([2000, 5000], 20, [0, 0]);
    expect(s().hover?.candidates.length ?? 0).toBeGreaterThan(0);
    s().enterFreeformEdit('a');
    expect(s().freeformEditId).toBe('a');
    s().updateHoverAt([2000, 5000], 20, [0, 0]);
    expect(s().hover).toBeNull();
    s().updateHoverAt([3500, 500], 20, [0, 0]);
    expect(s().hover).toBeNull();
    s().updateHoverAt([500, 500], 20, [0, 0]);
    expect(s().hover?.candidates).toEqual([{ kind: 'freeform', id: 'a' }]);
  });

  it('the other creating tools are off with a reason; Free Form, Push/Pull, Move Edge and Measure stay', () => {
    const { m } = withWall();
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
    const keep = ['model.freeform', 'model.freeformPushPull', 'model.freeformPushPullDistance', 'model.freeformMoveEdge', 'view.measure'];
    const gated = PLAN_DRAW_TOOLS.filter((id) => !keep.includes(id) && getCommand(id));
    expect(gated).toContain('draw.wall');
    expect(gated).toContain('model.room');
    expect(gated).toContain('model.door.free');
    expect(gated).toContain('model.window.free');
    const wasOn = gated.filter((id) => isEnabled(getCommand(id)!, s()));
    expect(wasOn).toContain('draw.wall');
    expect(isEnabled(getCommand('model.freeform')!, s())).toBe(true);

    s().enterFreeformEdit('a');
    for (const id of gated) {
      const cmd = getCommand(id)!;
      expect(isEnabled(cmd, s()), id).toBe(false);
      expect(cmd.disabledReason?.(s()), id).toBe(FREEFORM_EDIT_REASON);
    }
    for (const id of keep) expect(isEnabled(getCommand(id)!, s()), id).toBe(true);

    s().exitFreeformEdit();
    expect(gated.filter((id) => isEnabled(getCommand(id)!, s()))).toEqual(wasOn);
  });
});
