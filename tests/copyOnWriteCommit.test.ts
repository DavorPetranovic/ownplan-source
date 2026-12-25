// @vitest-environment jsdom
/**
 * Copy-on-write commit (incremental scale, stage 4): the ModelWriter, the
 * solver merge, the finish compare's same-table fast path, the Mutative draft
 * the transform runs on, and the shadow check that vitest runs on every
 * commit. The whole-pipeline guards are the commitEquivalence harness
 * (tests/commitEquivalence.test.ts) and the full suite, which runs with every
 * model deep-frozen and verifyCommits on.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serializeModel, type SceneModel } from '@core/index';
import { ModelWriter, copyData, inPlaceWriter, type WriteOp } from '@core/modelWriter';
import { mergeSolved } from '@core/commitPipeline';
import { shareUnchanged, identityChangeSet } from '@core/changeSet';
import { cloneData, readSnapshot } from '@core/cloneData';
import { shareUnchanged as frozenShare } from './oracle/frozenCommit/changeSet';
import { generateStressProject } from '@state/stress/catalog';
import { cloneForEdit, runCommitTransform, useStore } from '@state/store';
import {
  draftFallbackEnabled,
  draftTransform,
  freezeModel,
  isDraftFailure,
  setDraftFallback,
  setInjectDraftFailure,
  setVerifyCommits,
  verifyCommit,
  verifyCommitsEnabled,
} from '@state/commitDraft';
import { LEVEL_0_ID, createStair, emptyModel, makeId, recordingIds, withIdReplay, withIdSource } from '@core/index';
import { startCommitProfile, stopCommitProfile } from '@state/commitProfile';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  stopCommitProfile();
  setDraftFallback(null);
  setInjectDraftFailure(false);
  useStore.setState(INITIAL_STATE, true);
});
const s = () => useStore.getState();

const deepFrozen = (x: unknown): boolean =>
  !x || typeof x !== 'object' || (Object.isFrozen(x) && Object.values(x).every(deepFrozen));

const medium = (): SceneModel => {
  const m = generateStressProject('medium', 1);
  freezeModel(m);
  return m;
};

/** A seeded generator (mulberry32). */
const rng = (seed: number) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

describe('ModelWriter', () => {
  it('copies a record once, deep, and never writes the start model', () => {
    const m = medium();
    const ops: WriteOp[] = [];
    const w = new ModelWriter(m, (o) => ops.push(o));
    const id = Object.keys(m.edges)[0];
    const e = w.edit('edges', id)!;
    expect(e).not.toBe(m.edges[id]);
    expect(e).toEqual(m.edges[id]);
    expect(e.start).not.toBe(m.edges[id].start);
    e.start[0] += 1;
    expect(w.edit('edges', id)).toBe(e); // once per writer
    expect(w.model.edges[id]).toBe(e); // reads see the write
    expect(m.edges[id].start[0]).toBe(e.start[0] - 1);
    expect(w.model.walls).toBe(m.walls); // untouched tables stay shared
    expect(w.model.edges).not.toBe(m.edges);
    expect(w.edit('edges', 'nope')).toBeUndefined();
    expect(ops).toEqual([{ op: 'edit', table: 'edges', id }]);
    expect(deepFrozen(m)).toBe(true);
  });

  it('put, remove and setTop; a put record is copied on its next edit', () => {
    const m = medium();
    const w = new ModelWriter(m);
    expect(w.dirty).toBe(false);
    const wallId = Object.keys(m.walls)[0];
    const rec = { ...m.walls[wallId], name: 'X' };
    w.put('walls', wallId, rec);
    expect(w.model.walls[wallId]).toBe(rec);
    const again = w.edit('walls', wallId)!;
    expect(again).not.toBe(rec); // rec shares nested arrays with the base: copied before writing
    expect(again.baseline).not.toBe(m.walls[wallId].baseline);
    const annId = Object.keys(m.annotations)[0];
    w.remove('annotations', annId);
    expect(annId in w.model.annotations).toBe(false);
    expect(annId in m.annotations).toBe(true);
    w.remove('annotations', 'nope');
    w.setTop('sheetOrder', ['renamed']);
    expect(w.model.sheetOrder).toEqual(['renamed']);
    expect(m.sheetOrder).not.toEqual(['renamed']);
    expect(w.dirty).toBe(true);
    // A table created by a put (absent before).
    const w2 = new ModelWriter({ ...m, memberPlacements: undefined });
    w2.put('memberPlacements', 'x', { memberId: 'x' });
    expect(w2.model.memberPlacements).toEqual({ x: { memberId: 'x' } });
  });

  it('inPlaceWriter writes into the model it was given', () => {
    const m = structuredClone(generateStressProject('medium', 1));
    const w = inPlaceWriter(m);
    const id = Object.keys(m.edges)[0];
    const e = w.edit('edges', id)!;
    expect(e).toBe(m.edges[id]);
    w.put('memberPlacements', 'x', { memberId: 'x' });
    expect(m.memberPlacements!.x).toEqual({ memberId: 'x' });
    w.remove('memberPlacements', 'x');
    expect(m.memberPlacements!.x).toBeUndefined();
  });

  // Stage 12 fix 2: the same-commit settle asks whether reposition changed an edge.
  it('a journal lists each record written since it opened, as it was before (an owned record is copied again)', () => {
    const m = structuredClone(generateStressProject('medium', 1));
    const [a, b, c] = Object.keys(m.edges);
    const w = new ModelWriter(m);
    const own = w.edit('edges', a)!;
    own.start = [1, 2];
    w.beginJournal('edges');
    const again = w.edit('edges', a)!;
    expect(again).not.toBe(own); // ownership given up: the record as it was stays intact
    again.start = [3, 4];
    w.edit('edges', a)!.end = [5, 6]; // a second write keeps the first "before"
    w.put('edges', b, { ...m.edges[b] });
    w.remove('edges', c);
    w.put('edges', 'new', { ...m.edges[b], id: 'new' });
    const j = w.endJournal('edges');
    expect([...j.keys()]).toEqual([a, b, c, 'new']);
    expect((j.get(a) as { start: number[] }).start).toEqual([1, 2]);
    expect(j.get(b)).toBe(m.edges[b]);
    expect(j.get(c)).toBe(m.edges[c]);
    expect(j.get('new')).toBeUndefined();
    expect(w.model.edges[a].start).toEqual([3, 4]);
    // Closed: later writes are not recorded.
    w.edit('edges', b);
    expect(w.endJournal('edges').size).toBe(0);
  });

  it('copyData keeps key order and keys holding undefined', () => {
    const x = { b: 1, a: [1, { c: undefined }], d: undefined, t: new Float32Array([1, 2]) };
    const y = copyData(x);
    expect(Object.keys(y)).toEqual(['b', 'a', 'd', 't']);
    expect('d' in y && 'c' in (y.a[1] as object)).toBe(true);
    expect(y.t).not.toBe(x.t);
    expect([...y.t]).toEqual([1, 2]);
  });
});

describe('mergeSolved', () => {
  it('keeps the input record for an edge the solve left alone, puts the moved ones', () => {
    const m = medium();
    const w = new ModelWriter(m);
    const [a, b] = Object.keys(m.edges);
    const solved = {
      ...m,
      edges: Object.fromEntries(Object.entries(m.edges).map(([id, e]) => [id, { ...e, start: [...e.start] as [number, number], end: [...e.end] as [number, number] }])),
    } as SceneModel;
    solved.edges[b] = { ...solved.edges[b], end: [solved.edges[b].end[0] + 1, solved.edges[b].end[1]] };
    mergeSolved(w, m, solved);
    expect(w.model.edges[a]).toBe(m.edges[a]);
    expect(w.model.edges[b]).toBe(solved.edges[b]);
    expect(Object.keys(w.model.edges).filter((id) => w.model.edges[id] !== m.edges[id])).toEqual([b]);
  });

  it('a sweep the solve removed or set counts as a change; -0 against 0 too', () => {
    const m = medium();
    const id = Object.keys(m.edges)[0];
    const e = m.edges[id];
    for (const changed of [{ ...e, sweep: 0.5 }, { ...e, start: [e.start[0] === 0 ? -0 : e.start[0] + 1e-12, e.start[1]] as [number, number] }]) {
      const w = new ModelWriter(m);
      mergeSolved(w, m, { ...m, edges: { ...m.edges, [id]: changed } });
      expect(w.model.edges[id]).toBe(changed);
    }
  });
});

describe('finish compare: the same-table fast path changes nothing', () => {
  it('shareUnchanged equals the frozen stage 3 copy on 60 seeded structurally shared edits (medium)', () => {
    const base = medium();
    const rand = rng(4);
    const tables = Object.keys(base).filter((k) => {
      const v = (base as unknown as Record<string, unknown>)[k];
      return v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0;
    });
    for (let i = 0; i < 60; i++) {
      const next = { ...(base as unknown as Record<string, unknown>) };
      const n = 1 + Math.floor(rand() * 3);
      for (let j = 0; j < n; j++) {
        const t = tables[Math.floor(rand() * tables.length)];
        const tab = { ...(next[t] as Record<string, unknown>) };
        const ids = Object.keys(tab);
        const id = ids[Math.floor(rand() * ids.length)];
        const r = rand();
        if (r < 0.3) tab[id] = structuredClone(tab[id]); // data-equal copy: identity must come back
        else if (r < 0.55) tab[id] = { ...(tab[id] as object), __probe: i };
        else if (r < 0.7) delete tab[id];
        else if (r < 0.8) tab[`new_${i}_${j}`] = { id: `new_${i}_${j}` };
        else if (r < 0.9) {
          // re-order only
          const { [id]: moved, ...rest } = tab;
          Object.assign(tab, {});
          next[t] = { ...rest, [id]: moved };
          continue;
        } else next.name = `n${i}`;
        next[t] = tab;
      }
      const live = shareUnchanged(base, next as unknown as SceneModel);
      const ref = frozenShare(base, next as unknown as SceneModel);
      expect(live.same).toBe(ref.same);
      expect(live.model).toEqual(ref.model);
      const asObj = (c: typeof live.changes) => ({ t: [...c.tables].map(([k, v]) => [k, [...v].sort()]).sort(), top: [...c.top].sort(), o: c.opaque });
      expect(asObj(live.changes)).toEqual(asObj(ref.changes));
      // Identity: what the live result replaced is what the reference names.
      expect(asObj(identityChangeSet(base, live.model))).toEqual(live.same ? asObj(identityChangeSet(base, base)) : asObj(ref.changes));
      if (live.same) expect(live.model).toBe(base);
    }
  });
});

describe('the transform on a copy-on-write draft', () => {
  it('shares every table and record the transform did not write', () => {
    const m = medium();
    const wallId = Object.keys(m.walls)[0];
    const out = draftTransform(m, (d) => {
      d.walls[wallId].height = (d.walls[wallId].height ?? 0) + 1;
      return d;
    });
    expect(out).not.toBe(m);
    expect(out.edges).toBe(m.edges);
    const changed = Object.keys(out.walls).filter((id) => out.walls[id] !== m.walls[id]);
    expect(changed).toEqual([wallId]);
    expect(out.walls[wallId].baseline).toBe(m.walls[wallId].baseline);
  });

  it('leaves an unfrozen base as it was (the draft writes copies, never the base)', () => {
    // Unfrozen on purpose: a write into the base would land silently here, so
    // only the data compare can catch it.
    const m = generateStressProject('medium', 1);
    expect(Object.isFrozen(m)).toBe(false);
    const copy = structuredClone(m);
    const [wallId, otherId] = Object.keys(m.walls);
    const edgeId = Object.keys(m.edges)[0];
    const out = draftTransform(m, (d) => {
      d.walls[wallId].height = (d.walls[wallId].height ?? 0) + 1;
      d.walls[otherId].baseline[0][0] += 5;
      d.edges[edgeId].start[1] -= 7;
      delete d.walls[Object.keys(d.walls)[2]];
      return d;
    });
    expect(m).toEqual(copy);
    expect(out.walls[wallId].height).toBe((copy.walls[wallId].height ?? 0) + 1);
    expect(out.edges[edgeId].start[1]).toBe(copy.edges[edgeId].start[1] - 7);
  });

  it('a transform that returns a new model built from the draft, and cloneData of a draft record', () => {
    const m = medium();
    const wallId = Object.keys(m.walls)[0];
    const out = draftTransform(m, (d) => ({ ...d, walls: { ...d.walls, copy: { ...cloneData(d.walls[wallId]), id: 'copy' } } }));
    expect(out.walls.copy).toEqual({ ...m.walls[wallId], id: 'copy' });
    expect(out.walls[wallId]).toBe(m.walls[wallId]);
    expect(out.edges).toBe(m.edges);
    // Outside a draft cloneData is structuredClone.
    expect(cloneData(m.walls[wallId])).toEqual(m.walls[wallId]);
  });

  it('readSnapshot hands read-only work a plain view of the draft, with the writes made so far', () => {
    const m = medium();
    const wallId = Object.keys(m.walls)[0];
    const otherId = Object.keys(m.walls)[1];
    let seen: SceneModel | null = null;
    draftTransform(m, (d) => {
      d.walls[wallId].height = 1234;
      seen = readSnapshot(d);
      return d;
    });
    expect(seen!.walls[wallId].height).toBe(1234);
    expect(seen!.walls[otherId]).toBe(m.walls[otherId]); // untouched: the base object, no Proxy
    expect(seen!.edges).toBe(m.edges);
    expect(readSnapshot(m)).toBe(m); // outside a draft: itself
  });

  it('isDraftFailure names the draft errors and not the transform\'s own', () => {
    let caught: unknown = null;
    try {
      draftTransform(medium(), (d) => {
        structuredClone(d.walls);
        return d;
      });
    } catch (e) {
      caught = e;
    }
    expect(isDraftFailure(caught)).toBe(true);
    expect(isDraftFailure(new Error('Wall too short'))).toBe(false);
  });
});

describe('the store commit (stage 4 targets, medium)', () => {
  it('a commit writes no record of the model it started from, and the result is frozen', () => {
    s().loadJson(serializeModel(generateStressProject('medium', 1)));
    const pid = Object.keys(s().model.parameters).find((id) => !s().model.parameters[id].expr)!;
    s().setParameterValue(pid, s().model.parameters[pid].value + 10);
    const before = s().model;
    const copy = structuredClone(before);
    s().setParameterValue(pid, s().model.parameters[pid].value + 10);
    expect(s().model).not.toBe(before);
    expect(before).toEqual(copy);
    expect(deepFrozen(s().model)).toBe(true);
    // Only the parameter table and its record are new objects.
    const replaced = Object.keys(s().model).filter((k) => (s().model as unknown as Record<string, unknown>)[k] !== (before as unknown as Record<string, unknown>)[k]);
    expect(replaced).toEqual(['parameters']);
  });

  it('no whole-model clone in a commit, and the ChangeSet names the touched table only', () => {
    s().loadJson(serializeModel(generateStressProject('medium', 1)));
    const pid = Object.keys(s().model.parameters).find((id) => !s().model.parameters[id].expr)!;
    // The shadow check clones on purpose; this test is about the commit itself.
    setVerifyCommits(false);
    // Every structuredClone of something holding the model's big tables (the
    // whole model, or cloneForEdit's model minus opening types) is counted.
    const real = globalThis.structuredClone;
    let wholeModelClones = 0;
    globalThis.structuredClone = ((v: unknown, o?: StructuredSerializeOptions) => {
      if (v && typeof v === 'object' && 'edges' in v && 'walls' in v && 'parameters' in v) wholeModelClones++;
      return real(v, o);
    }) as typeof structuredClone;
    try {
      startCommitProfile();
      s().setParameterValue(pid, s().model.parameters[pid].value + 10);
      const [rec] = stopCommitProfile();
      expect(rec.unchanged).toBe(false);
      expect(rec.changes && [...rec.changes.tables.keys()]).toEqual(['parameters']);
      expect(wholeModelClones).toBe(0);
      // The probe sees the clone the stage 3 commit made.
      cloneForEdit(s().model);
      expect(wholeModelClones).toBe(1);
    } finally {
      globalThis.structuredClone = real;
      setVerifyCommits(null);
    }
  });

  it('verifyCommits is on in vitest, and reports a result that differs from the full-clone commit', () => {
    expect(verifyCommitsEnabled()).toBe(true);
    const m = medium();
    const wallId = Object.keys(m.walls)[0];
    const transformed = draftTransform(m, (d) => {
      d.walls[wallId].height = (d.walls[wallId].height ?? 0) + 1;
      return d;
    });
    const right = shareUnchanged(m, transformed);
    expect(verifyCommit({ before: m, transformed, refusal: null, unchanged: false, result: right.model, changes: right.changes })).toEqual([]);
    // A result that lost the edit, and one that re-identified an unchanged record.
    expect(verifyCommit({ before: m, transformed, refusal: null, unchanged: false, result: m, changes: right.changes }).join('\n')).toMatch(/model data differs/);
    const otherId = Object.keys(m.walls)[1];
    const reid = { ...right.model, walls: { ...right.model.walls, [otherId]: { ...m.walls[otherId] } } };
    expect(verifyCommit({ before: m, transformed, refusal: null, unchanged: false, result: reid, changes: right.changes }).join('\n')).toMatch(/identity/);
  });
});

describe('the full-clone fallback (review fixes, stage 4)', () => {
  /** A counter source like the seeded stress ids: a, b, c, ... per call. */
  const counter = () => {
    let n = 0;
    return (prefix: string) => `${prefix}-${n++}`;
  };
  /** Draws one id, fails on a draft (structuredClone refuses a Proxy), draws two more on a plain model. */
  const failsOnDraftAfterOneId = (m: SceneModel): SceneModel => {
    const a = makeId('wall');
    structuredClone(m.walls); // throws on the draft only
    const b = makeId('opening');
    const c = makeId('opening');
    m.parameters = { ...m.parameters };
    (m as unknown as { probe: string[] }).probe = [a, b, c];
    return m;
  };

  it('is off in vitest by default, so a transform the draft cannot run fails its test', () => {
    expect(draftFallbackEnabled()).toBe(false);
    expect(() => runCommitTransform(emptyModel(), failsOnDraftAfterOneId, [])).toThrow(/could not be cloned/);
  });

  it('withIdReplay hands out the replayed ids, then falls through to the outer source (no recursion)', () => {
    const got = withIdSource(counter(), () => {
      const first = makeId('x'); // x-0
      return withIdReplay([first], () => recordingIds(() => [makeId('y'), makeId('y'), makeId('y')]).ids);
    });
    expect(got).toEqual(['x-0', 'y-1', 'y-2']);
  });

  it('a rerun that needs more ids than the draft attempt drew lands, with the same first id', () => {
    setDraftFallback(true);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ids: string[] = [];
    const m = emptyModel();
    freezeModel(m);
    const out = withIdSource(counter(), () => runCommitTransform(m, failsOnDraftAfterOneId, ids, 'probe'));
    // The draft attempt drew wall-0; the rerun replays it, then takes fresh ids.
    expect((out as unknown as { probe: string[] }).probe).toEqual(['wall-0', 'opening-1', 'opening-2']);
    expect(ids).toEqual(['wall-0', 'opening-1', 'opening-2']);
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });

  it('an action that collects ids in its closure returns each once after the fallback (railings on a stair)', () => {
    const stairModel = () => {
      const m = emptyModel();
      const stairId = createStair(m, { position: [0, 0], width: 1000, going: 250, risers: 15, levelId: LEVEL_0_ID });
      useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
      return stairId;
    };
    // Oracle: the draft path.
    const plain = s().addRailingsOnStair(stairModel(), 'both');
    expect(plain).toHaveLength(2);
    useStore.setState(INITIAL_STATE, true);

    setDraftFallback(true);
    setInjectDraftFailure(true);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ids = s().addRailingsOnStair(stairModel(), 'both');
    setInjectDraftFailure(false);
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(Object.keys(s().model.railings ?? {}).sort()).toEqual([...ids].sort());
    // Same railings as the draft path: one per side, in the same order.
    expect(ids.map((id) => (s().model.railings![id].host as { side: string }).side)).toEqual(['left', 'right']);
    expect(plain.length).toBe(ids.length);
    s().undo();
    expect(Object.keys(s().model.railings ?? {})).toHaveLength(0);
  });
});
