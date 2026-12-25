// @vitest-environment jsdom
/**
 * Stage 17: the transform reports the ids it wrote (Mutative patches), so the
 * commit compares and solves only those.
 *
 * - draftTransform's report names exactly the written ids of each table the
 *   draft copied, and leaves out a table replaced whole or a new root;
 * - the commit writer takes the transform's fresh tables without a second
 *   copy, the finish compare checks only the written ids (shareStats), and
 *   the link solver's memo compares only the edges the last commit and this
 *   one wrote (solverCounters.followed);
 * - oracles: verifyCommits (on in vitest) re-runs every commit's passes and
 *   finish compare on a full clone with every edge and record compared, and
 *   throws on any difference in data, identity or ChangeSet; a planted wrong
 *   follow note shows the solver oracle catches a missed edge.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { draftTransform, transformReportOf } from '@state/commitDraft';
import { serializeModel, type Id, type SceneModel } from '@core/index';
import { sameModelData, shareStats } from '@core/changeSet';
import { generateStressProject } from '@state/stress/catalog';
import { followSolvedEdges, resetSolverMemo, solveLinks } from '@core/solver/resolve';
import { solverCounters, resetSolverCounters } from '@core/solver/cellSweep';
import { sealModel } from '@core/deps/depsIndex';
import { ModelWriter } from '@core/modelWriter';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();
const m = (): SceneModel => s().model;

const medium = generateStressProject('medium', 1);

const sel = (patch: Partial<Record<string, Id[]>>) =>
  ({ edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], importedModelIds: [], ...patch }) as never;
const moveSel = (refs: never, dx: number, dy: number) => {
  s().startSelectionMove(refs);
  s().setMoveBase([0, 0]);
  s().setMoveDelta('x', dx);
  s().setMoveDelta('y', dy);
  s().commitMove();
};

describe('the transform report', () => {
  const base = (): SceneModel => {
    const m0 = structuredClone(medium);
    return m0;
  };

  it('names the written ids of each table the draft copied, and the tables whose key set changed', () => {
    const m0 = base();
    const [e1, e2] = Object.keys(m0.edges);
    const w1 = Object.keys(m0.walls)[0];
    const out = draftTransform(m0, (d) => {
      d.edges[e1].start = [d.edges[e1].start[0] + 5, d.edges[e1].start[1]];
      delete d.walls[w1];
      return d;
    });
    const r = transformReportOf(out)!;
    expect(r).not.toBeNull();
    expect([...r.written.keys()].sort()).toEqual(['edges', 'walls']);
    expect([...r.written.get('edges')!]).toEqual([e1]);
    expect([...r.written.get('walls')!]).toEqual([w1]);
    expect(r.reshaped.has('walls')).toBe(true);
    expect(r.reshaped.has('edges')).toBe(false);
    // The fresh table differs from the base's only at the listed ids.
    for (const id of Object.keys(m0.edges)) if (id !== e1) expect(out.edges[id]).toBe(m0.edges[id]);
    expect(out.edges[e2]).toBe(m0.edges[e2]);
  });

  it('leaves out a table replaced whole, and is unknown for a new root or a no-op', () => {
    const m0 = base();
    const out = draftTransform(m0, (d) => {
      d.walls = { ...m0.walls };
      return d;
    });
    expect(transformReportOf(out)!.written.has('walls')).toBe(false);
    const root = draftTransform(m0, (d) => ({ ...d, walls: { ...d.walls } }));
    expect(transformReportOf(root)).toBeNull();
    const same = draftTransform(m0, (d) => d);
    expect(same).toBe(m0);
    expect(transformReportOf(same)).toBeNull();
  });

  it('the writer takes an adopted table as its own (no copy) and still copies a record before editing it', () => {
    const m0 = base();
    const e1 = Object.keys(m0.edges)[0];
    const fresh = { ...m0.edges };
    const t = { ...m0, edges: fresh } as SceneModel;
    const w = new ModelWriter(t, undefined, { base: m0, written: new Map([['edges', new Set<Id>()]]) });
    const rec = w.edit('edges', e1)!;
    expect(w.model.edges).toBe(fresh);
    expect(rec).not.toBe(m0.edges[e1]);
    expect(m0.edges[e1]).toEqual(medium.edges[e1]);
  });
});

describe('commits compare and solve only the written ids', () => {
  it('a fuzz of edge, wall and parameter edits with undo and redo agrees with the full-clone commit on every step', () => {
    resetSolverMemo();
    s().loadJson(serializeModel(medium));
    resetSolverCounters();
    const shared0 = shareStats.writtenOnly;
    let seed = 1717;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
    const linked = () => [...new Set(Object.values(m().links).flatMap((l) => [l.referenceEdgeId, l.dependentEdgeId]))];
    const edits: Array<() => void> = [
      () => moveSel(sel({ edgeIds: [pick(linked())] }), Math.round(rnd() * 200 - 100), Math.round(rnd() * 200 - 100)),
      () => moveSel(sel({ edgeIds: [pick(Object.keys(m().edges))] }), Math.round(rnd() * 80 - 40), 0),
      () => moveSel(sel({ wallIds: [pick(Object.keys(m().walls))] }), Math.round(rnd() * 400 - 200), 0),
      () => {
        const p = pick(Object.values(m().parameters).filter((x) => !x.expr));
        s().setParameterValue(p.id, p.value + Math.round(rnd() * 60 - 30));
      },
      () => s().undo(),
      () => s().redo(),
    ];
    // verifyCommits throws inside the commit on any difference.
    for (let i = 0; i < 80; i++) pick(edits)();
    expect(solverCounters.followed).toBeGreaterThan(10);
    expect(shareStats.writtenOnly - shared0).toBeGreaterThan(10);
  });

  it('two edge moves in a row: the second commit follows the first (one solve compares only the named edges)', () => {
    resetSolverMemo();
    s().loadJson(serializeModel(medium));
    const id = [...new Set(Object.values(m().links).map((l) => l.referenceEdgeId))][0];
    moveSel(sel({ edgeIds: [id] }), 50, 0);
    resetSolverCounters();
    moveSel(sel({ edgeIds: [id] }), -30, 20);
    expect(solverCounters.followed).toBe(1);
    // Undo lands on another table: the next commit compares every edge.
    s().undo();
    resetSolverCounters();
    moveSel(sel({ edgeIds: [id] }), 10, 0);
    expect(solverCounters.followed).toBe(0);
  });
});

describe('the solver oracle catches a wrong follow note', () => {
  /** A medium model sealed (memo-eligible), a link's reference edge moved in a copy, and the full solve of that copy. */
  const setup = () => {
    const m0 = structuredClone(medium);
    sealModel(m0);
    const l = Object.values(m0.links).find((x) => x.type === 'parallelOffset' && !x.frozen) ?? Object.values(m0.links)[0];
    const ref = l.referenceEdgeId;
    const e = m0.edges[ref];
    const moved = { ...e, start: [e.start[0] + 137, e.start[1]] as [number, number], end: [e.end[0] + 137, e.end[1]] as [number, number] };
    const m1 = { ...m0, edges: { ...m0.edges, [ref]: moved } } as SceneModel;
    const full = solveLinks(m1);
    const apply = (w: Map<Id, unknown>) => ({ ...m1.edges, ...Object.fromEntries(w) });
    return { m0, m1, ref, full: apply(full.written as Map<Id, unknown>), apply };
  };

  it('a correct note (the moved edge named) gives the full solve', () => {
    const { m0, m1, ref, full, apply } = setup();
    resetSolverMemo();
    solveLinks(m0, { memo: true });
    followSolvedEdges(m0.edges, []);
    resetSolverCounters();
    const r = solveLinks(m1, { memo: true, since: { table: m0.edges, ids: [ref] } });
    expect(solverCounters.followed).toBe(1);
    expect(sameModelData(apply(r.written as Map<Id, unknown>), full)).toBe(true);
  });

  it('a planted wrong note (the moved edge left out) misses the move, which the full solve shows', () => {
    const { m0, m1, full, apply } = setup();
    resetSolverMemo();
    solveLinks(m0, { memo: true });
    followSolvedEdges(m0.edges, []);
    const r = solveLinks(m1, { memo: true, since: { table: m0.edges, ids: [] } });
    expect(sameModelData(apply(r.written as Map<Id, unknown>), full)).toBe(false);
  });
});
