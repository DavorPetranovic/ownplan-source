// @vitest-environment jsdom
/**
 * Solver cells (incremental scale, stage 10; design section 3, roadmap row 10).
 *
 * - the partition: every vertex corner lists exactly linkAffectedEdges, and
 *   every link, fillet and profile sits inside one cell;
 * - the cell sweep without the memo equals the frozen resolveModel to 0 mm on
 *   medium and every fixture (also covered commit by commit in
 *   tests/oracle/frozenResolve.test.ts);
 * - contact: a pinned corner passing over a foreign endpoint mid-solve runs
 *   the whole model as one cell and drags that endpoint as today;
 * - the memo: a settled model solves no cell, an edit solves only its cell, a
 *   parameter only the cells that read it, a pinned corner touched rebuilds,
 *   and a model with unsealed tables neither reads nor writes the memo;
 * - a 200-step store fuzz over every link kind, pinned corners, snaps onto a
 *   pin, links made and broken, undo and redo, every commit checked against
 *   the frozen reference commit (commitEquivalence) and the driver cache
 *   checked against a fresh evaluation.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { freezeModel } from '@state/commitDraft';
import { createOpenPathProfile, createPolygonProfile, serializeModel, type Edge, type Id, type SceneModel } from '@core/index';
import { sameModelData } from '@core/changeSet';
import { linkDistance, effectiveRigidOffset, filletRadius } from '@core/model';
import { generateStressProject } from '@state/stress/catalog';
import { linkAffectedEdges, resolveModel, solveLinks, lastSolveStats, resetSolverMemo } from '@core/solver/resolve';
import { buildPartition } from '@core/solver/partition';
import { CellEdges, solveCell } from '@core/solver/cellKernel';
import { solverCounters, resetSolverCounters } from '@core/solver/cellSweep';
import { linkDistanceOf, rigidOffsetOf, filletRadiusOf, driverStats } from '@core/solver/drivers';
import { arcVariableIndex } from '@core/variables';
import { resolveModel as frozenResolve } from './oracle/frozenSolver/resolve';
import { frozenFixpointResolve } from './oracle/fixpoint';
import { resetSettleHistogram, settleStats } from './oracle/stage12Passes';
import { SOLVER_FIXTURES, slowPanel } from './oracle/fixtures';
import { withCommitEquivalence } from './helpers/commitEquivalence';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

const medium = generateStressProject('medium', 1);

const arcKeysOf = (m: SceneModel): Set<Id> => new Set([...arcVariableIndex(m).keys()].map((k) => k.slice(k.indexOf('|') + 1)));

/** The model a memo solve gives: the input with the written edges in place. */
const applied = (m: SceneModel, written: Map<Id, Edge>): Record<Id, Edge> => {
  const out: Record<Id, Edge> = {};
  for (const id of Object.keys(m.edges)) out[id] = written.get(id) ?? m.edges[id];
  return out;
};

/** Largest coordinate difference between two edge tables (mm), and whether their fields match otherwise. */
const maxDiff = (a: Record<Id, Edge>, b: Record<Id, Edge>): number => {
  let d = 0;
  for (const id of Object.keys(a)) {
    const x = a[id];
    const y = b[id];
    if (!y) return Infinity;
    d = Math.max(d, Math.abs(x.start[0] - y.start[0]), Math.abs(x.start[1] - y.start[1]), Math.abs(x.end[0] - y.end[0]), Math.abs(x.end[1] - y.end[1]));
  }
  return d;
};

/** A deep-frozen copy of `m` with `patch` applied (frozen tables count as sealed). */
const sealed = (m: SceneModel, patch: (d: SceneModel) => SceneModel = (d) => d): SceneModel => {
  const next = patch({ ...m });
  freezeModel(next);
  return next;
};

describe('the partition', () => {
  it('lists each vertex corner exactly as linkAffectedEdges and keeps every link, fillet and profile inside one cell (medium)', () => {
    const m = medium;
    const p = buildPartition(m, arcKeysOf(m));
    let vertex = 0;
    for (const l of Object.values(m.links)) {
      if (l.type !== 'vertexOffset') continue;
      vertex++;
      expect(p.affected.get(l.id)).toEqual(linkAffectedEdges(l, m.edges));
    }
    expect(vertex).toBeGreaterThan(0);
    const cellOf = (id: Id) => p.cellOfEdge.get(id);
    for (const l of Object.values(m.links)) {
      const c = cellOf(l.dependentEdgeId);
      expect(c).toBeDefined();
      expect(cellOf(l.referenceEdgeId)).toBe(c);
      for (const id of p.affected.get(l.id) ?? []) expect(cellOf(id)).toBe(c);
      expect(p.cells[c!].links).toContain(l);
    }
    for (const f of Object.values(m.filletLinks ?? {})) {
      const c = cellOf(f.arcEdgeId);
      expect(cellOf(f.edge1Id)).toBe(c);
      expect(cellOf(f.edge2Id)).toBe(c);
    }
    for (const prof of Object.values(m.profiles)) {
      const cs = new Set(prof.edgeIds.filter((id) => m.edges[id]).map(cellOf));
      expect(cs.size).toBeLessThanOrEqual(1);
    }
    // Every cell lists its links in the model's insertion order.
    const order = new Map(Object.keys(m.links).map((id, i) => [id, i]));
    for (const c of p.cells) for (let i = 1; i < c.links.length; i++) expect(order.get(c.links[i].id)!).toBeGreaterThan(order.get(c.links[i - 1].id)!);
    expect(p.cells.length).toBeGreaterThan(100);
    expect(p.linkCount).toBe(Object.keys(m.links).length);
  });
});

describe('the cell sweep equals the frozen solver (0 mm)', () => {
  it('on medium, settled and after a parameter edit that moves every cupboard', () => {
    expect(maxDiff(resolveModel(medium).edges, frozenResolve(medium).edges)).toBe(0);
    const p = Object.values(medium.parameters).find((x) => x.name === 'Overhead cupboard depth')!;
    const edited = { ...medium, parameters: { ...medium.parameters, [p.id]: { ...p, value: p.value + 40 } } };
    const a = resolveModel(edited);
    const b = frozenResolve(edited);
    expect(sameModelData(a, b)).toBe(true);
    expect(maxDiff(a.edges, b.edges)).toBe(0);
    expect(maxDiff(a.edges, medium.edges)).toBeGreaterThan(30); // the edit moved geometry
  });

  it('on every fixture, settled and edited', () => {
    for (const build of SOLVER_FIXTURES) {
      const f = build();
      for (const m of [f.model, f.edit(structuredClone(f.model))]) expect(sameModelData(resolveModel(m), frozenFixpointResolve(m)), f.name).toBe(true);
    }
  });

  it('the global pass cap: a slowly converging cell stops at the model-wide cap where the frozen solver stops', () => {
    const f = slowPanel();
    const edited = f.edit(structuredClone(f.model));
    // Ten unrelated boxes, each with its own parallel link and so its own
    // cell, make the model-wide cap (all links + 8) larger than a cap sized
    // to the panel's cell (its links + 8). A cell-sized cap would stop the
    // panel early and differ from the frozen solve.
    for (let i = 0; i < 10; i++) {
      const x = 10000 + i * 1000;
      const pid = createPolygonProfile(edited, [[x, 0], [x + 300, 0], [x + 300, 200], [x, 200]], `B${i}`);
      const [b0, , b2] = edited.profiles[pid].edgeIds;
      edited.links[`bl${i}`] = { id: `bl${i}`, type: 'parallelOffset', referenceEdgeId: b0, dependentEdgeId: b2, distance: 200, side: 'left' };
    }
    const part = buildPartition(edited, new Set());
    const panelCell = part.cells.find((c) => c.hasVertex)!;
    expect(part.cells.length).toBe(11);
    const cellCap = panelCell.links.length + 8;
    const globalCap = Object.keys(edited.links).length + 8;
    expect(globalCap).toBeGreaterThan(cellCap);
    expect(sameModelData(resolveModel(edited), frozenResolve(edited))).toBe(true);
    expect(lastSolveStats.maxPasses).toBe(globalCap);
    expect(lastSolveStats.passes).toBe(globalCap);
    expect(lastSolveStats.passes).toBeGreaterThan(cellCap);
    // The cell kernel run with a cell-sized cap gives a different answer, so
    // the assertion above would catch that mutation.
    const E = new CellEdges(edited.edges);
    for (const c of part.cells) solveCell(edited, c, part.affected, arcVariableIndex(edited), E, c.links.length + 8);
    const cellCapped: Record<Id, Edge> = {};
    for (const id of Object.keys(edited.edges)) cellCapped[id] = E.written.get(id) ?? edited.edges[id];
    expect(sameModelData(cellCapped, frozenResolve(edited).edges)).toBe(false);
  });
});

describe('contact between cells', () => {
  it('a pinned corner that passes over a foreign endpoint mid-solve drags it, as the flat solve does', () => {
    const f = slowPanel();
    const edited = f.edit(structuredClone(f.model));
    // Find where the pinned corner sits before its second shared-vertex move.
    const part = buildPartition(edited, new Set());
    const cell = part.cells.find((c) => c.hasVertex)!;
    const trace = solveCell(edited, cell, part.affected, arcVariableIndex(edited), new CellEdges(edited.edges), part.linkCount + 8);
    expect(trace.from.length).toBeGreaterThan(2);
    const p = trace.from[1] as [number, number];
    // A loose line, in no cell, whose end sits exactly there.
    const m = structuredClone(edited);
    const pid = createOpenPathProfile(m, [[p[0] - 400, p[1] - 900], [p[0], p[1]]], 'Loose');
    const loose = m.profiles[pid].edgeIds[0];
    expect(m.edges[loose].end).toEqual([p[0], p[1]]);
    const ref = frozenResolve(m);
    const cur = resolveModel(m);
    expect(lastSolveStats.contact).toBe(true);
    expect(sameModelData(cur, ref)).toBe(true);
    // Today's solve dragged the loose end away from where it was drawn.
    expect(ref.edges[loose].end).not.toEqual([p[0], p[1]]);
    // Without the line the same edit has no contact.
    resolveModel(edited);
    expect(lastSolveStats.contact).toBe(false);
  });
});

describe('the memo (per-cell, fingerprint verified)', () => {
  const base = () => {
    resetSolverMemo();
    resetSolverCounters();
    return sealed(resolveModel(medium));
  };

  it('a settled model solves no cell the second time; an edge move solves only its cell', () => {
    const m = base();
    solveLinks(m, { memo: true });
    expect(solverCounters.rebuilt).toEqual({ cold: 1 });
    const again = solveLinks(m, { memo: true });
    expect(solverCounters.last).toMatchObject({ reused: true, solvedCells: 0 });
    expect(again.written.size).toBe(0);
    // Move the reference edge of a cell without a pinned corner.
    const p = buildPartition(m, arcKeysOf(m));
    const link = Object.values(m.links).find((l) => l.type === 'parallelOffset' && !p.cells[p.cellOfEdge.get(l.dependentEdgeId)!].hasVertex)!;
    const r = m.edges[link.referenceEdgeId];
    const moved = sealed(m, (d) => ({ ...d, edges: { ...d.edges, [r.id]: { ...r, start: [r.start[0] + 35, r.start[1] + 20], end: [r.end[0] + 35, r.end[1] + 20] } } }));
    const memo = solveLinks(moved, { memo: true });
    expect(solverCounters.last).toMatchObject({ reused: true, solvedCells: 1 });
    const cellEdges = new Set(p.cells[p.cellOfEdge.get(r.id)!].edges);
    for (const id of memo.written.keys()) expect(cellEdges.has(id)).toBe(true);
    expect(memo.written.has(link.dependentEdgeId)).toBe(true);
    expect(sameModelData(applied(moved, memo.written), frozenResolve(moved).edges)).toBe(true);
  });

  it('a parameter edit solves only the cells that read it; the result equals the frozen solver', () => {
    const m = base();
    solveLinks(m, { memo: true });
    const p = Object.values(m.parameters).find((x) => x.name === 'Overhead cupboard depth')!;
    const next = sealed(m, (d) => ({ ...d, parameters: { ...d.parameters, [p.id]: { ...p, value: p.value + 25 } } }));
    const r = solveLinks(next, { memo: true });
    const last = solverCounters.last!;
    expect(last.reused).toBe(true);
    const readers = Object.values(m.links).filter((l) => l.distanceParameterId === p.id).length;
    expect(last.solvedCells).toBeGreaterThanOrEqual(1);
    expect(last.solvedCells).toBeLessThanOrEqual(readers);
    expect(sameModelData(applied(next, r.written), frozenResolve(next).edges)).toBe(true);
  });

  it('an edge moved onto a pinned corner rebuilds the partition (and the corner then takes it along)', () => {
    const m = base();
    solveLinks(m, { memo: true });
    const pin = Object.values(m.links).find((l) => l.type === 'vertexOffset')!;
    if (pin.type !== 'vertexOffset') throw new Error('no pin');
    const dep = m.edges[pin.dependentEdgeId];
    const at = pin.dependentEnd === 'start' ? dep.start : dep.end;
    const p = buildPartition(m, arcKeysOf(m));
    const loose = Object.keys(m.edges).find((id) => !p.cellOfEdge.has(id))!;
    const e = m.edges[loose];
    const dx = at[0] - e.start[0];
    const dy = at[1] - e.start[1];
    const snapped = sealed(m, (d) => ({ ...d, edges: { ...d.edges, [loose]: { ...e, start: [at[0], at[1]], end: [e.end[0] + dx, e.end[1] + dy] } } }));
    solveLinks(snapped, { memo: true });
    expect(solverCounters.last).toMatchObject({ reused: false, rebuild: 'pinned corner' });
    // Now the pin moves: the snapped end goes with it, exactly as in the frozen solver.
    const l2 = { ...pin, distance: (pin.distance ?? 0) + 30 };
    const moved = sealed(snapped, (d) => ({ ...d, links: { ...d.links, [pin.id]: l2 } }));
    const r = solveLinks(moved, { memo: true });
    expect(solverCounters.last).toMatchObject({ rebuild: 'structure' });
    const want = frozenResolve(moved).edges;
    expect(sameModelData(applied(moved, r.written), want)).toBe(true);
    expect(want[loose].start).not.toEqual([at[0], at[1]]);
  });

  it('a model with unsealed tables neither reads nor writes the memo', () => {
    const m = base();
    solveLinks(m, { memo: true });
    resetSolverCounters();
    const copy = structuredClone(m); // plain copies: nothing sealed
    const p = Object.values(copy.parameters).find((x) => x.name === 'Overhead cupboard depth')!;
    copy.parameters[p.id] = { ...p, value: p.value + 50 };
    const r = solveLinks(copy, { memo: true });
    expect(solverCounters.last).toBeNull(); // counted only for memo-capable solves
    expect(sameModelData(applied(copy, r.written), frozenResolve(copy).edges)).toBe(true);
    solveLinks(m, { memo: true });
    expect(solverCounters.last).toMatchObject({ reused: true, solvedCells: 0 });
  });

  it('the driver cache answers only for objects it saw sealed, and always with the fresh value', () => {
    const m = base();
    const links = Object.values(m.links);
    for (const l of links) {
      if (l.type === 'rigidOffset') expect(rigidOffsetOf(m, l)).toEqual(effectiveRigidOffset(m, l));
      else expect(linkDistanceOf(m, l)).toBe(linkDistance(m, l));
    }
    driverStats.hits = 0;
    driverStats.misses = 0;
    for (const l of links) if (l.type !== 'rigidOffset') linkDistanceOf(m, l);
    expect(driverStats.misses).toBe(0);
    // A plain copy (nothing sealed) is evaluated every time and never cached.
    const copy = structuredClone(m);
    driverStats.misses = 0;
    for (const l of Object.values(copy.links)) if (l.type !== 'rigidOffset') linkDistanceOf(copy, l);
    for (const l of Object.values(copy.links)) if (l.type !== 'rigidOffset') linkDistanceOf(copy, l);
    expect(driverStats.misses).toBe(2 * links.filter((l) => l.type !== 'rigidOffset').length);
    for (const f of Object.values(m.filletLinks ?? {})) expect(filletRadiusOf(m, f)).toBe(filletRadius(m, f));
  });
});

describe('200-step store fuzz (every commit against the frozen reference commit)', () => {
  it('links, parameters, variables, pinned corners, snaps, new and broken links, undo and redo', () => {
    s().loadJson(serializeModel(medium));
    resetSolverMemo();
    resetSolverCounters();
    let seed = 20261124;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
    const m = (): SceneModel => s().model;
    const sel = (patch: Partial<Record<string, Id[]>>) =>
      ({ edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], importedModelIds: [], ...patch }) as never;
    const moveEdge = (id: Id, dx: number, dy: number) => {
      s().startSelectionMove(sel({ edgeIds: [id] }));
      s().setMoveBase([0, 0]);
      s().setMoveDelta('x', dx);
      s().setMoveDelta('y', dy);
      s().commitMove();
    };
    const plainVar = (kind: 'group' | 'extrusion' | 'revolve') => {
      const table = (kind === 'group' ? m().groups : kind === 'extrusion' ? m().extrusions : m().revolves) as Record<Id, { id: Id; variables?: Record<Id, { id: Id; value: number; expr?: string }> }>;
      const recs = Object.values(table).filter((r) => r.variables && Object.values(r.variables).some((v) => !v.expr));
      if (!recs.length) return;
      const r = pick(recs);
      const v = pick(Object.values(r.variables!).filter((x) => !x.expr));
      s().setVariableValue({ kind, id: r.id }, v.id, v.value + Math.round(rnd() * 40 - 20));
    };
    const pins = () => Object.values(m().links).filter((l) => l.type === 'vertexOffset');
    let snaps = 0;
    const edits: Array<() => void> = [
      () => {
        const p = pick(Object.values(m().parameters).filter((x) => !x.expr));
        s().setParameterValue(p.id, p.value + Math.round(rnd() * 60 - 30));
      },
      () => plainVar('group'),
      () => plainVar('extrusion'),
      () => plainVar('revolve'),
      () => moveEdge(pick([...new Set(Object.values(m().links).flatMap((l) => [l.referenceEdgeId, l.dependentEdgeId]))]), Math.round(rnd() * 200 - 100), Math.round(rnd() * 200 - 100)),
      () => {
        const l = pick(Object.values(m().links).filter((x) => x.type !== 'rigidOffset' && !x.distanceVariable && !x.distanceParameterId));
        if (l && l.type !== 'rigidOffset') s().setLinkDistance(l.id, Math.max(5, (l.distance ?? 0) + Math.round(rnd() * 100 - 50)));
      },
      () => {
        // A pinned corner's edge moved by hand (the pin pulls it back; the partition is rebuilt).
        const l = pick(pins());
        if (l) moveEdge(l.dependentEdgeId, Math.round(rnd() * 60 - 30), Math.round(rnd() * 60 - 30));
      },
      () => {
        // A free edge snapped onto a pinned corner (integer coordinates, so the delta lands exactly).
        const l = pick(pins());
        if (!l || l.type !== 'vertexOffset') return;
        const dep = m().edges[l.dependentEdgeId];
        if (!dep) return;
        const at = l.dependentEnd === 'start' ? dep.start : dep.end;
        const linked = new Set(Object.values(m().links).flatMap((x) => [x.referenceEdgeId, x.dependentEdgeId]));
        const free = Object.keys(m().edges).filter((id) => !linked.has(id) && m().edges[id].profileId && !m().edges[id].sweep);
        const id = pick(free);
        const e = m().edges[id];
        moveEdge(id, at[0] - e.start[0], at[1] - e.start[1]);
        const after = m().edges[id];
        if (after && Math.abs(after.start[0] - at[0]) < 1e-6 && Math.abs(after.start[1] - at[1]) < 1e-6) snaps++;
      },
      () => {
        // A new link between two edges of one extrusion profile (structure change).
        const ex = pick(Object.values(m().extrusions).filter((x) => m().profiles[x.outerProfileId]?.edgeIds.length === 4));
        if (!ex) return;
        const [a, , c] = m().profiles[ex.outerProfileId].edgeIds;
        if (rnd() < 0.5) s().createParallelLink(a, c);
        else s().createRigidLink(a, c);
      },
      () => {
        const l = pick(Object.values(m().links));
        if (l && rnd() < 0.5) s().breakLink(l.id);
      },
      () => {
        const p = pick(Object.values(m().parameters).filter((x) => !x.expr));
        s().setParameterValue(p.id, p.value); // a no-op
      },
    ];
    let driverChecks = 0;
    resetSettleHistogram();
    const report = withCommitEquivalence((h) => {
      for (let i = 0; i < 200; i++) {
        pick(edits)();
        if (i % 25 === 24) {
          h.undo();
          h.undo();
          h.redo();
          pick(edits)();
          h.undo();
          h.redo();
        }
        if (i % 40 === 39) {
          // The driver cache against a fresh evaluation on the store's model.
          for (const l of Object.values(m().links)) {
            if (l.type === 'rigidOffset') expect(rigidOffsetOf(m(), l)).toEqual(effectiveRigidOffset(m(), l));
            else expect(linkDistanceOf(m(), l)).toBe(linkDistance(m(), l));
            driverChecks++;
          }
        }
      }
    });
    expect(report.mismatches).toEqual([]);
    // Stage 12 fix 2: the reference ran its settle loop (all passes, up to three rounds) on every
    // commit; some needed a second solve, none a third (the live pipeline stops after two).
    expect(settleStats.histogram[2]).toBeGreaterThan(0);
    expect(settleStats.histogram[3]).toBe(0);
    // Some steps make no commit (a link pick that breaks nothing, a guard that refuses a new link).
    expect(report.commits).toBeGreaterThanOrEqual(180);
    console.log(`[solverCells fuzz] ${JSON.stringify({ commits: report.commits, changed: report.changed, unchanged: report.unchanged, refused: report.refused, steps: report.steps, snaps, driverChecks, counters: { ...solverCounters, last: undefined } })}`);
    expect(report.changed).toBeGreaterThan(100);
    expect(report.unchanged).toBeGreaterThan(0);
    expect(driverChecks).toBeGreaterThan(1000);
    expect(snaps).toBeGreaterThan(0);
    // The memo carried most commits, and the rebuild paths ran.
    expect(solverCounters.reused).toBeGreaterThan(80);
    expect(solverCounters.rebuilt.structure ?? 0).toBeGreaterThan(0);
    expect(solverCounters.rebuilt['pinned corner'] ?? 0).toBeGreaterThan(0);
    // A reused commit solves a few of the 140 cells (the edited ones and those still settling).
    expect(solverCounters.reusedSolved).toBeLessThan(0.05 * solverCounters.reusedCells);
  }, 300_000);
});
