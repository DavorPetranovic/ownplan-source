// @vitest-environment jsdom
/**
 * The frozen solver oracle (incremental scale, stage 3; design section 7 row 3,
 * rule 5): today's resolveModel kept as a separate copy in
 * tests/oracle/frozenSolver, and the synthetic order and convergence cases
 * recorded against it.
 *
 * - the frozen copy is pinned by content hash, so it cannot drift with the
 *   kernel it checks;
 * - today's resolveModel equals the frozen copy on every fixture (model,
 *   ChangeSet, warnings), along a differential fuzz of edits that drive every
 *   link kind on medium and every edit kind on generated large, and leaves
 *   the settled stress models where they are;
 * - each synthetic case records today's output as the baseline later stages
 *   must keep (or change on purpose in stage 12, with the case updated there).
 */
import '../ui/indexedDBStub'; // must load before @state/store
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { type Id, type SceneModel, type Variable } from '@core/index';
import { sameModelData, type ChangeSet } from '@core/changeSet';
import { resolveModel } from '@core/solver/resolve';
import { glueViolations } from '@core/solver/glueViolations';
import { generateStressProject } from '@state/stress/catalog';
import { resolveModel as frozenResolve, frozenResolveStats } from './frozenSolver/resolve';
import {
  glueBehindLink,
  healedRigidReference,
  memberEdgeReference,
  oscillatingCycle,
  sharedDefConflict,
  slowPanel,
  snapOntoPinnedCorner,
  SOLVER_FIXTURES,
} from './fixtures';
import { referenceCommit, settle, type CommitOutcome } from './referenceCommit';
import { fixpointStats, frozenFixpointResolve } from './fixpoint';
import { settleStats } from './stage12Passes';
import { runCommitPasses, settleStats as liveSettle } from '@core/commitPipeline';

const FROZEN_DIR = path.resolve(__dirname, 'frozenSolver');
/** sha256 of each frozen file (line endings normalised to LF). Update only with a deliberate oracle change, and say why in the build log. */
const FROZEN_HASHES: Record<string, string> = {
  'cornerHealing.ts': 'f4fa679b5902729534697c9b85493e8f72de84644af4cbe579a393951cb33e38',
  'expr.ts': '33c0d7552cde32c43919a51454fff817f51dfc8a5e4ae061598d16e669159e9d',
  'fillet.ts': '9410790b4561dda1e6eaa0cbac1dc1d2c3f40a691acd8cf2457a8bd48a74c3df',
  'offset.ts': '3a02433443e7bbc9ee717df9d7cb887c8075cf2b3b9d88295b6aa51bcecdcc9f',
  'resolve.ts': 'a86f1261815440cdbdca18cc7ded55fe8ae837ed9ff7916d6802036d63b1a108',
  'values.ts': '97e0674388ac34a1843dfb723fc7bca4fdb0996272ed9e7501156ca89deba213',
  'variables.ts': '4958a120a1a81ac738d5c9e181a5e659be5bca13a192f8079ab83cb2aa1188af',
};

const hashOf = (file: string): string =>
  createHash('sha256').update(fs.readFileSync(path.join(FROZEN_DIR, file), 'utf8').replace(/\r\n/g, '\n')).digest('hex');

/** Commit `edit` with both solvers; they must agree exactly (model data, unchanged flag, ChangeSet, warnings, refusal). */
const commitBoth = (before: SceneModel, edit: (d: SceneModel) => SceneModel): CommitOutcome => {
  const ref = referenceCommit(before, edit);
  const cur = referenceCommit(before, edit, { solver: 'current' });
  expect(cur.refusal).toBe(ref.refusal);
  expect(cur.unchanged).toBe(ref.unchanged);
  expect(sameModelData(cur.model, ref.model)).toBe(true);
  expect(asSorted(cur.changes)).toEqual(asSorted(ref.changes));
  expect(cur.violations).toEqual(ref.violations);
  return ref;
};

const asSorted = (c: ChangeSet | null): unknown =>
  c && { tables: Object.fromEntries([...c.tables].filter(([, v]) => v.size > 0).map(([t, v]) => [t, [...v].sort()]).sort()), top: [...c.top].sort(), opaque: c.opaque };

const noop = (d: SceneModel): SceneModel => d;
const ys = (m: SceneModel, id: Id): [number, number] => [m.edges[id].start[1], m.edges[id].end[1]];
const xs = (m: SceneModel, id: Id): [number, number] => [m.edges[id].start[0], m.edges[id].end[0]];

describe('frozen solver copy', () => {
  it('is pinned by content hash', () => {
    const files = fs.readdirSync(FROZEN_DIR).filter((f) => f.endsWith('.ts')).sort();
    expect(files).toEqual(Object.keys(FROZEN_HASHES).sort());
    for (const f of files) expect(hashOf(f), f).toBe(FROZEN_HASHES[f]);
  });

  // Review fix (stage 3): the value plumbing (link distances, fillet radii, variables,
  // expressions) is frozen too, so a later memo in src cannot feed the oracle the same stale
  // value. Only types and pure geometry may come from live src.
  it('imports nothing from live src but types and pure geometry', () => {
    const live = new Set<string>();
    for (const f of Object.keys(FROZEN_HASHES))
      for (const [, spec] of fs.readFileSync(path.join(FROZEN_DIR, f), 'utf8').matchAll(/from '([^']+)'/g))
        if (!spec.startsWith('./')) live.add(spec);
    expect([...live].sort()).toEqual([
      '../../../src/core/geometry/arc',
      '../../../src/core/geometry/line',
      '../../../src/core/geometry/vec2',
      '../../../src/core/types',
    ]);
  });
});

describe('synthetic order cases (today recorded as the baseline)', () => {
  it('case 1: a rigid link whose reference is healed lagged one commit by 500 mm (stage 11); it now settles in the same commit (stage 12 fix 1)', () => {
    const f = healedRigidReference();
    // Before stage 12 (one frozen solve per commit): B should sit at 900 (the healed right
    // edge's midpoint moved up 500); it was left at 400 with a 500 mm warning, and the next
    // commit, with no edit at all, caught it up.
    const old = referenceCommit(f.model, f.edit, { mode: 'stage11' });
    expect(ys(old.model, f.ids.bBottom)).toEqual([400, 400]);
    expect(old.violations).toEqual([{ linkId: 'rigid', error: 500 }]);
    const old1 = referenceCommit(old.model, noop, { mode: 'stage11' });
    expect(old1.unchanged).toBe(false);
    expect(ys(old1.model, f.ids.bBottom)).toEqual([900, 900]);
    // Idempotent cells: the cell repeats its solve until nothing moves, so B lands at 900 in
    // the edit's own commit, with no warning, and the next commit has nothing to do.
    const e = commitBoth(f.model, f.edit);
    expect(fixpointStats.rounds).toBe(3);
    expect(ys(e.model, f.ids.aTop)).toEqual([2000, 2000]);
    expect(xs(e.model, f.ids.aRight)).toEqual([1000, 1000]);
    expect(ys(e.model, f.ids.aRight)).toEqual([0, 2000]);
    expect(ys(e.model, f.ids.bBottom)).toEqual([900, 900]);
    expect(e.violations).toBeNull();
    expect(sameModelData(e.model, old1.model)).toBe(true);
    expect(commitBoth(e.model, noop).unchanged).toBe(true);
  });

  it('case 2: glue runs before the solver, so a link-driven move leaves its glue partner behind (gap 100 to 300)', () => {
    const f = glueBehindLink();
    const gap = (m: SceneModel) => m.edges[f.ids.cBottom].start[1] - m.edges[f.ids.aTop].start[1];
    expect(gap(f.model)).toBe(100);
    const e = commitBoth(f.model, f.edit);
    expect(ys(e.model, f.ids.aTop)).toEqual([800, 800]);
    expect(gap(e.model)).toBe(300);
    // No link warning names it, and no later commit closes it. Up to stage 11 nothing said so;
    // stage 12 fix 3 reports the open glue (200 mm off) beside the link warnings, geometry unchanged.
    expect(e.violations).toBeNull();
    expect(referenceCommit(f.model, f.edit, { mode: 'stage11' }).glueViolations).toBeNull();
    expect(e.glueViolations).toEqual([{ glueId: 'g', error: expect.closeTo(200, 9) }]);
    expect(glueViolations(e.model)).toEqual([{ glueId: 'g', error: expect.closeTo(200, 9) }]);
    expect(glueViolations(f.model)).toEqual([]);
    expect(commitBoth(e.model, noop).unchanged).toBe(true);
  });

  it('case 3: a link from a member edge moved by memberOffset lagged one commit (stage 11); it now settles in the same commit (stage 12 fix 2)', () => {
    const f = memberEdgeReference();
    // Before stage 12 (one solver round): B's edge left 200 short with a warning until the next commit.
    const old = referenceCommit(f.model, f.edit, { mode: 'stage11' });
    expect(xs(old.model, f.ids.aRight)).toEqual([1200, 1200]);
    expect(xs(old.model, f.ids.bLeft)).toEqual([1300, 1300]);
    expect(old.violations).toEqual([{ linkId: 'l', error: 200 }]);
    const old1 = referenceCommit(old.model, noop, { mode: 'stage11' });
    expect(old1.unchanged).toBe(false);
    expect(xs(old1.model, f.ids.bLeft)).toEqual([1500, 1500]);
    // Same-commit settle: the solver runs again after reposition moved A, in the same commit.
    // The commit now equals two consecutive stage 11 commits (the roadmap's target).
    const e = commitBoth(f.model, f.edit);
    expect(settleStats.rounds).toBe(2);
    expect(settleStats.leftover).toBe(false);
    expect(xs(e.model, f.ids.aRight)).toEqual([1200, 1200]);
    expect(xs(e.model, f.ids.bLeft)).toEqual([1500, 1500]);
    expect(e.violations).toBeNull();
    expect(sameModelData(e.model, old1.model)).toBe(true);
    expect(commitBoth(e.model, noop).unchanged).toBe(true);
    // The live pipeline runs the same two rounds.
    runCommitPasses(f.model, f.edit(structuredClone(f.model)));
    expect(liveSettle.rounds).toBe(2);
    expect(liveSettle.leftover).toBe(false);
  });
});

describe('convergence cases (today recorded as the baseline)', () => {
  it('a legacy two-link cycle runs to the cap on every commit and drifts 2000 mm each time', () => {
    const f = oscillatingCycle();
    let m = f.model;
    const bottoms: number[] = [];
    for (let i = 0; i < 4; i++) {
      const r = commitBoth(m, noop);
      expect(frozenResolveStats.passes).toBe(frozenResolveStats.maxPasses);
      expect(frozenResolveStats.maxPasses).toBe(10);
      expect(r.unchanged).toBe(false);
      expect(r.violations).toEqual([{ linkId: 'down', error: 200 }]);
      m = r.model;
      bottoms.push(m.edges[f.ids.bottom].start[1]);
      expect(m.edges[f.ids.top].start[1] - m.edges[f.ids.bottom].start[1]).toBe(300);
    }
    expect(bottoms).toEqual([-2000, -4000, -6000, -8000]);
  });

  it('a slowly converging cell stops at the cap (10 passes here) about 38 mm short, then closes the gap over later commits', () => {
    const f = slowPanel();
    expect(settle(f.model).rounds).toBe(0);
    const e = commitBoth(f.model, f.edit);
    expect(frozenResolveStats.passes).toBe(10);
    expect(frozenResolveStats.maxPasses).toBe(10);
    expect(e.violations).toHaveLength(1);
    expect(e.violations![0].linkId).toBe('depth');
    expect(e.violations![0].error).toBeCloseTo(38.29000368335221, 9);
    const errs: number[] = [];
    let m = e.model;
    for (let i = 0; i < 3; i++) {
      const r = commitBoth(m, noop);
      errs.push(r.violations?.[0]?.error ?? 0);
      m = r.model;
    }
    expect(errs[0]).toBeCloseTo(28.292655059914296, 9);
    expect(errs[1]).toBeCloseTo(20.297654441170152, 9);
    expect(errs[2]).toBeCloseTo(14.231265516036729, 9);
  });

  it('a loose end snapped onto a pinned corner moves with the corner; dragged off, it stays', () => {
    const f = snapOntoPinnedCorner();
    const e = commitBoth(f.model, f.edit);
    // The pin moved the corner from x 1500 to 1300 and took the snapped end with it.
    expect(e.model.edges[f.ids.top].start).toEqual([1300, 2000]);
    expect(e.model.edges[f.ids.loose].end).toEqual([1300, 2000]);
    // Drag the loose end off the corner, then move the pin again: the line stays.
    const off = commitBoth(e.model, (d) => {
      d.edges[f.ids.loose] = { ...d.edges[f.ids.loose], end: [1350, 2100] };
      return d;
    });
    const again = commitBoth(off.model, (d) => {
      d.parameters.D = { ...d.parameters.D, value: 1100 };
      return d;
    });
    expect(again.model.edges[f.ids.top].start).toEqual([1600, 2000]);
    expect(again.model.edges[f.ids.loose].end).toEqual([1350, 2100]);
  });

  it('a shared def whose instances carry different values takes the last instance in the groups table', () => {
    const f = sharedDefConflict();
    const s = commitBoth(f.model, noop);
    expect(s.unchanged).toBe(true);
    expect(f.model.extrusions[f.ids.member].height).toBe(800);
    // Editing the first instance changes its variable and nothing it draws.
    const e = commitBoth(f.model, f.edit);
    expect(e.unchanged).toBe(false);
    expect(e.model.extrusions[f.ids.member]).toBe(f.model.extrusions[f.ids.member]);
    expect(e.model.groups.g1.variables!.H.value).toBe(650);
  });

  it('every fixture: the two solvers agree on a settle, the edit and three later commits', () => {
    for (const build of SOLVER_FIXTURES) {
      const f = build();
      let m = f.model;
      for (const step of [noop, f.edit, noop, noop, noop]) m = commitBoth(m, step).model;
    }
  });
});

describe('idempotent cells (stage 12 behaviour fix 1): resolve(resolve(M)) == resolve(M)', () => {
  /** Fixtures whose cell runs the whole cap in a round (they keep today's single solve and so cannot be idempotent). */
  const CAPPED = new Set(['oscillating two-link cycle', 'slow panel']);

  it('on every fixture, settled and edited, except the two capped cells', () => {
    let checked = 0;
    for (const build of SOLVER_FIXTURES) {
      const f = build();
      for (const m of [f.model, f.edit(structuredClone(f.model))]) {
        const once = resolveModel(m);
        const twice = resolveModel(once);
        frozenFixpointResolve(m);
        if (CAPPED.has(f.name) && fixpointStats.capped) {
          // A capped cell lands where the single frozen solve leaves it.
          expect(sameModelData(once, frozenResolve(m)), f.name).toBe(true);
          continue;
        }
        expect(fixpointStats.capped, f.name).toBe(false);
        expect(sameModelData(twice, once), f.name).toBe(true);
        checked++;
      }
    }
    expect(checked).toBe(11);
  });

  it('on generated medium after the ceiling panel edit (44 rounds to the fixed point)', () => {
    const m = generateStressProject('medium', 1);
    const panel = Object.values(m.extrusions).find((e) => e.name === 'Ceiling panel')!;
    const [e0, , e2] = m.profiles[panel.outerProfileId].edgeIds;
    const link = Object.values(m.links).find((l) => l.referenceEdgeId === e0 && l.dependentEdgeId === e2)!;
    const edited = { ...m, links: { ...m.links, [link.id]: { ...link, distance: 700 } as typeof link } };
    const once = resolveModel(edited);
    expect(sameModelData(resolveModel(once), once)).toBe(true);
    expect(sameModelData(once, frozenFixpointResolve(edited))).toBe(true);
    expect(fixpointStats.rounds).toBe(44);
  });

  it('a capped cell beside a cell that needs a second round: each cell keeps its own rule (the per-cell oracle)', () => {
    // Case 1 and the oscillating cycle in one model: the cycle runs the model-wide cap every
    // round, so a flat repetition would stop case 1 after one round; the kernel settles case 1
    // and leaves the cycle where one solve leaves it.
    const a = healedRigidReference();
    const b = oscillatingCycle();
    const m: SceneModel = { ...a.model, edges: { ...a.model.edges, ...b.model.edges }, profiles: { ...a.model.profiles, ...b.model.profiles }, links: { ...a.model.links, ...b.model.links }, extrusions: { ...a.model.extrusions, ...b.model.extrusions } };
    const edited = a.edit(structuredClone(m));
    const live = resolveModel(edited);
    const oracle = frozenFixpointResolve(edited);
    expect(fixpointStats.perCell).toBe(true);
    expect(fixpointStats.capped).toBe(true);
    expect(sameModelData(live, oracle)).toBe(true);
    expect(ys(live, a.ids.bBottom)).toEqual([900, 900]);
    const single = frozenResolve(edited);
    expect(live.edges[b.ids.bottom]).toEqual(single.edges[b.ids.bottom]);
    expect(live.edges[b.ids.top]).toEqual(single.edges[b.ids.top]);
  });
});

describe('today equals the frozen copy on the stress models', () => {
  const sameSolve = (m: SceneModel): void => {
    const a = resolveModel(m);
    const b = frozenResolve(m);
    expect(sameModelData(a, b)).toBe(true);
  };
  // Review fix (stage 3, second round): large is generated here from the current generator
  // (about 13 s, once per run), so the large runs neither skip on a fresh checkout or in CI nor
  // read a stale gitignored stress/out file.
  let largeModel: SceneModel | null = null;
  const large = (): SceneModel => (largeModel ??= generateStressProject('large', 1));

  // The generated stress models are settled fixed points: a solve with no edit returns their
  // data unchanged on both sides, so this only says neither solver moves a settled model. The
  // edit runs below are what compare the two solvers on large.
  it('settled models stay put: generated medium and large', () => {
    for (const m of [generateStressProject('medium', 1), large()]) {
      sameSolve(m);
      expect(sameModelData(frozenResolve(m), m)).toBe(true);
    }
  }, 300_000);

  const EDIT_KINDS = ['parameter', 'variable', 'linked edge', 'link distance', 'fillet radius'] as const;

  /**
   * Commit `n` edits on `start` with both solvers (commitBoth checks every commit). `order`
   * 'random' picks each edit kind at random; 'cycle' takes the kinds in turn, so every kind
   * runs. Returns how many commits changed the model, per kind.
   */
  const driveEdits = async (start: SceneModel, n: number, seed: number, order: 'random' | 'cycle'): Promise<Record<string, number>> => {
    let m = start;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
    const plainParams = () => Object.values(m.parameters).filter((p) => !p.expr);
    type Owner = { table: 'groups' | 'extrusions' | 'revolves'; id: Id; vars: Record<Id, Variable> };
    const ownerTables = (): Owner[] => {
      const out: Owner[] = [];
      for (const table of ['groups', 'extrusions', 'revolves'] as const)
        for (const r of Object.values(m[table] as Record<Id, { id: Id; variables?: Record<Id, Variable> }>))
          if (r.variables && Object.values(r.variables).some((v) => !v.expr)) out.push({ table, id: r.id, vars: r.variables });
      return out;
    };
    const linkedEdges = () => [...new Set(Object.values(m.links).flatMap((l) => [l.referenceEdgeId, l.dependentEdgeId]))];
    const edits: Array<() => (d: SceneModel) => SceneModel> = [
      () => {
        const p = pick(plainParams());
        const v = p.value + Math.round(rnd() * 60 - 30);
        return (d) => ((d.parameters[p.id] = { ...d.parameters[p.id], value: v }), d);
      },
      () => {
        const { table, id, vars } = pick(ownerTables());
        const vid = pick(Object.keys(vars).filter((k) => !vars[k].expr));
        const v = vars[vid].value + Math.round(rnd() * 40 - 20);
        return (d) => {
          const rec = (d[table] as Record<Id, { variables?: Record<Id, Variable> }>)[id];
          rec.variables = { ...rec.variables, [vid]: { ...rec.variables![vid], value: v } };
          return d;
        };
      },
      () => {
        const id = pick(linkedEdges());
        const dx = Math.round(rnd() * 200 - 100);
        const dy = Math.round(rnd() * 200 - 100);
        return (d) => {
          const e = d.edges[id];
          d.edges[id] = { ...e, start: [e.start[0] + dx, e.start[1] + dy], end: [e.end[0] + dx, e.end[1] + dy] };
          return d;
        };
      },
      () => {
        const l = pick(Object.values(m.links).filter((x) => x.type !== 'rigidOffset' && x.distance !== undefined));
        const v = Math.max(1, (l.type !== 'rigidOffset' ? l.distance ?? 0 : 0) + Math.round(rnd() * 80 - 40));
        return (d) => ((d.links[l.id] = { ...d.links[l.id], distance: v } as never), d);
      },
      () => {
        const f = pick(Object.values(m.filletLinks ?? {}));
        const v = Math.max(50, (f.radius ?? 200) + Math.round(rnd() * 60 - 30));
        return (d) => ((d.filletLinks[f.id] = { ...d.filletLinks[f.id], radius: v }), d);
      },
    ];
    const changed: Record<string, number> = Object.fromEntries(EDIT_KINDS.map((k) => [k, 0]));
    for (let i = 0; i < n; i++) {
      const k = order === 'cycle' ? i % edits.length : Math.floor(rnd() * edits.length);
      const r = commitBoth(m, edits[k]());
      if (!r.unchanged) changed[EDIT_KINDS[k]]++;
      m = r.model;
      // The test worker hears its runner between commits: a silence of 60 s fails the run on a busy machine.
      await new Promise((done) => setTimeout(done, 20));
    }
    return changed;
  };
  const total = (c: Record<string, number>): number => Object.values(c).reduce((a, b) => a + b, 0);

  it('along 80 seeded edits on medium that drive every link kind (commit by commit)', async () => {
    const changed = await driveEdits(generateStressProject('medium', 1), 80, 3, 'random');
    expect(total(changed)).toBeGreaterThan(40);
  });

  // Review fix (stage 3): large was only compared as a settled fixed point. Each of the five
  // edit kinds now runs three times on it, commit by commit, and must change the model.
  it('along 15 edits on generated large, every edit kind three times (commit by commit)', async () => {
    const changed = await driveEdits(large(), 15, 11, 'cycle');
    for (const k of EDIT_KINDS) expect(changed[k], k).toBeGreaterThan(0);
    expect(total(changed)).toBeGreaterThanOrEqual(12);
  }, 300_000);
});
