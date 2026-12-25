/**
 * Edit latency on big models (stress pass 2026-11-23): the caches and
 * incremental paths a store commit now relies on, with their invalidation.
 * - arcVariableIndex: one pass over the variable tables per resolve, same
 *   first-binding-wins answer as arcVariableValue.
 * - groupMemberIds: the cached group member set rebuilds on any member change.
 * - shareUnchanged: a commit keeps unchanged records' identity and data.
 */
import './ui/indexedDBStub';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useStore, shareUnchanged, sameModelData } from '@state/store';
import {
  emptyModel,
  createPolygonProfile,
  filletProfileVertex,
  resolveModel,
  type SceneModel,
  type Variable,
} from '@core/index';
import { arcVariableIndex, arcVariableValue, effectiveVariableValue } from '../src/core/variables';
import { groupMemberIds } from '../src/core/slabs';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const v = (id: string, value: number, bindings: Variable['bindings'], expr?: string): Variable => ({
  id,
  name: id,
  value,
  unit: 'mm',
  bindings,
  ...(expr ? { expr } : {}),
});

describe('arcVariableIndex', () => {
  const model = (): SceneModel => {
    const m = emptyModel();
    m.variables = {
      a: v('a', 10, [{ target: 'arcRadius', edgeId: 'e1' }]),
      b: v('b', 20, [{ target: 'arcRadius', edgeId: 'e1' }, { target: 'arcSweep', edgeId: 'e2' }]),
    };
    m.revolves = { r1: { variables: { c: v('c', 30, [{ target: 'arcSweep', edgeId: 'e2' }, { target: 'arcSweep', edgeId: 'e3' }]) } } } as unknown as SceneModel['revolves'];
    m.extrusions = {
      x1: { variables: { d: v('d', 40, [{ target: 'arcSweep', edgeId: 'e3' }, { target: 'arcRadius', edgeId: 'e4' }]) } },
      x2: { variables: { f: v('f', 50, [{ target: 'filletRadius', filletId: 'e5' }]) } },
    } as unknown as SceneModel['extrusions'];
    return m;
  };

  it('answers what arcVariableValue answers for every edge and target (first binding wins)', () => {
    const m = model();
    const index = arcVariableIndex(m);
    for (const edgeId of ['e1', 'e2', 'e3', 'e4', 'e5', 'none'])
      for (const target of ['arcRadius', 'arcSweep'] as const) {
        const hit = index.get(`${target}|${edgeId}`);
        const fromIndex = hit ? effectiveVariableValue(m, hit.table, hit.varId) : undefined;
        expect(fromIndex).toBe(arcVariableValue(m, edgeId, target));
      }
    // Model table before revolves before extrusions, earlier variable first.
    expect(index.get('arcRadius|e1')?.varId).toBe('a');
    expect(index.get('arcSweep|e2')?.varId).toBe('b');
    expect(index.get('arcSweep|e3')?.varId).toBe('c');
    expect(index.get('arcRadius|e4')?.varId).toBe('d');
    // Other targets are not indexed.
    expect(index.size).toBe(4);
  });

  it('is empty for a model with no arc bindings', () => {
    expect(arcVariableIndex(emptyModel()).size).toBe(0);
  });

  it('drives an arc in the solver, and a calculated value follows its input', () => {
    const m = emptyModel();
    const pid = createPolygonProfile(m, [[0, 0], [1000, 0], [1000, 1000], [0, 1000]], 'Square');
    const arcId = filletProfileVertex(m, pid, [1000, 1000], 100).arcEdgeId!;
    m.variables = {
      base: v('base', 30, []),
      sweep: v('sweep', 0, [{ target: 'arcSweep', edgeId: arcId }], '@base * 2'),
    };
    expect(resolveModel(m).edges[arcId].sweep! * (180 / Math.PI)).toBeCloseTo(60, 6);
    m.variables.base.value = 40;
    expect(resolveModel(m).edges[arcId].sweep! * (180 / Math.PI)).toBeCloseTo(80, 6);
  });
});

describe('groupMemberIds cache', () => {
  const model = () =>
    ({
      groups: { g1: { id: 'g1', defId: 'd1' }, g2: { id: 'g2', defId: 'd2' } },
      componentDefs: { d1: { id: 'd1', memberIds: ['a', 'b'] }, d2: { id: 'd2', memberIds: ['c'] } },
    }) as unknown as SceneModel;
  const ids = (m: SceneModel) => [...groupMemberIds(m)].sort();

  it('returns the same set while nothing changes', () => {
    const m = model();
    const first = groupMemberIds(m);
    expect([...first].sort()).toEqual(['a', 'b', 'c']);
    expect(groupMemberIds(m)).toBe(first);
  });

  it('rebuilds when a member is pushed in place', () => {
    const m = model();
    ids(m);
    m.componentDefs.d1.memberIds.push('z');
    expect(ids(m)).toEqual(['a', 'b', 'c', 'z']);
  });

  it('rebuilds when a member list or a definition is replaced', () => {
    const m = model();
    ids(m);
    m.componentDefs.d2.memberIds = ['q'];
    expect(ids(m)).toEqual(['a', 'b', 'q']);
    m.componentDefs.d1 = { ...m.componentDefs.d1, memberIds: ['r'] };
    expect(ids(m)).toEqual(['q', 'r']);
  });

  it('rebuilds when a group is added, removed or repointed', () => {
    const m = model();
    ids(m);
    (m.componentDefs as Record<string, unknown>).d3 = { id: 'd3', memberIds: ['n'] };
    (m.groups as Record<string, unknown>).g3 = { id: 'g3', defId: 'd3' };
    expect(ids(m)).toEqual(['a', 'b', 'c', 'n']);
    delete (m.groups as Record<string, unknown>).g1;
    expect(ids(m)).toEqual(['c', 'n']);
    (m.groups.g2 as { defId: string }).defId = 'd1';
    expect(ids(m)).toEqual(['a', 'b', 'n']);
  });

  it('rebuilds when one group is swapped for another under a new key (same count)', () => {
    const m = model();
    ids(m);
    delete (m.groups as Record<string, unknown>).g2;
    (m.componentDefs as Record<string, unknown>).d4 = { id: 'd4', memberIds: ['w'] };
    (m.groups as Record<string, unknown>).g4 = { id: 'g4', defId: 'd4' };
    expect(ids(m)).toEqual(['a', 'b', 'w']);
  });

  it('a hit walks the groups in place: no per-call table copies (review 2026-11-23)', () => {
    // A hit used to rebuild a stamp with Object.values and fresh arrays, which
    // cost about 0.7 s per edit on the large stress model.
    const m = model();
    const first = groupMemberIds(m);
    const values = vi.spyOn(Object, 'values');
    const keys = vi.spyOn(Object, 'keys');
    try {
      for (let i = 0; i < 100; i++) expect(groupMemberIds(m)).toBe(first);
      expect(values).not.toHaveBeenCalled();
      expect(keys).not.toHaveBeenCalled();
    } finally {
      values.mockRestore();
      keys.mockRestore();
    }
  });

  it('rebuilds when the componentDefs table is replaced', () => {
    const m = model();
    ids(m);
    m.componentDefs = { d1: { id: 'd1', memberIds: ['x'] }, d2: { id: 'd2', memberIds: [] } } as unknown as SceneModel['componentDefs'];
    expect(ids(m)).toEqual(['x']);
  });
});

describe('shareUnchanged', () => {
  const base = () =>
    ({
      version: 1,
      walls: { w1: { id: 'w1', len: 1 }, w2: { id: 'w2', len: 2 } },
      parameters: { p: { id: 'p', value: 5 } },
      list: [1, 2],
    }) as unknown as SceneModel;

  it('returns the previous model when the data is the same', () => {
    const prev = base();
    const r = shareUnchanged(prev, structuredClone(prev));
    expect(r.same).toBe(true);
    expect(r.model).toBe(prev);
  });

  it('keeps unchanged records and tables, takes changed ones', () => {
    const prev = base();
    const next = structuredClone(prev) as unknown as { walls: Record<string, { len: number }>; parameters: unknown };
    next.walls.w2.len = 3;
    const r = shareUnchanged(prev, next as unknown as SceneModel);
    const out = r.model as unknown as { walls: Record<string, unknown>; parameters: unknown; list: unknown };
    const p = prev as unknown as { walls: Record<string, unknown>; parameters: unknown; list: unknown };
    expect(r.same).toBe(false);
    expect(sameModelData(r.model, next)).toBe(true);
    expect(out.walls).not.toBe(p.walls);
    expect(out.walls.w1).toBe(p.walls.w1);
    expect(out.walls.w2).toBe(next.walls.w2);
    expect(out.parameters).toBe(p.parameters);
    expect(out.list).toBe(p.list);
  });

  it('handles added and removed records and fields', () => {
    const prev = base();
    const next = structuredClone(prev) as unknown as Record<string, Record<string, unknown>>;
    delete next.walls.w1;
    next.walls.w3 = { id: 'w3', len: 9 };
    next.extra = { k: 1 };
    const r = shareUnchanged(prev, next as unknown as SceneModel);
    expect(r.same).toBe(false);
    expect(sameModelData(r.model, next)).toBe(true);
    expect(Object.keys((r.model as unknown as Record<string, object>).walls)).toEqual(['w2', 'w3']);
    const dropped = structuredClone(prev) as unknown as Record<string, unknown>;
    delete dropped.list;
    const r2 = shareUnchanged(prev, dropped as unknown as SceneModel);
    expect(r2.same).toBe(false);
    expect('list' in r2.model).toBe(false);
  });

  it("keeps the new key order of a reordered table (data-same counts as unchanged, as before)", () => {
    const prev = base();
    const next = structuredClone(prev) as unknown as Record<string, Record<string, unknown>>;
    next.walls = { w2: next.walls.w2, w1: next.walls.w1 };
    next.parameters.p = { id: 'p', value: 6 };
    const r = shareUnchanged(prev, next as unknown as SceneModel);
    const walls = (r.model as unknown as Record<string, Record<string, unknown>>).walls;
    expect(Object.keys(walls)).toEqual(['w2', 'w1']);
    expect(walls.w1).toBe((prev as unknown as Record<string, Record<string, unknown>>).walls.w1);
    expect(shareUnchanged(prev, { ...(prev as object), walls: next.walls } as unknown as SceneModel).same).toBe(true);
  });
});

describe('store commit: structural sharing', () => {
  const s = () => useStore.getState();

  it('a parameter edit keeps every other table, and undo / redo swap whole snapshots', () => {
    const before = s().model;
    const pid = s().addParameter('Unused', 100);
    const m0 = s().model;
    expect(m0).not.toBe(before);
    s().setParameterValue(pid, 250);
    const m1 = s().model;
    expect(m1.parameters[pid].value).toBe(250);
    expect(m1.parameters).not.toBe(m0.parameters);
    expect(m1.edges).toBe(m0.edges);
    expect(m1.profiles).toBe(m0.profiles);
    expect(m1.extrusions).toBe(m0.extrusions);
    // Snapshots stay immutable: the previous one still holds the old value.
    s().undo();
    expect(s().model).toBe(m0);
    expect(s().model.parameters[pid].value).toBe(100);
    s().redo();
    expect(s().model).toBe(m1);
  });

  it('a no-op edit records no undo step', () => {
    const pid = s().addParameter('Same', 100);
    const m0 = s().model;
    const depth = s().history.past.length;
    s().setParameterValue(pid, 100);
    expect(s().model).toBe(m0);
    expect(s().history.past.length).toBe(depth);
  });

  it('an edit that moves one edge keeps the other edges', () => {
    const m0 = s().model;
    const ids = Object.keys(m0.edges);
    expect(ids.length).toBeGreaterThan(1);
    const pid = Object.keys(m0.parameters)[0];
    s().setParameterValue(pid, m0.parameters[pid].value + 37);
    const m1 = s().model;
    let kept = 0;
    for (const id of ids) {
      if (sameModelData(m0.edges[id], m1.edges[id])) {
        expect(m1.edges[id]).toBe(m0.edges[id]);
        kept++;
      } else expect(m1.edges[id]).not.toBe(m0.edges[id]);
    }
    expect(kept).toBeGreaterThan(0);
  });
});
