// @vitest-environment jsdom
/**
 * Scoped passes and the cone solve (incremental scale, stage 13; design
 * section 3, roadmap row 13).
 *
 * The oracles:
 * - verifyCommits (on in vitest) runs every store commit's passes again,
 *   unscoped, on a full clone and throws on any difference in data, identity
 *   or ChangeSet; so every commit below checks scoped == full;
 * - withCommitEquivalence compares every commit with the frozen reference
 *   pipeline, and undo and redo warnings with a full measure;
 * - after every step the store's link and glue warnings must equal a full
 *   linkViolations / glueViolations of the model on screen (scoped
 *   violations == full).
 *
 * Plus the rule 4 cases (undo, then the same value again; a Space switch and
 * back), the memo's trust rules, and the counters that show the scoping is
 * real (units and links skipped).
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore, idleVerifyStats, resetIdleVerifyStats } from '@state/store';
import { freezeModel } from '@state/commitDraft';
import { serializeModel, linkViolations, glueViolations, type Id, type SceneModel } from '@core/index';
import { sameModelData } from '@core/changeSet';
import { generateStressProject } from '@state/stress/catalog';
import { ModelWriter } from '@core/modelWriter';
import { RecordingWrites, UnitMemo, passMemoStats, resetPassMemoStats } from '@core/passMemo';
import { scopedViolationStats, resetScopedViolations } from '@core/solver/scopedViolations';
import { resetMemberPassMemos, memberPassMemoSizes } from '@core/objectMembers';
import { resetSolverMemo } from '@core/solver/resolve';
import { withCommitEquivalence } from './helpers/commitEquivalence';
import { effectiveVariableValue } from '@core/variables';
import { measureLinkError } from '@core/solver/resolve';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();
const m = (): SceneModel => s().model;

const medium = generateStressProject('medium', 1);

const freshLoad = () => {
  resetSolverMemo();
  resetMemberPassMemos();
  resetScopedViolations();
  resetPassMemoStats();
  s().loadJson(serializeModel(medium));
};

/** The store's warnings equal a full measure of the model on screen. */
const expectWarningsFull = (where: string) => {
  expect(s().linkWarnings ?? [], `link warnings, ${where}`).toEqual(linkViolations(m()));
  expect(s().glueWarnings ?? [], `glue warnings, ${where}`).toEqual(glueViolations(m()));
};

const sel = (patch: Partial<Record<string, Id[]>>) =>
  ({ edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], importedModelIds: [], ...patch }) as never;
const moveSel = (refs: never, dx: number, dy: number) => {
  s().startSelectionMove(refs);
  s().setMoveBase([0, 0]);
  s().setMoveDelta('x', dx);
  s().setMoveDelta('y', dy);
  s().commitMove();
};

describe('the stage 13 store fuzz: scoped == full on every commit', () => {
  it('150 steps on medium: parameters, object variables, edges, walls, link distances, undo, redo and a Space switch', { timeout: 120_000 }, () => {
    freshLoad();
    const home = s().activeSpaceId;
    let seed = 1311;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
    const plainVar = (kind: 'group' | 'extrusion' | 'revolve') => {
      const table = (kind === 'group' ? m().groups : kind === 'extrusion' ? m().extrusions : m().revolves) as Record<Id, { id: Id; variables?: Record<Id, { id: Id; value: number; expr?: string }> }>;
      const recs = Object.values(table).filter((r) => r.variables && Object.values(r.variables).some((v) => !v.expr));
      if (!recs.length) return;
      const r = pick(recs);
      const v = pick(Object.values(r.variables!).filter((x) => !x.expr));
      s().setVariableValue({ kind, id: r.id }, v.id, v.value + Math.round(rnd() * 40 - 20));
    };
    let other = '';
    let switches = 0;
    let fuzzParams = 0;
    resetIdleVerifyStats();
    const r = withCommitEquivalence((h) => {
      h.bypass('addSpace', () => {
        other = s().addSpace('Second', '2d3d');
      });
      h.switchSpace(home);
      const edits: Array<[string, () => void]> = [
        ['parameter', () => {
          const p = pick(Object.values(m().parameters).filter((x) => !x.expr));
          s().setParameterValue(p.id, p.value + Math.round(rnd() * 60 - 30));
        }],
        ['parameter back', () => {
          // The same value again after a change (rule 4: a value-keyed cache would skip it).
          const p = pick(Object.values(m().parameters).filter((x) => !x.expr));
          const v = p.value;
          s().setParameterValue(p.id, v + 10);
          s().setParameterValue(p.id, v);
        }],
        ['group variable', () => plainVar('group')],
        ['extrusion variable', () => plainVar('extrusion')],
        ['revolve variable', () => plainVar('revolve')],
        ['linked edge', () => {
          const ids = [...new Set(Object.values(m().links).flatMap((l) => [l.referenceEdgeId, l.dependentEdgeId]))];
          moveSel(sel({ edgeIds: [pick(ids)] }), Math.round(rnd() * 200 - 100), Math.round(rnd() * 200 - 100));
        }],
        ['wall', () => moveSel(sel({ wallIds: [pick(Object.keys(m().walls))] }), Math.round(rnd() * 400 - 200), 0)],
        ['link distance', () => {
          const l = pick(Object.values(m().links).filter((x) => x.type !== 'rigidOffset' && !x.distanceVariable && !x.distanceParameterId));
          if (l && l.type !== 'rigidOffset') s().setLinkDistance(l.id, Math.max(5, (l.distance ?? 0) + Math.round(rnd() * 100 - 50)));
        }],
        ['formula to a parameter of equal value', () => {
          // Review fix: a cell whose driver values compare equal must still
          // re-record which parameters it reads, or a later change misses it.
          // Half the time a variable that drives a link distance (the cone solve's case).
          const drivesLink = (x: { bindings: { target: string }[] }) => x.bindings.some((b) => b.target === 'linkDistance');
          const want = rnd() < 0.5 ? drivesLink : () => true;
          const owners = Object.values(m().groups).filter((g) => g.variables && Object.values(g.variables).some(want));
          if (!owners.length) return;
          const g = pick(owners);
          const v = pick(Object.values(g.variables!).filter(want));
          const val = effectiveVariableValue(m(), g.variables, v.id);
          if (val == null) return;
          const name = `FZ${++fuzzParams}`;
          const pid = s().addParameter(name, val);
          s().setVariableExpr({ kind: 'group', id: g.id }, v.id, name);
          const q = pick(Object.values(m().parameters).filter((x) => !x.expr && x.id !== pid));
          s().setParameterValue(q.id, q.value + 1);
          s().setParameterValue(pid, val + Math.round(rnd() * 60 + 5));
        }],
        ['formula cleared', () => {
          const owners = Object.values(m().groups).filter((g) => g.variables && Object.values(g.variables).some((v) => v.expr));
          if (!owners.length) return;
          const g = pick(owners);
          const v = pick(Object.values(g.variables!).filter((x) => x.expr));
          s().setVariableExpr({ kind: 'group', id: g.id }, v.id, null);
          const p = pick(Object.values(m().parameters).filter((x) => !x.expr));
          s().setParameterValue(p.id, p.value + 3);
        }],
        ['unbind', () => {
          const owners = Object.values(m().groups).filter((g) => g.variables && Object.values(g.variables).some((v) => v.bindings.length));
          if (!owners.length) return;
          const g = pick(owners);
          const v = pick(Object.values(g.variables!).filter((x) => x.bindings.length));
          s().unbindVariable({ kind: 'group', id: g.id }, v.id, pick(v.bindings));
          const p = pick(Object.values(m().parameters).filter((x) => !x.expr));
          s().setParameterValue(p.id, p.value + 3);
        }],
        ['no-op', () => {
          const p = pick(Object.values(m().parameters).filter((x) => !x.expr));
          s().setParameterValue(p.id, p.value);
        }],
        ['undo', () => h.undo()],
        ['redo', () => h.redo()],
        ['undo then the same edit', () => {
          const p = pick(Object.values(m().parameters).filter((x) => !x.expr));
          const v = p.value + 17;
          s().setParameterValue(p.id, v);
          const first = m();
          h.undo();
          s().setParameterValue(p.id, v);
          expect(sameModelData(m(), first), 'the same edit after an undo gives the same model').toBe(true);
        }],
        ['Space switch', () => {
          switches++;
          h.switchSpace(other);
          const p = pick(Object.values(m().parameters).filter((x) => !x.expr));
          if (p) s().setParameterValue(p.id, p.value + 5);
          h.switchSpace(home);
          // A Space switch clears the link and glue warnings (main since
          // 2026-07, glues since stage 12) and only a commit that changes the
          // model, or the idle verify, sets them again. The app runs the idle
          // verify about a second later; so does this step.
          s().settleLinks();
        }],
      ];
      for (let step = 0; step < 150; step++) {
        const [name, run] = pick(edits);
        run();
        expectWarningsFull(`step ${step} (${name})`);
      }
    }, { undoWarnings: 'recomputed' });
    expect(r.mismatches).toEqual([]);
    // The idle verify after each Space switch found nothing to settle.
    expect(idleVerifyStats.diffs).toBe(0);
    expect(r.changed).toBeGreaterThan(100);
    expect(switches).toBeGreaterThan(3);
    // The scoping is real: most units and links were skipped.
    const rep = passMemoStats.repositionMembers;
    const mv = passMemoStats.memberVariables;
    expect(rep.skipped).toBeGreaterThan(5 * rep.ran);
    expect(mv.skipped).toBeGreaterThan(5 * mv.ran);
    // Stage 17: nearly every walk is led by the change index (checked against isClean on every unit under vitest).
    expect(rep.indexed).toBeGreaterThan(0.8 * rep.full);
    expect(mv.indexed).toBeGreaterThan(0.8 * mv.full);
    expect(scopedViolationStats.scoped).toBeGreaterThan(100);
    const linkCount = Object.keys(m().links).length;
    expect(scopedViolationStats.measured).toBeLessThan((scopedViolationStats.scoped + scopedViolationStats.full) * linkCount * 0.2);
    // eslint-disable-next-line no-console
    console.log('[scopedPasses fuzz]', JSON.stringify({ ...r, mismatches: r.mismatches.length, passMemoStats, scopedViolationStats }));
  });
});

describe('rule 4: undo, redo and a Space switch never leave a memo answering for another model', () => {
  it('a parameter set, undone and set again to the same value gives the same model and warnings, through the passes', () => {
    freshLoad();
    const p = Object.values(m().parameters).find((x) => x.name === 'Overhead cupboard depth')!;
    const r = withCommitEquivalence((h) => {
      s().setParameterValue(p.id, p.value + 40);
      const first = m();
      const warnings = s().linkWarnings;
      h.undo();
      expectWarningsFull('after undo');
      s().setParameterValue(p.id, p.value + 40);
      expect(sameModelData(m(), first)).toBe(true);
      expect(s().linkWarnings).toEqual(warnings);
      h.undo();
      h.redo();
      expect(m()).toBe(s().model);
      expectWarningsFull('after redo');
    }, { undoWarnings: 'recomputed' });
    expect(r.mismatches).toEqual([]);
  });

  it('an object width set, undone and set again moves the members again', () => {
    freshLoad();
    const g = Object.values(m().groups).find((x) => Object.values(x.variables ?? {}).some((v) => v.name === 'Width' && !v.expr))!;
    const v = Object.values(g.variables!).find((x) => x.name === 'Width')!;
    const r = withCommitEquivalence((h) => {
      s().setVariableValue({ kind: 'group', id: g.id }, v.id, v.value + 100);
      const first = m();
      expect(sameModelData(first.edges, medium.edges)).toBe(false);
      h.undo();
      s().setVariableValue({ kind: 'group', id: g.id }, v.id, v.value + 100);
      expect(sameModelData(m(), first)).toBe(true);
      expectWarningsFull('width again');
    }, { undoWarnings: 'recomputed' });
    expect(r.mismatches).toEqual([]);
  });

  it('a Space switch and back, with a parameter edited in each, stays equal to the reference', () => {
    freshLoad();
    const home = s().activeSpaceId;
    const p = Object.values(m().parameters).find((x) => x.name === 'Overhead cupboard depth')!;
    let other = '';
    const r = withCommitEquivalence((h) => {
      h.bypass('addSpace', () => {
        other = s().addSpace('Second', '2d3d');
      });
      h.switchSpace(home);
      s().setParameterValue(p.id, p.value + 30);
      h.switchSpace(other);
      s().setParameterValue(p.id, p.value - 30);
      h.switchSpace(home);
      expectWarningsFull('back home');
      s().setParameterValue(p.id, p.value + 30);
      expectWarningsFull('edited at home');
      h.undo();
      h.undo();
      expectWarningsFull('undone at home');
    }, { undoWarnings: 'recomputed' });
    expect(r.mismatches).toEqual([]);
  });
});

describe('a member placement driven by a parameter through a variable formula', () => {
  it('follows every parameter change, also back to a value it had (the member memo records parameter reads)', () => {
    freshLoad();
    // A group variable bound to a member's X offset, made a formula on a new global parameter.
    const g = Object.values(m().groups).find((x) => Object.values(x.variables ?? {}).some((v) => v.bindings.some((b) => b.target === 'memberOffsetX')))!;
    const v = Object.values(g.variables!).find((x) => x.bindings.some((b) => b.target === 'memberOffsetX'))!;
    const memberId = (v.bindings.find((b) => b.target === 'memberOffsetX') as { memberId: Id }).memberId;
    const r = withCommitEquivalence((h) => {
      const pid = s().addParameter('Shift', 0);
      s().setVariableExpr({ kind: 'group', id: g.id }, v.id, 'Shift');
      const at = () => m().memberPlacements![memberId].appliedX;
      // An unrelated edit between the changes lets the member's unit settle (memoised clean),
      // so the next parameter change must be seen through the recorded parameter read.
      const other = Object.values(m().parameters).find((x) => x.id !== pid && !x.expr)!;
      const settle = () => s().setParameterValue(other.id, m().parameters[other.id].value + 1);
      expect(at()).toBe(0);
      settle();
      s().setParameterValue(pid, 25);
      expect(at()).toBe(25);
      settle();
      s().setParameterValue(pid, 40);
      expect(at()).toBe(40);
      settle();
      s().setParameterValue(pid, 25);
      expect(at()).toBe(25);
      h.undo();
      expect(at()).toBe(40);
      settle();
      s().setParameterValue(pid, 0);
      expect(at()).toBe(0);
      expectWarningsFull('after the parameter edits');
    }, { undoWarnings: 'recomputed' });
    expect(r.mismatches).toEqual([]);
  });
});

describe('the memo trusts only objects nobody can still write', () => {
  it('a unit whose dependency the writer owns is never memoised; an unowned one is', () => {
    const base = structuredClone(medium);
    freezeModel(base);
    const w = new ModelWriter(base);
    const gid = Object.keys(base.groups)[0];
    const memo = new UnitMemo<string>('test');
    memo.recordClean(w, 'a', [['groups', gid, base.groups[gid]]], []);
    expect(memo.isClean(w, 'a')).toBe(true);
    // The writer takes a private copy: the dependency is now a different object, and owned.
    w.edit('groups', gid);
    expect(memo.isClean(w, 'a')).toBe(false);
    memo.recordClean(w, 'b', [['groups', gid, w.model.groups[gid]]], []);
    expect(memo.isClean(w, 'b')).toBe(false);
    expect(memo.size).toBe(1);
  });

  it('a parameter read is recorded and its value is checked', () => {
    const base = structuredClone(medium);
    freezeModel(base);
    const pid = Object.keys(base.parameters)[0];
    const w = new ModelWriter(base);
    const rw = new RecordingWrites(w);
    void rw.model.parameters[pid].value;
    expect(rw.paramReads()).toEqual([{ id: pid, present: true, value: base.parameters[pid].value }]);
    const memo = new UnitMemo<string>('test');
    memo.recordClean(w, 'u', [], rw.paramReads());
    expect(memo.isClean(w, 'u')).toBe(true);
    const next = { ...base, parameters: { ...base.parameters, [pid]: { ...base.parameters[pid], value: base.parameters[pid].value + 1 } } };
    expect(memo.isClean(new ModelWriter(next), 'u')).toBe(false);
    // The same value in a new object is still clean (values, not identity, for parameters).
    const same = { ...base, parameters: { ...base.parameters, [pid]: { ...base.parameters[pid] } } };
    expect(memo.isClean(new ModelWriter(same), 'u')).toBe(true);
  });

  it('a no-op commit on a settled model runs no member unit and measures no link', () => {
    freshLoad();
    const p = Object.values(m().parameters).find((x) => !x.expr)!;
    s().setParameterValue(p.id, p.value + 1); // warm the memos
    resetPassMemoStats();
    const before = scopedViolationStats.measured;
    s().setParameterValue(p.id, p.value + 1);
    expect(passMemoStats.repositionMembers.ran).toBe(0);
    expect(passMemoStats.memberVariables.ran).toBe(0);
    expect(scopedViolationStats.measured).toBe(before);
  });
});

describe('stage 13 review fixes', () => {
  it('a link variable pointed at a parameter of the same value follows that parameter afterwards (cone solve side table)', () => {
    freshLoad();
    const link = Object.values(m().links).find((l) => {
      if (!l.distanceVariable?.ownerId) return false;
      const v = m().groups[l.distanceVariable.ownerId]?.variables?.[l.distanceVariable.varId];
      return !!v && !v.min && !v.max && v.bindings.length === 1;
    })!;
    expect(link).toBeTruthy();
    const vid = link.distanceVariable!.varId;
    const owner = () => m().links[link.id].distanceVariable!.ownerId!;
    const val = effectiveVariableValue(m(), m().groups[owner()].variables, vid)!;
    const pb = s().addParameter('PB_review', val);
    const other = Object.values(m().parameters).find((x) => x.id !== pb && !x.expr)!;
    const settle = () => s().setParameterValue(other.id, m().parameters[other.id].value + 1);
    settle();
    settle();
    s().setVariableExpr({ kind: 'group', id: owner() }, vid, 'PB_review');
    settle();
    settle();
    // verifyCommits (on in vitest) throws here when the cell lost its tie to PB.
    s().setParameterValue(pb, val + 50);
    expect(measureLinkError(m(), m().links[link.id])).toBeLessThan(0.5);
    expectWarningsFull('after the parameter change');
    // Cleared, then pointed at the parameter again (equal value), then a change.
    s().setVariableExpr({ kind: 'group', id: owner() }, vid, null);
    settle();
    s().setVariableExpr({ kind: 'group', id: owner() }, vid, 'PB_review');
    settle();
    s().setParameterValue(pb, val + 80);
    expect(measureLinkError(m(), m().links[link.id])).toBeLessThan(0.5);
    expectWarningsFull('after the second change');
  });

  it('the reposition memo is dropped when the model on screen has no positioned members', () => {
    freshLoad();
    const p = Object.values(m().parameters).find((x) => !x.expr)!;
    s().setParameterValue(p.id, p.value + 1);
    expect(memberPassMemoSizes().reposition).toBeGreaterThan(0);
    const home = s().activeSpaceId;
    const other = s().addSpace('Empty', '2d3d');
    s().switchSpace(other);
    s().setParameterValue(p.id, m().parameters[p.id].value + 1);
    expect(memberPassMemoSizes().reposition).toBe(0);
    s().switchSpace(home);
  });
});
