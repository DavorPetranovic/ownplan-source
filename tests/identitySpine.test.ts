// @vitest-environment jsdom
/**
 * Identity spine (incremental scale, stage 2): equal-value write guards, the
 * finish value compare's ChangeSet, the change log, and the action log reading
 * the ChangeSet instead of a JSON diff.
 *
 * Guards named by the roadmap:
 * - a no-op touches 0 records, including on a model whose member-vertex
 *   bindings sit on link dependents (the solver moves the bound corner back:
 *   the passes write it, the finish compare restores its identity);
 * - ChangeSet ⊇ diffModelIds on 100 random edits (and every id it names really
 *   changed, so it is the exact set, never a "everything" fallback).
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useStore, sameModelData } from '@state/store';
import {
  emptyModel,
  createPolygonProfile,
  makeId,
  serializeModel,
  LEVEL_0_ID,
  type SceneModel,
  type Id,
} from '@core/index';
import {
  changeSetRecordCount,
  changeSetTouched,
  emptyChangeSet,
  identityChangeSet,
  isEmptyChangeSet,
  mergeChangeSets,
  shareUnchanged,
  type ChangeSet,
} from '@core/changeSet';
import { runCommitPasses } from '@core/commitPipeline';
import { basicStairBuilder, type BasicStairParams } from '@core/stairs/basic';
import { _registerStairBuilderForTests } from '../src/core/stairs/registry';
import { setEnd, setSweep } from '@core/solver/resolve';
import { diffModelIds } from '@core/review/diff';
import { generateStressProject } from '@state/stress/catalog';
import { startCommitProfile, stopCommitProfile, type CommitRecord } from '@state/commitProfile';
import {
  CHANGE_LOG_SIZE,
  changeLogEntries,
  changesSince,
  currentChangeSeq,
  _resetChangeLogForTests,
} from '@state/changeLog';
import { _resetActionLogForTests, enableActionLog, pendingActionEvents } from '@state/actionLog';
import { recordWrites, writtenKeys } from './helpers/writeRecorder';
import type { WriteOp } from '@core/modelWriter';

/** `table/id` (or `top:field`) of every write the passes made through the writer, sorted and unique. */
const opKeys = (ops: WriteOp[]): string[] => [...new Set(ops.map((o) => (o.op === 'setTop' ? `top:${o.field}` : `${o.table}/${o.id}`)))].sort();

const INITIAL_STATE = useStore.getState();
beforeEach(() => _resetChangeLogForTests());
afterEach(() => {
  stopCommitProfile();
  _resetActionLogForTests();
  useStore.setState(INITIAL_STATE, true);
});

const s = () => useStore.getState();
const medium = serializeModel(generateStressProject('medium', 1));

const ids = (c: ChangeSet, t: string) => [...(c.tables.get(t) ?? [])].sort();
const asObj = (c: ChangeSet) => ({ tables: Object.fromEntries([...c.tables].map(([t, v]) => [t, [...v].sort()]).sort()), top: [...c.top].sort(), opaque: c.opaque });

/** Every id diffModelIds names is in the ChangeSet, and every id the ChangeSet names really changed. */
const expectExactSuperset = (before: SceneModel, after: SceneModel, c: ChangeSet) => {
  const d = diffModelIds(before, after);
  for (const [t, list] of Object.entries(d)) {
    const have = c.tables.get(t) ?? new Set();
    const missing = list.filter((id) => !have.has(id));
    expect(missing, `table ${t}: ids diffModelIds names that the ChangeSet misses`).toEqual([]);
  }
  const b = before as unknown as Record<string, Record<string, unknown> | undefined>;
  const a = after as unknown as Record<string, Record<string, unknown> | undefined>;
  for (const [t, set] of c.tables) {
    for (const id of set) {
      const x = b[t]?.[id];
      const y = a[t]?.[id];
      expect(x === undefined || y === undefined || !sameModelData(x, y), `${t}/${id} is listed but did not change`).toBe(true);
    }
  }
};

describe('ChangeSet from the finish compare (shareUnchanged)', () => {
  const base = (): SceneModel => {
    const m = emptyModel();
    createPolygonProfile(m, [[0, 0], [1000, 0], [1000, 1000], [0, 1000]], 'P');
    m.parameters.p1 = { id: 'p1', name: 'A', value: 100 } as never;
    m.parameters.p2 = { id: 'p2', name: 'B', value: 200 } as never;
    return m;
  };

  it('is empty, and returns prev, when nothing changed', () => {
    const prev = base();
    const r = shareUnchanged(prev, structuredClone(prev));
    expect(r.same).toBe(true);
    expect(r.model).toBe(prev);
    expect(isEmptyChangeSet(r.changes)).toBe(true);
  });

  it('names changed, added and removed records, and the tables replaced', () => {
    const prev = base();
    const next = structuredClone(prev);
    next.parameters.p1.value = 150; // changed
    delete (next.parameters as Record<string, unknown>).p2; // removed
    next.parameters.p3 = { id: 'p3', name: 'C', value: 1 } as never; // added
    const eid = Object.keys(next.edges)[0];
    next.edges[eid].start = [5, 5];
    const r = shareUnchanged(prev, next);
    expect(r.same).toBe(false);
    expect(ids(r.changes, 'parameters')).toEqual(['p1', 'p2', 'p3']);
    expect(ids(r.changes, 'edges')).toEqual([eid]);
    expect([...r.changes.top].sort()).toEqual(['edges', 'parameters']);
    expect(r.changes.tables.has('profiles')).toBe(false);
    expect(r.model.profiles).toBe(prev.profiles);
    // Contract: the commit's ChangeSet is exactly the identity diff of its result.
    expect(asObj(identityChangeSet(prev, r.model))).toEqual(asObj(r.changes));
  });

  it('names a scalar field, a table that appeared and one that went away', () => {
    const prev = base() as unknown as Record<string, unknown>;
    prev.oldTable = { a: { id: 'a' } };
    const next = structuredClone(prev);
    next.version = 9999;
    delete next.oldTable;
    next.newTable = { b: { id: 'b' }, c: { id: 'c' } };
    const r = shareUnchanged(prev as unknown as SceneModel, next as unknown as SceneModel);
    expect([...r.changes.top].sort()).toEqual(['newTable', 'oldTable', 'version']);
    expect(ids(r.changes, 'oldTable')).toEqual(['a']);
    expect(ids(r.changes, 'newTable')).toEqual(['b', 'c']);
    expect(asObj(identityChangeSet(prev as unknown as SceneModel, r.model))).toEqual(asObj(r.changes));
  });

  it('a key re-order alone stays a no-op, as before', () => {
    const prev = base();
    const next = structuredClone(prev);
    next.parameters = { p2: next.parameters.p2, p1: next.parameters.p1 };
    const r = shareUnchanged(prev, next);
    expect(r.same).toBe(true);
    expect(isEmptyChangeSet(r.changes)).toBe(true);
  });

  it('touched payload and merge', () => {
    const a = emptyChangeSet();
    a.tables.set('walls', new Set(['w1']));
    a.top.add('walls');
    const b = emptyChangeSet();
    b.tables.set('walls', new Set(['w2']));
    b.tables.set('edges', new Set(['e1']));
    b.top.add('walls').add('edges');
    const m = mergeChangeSets([a, b]);
    expect(changeSetTouched(m)).toEqual({ walls: ['w1', 'w2'], edges: ['e1'] });
    expect(changeSetRecordCount(m)).toBe(3);
  });
});

/** A unit box whose bottom edge is a link dependent of its top edge, with a model
 *  variable binding corner 0 (the bottom edge's start) to y = 50: every commit the
 *  member-shape pass writes the corner and the solver moves it back. */
const memberVertexOnLinkDependent = (): { m: SceneModel; bottom: Id; left: Id } => {
  const m = emptyModel();
  const pid = createPolygonProfile(m, [[0, 0], [1000, 0], [1000, 1000], [0, 1000]], 'P');
  const exId = makeId('extrusion');
  m.extrusions[exId] = { id: exId, name: 'S', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 3000, levelId: LEVEL_0_ID };
  const [bottom, , top, left] = m.profiles[pid].edgeIds;
  m.links.l1 = { id: 'l1', type: 'parallelOffset', referenceEdgeId: top, dependentEdgeId: bottom, distance: 1000, side: 'left' };
  m.variables = {
    ...(m.variables ?? {}),
    vy: { id: 'vy', name: 'CornerY', value: 50, unit: 'mm', bindings: [{ target: 'memberVertex', memberId: exId, index: 0, coord: 1 }] },
  } as SceneModel['variables'];
  return { m, bottom, left };
};

describe('no-op commits touch 0 records', () => {
  const noop = () => {
    // A commit whose transform changes nothing: a parameter set to its own value.
    const pid = Object.keys(s().model.parameters)[0] ?? s().addParameter('Same', 100);
    s().setParameterValue(pid, s().model.parameters[pid].value);
  };

  it('on medium: same model, no undo step, empty ChangeSet, nothing logged, touched = {}', () => {
    s().loadJson(medium);
    noop(); // settle once after load
    enableActionLog();
    const m0 = s().model;
    const depth = s().history.past.length;
    const seq = currentChangeSeq();
    startCommitProfile({ keepModels: true });
    noop();
    const [rec] = stopCommitProfile();
    expect(rec.unchanged).toBe(true);
    expect(s().model).toBe(m0);
    expect(s().history.past.length).toBe(depth);
    expect(isEmptyChangeSet(rec.changes!)).toBe(true);
    expect(currentChangeSeq()).toBe(seq);
    expect(pendingActionEvents().at(-1)?.touched).toEqual({});
  });

  it('the commit passes write nothing and copy no record on a settled model, edges included (medium)', () => {
    s().loadJson(medium);
    noop();
    const base = structuredClone(s().model);
    const rec = recordWrites(base);
    const ops: WriteOp[] = [];
    const r = runCommitPasses(rec.model, rec.model, { trace: (o) => ops.push(o) });
    expect(r.refusal).toBeNull();
    // Stage 4: the passes never write their input; every write goes through the writer, and there is none.
    expect(writtenKeys(rec.log)).toEqual([]);
    expect(opKeys(ops)).toEqual([]);
    // By identity: no record of the result is a new object, edges included (the solver's
    // edge clones are merged back only where it moved an edge, commitPipeline.ts mergeSolved).
    expect([...rec.copiedRecords(r.next).keys()]).toEqual([]);
  });

  it('the trace and the identity check see writes made after the solver (stale member placement)', () => {
    s().loadJson(medium);
    noop();
    const m = structuredClone(s().model);
    const plId = Object.keys(m.memberPlacements ?? {}).find((id) => m.extrusions[id]?.outerProfileId);
    expect(plId).toBeTruthy();
    const pl = m.memberPlacements![plId!];
    // Pretend the member was placed 10 mm short: reposition (after the solver) moves it back.
    pl.appliedX = (pl.appliedX ?? 0) - 10;
    const edgeIds = m.profiles[m.extrusions[plId!].outerProfileId].edgeIds;
    const rec = recordWrites(m);
    const ops: WriteOp[] = [];
    const r = runCommitPasses(rec.model, rec.model, { trace: (o) => ops.push(o) });
    expect(writtenKeys(rec.log)).toEqual([]);
    const keys = opKeys(ops);
    expect(keys).toEqual(expect.arrayContaining([`memberPlacements/${plId}`, ...edgeIds.map((e) => `edges/${e}`)]));
    const copies = rec.copiedRecords(r.next);
    expect(copies.get(`memberPlacements/${plId}`)).toEqual({ dataEqual: false });
    for (const e of edgeIds) expect(copies.get(`edges/${e}`)).toEqual({ dataEqual: false });
    // The input was not written: its placement is still the stale one.
    expect(m.memberPlacements![plId!].appliedX).toBe(pl.appliedX);
  });

  it('with a member-vertex binding on a link dependent: the passes write the corner, finish hands identity back', () => {
    const { m, bottom, left } = memberVertexOnLinkDependent();
    s().loadJson(serializeModel(m));
    noop();
    noop();
    const m0 = s().model;
    // The solver holds the bottom edge on its link: the bound corner went back to y = 0.
    expect(m0.edges[bottom].start[1]).toBeCloseTo(0, 9);
    startCommitProfile({ keepModels: true });
    noop();
    const [rec] = stopCommitProfile();
    expect(rec.unchanged).toBe(true);
    expect(s().model).toBe(m0);
    expect(isEmptyChangeSet(rec.changes!)).toBe(true);
    // What the finish compare is for: the passes did write the two edges at the corner
    // (a real, non-equal write that the solver undid), and nothing else.
    const wr = recordWrites(structuredClone(m0));
    const ops: WriteOp[] = [];
    const r = runCommitPasses(wr.model, wr.model, { trace: (o) => ops.push(o) });
    expect(writtenKeys(wr.log)).toEqual([]);
    expect(opKeys(ops)).toEqual([`edges/${bottom}`, `edges/${left}`].sort());
    // The member-shape pass wrote the corner (a real change), the solver put it back: the
    // two edges come out as new objects holding the input's data, for finish to restore.
    expect([...wr.copiedRecords(r.next)]).toEqual(
      expect.arrayContaining([[`edges/${bottom}`, { dataEqual: true }], [`edges/${left}`, { dataEqual: true }]]),
    );
    expect(wr.copiedRecords(r.next).size).toBe(2);
  });
});

/** Stage 2 review fix: the stress models carry no stair that fits, no memberVariable
 *  binding, no tilt and no calculated parameter, so the write guards at those sites
 *  were never reached. One small model that reaches each of them. */
const guardSitesFixture = (): { m: SceneModel; exId: Id; legVar: Id } => {
  const m = emptyModel();
  const pid = createPolygonProfile(m, [[0, 0], [1000, 0], [1000, 1000], [0, 1000]], 'P');
  const exId = makeId('extrusion');
  const legVar = 'mr';
  m.extrusions[exId] = {
    id: exId, name: 'S', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 3000, levelId: LEVEL_0_ID,
    tilt: { pivot: [500, 250], pivotZ: 100, axisDir: [1, 0], angle: (10 * Math.PI) / 180 },
    variables: { [legVar]: { id: legVar, name: 'Radius', value: 40, unit: 'mm', bindings: [] } },
  } as SceneModel['extrusions'][string];
  m.variables = {
    ...(m.variables ?? {}),
    va: { id: 'va', name: 'LegRadius', value: 40, unit: 'mm', bindings: [{ target: 'memberVariable', memberId: exId, varId: legVar }] },
    tx: { id: 'tx', name: 'PivotX', value: 500, unit: 'mm', bindings: [{ target: 'memberTilt', memberId: exId, field: 'pivotX' }] },
    ty: { id: 'ty', name: 'PivotY', value: 250, unit: 'mm', bindings: [{ target: 'memberTilt', memberId: exId, field: 'pivotY' }] },
    tz: { id: 'tz', name: 'PivotZ', value: 100, unit: 'mm', bindings: [{ target: 'memberTilt', memberId: exId, field: 'pivotZ' }] },
    ta: { id: 'ta', name: 'Lean', value: 10, unit: 'deg', bindings: [{ target: 'memberTilt', memberId: exId, field: 'angle' }] },
  } as SceneModel['variables'];
  m.parameters.pa = { id: 'pa', name: 'A', value: 100 } as never;
  m.parameters.pc = { id: 'pc', name: 'C', value: 200, expr: '@pa * 2' } as never;
  return { m, exId, legVar };
};

describe('write guards at sites the stress models do not reach (review fix)', () => {
  const settled = () => {
    const { m, exId, legVar } = guardSitesFixture();
    s().loadJson(serializeModel(m));
    const stairId = s().addStair({ position: [3000, 0] });
    s().setParameterValue('pa', 100);
    return { exId, legVar, stairId };
  };

  it('every site is live: the passes do write when the bound value differs', () => {
    const { exId, legVar, stairId } = settled();
    const m = structuredClone(s().model);
    // The stair is one fitToSite moves (a stale riser count), so its guard is reached.
    const st = m.stairs![stairId];
    const risers = (st.params as { risers?: number }).risers;
    expect(typeof risers).toBe('number');
    expect((st.params as { risersAuto?: boolean }).risersAuto).toBe(true);
    // A stair with its own height (no storey above in this model), so the fit has a rise to count.
    m.stairs![stairId] = { ...st, topLinked: false, height: 2800 };
    (st.params as { risers: number }).risers = risers! + 40;
    m.extrusions[exId].variables![legVar].value = 41;
    m.extrusions[exId].tilt = { ...m.extrusions[exId].tilt!, pivot: [1, 1], pivotZ: 0, angle: 0 };
    m.parameters.pc = { ...m.parameters.pc, value: 1 };
    const wr = recordWrites(m);
    const ops: WriteOp[] = [];
    const r = runCommitPasses(wr.model, wr.model, { trace: (o) => ops.push(o) });
    expect(r.refusal).toBeNull();
    expect(writtenKeys(wr.log)).toEqual([]);
    expect(opKeys(ops)).toEqual(expect.arrayContaining([`extrusions/${exId}`, `stairs/${stairId}`, 'top:parameters']));
    const ex = r.next.extrusions[exId];
    expect(ex.variables![legVar].value).toBe(40);
    expect(ex.tilt!.pivot).toEqual([500, 250]);
    expect(ex.tilt!.pivotZ).toBe(100);
    expect(ex.tilt!.angle).toBe((10 * Math.PI) / 180);
    expect((r.next.stairs![stairId].params as { risers: number }).risers).not.toBe(risers! + 40);
    expect(r.next.parameters.pc.value).toBe(200);
  });

  it('on the settled model the passes write nothing (stair fit, member variable, tilt pivot / pivotZ / angle, calculated parameters)', () => {
    const { stairId } = settled();
    const m = structuredClone(s().model);
    // Preconditions: each guard is reached with an equal value, not skipped earlier.
    expect(m.parameters.pc.value).toBe(200);
    // The built-in builders' fitToSite answer null on a fitted stair, so the guard in
    // fitStairsToSites (stairs/edit.ts) is reached only by a builder that hands back its
    // current params: a basic stair under a test id whose fit echoes them.
    const echoId = 'stair_echo';
    m.stairs![echoId] = { ...structuredClone(m.stairs![stairId]), id: echoId, builder: 'echo-fit' };
    const fitted: string[] = [];
    const undo = _registerStairBuilderForTests({
      ...basicStairBuilder,
      id: 'echo-fit',
      fitToSite: (p: BasicStairParams) => (fitted.push('x'), { ...p }),
    });
    try {
      const wr = recordWrites(m);
      const ops: WriteOp[] = [];
      const r = runCommitPasses(wr.model, wr.model, { trace: (o) => ops.push(o) });
      expect(r.refusal).toBeNull();
      expect(fitted.length).toBeGreaterThan(0);
      expect(writtenKeys(wr.log)).toEqual([]);
      // Every guard skipped its write: the writer saw none, and nothing is a new object.
      expect(opKeys(ops)).toEqual([]);
      expect([...wr.copiedRecords(r.next).keys()]).toEqual([]);
    } finally {
      undo();
    }
  });
});

describe('ChangeSet ⊇ diffModelIds on 100 random edits (medium)', () => {
  it('commit steps are exact supersets, logged once each; undo and redo log their identity diff', () => {
    s().loadJson(medium);
    let seed = 20261124;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
    const sel = (patch: Partial<Record<string, Id[]>>) =>
      ({ edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], importedModelIds: [], ...patch }) as never;
    const move = (patch: Partial<Record<string, Id[]>>, dx: number, dy: number) => {
      s().startSelectionMove(sel(patch));
      s().setMoveBase([0, 0]);
      s().setMoveDelta('x', dx);
      s().setMoveDelta('y', dy);
      s().commitMove();
    };
    const widthGroups = () =>
      Object.values(s().model.groups).filter((g) => Object.values(g.variables ?? {}).some((v) => v.name === 'Width' && !v.expr));
    const edits: Array<() => void> = [
      () => {
        const p = pick(Object.values(s().model.parameters).filter((x) => !x.expr));
        s().setParameterValue(p.id, p.value + Math.round(rnd() * 40 - 20));
      },
      () => move({ wallIds: [pick(Object.keys(s().model.walls))] }, Math.round(rnd() * 400 - 200), Math.round(rnd() * 400 - 200)),
      () => move({ edgeIds: [pick(Object.keys(s().model.edges))] }, Math.round(rnd() * 200 - 100), 0),
      () => move({ groupIds: [pick(Object.keys(s().model.groups))] }, 0, Math.round(rnd() * 300 - 150)),
      () => {
        const g = pick(widthGroups());
        const v = Object.values(g.variables!).find((x) => x.name === 'Width')!;
        s().setVariableValue({ kind: 'group', id: g.id } as never, v.id, v.value + Math.round(rnd() * 60 - 30));
      },
      () => s().addParameter(`R${Math.floor(rnd() * 1e6)}`, Math.round(rnd() * 1000)),
      () => {
        const a = Object.keys(s().model.annotations);
        if (a.length) s().deleteAnnotation(pick(a));
      },
      () => s().renameWall(pick(Object.keys(s().model.walls)), `W${Math.floor(rnd() * 100)}`),
      () => s().setWallHeight(pick(Object.keys(s().model.walls)), 2400 + Math.round(rnd() * 600)),
    ];

    let commits = 0;
    let checkedUndo = 0;
    let extra = 0;
    for (let i = 0; i < 100; i++) {
      const before = s().model;
      const seq = currentChangeSeq();
      startCommitProfile({ keepModels: true });
      pick(edits)();
      const recs: CommitRecord[] = stopCommitProfile();
      for (const r of recs) {
        if (r.refused) continue;
        commits++;
        const c = r.changes!;
        expectExactSuperset(r.before, r.after, c);
        // The commit's ChangeSet is exactly the identity diff of its result.
        expect(asObj(identityChangeSet(r.before, r.after))).toEqual(asObj(c));
        const named = Object.values(diffModelIds(r.before, r.after)).reduce((n, l) => n + l.length, 0);
        extra += changeSetRecordCount(c) - named;
        if (r.unchanged) expect(isEmptyChangeSet(c)).toBe(true);
      }
      // Each model step was logged once, from the commit's own ChangeSet.
      const steps = recs.filter((r) => !r.refused && !r.unchanged);
      expect(currentChangeSeq() - seq).toBe(steps.length);
      const logged = changeLogEntries().slice(-steps.length);
      if (steps.length) {
        expect(logged.map((e) => e.source)).toEqual(steps.map(() => 'commit'));
        expect(logged.map((e) => e.changes)).toEqual(steps.map((r) => r.changes));
      }
      // Every tenth edit: undo then redo; both steps are logged as identity diffs, which are exact.
      if (i % 10 === 9 && s().history.past.length) {
        const after = s().model;
        s().undo();
        const u = changeLogEntries().at(-1)!;
        expect(u.source).toBe('identity');
        expectExactSuperset(after, s().model, u.changes);
        s().redo();
        expect(s().model).toBe(after);
        expectExactSuperset(s().history.past.at(-1)!, after, changeLogEntries().at(-1)!.changes);
        checkedUndo++;
      }
      expect(s().model === before || currentChangeSeq() > seq).toBe(true);
    }
    expect(commits).toBeGreaterThanOrEqual(100);
    expect(checkedUndo).toBeGreaterThan(0);
    // Not a requirement, but report: ids the ChangeSet adds over diffModelIds (JSON-equal, data-different).
    expect(extra).toBeGreaterThanOrEqual(0);
  });

  it('the action log carries the ChangeSet as touched', () => {
    s().loadJson(medium);
    enableActionLog();
    const w = Object.keys(s().model.walls)[0];
    startCommitProfile({ keepModels: true });
    s().setWallHeight(w, 2777);
    const [rec] = stopCommitProfile();
    const ev = pendingActionEvents().at(-1)!;
    expect(ev.touched).toEqual(changeSetTouched(rec.changes!));
    expect(ev.touched.walls).toEqual([w]);
    const d = diffModelIds(rec.before, rec.after);
    for (const [t, list] of Object.entries(d)) expect(new Set(ev.touched[t])).toEqual(new Set(list));
  });
});

describe('a one-edge commit reports 1-4 edges', () => {
  it('moving one free profile edge names that edge and its healed neighbours only', () => {
    s().loadJson(medium);
    const m = s().model;
    const linked = new Set<Id>();
    for (const l of Object.values(m.links)) (linked.add(l.referenceEdgeId), linked.add(l.dependentEdgeId));
    const eid = Object.keys(m.edges).find((id) => !linked.has(id) && Object.values(m.profiles).some((p) => p.edgeIds.includes(id)))!;
    startCommitProfile({ keepModels: true });
    s().startSelectionMove({ edgeIds: [eid], extrusionIds: [], revolveIds: [], wallIds: [], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], importedModelIds: [] } as never);
    s().setMoveBase([0, 0]);
    s().setMoveDelta('x', 37);
    s().commitMove();
    const [rec] = stopCommitProfile();
    const edges = rec.changes!.tables.get('edges') ?? new Set();
    expect(edges.has(eid)).toBe(true);
    expect(edges.size).toBeGreaterThanOrEqual(1);
    expect(edges.size).toBeLessThanOrEqual(4);
  });
});

describe('solver write guards (setSweep, setEnd)', () => {
  // The cell kernel writes through these since stage 10 (cellKernel.ts); this is their
  // direct mutation check (review fix, stage 2).
  const edge = () => ({ id: 'e', profileId: 'p', start: [1, 2] as [number, number], end: [3, 4] as [number, number], sweep: 0.5 });
  it('an equal end keeps its array, a different one (or -0) is replaced', () => {
    const e = edge();
    const start = e.start;
    setEnd(e as never, 'start', [1, 2]);
    expect(e.start).toBe(start);
    setEnd(e as never, 'start', [-0, 2]);
    expect(e.start).not.toBe(start);
    expect(Object.is(e.start[0], -0)).toBe(true);
    setEnd(e as never, 'end', [3, 5]);
    expect(e.end).toEqual([3, 5]);
  });
  it('an equal sweep is not reassigned, a non-arc sweep removes the key', () => {
    const e = edge();
    const writes: string[] = [];
    const p = new Proxy(e, { set: (t, k, v) => (writes.push(String(k)), Reflect.set(t, k, v)) });
    setSweep(p as never, 0.5);
    expect(writes).toEqual([]);
    setSweep(p as never, 0.6);
    expect(writes).toEqual(['sweep']);
    setSweep(p as never, 0);
    expect('sweep' in e).toBe(false);
  });
});

describe('change log', () => {
  it('changesSince merges the steps after a seq, and asks for a full rebuild past the ring', () => {
    s().loadJson(medium);
    const pid = s().addParameter('Log', 1);
    const start = currentChangeSeq();
    s().setParameterValue(pid, 2);
    const w = Object.keys(s().model.walls)[0];
    s().setWallHeight(w, 2555);
    const r = changesSince(start);
    expect(r.full).toBe(false);
    if (!r.full) {
      expect(r.changes.tables.get('parameters')?.has(pid)).toBe(true);
      expect(r.changes.tables.get('walls')?.has(w)).toBe(true);
    }
    expect(changesSince(currentChangeSeq())).toMatchObject({ full: false });
    for (let i = 0; i < CHANGE_LOG_SIZE + 2; i++) s().setParameterValue(pid, 10 + i);
    expect(changesSince(start).full).toBe(true);
    expect(changesSince(currentChangeSeq() + 5).full).toBe(true);
  });

  it('a load is logged as opaque', () => {
    s().loadJson(medium);
    const e = changeLogEntries().at(-1)!;
    expect(e.source).toBe('identity');
    expect(e.changes.opaque).toBe(true);
  });
});
