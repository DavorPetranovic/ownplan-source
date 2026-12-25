// @vitest-environment jsdom
/**
 * commitEquivalence (incremental scale, stage 3): the store's commit equals
 * the reference commit (full clone, commit passes with the frozen solver,
 * finish compare) on every step of a seeded edit sequence over the medium
 * stress project with its link coverage, refusals and no-ops included. Stage
 * 4 (copy-on-write) and every later commit change must keep this green.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import { hostedOpenings } from './helpers/hostedOpening';
import { useStore } from '@state/store';
import { serializeModel, type Id, type SceneModel } from '@core/index';
import { generateStressProject } from '@state/stress/catalog';
import { setCommitTap, type CommitTapRecord } from '@state/commitTap';
import { checkHistoryStep, checkLoad, compareWithReference, withCommitEquivalence, type StoreSide } from './helpers/commitEquivalence';
import { runCommitPasses } from '@core/commitPipeline';
import { sameModelData, shareUnchanged } from '@core/changeSet';
import { resolveModel as frozenResolve } from './oracle/frozenSolver/resolve';
import { linkViolations } from '@core/solver/resolve';
import { setFreezeModels } from '@state/commitDraft';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();
const medium = serializeModel(generateStressProject('medium', 1));

describe('commitEquivalence: store commit == reference commit', () => {
  it('on 120 seeded edits over medium (every link kind, refusals and no-ops included)', { timeout: 90_000 }, () => {
    s().loadJson(medium);
    let seed = 7;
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
    const m = (): SceneModel => s().model;
    const plainVar = (kind: 'group' | 'extrusion' | 'revolve') => {
      const recs = Object.values((kind === 'group' ? m().groups : kind === 'extrusion' ? m().extrusions : m().revolves) as Record<Id, { id: Id; variables?: Record<Id, { id: Id; value: number; expr?: string }> }>).filter(
        (r) => r.variables && Object.values(r.variables).some((v) => !v.expr),
      );
      if (!recs.length) return;
      const r = pick(recs);
      const v = pick(Object.values(r.variables!).filter((x) => !x.expr));
      s().setVariableValue({ kind, id: r.id }, v.id, v.value + Math.round(rnd() * 40 - 20));
    };
    const glueWall = () => {
      const g = pick(Object.values(m().glues).filter((x) => x.a.kind === 'wall'));
      return g ? (g.a as { wallId: Id }).wallId : pick(Object.keys(m().walls));
    };
    const linkedEdge = () => pick([...new Set(Object.values(m().links).flatMap((l) => [l.referenceEdgeId, l.dependentEdgeId]))]);
    const edits: Array<() => void> = [
      () => {
        const p = pick(Object.values(m().parameters).filter((x) => !x.expr));
        s().setParameterValue(p.id, p.value + Math.round(rnd() * 60 - 30));
      },
      () => plainVar('group'),
      () => plainVar('extrusion'),
      () => plainVar('revolve'),
      () => move({ wallIds: [glueWall()] }, 0, Math.round(rnd() * 200 - 100)),
      () => move({ wallIds: [pick(Object.keys(m().walls))] }, Math.round(rnd() * 400 - 200), Math.round(rnd() * 400 - 200)),
      () => move({ edgeIds: [linkedEdge()] }, Math.round(rnd() * 200 - 100), Math.round(rnd() * 200 - 100)),
      () => move({ groupIds: [pick(Object.keys(m().groups))] }, 0, Math.round(rnd() * 300 - 150)),
      () => {
        const l = pick(Object.values(m().links).filter((x) => x.type !== 'rigidOffset' && !x.distanceVariable && !x.distanceParameterId));
        if (l && l.type !== 'rigidOffset') s().setLinkDistance(l.id, Math.max(5, (l.distance ?? 0) + Math.round(rnd() * 100 - 50)));
      },
      () => {
        // Bending a segment that holds an opening: the reprojection refuses the edit.
        const o = pick(hostedOpenings(m()));
        s().setWallSegmentSweep(o.wallId, o.segIndex, 0.4);
      },
      () => s().setWallHeight(pick(Object.keys(m().walls)), 2400 + Math.round(rnd() * 600)),
      () => s().renameWall(pick(Object.keys(m().walls)), `W${Math.floor(rnd() * 100)}`),
      () => {
        const p = pick(Object.values(m().parameters).filter((x) => !x.expr));
        s().setParameterValue(p.id, p.value); // a no-op
      },
    ];
    // Stage 3 review fix: undo and redo used to run only as an adjacent pair (which hands back
    // the same model object, so it tested nothing) and unchecked. Now history runs for real
    // (two undos, a redo, a new edit over the redo list, then undo and redo across it), each
    // step checked by the harness, and the run ends with a save and reload.
    const report = withCommitEquivalence((h) => {
      for (let i = 0; i < 120; i++) {
        pick(edits)();
        if (i % 15 === 14) {
          h.undo();
          h.undo();
          h.redo();
          pick(edits)();
          h.undo();
          h.redo();
          h.redo(); // nothing left to redo after the new edit: checked as a no-op
        }
      }
      // Save and reload: h.load checks the loaded model against a full recompute of the bytes.
      // Today a reload is not the identity on this model: the save stamps originSpaceId on every
      // parameter (v58), and the load's resolve moves a legacy linked shelf again: a link
      // distance edit made its two-link cycle inconsistent, and such a cycle drifts on every
      // solve (frozenResolve.test.ts). Its edges therefore equal one more frozen solve.
      const before = s().model;
      h.load(s().exportJson());
      expect(sameModelData(s().model.edges, frozenResolve(before).edges)).toBe(true);
      expect(sameModelData(s().model.walls, before.walls)).toBe(true);
    });
    expect(report.mismatches).toEqual([]);
    expect(report.steps).toBe(8 * 6 + 1);
    expect(report.bypassed).toEqual([]);
    expect(report.commits).toBeGreaterThanOrEqual(100);
    expect(report.changed).toBeGreaterThan(50);
    expect(report.unchanged).toBeGreaterThan(0);
    expect(report.refused).toBeGreaterThan(0);
  });

  it('reports a commit that differs from the reference (the harness can fail)', () => {
    s().loadJson(medium);
    let captured: CommitTapRecord | null = null;
    // Tap one commit by hand, then tamper with each output in turn.
    setCommitTap((r) => (captured = r));
    const p = Object.values(s().model.parameters).find((x) => x.name === 'Overhead cupboard depth')!;
    s().setParameterValue(p.id, 460);
    setCommitTap(null);
    const r = captured as unknown as CommitTapRecord;
    expect(compareWithReference(r)).toEqual([]);
    // A front edge left at its old place (a missed dependent).
    const linkId = Object.values(r.after.links).find((l) => l.distanceParameterId === p.id)!.dependentEdgeId;
    const stale = { ...r.after, edges: { ...r.after.edges, [linkId]: r.before.edges[linkId] } };
    expect(compareWithReference({ ...r, after: stale }).join('\n')).toMatch(/model data differs/);
    // A record re-identified although unchanged (identity broken).
    const anyWall = Object.keys(r.after.walls)[0];
    const reIdentified = { ...r.after, walls: { ...r.after.walls, [anyWall]: { ...r.after.walls[anyWall] } } };
    expect(compareWithReference({ ...r, after: reIdentified }).join('\n')).toMatch(/identity/);
    // A wrong ChangeSet, wrong warnings, a wrong no-op answer.
    expect(compareWithReference({ ...r, changes: { tables: new Map(), top: new Set(), opaque: false } }).join('\n')).toMatch(/ChangeSet/);
    expect(compareWithReference({ ...r, linkWarnings: [{ linkId: 'x', error: 1 }] }).join('\n')).toMatch(/link warnings/);
    expect(compareWithReference({ ...r, unchanged: true }).join('\n')).toMatch(/unchanged/);
  });

  // Stage 3 review fixes: the failure modes copy-on-write (stage 4) can bring.
  const tapOne = (act: () => void): CommitTapRecord => {
    let captured: CommitTapRecord | null = null;
    setCommitTap((x) => (captured = x));
    act();
    setCommitTap(null);
    return captured as unknown as CommitTapRecord;
  };

  it('reports a commit that wrote through into the base model (reviewer probe rev3_aliasing)', () => {
    s().loadJson(medium);
    const p = Object.values(s().model.parameters).find((x) => x.name === 'Overhead cupboard depth')!;
    const r = tapOne(() => s().setParameterValue(p.id, 460));
    expect(compareWithReference(r)).toEqual([]);
    expect(r.pristine.parameters[p.id].value).toBe(350);
    // The write landed in the base's parameters table before the passes ran; the store
    // pipeline then runs unchanged on that corrupted base (as in the reviewer's probe).
    const B = structuredClone(r.pristine);
    B.parameters[p.id] = { ...B.parameters[p.id], value: 460 };
    const transformed = structuredClone(B);
    const { next } = runCommitPasses(B, structuredClone(transformed), {});
    const shared = shareUnchanged(B, next);
    const v = linkViolations(shared.model);
    const history = { past: [...r.historyBefore.past, B], future: [] };
    const broken: CommitTapRecord = {
      ...r,
      before: B,
      transformed,
      after: shared.same ? B : shared.model,
      unchanged: shared.same,
      changes: shared.changes,
      linkWarnings: v.length ? v : null,
      historyAfter: history,
    };
    // Its ChangeSet misses the edited parameter, and its undo target holds 460.
    expect(broken.changes!.tables.get('parameters')?.size ?? 0).toBe(0);
    const mm = compareWithReference(broken).join('\n');
    expect(mm).toMatch(/base written/);
    expect(mm).toMatch(/ChangeSet/);
  });

  it('reports a transform write the store draft dropped', () => {
    s().loadJson(medium);
    const p = Object.values(s().model.parameters).find((x) => x.name === 'Overhead cupboard depth')!;
    const r = tapOne(() => s().setParameterValue(p.id, 460));
    // The draft came out of the transform without the parameter write.
    expect(compareWithReference({ ...r, transformed: structuredClone(r.pristine) }).join('\n')).toMatch(/transform: the store draft differs/);
    // A replay that throws (an impure transform) is reported too.
    const throwing = () => {
      throw new Error('boom');
    };
    expect(compareWithReference({ ...r, replay: throwing }).join('\n')).toMatch(/transform replay failed: boom/);
  });

  it('reports a lost, extra or wrong undo step', () => {
    s().loadJson(medium);
    const p = Object.values(s().model.parameters).find((x) => x.name === 'Overhead cupboard depth')!;
    const changed = tapOne(() => s().setParameterValue(p.id, 460));
    expect(changed.historyAfter.past.length).toBe(changed.historyBefore.past.length + 1);
    // No undo step pushed.
    expect(compareWithReference({ ...changed, historyAfter: changed.historyBefore }).join('\n')).toMatch(/history: past/);
    // Two steps pushed.
    const two = { past: [...changed.historyAfter.past, changed.before], future: [] };
    expect(compareWithReference({ ...changed, historyAfter: two }).join('\n')).toMatch(/history: past/);
    // The wrong step (the result instead of the start).
    const wrong = { past: [...changed.historyBefore.past, changed.after], future: [] };
    expect(compareWithReference({ ...changed, historyAfter: wrong }).join('\n')).toMatch(/not the model the commit started from/);
    // Redo kept after a changed commit.
    const redo = { past: changed.historyAfter.past, future: [changed.before] };
    expect(compareWithReference({ ...changed, historyAfter: redo }).join('\n')).toMatch(/redo/);
    // A no-op that pushes a step.
    const noop = tapOne(() => s().setParameterValue(p.id, 460));
    expect(noop.unchanged).toBe(true);
    expect(compareWithReference(noop)).toEqual([]);
    const pushed = { past: [...noop.historyBefore.past, noop.before], future: [] };
    expect(compareWithReference({ ...noop, historyAfter: pushed }).join('\n')).toMatch(/no-op commit changed it/);
  });
});

// Stage 3 review fix: the net now sees model changes that do not go through commit.
describe('commitEquivalence: undo, redo, load, Space switch and bypasses', () => {
  const param = () => Object.values(s().model.parameters).find((x) => x.name === 'Overhead cupboard depth')!;

  it('reports a model set outside commit (reviewer probe rv3b_probe2: a sabotaged redo)', () => {
    s().loadJson(medium);
    const pre = s().model;
    const r = withCommitEquivalence((h) => {
      s().setParameterValue(param().id, 460);
      h.undo();
      h.redo();
      useStore.setState({ model: pre }); // a redo that handed back the pre-edit model
      s().setParameterValue(param().id, 470);
    });
    expect(r.mismatches.join('\n')).toMatch(/model changed outside commit/);
    // The same model change inside a declared bypass is listed, not reported.
    s().loadJson(medium);
    const ok = withCommitEquivalence((h) => h.bypass('sabotage', () => useStore.setState({ model: { ...s().model } })));
    expect(ok.mismatches).toEqual([]);
    expect(ok.bypassed).toEqual(['sabotage']);
  });

  it('stage 4: a write into an undo step throws in tests (models are frozen)', () => {
    s().loadJson(medium);
    s().setParameterValue(param().id, 460);
    s().setParameterValue(param().id, 470);
    const step = s().history.past[s().history.past.length - 1];
    const wall = Object.values(step.walls)[0];
    expect(() => {
      wall.height = (wall.height ?? 0) + 1;
    }).toThrow(TypeError);
  });

  it('reports an undo step written after it entered the history', () => {
    // The freeze refuses this write (test above); off here so the harness can be shown to see it.
    setFreezeModels(false);
    onTestFinished(() => setFreezeModels(null));
    s().loadJson(medium);
    const r = withCommitEquivalence((h) => {
      s().setParameterValue(param().id, 460);
      s().setParameterValue(param().id, 470);
      // A later write lands in the step the second commit pushed (shared, then written).
      const step = s().history.past[s().history.past.length - 1];
      const wall = Object.values(step.walls)[0];
      wall.height = (wall.height ?? 0) + 1;
      h.undo();
    });
    expect(r.mismatches.join('\n')).toMatch(/undo: the restored step was written after it entered the history/);
    expect(r.mismatches.join('\n')).not.toMatch(/model changed outside commit/);
  });

  it('reports a wrong undo or redo step (checkHistoryStep on tampered store sides)', () => {
    s().loadJson(medium);
    s().setParameterValue(param().id, 460);
    s().setParameterValue(param().id, 470);
    const side = (): StoreSide => {
      const x = s();
      return { model: x.model, history: x.history, linkWarnings: x.linkWarnings, glueWarnings: x.glueWarnings, activeSpaceId: x.activeSpaceId, inactiveSpaceData: x.inactiveSpaceData };
    };
    const b = side();
    s().undo();
    const a = side();
    const snaps = new WeakMap<SceneModel, SceneModel>();
    expect(checkHistoryStep('undo', b, a, snaps)).toEqual([]);
    expect(checkHistoryStep('undo', b, { ...a, model: b.history.past[0] }, snaps).join('\n')).toMatch(/not the last undo step/);
    expect(checkHistoryStep('undo', b, { ...a, history: { past: a.history.past, future: [] } }, snaps).join('\n')).toMatch(/redo list/);
    expect(checkHistoryStep('undo', b, { ...a, history: { past: b.history.past, future: a.history.future } }, snaps).join('\n')).toMatch(/undo list/);
    // Since stage 12 (fix 6) undo sets the warnings of the model it restores.
    expect(checkHistoryStep('undo', b, { ...a, linkWarnings: [{ linkId: 'x', error: 1 }] }, snaps).join('\n')).toMatch(/undo: link warnings/);
    expect(checkHistoryStep('undo', b, { ...a, glueWarnings: [{ glueId: 'x', error: 1 }] }, snaps).join('\n')).toMatch(/undo: glue warnings/);
    // The stage 11 rule ('kept') still reports a step that changed them.
    expect(checkHistoryStep('undo', b, { ...a, linkWarnings: [{ linkId: 'x', error: 1 }] }, snaps, 'kept').join('\n')).toMatch(/link warnings changed/);
    s().redo();
    const r = side();
    expect(checkHistoryStep('redo', a, r, snaps)).toEqual([]);
    expect(checkHistoryStep('redo', a, { ...r, model: a.model }, snaps).join('\n')).toMatch(/not the first redo step/);
    // Nothing to redo: the step must change nothing.
    expect(checkHistoryStep('redo', r, r, snaps)).toEqual([]);
    expect(checkHistoryStep('redo', r, { ...r, model: a.model }, snaps).join('\n')).toMatch(/nothing to redo changed/);
  });

  it('checks a load against a full recompute of the saved bytes', () => {
    s().loadJson(medium);
    const side: StoreSide = { model: s().model, history: s().history, linkWarnings: null, glueWarnings: null, activeSpaceId: s().activeSpaceId, inactiveSpaceData: {} };
    expect(checkLoad(medium, side)).toEqual([]);
    const anyWall = Object.keys(side.model.walls)[0];
    const moved = { ...side.model, walls: { ...side.model.walls, [anyWall]: { ...side.model.walls[anyWall], height: 1 } } };
    expect(checkLoad(medium, { ...side, model: moved }).join('\n')).toMatch(/differs from a full recompute/);
    expect(checkLoad(medium, { ...side, history: { past: [side.model], future: [] } }).join('\n')).toMatch(/history does not start empty/);
  });

  it('Space switch: parks and restores models and histories, edits in both Spaces commit by commit', () => {
    setFreezeModels(false); // the last block plants a write into a parked model
    onTestFinished(() => setFreezeModels(null));
    s().loadJson(medium);
    const home = s().activeSpaceId;
    let other = '';
    const r = withCommitEquivalence((h) => {
      s().setParameterValue(param().id, 460);
      h.bypass('addSpace', () => {
        other = s().addSpace('Second', '2d3d');
      });
      s().setParameterValue(param().id, 480);
      h.switchSpace(home);
      expect(s().model.parameters[param().id].value).toBe(480);
      s().setParameterValue(param().id, 500);
      h.undo();
      h.switchSpace(other);
      h.undo();
      h.redo();
      h.switchSpace(home);
      h.redo();
    });
    expect(r.mismatches).toEqual([]);
    expect(r.bypassed).toEqual(['addSpace']);
    expect(r.steps).toBe(7);
    // A write into a parked model shows when its Space comes back.
    const bad = withCommitEquivalence((h) => {
      h.switchSpace(other);
      const parked = s().inactiveSpaceData[home].model;
      const wall = Object.values(parked.walls)[0];
      wall.height = (wall.height ?? 0) + 1;
      h.switchSpace(home);
    });
    expect(bad.mismatches.join('\n')).toMatch(/parked model was written while it was parked/);
  });
});
