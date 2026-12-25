/**
 * Per-element plan display (v105, Dev Note 54795db2), slice 1: an element set
 * to 'projection' stays out of the plan cut (screen and print read the same
 * planCutJobs) and the canvas draws its whole projection beside the cut
 * (planProjectionJobs `only: 'projection'`). Elements without the setting give
 * exactly today's job lists.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import {
  createGroup,
  createLoft,
  createPolygonProfile,
  createRevolve,
  createWall,
  deserializeModel,
  emptyModel,
  encodeMesh,
  extrudeOutline,
  importedContentRev,
  LEVEL_0_ID,
  planCutPrint,
  planDisplayOf,
  planProjectionJobs,
  projectionJobMeshes,
  SCHEMA_VERSION,
  serializeModel,
  type Id,
  type ImportedModelDef,
  type SceneModel,
  type View,
} from '../src/core/index';
import { planCutJobs, planCutJobsFull } from '../src/core/view/planCutJobs';
import { useStore } from '@state/store';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const VIEW: View = { id: 'v', name: 'Plan', kind: 'plan', levelId: LEVEL_0_ID, scale: 100 } as View;

/** A wall, a tree-like revolve crossing the cut, a loft and an imported box. */
const scene = (): { m: SceneModel; wall: Id; tree: Id; loft: Id; im: Id } => {
  const m = emptyModel();
  const wall = createWall(m, [[0, 3000], [4000, 3000]], 'W');
  const trunk = createPolygonProfile(m, [[0, 0], [150, 0], [150, 2400], [0, 2400]], 'trunk');
  const tree = createRevolve(m, [{ profileId: trunk }], { axisOrigin: [0, 0], axisDir: [0, 1], upright: true });
  const a = createPolygonProfile(m, [[5000, 0], [5600, 0], [5600, 600], [5000, 600]], 's0');
  const b = createPolygonProfile(m, [[5100, 100], [5500, 100], [5500, 500], [5100, 500]], 's1');
  const loft = createLoft(m, [a, b], { spread: 2000 });
  const mesh = extrudeOutline([[0, 0], [800, 0], [800, 800], [0, 800]], [], 0, 2000)!;
  const parts = [{ mesh: encodeMesh(mesh) }];
  const def: ImportedModelDef = { id: 'def-box', fileName: 'box.glb', format: 'glb', parts, rev: importedContentRev(parts) };
  m.importedModelDefs[def.id] = def;
  const im = 'im-box';
  m.importedModels[im] = { id: im, name: 'box', defId: def.id, position: [7000, 0], rotation: 0 };
  return { m, wall, tree, loft, im };
};

const cutIds = (m: SceneModel): Id[] => planCutJobs(m, {}, LEVEL_0_ID).map((j) => j.selectId);
const onlyIds = (m: SceneModel): Id[] => [
  ...projectionJobMeshes(planProjectionJobs(m, { levelId: LEVEL_0_ID, reno: null, hidden: {}, only: 'projection' })).keys(),
];
const projIds = (m: SceneModel): Id[] => [...projectionJobMeshes(planProjectionJobs(m, { levelId: LEVEL_0_ID, reno: null, hidden: {} })).keys()];

describe('plan display (v105)', () => {
  it('an absent field gives the same jobs as before (the stage 15 oracle) and nothing extra beside the cut', () => {
    const { m, wall, tree, loft, im } = scene();
    const fast = planCutJobs(m, {}, LEVEL_0_ID);
    const full = planCutJobsFull(m, {}, LEVEL_0_ID);
    expect(fast.map((j) => j.id)).toEqual(full.map((j) => j.id));
    expect(new Set(cutIds(m))).toEqual(new Set([wall, tree, loft, im]));
    expect(onlyIds(m)).toEqual([]);
  });

  it("'cut' changes nothing with the plan cut on", () => {
    const { m, tree, loft, im } = scene();
    const before = planCutJobs(m, {}, LEVEL_0_ID).map((j) => j.id);
    const projBefore = projIds(m);
    m.revolves[tree].planDisplay = 'cut';
    m.lofts[loft].planDisplay = 'cut';
    m.importedModels[im].planDisplay = 'cut';
    expect(planCutJobs(m, {}, LEVEL_0_ID).map((j) => j.id)).toEqual(before);
    expect(projIds(m)).toEqual(projBefore);
    expect(onlyIds(m)).toEqual([]);
  });

  it("a 'projection' revolve, loft or imported model leaves the cut and is drawn whole beside it", () => {
    const { m, wall, tree, loft, im } = scene();
    m.revolves[tree].planDisplay = 'projection';
    m.lofts[loft].planDisplay = 'projection';
    m.importedModels[im].planDisplay = 'projection';
    expect(planDisplayOf(m, tree)).toBe('projection');
    expect(cutIds(m)).toEqual([wall]);
    expect(new Set(onlyIds(m))).toEqual(new Set([tree, loft, im]));
    // The full projection set (plan cut off, and print) is unchanged.
    expect(new Set(projIds(m))).toEqual(new Set([tree, loft, im]));
  });

  it('print leaves a projection element out of the cut poché', () => {
    const { m, tree } = scene();
    const fills = planCutPrint(m, VIEW, LEVEL_0_ID).fills;
    const without = structuredClone(m);
    delete without.revolves[tree];
    m.revolves[tree].planDisplay = 'projection';
    const after = planCutPrint(m, VIEW, LEVEL_0_ID).fills;
    expect(after.length).toBeLessThan(fills.length);
    expect(after).toEqual(planCutPrint(without, VIEW, LEVEL_0_ID).fills);
  });

  it('an object with a plan symbol stays out of both', () => {
    const { m, tree } = scene();
    const gid = createGroup(m, [tree], 'Tree');
    m.revolves[tree].planDisplay = 'projection';
    // Control: without the symbol the group is cut (the member's value is not read).
    expect(cutIds(m)).toContain(gid);
    m.groups[gid].planSymbol = { items: [{ kind: 'circle', center: [0, 0], radius: 500 }] };
    expect(cutIds(m)).not.toContain(gid);
    expect(cutIds(m)).not.toContain(tree);
    expect(onlyIds(m)).toEqual([]);
  });

  it('a projection element on a hidden layer draws nowhere', () => {
    const { m, wall, tree } = scene();
    m.layers['L'] = { id: 'L', name: 'Trees' };
    m.revolves[tree].layerId = 'L';
    m.revolves[tree].planDisplay = 'projection';
    const hidden = { L: true };
    expect(planCutJobs(m, hidden, LEVEL_0_ID).map((j) => j.selectId)).not.toContain(tree);
    expect(planCutJobs(m, hidden, LEVEL_0_ID).map((j) => j.selectId)).toContain(wall);
    const jobs = planProjectionJobs(m, { levelId: LEVEL_0_ID, reno: null, hidden, only: 'projection' });
    expect([...projectionJobMeshes(jobs).keys()]).toEqual([]);
  });

  it("a grouped revolve follows its group (the member's own value is not read)", () => {
    const { m, tree } = scene();
    const gid = createGroup(m, [tree], 'Tree');
    m.revolves[tree].planDisplay = 'projection';
    expect(cutIds(m)).toContain(gid);
    expect(onlyIds(m)).toEqual([]);
  });

  it('survives a save round trip; an unknown value is dropped on load', () => {
    const { m, tree, loft } = scene();
    m.revolves[tree].planDisplay = 'projection';
    (m.lofts[loft] as { planDisplay?: unknown }).planDisplay = 'sideways';
    const back = deserializeModel(serializeModel(m));
    expect(back.revolves[tree].planDisplay).toBe('projection');
    expect(back.lofts[loft].planDisplay).toBeUndefined();
    expect(back.version).toBe(SCHEMA_VERSION);
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(120);
  });

  it('setPlanDisplay sets and clears in one undo step', () => {
    const { m, tree, im } = scene();
    useStore.getState().loadJson(serializeModel(m));
    useStore.getState().setPlanDisplay([tree, im], 'projection');
    expect(useStore.getState().model.revolves[tree].planDisplay).toBe('projection');
    expect(useStore.getState().model.importedModels[im].planDisplay).toBe('projection');
    useStore.getState().setPlanDisplay([tree], null);
    expect('planDisplay' in useStore.getState().model.revolves[tree]).toBe(false);
    useStore.getState().undo();
    expect(useStore.getState().model.revolves[tree].planDisplay).toBe('projection');
    useStore.getState().undo();
    expect(useStore.getState().model.revolves[tree].planDisplay).toBeUndefined();
    expect(useStore.getState().model.importedModels[im].planDisplay).toBeUndefined();
  });
});
