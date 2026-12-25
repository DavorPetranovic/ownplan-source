// @vitest-environment jsdom
/**
 * Idle verify and settle before save (incremental scale, stage 13; design
 * section 3, "Idle verify"; roadmap row 13 guard "idle verify finds 0 diffs
 * in the property test").
 *
 * - a property test: a seeded edit sequence on medium with the idle verify
 *   run after every few steps finds no difference between the scoped and the
 *   full passes, and lands no "Links settled" step;
 * - a planted missed dependency (an edge written into a published model in
 *   place, which the scoped path trusts by identity) is found, landed through
 *   the pipeline as its own undoable "Links settled" step, and then verifies
 *   clean;
 * - save runs the idle verify first.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it, vi } from 'vitest';
import { idleVerifyStats, resetIdleVerifyStats, useStore } from '@state/store';
import { setFreezeModels, setVerifyCommits } from '@state/commitDraft';
import { serializeModel, type Id, type SceneModel } from '@core/index';
import { generateStressProject } from '@state/stress/catalog';
import { resolveModel, resetSolverMemo } from '@core/solver/resolve';
import { resetMemberPassMemos } from '@core/objectMembers';
import { resetScopedViolations } from '@core/solver/scopedViolations';
import { verifyPassesOn } from '@core/linkVerify';
import { saveProject } from '@state/saveProject';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
  setFreezeModels(null);
  setVerifyCommits(null);
  vi.unstubAllGlobals();
});
const s = () => useStore.getState();
const m = (): SceneModel => s().model;

const medium = generateStressProject('medium', 1);

const freshLoad = () => {
  resetSolverMemo();
  resetMemberPassMemos();
  resetScopedViolations();
  resetIdleVerifyStats();
  s().loadJson(serializeModel(medium));
};

describe('idle verify', () => {
  it('finds 0 differences over a seeded edit sequence (property test)', () => {
    freshLoad();
    let seed = 777;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
    const sel = (patch: Partial<Record<string, Id[]>>) =>
      ({ edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], importedModelIds: [], ...patch }) as never;
    const edits: Array<() => void> = [
      () => {
        const p = pick(Object.values(m().parameters).filter((x) => !x.expr));
        s().setParameterValue(p.id, p.value + Math.round(rnd() * 60 - 30));
      },
      () => {
        const g = pick(Object.values(m().groups).filter((x) => Object.values(x.variables ?? {}).some((v) => !v.expr)));
        const v = pick(Object.values(g.variables!).filter((x) => !x.expr));
        s().setVariableValue({ kind: 'group', id: g.id }, v.id, v.value + Math.round(rnd() * 40 - 20));
      },
      () => {
        const ids = [...new Set(Object.values(m().links).flatMap((l) => [l.referenceEdgeId, l.dependentEdgeId]))];
        s().startSelectionMove(sel({ edgeIds: [pick(ids)] }));
        s().setMoveBase([0, 0]);
        s().setMoveDelta('x', Math.round(rnd() * 200 - 100));
        s().commitMove();
      },
      () => s().undo(),
      () => s().redo(),
    ];
    let verifies = 0;
    for (let step = 0; step < 60; step++) {
      pick(edits)();
      if (step % 4 === 3) {
        const before = m();
        s().settleLinks();
        verifies++;
        expect(m(), `step ${step}: the idle verify changed nothing`).toBe(before);
      }
    }
    expect(idleVerifyStats.runs).toBeGreaterThan(verifies / 2);
    expect(idleVerifyStats.diffs).toBe(0);
    expect(idleVerifyStats.settled).toBe(0);
    expect(idleVerifyStats.warningFixes).toBe(0);
    // Verifying the same model again costs nothing.
    const runs = idleVerifyStats.runs;
    s().settleLinks();
    s().settleLinks();
    expect(idleVerifyStats.runs).toBeLessThanOrEqual(runs + 1);
  });

  it('finds a planted missed dependency and lands the full result as an undoable "Links settled" step', () => {
    // A write into a published model in place breaks the store's contract the
    // way a missed dependency would show: the scoped path trusts the record by
    // identity and skips its cell, the full path solves it.
    setFreezeModels(false);
    setVerifyCommits(false);
    freshLoad();
    const p = Object.values(m().parameters).find((x) => !x.expr)!;
    s().setParameterValue(p.id, p.value + 1); // warm every memo on a published model
    const link = Object.values(m().links).find((l) => l.type === 'parallelOffset')!;
    const dep = m().edges[link.dependentEdgeId] as { start: number[]; end: number[] };
    dep.start[0] += 250;
    dep.end[0] += 250;
    const planted = m();
    const steps = s().history.past.length;
    const r = verifyPassesOn(planted);
    expect(r.diffs).toContain(`edges/${link.dependentEdgeId}`);
    s().settleLinks();
    expect(idleVerifyStats.diffs).toBeGreaterThan(0);
    expect(idleVerifyStats.settled).toBe(1);
    expect(s().history.past.length).toBe(steps + 1);
    // The settled model is what a full solve gives, and it verifies clean.
    const settled = m();
    const ref = resolveModel(settled);
    for (const id of Object.keys(ref.edges)) expect(settled.edges[id]).toEqual(ref.edges[id]);
    expect(verifyPassesOn(settled).diffs).toEqual([]);
    // Undo takes the step back off.
    s().undo();
    expect(m()).toBe(planted);
  });
});

describe('settle before save', () => {
  it('save runs the idle verify on the model it sends', async () => {
    freshLoad();
    const p = Object.values(m().parameters).find((x) => !x.expr)!;
    s().setParameterValue(p.id, p.value + 3);
    const runs = idleVerifyStats.runs;
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, version: 1 }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    await saveProject({ unchecked: true });
    expect(fetchMock).toHaveBeenCalled();
    expect(idleVerifyStats.runs).toBe(runs + 1);
  });
});
