// @vitest-environment jsdom
/**
 * Stage 12 review fix: contact between cells under repeated rounds.
 *
 * Fix 1 made every cell repeat its round until it changes nothing. The
 * contact fallback ran the whole model as one cell through the same rounds,
 * so a slowly converging cell that met another cell ran every link of the
 * model each round (5.5 s for one ceiling panel edit on large). The fallback
 * now merges only the cells that met (cellSweep.ts solveWithContacts).
 *
 * Oracle: the frozen flat solve repeated to its fixed point
 * (tests/oracle/fixpoint.ts), which is the old whole-model fallback. Cases:
 * the medium ceiling panel edit (44 rounds) with a loose line, and with a
 * linked box, whose endpoint sits where the panel's pinned corner passes in
 * a later round, at several points along the corner's path.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { describe, expect, it } from 'vitest';
import { createOpenPathProfile, createPolygonProfile, type Id, type SceneModel } from '@core/index';
import { sameModelData } from '@core/changeSet';
import { signedOffset } from '@core/geometry/offset';
import { generateStressProject } from '@state/stress/catalog';
import { resolveModel, lastSolveStats } from '@core/solver/resolve';
import { buildPartition } from '@core/solver/partition';
import { CellEdges, solveCell } from '@core/solver/cellKernel';
import { lastContactStats } from '@core/solver/cellSweep';
import { arcVariableIndex } from '@core/variables';
import { frozenFixpointResolve, fixpointStats } from './oracle/fixpoint';

const arcKeysOf = (m: SceneModel): Set<Id> => new Set([...arcVariableIndex(m).keys()].map((k) => k.slice(k.indexOf('|') + 1)));

/** Medium with the ceiling panel's depth link at 700 (the 44-round cell), and that cell's shared-vertex origins. */
const panelEdit = () => {
  const m = generateStressProject('medium', 1);
  const panel = Object.values(m.extrusions).find((e) => e.name === 'Ceiling panel')!;
  const [e0, , e2] = m.profiles[panel.outerProfileId].edgeIds;
  const link = Object.values(m.links).find((l) => l.referenceEdgeId === e0 && l.dependentEdgeId === e2)!;
  const edited: SceneModel = { ...m, links: { ...m.links, [link.id]: { ...link, distance: 700 } as typeof link } };
  const part = buildPartition(edited, arcKeysOf(edited));
  const cell = part.cells[part.cellOfEdge.get(e2)!];
  const index = arcVariableIndex(edited);
  const cap = part.linkCount + 8;
  const firstRound = solveCell(edited, cell, part.affected, index, new CellEdges(edited.edges), cap, 1).from.length;
  const all = solveCell(edited, cell, part.affected, index, new CellEdges(edited.edges), cap);
  return { edited, from: all.from, firstRound, rounds: all.rounds, linkCount: part.linkCount };
};

/** A shallow copy whose edge and profile tables can take new records. */
const open = (m: SceneModel): SceneModel => ({ ...m, edges: { ...m.edges }, profiles: { ...m.profiles }, links: { ...m.links } });

describe('contact under repeated rounds (stage 12 review)', () => {
  const base = panelEdit();

  it('the panel cell moves its pinned corner after the first round (the case needs rounds)', () => {
    expect(base.rounds).toBeGreaterThan(2);
    expect(base.from.length).toBeGreaterThan(base.firstRound + 4);
  });

  const picks = (): number[] => {
    const { from, firstRound } = base;
    return [firstRound, firstRound + Math.floor((from.length - firstRound) / 2), from.length - 2];
  };

  it('a loose line on a later origin: the merged solve equals the flat solve repeated, and solves only the panel cell', () => {
    for (const k of picks()) {
      const p = base.from[k] as [number, number];
      const m = open(base.edited);
      const pid = createOpenPathProfile(m, [[p[0] - 400, p[1] - 900], [p[0], p[1]]], 'Loose');
      const loose = m.profiles[pid].edgeIds[0];
      const live = resolveModel(m);
      expect(lastSolveStats.contact, `origin ${k}`).toBe(true);
      expect(lastContactStats.mergedCells).toBe(1);
      // Only the panel's links are repeated, never the model's.
      expect(lastContactStats.mergedLinks).toBeLessThan(base.linkCount / 10);
      const oracle = frozenFixpointResolve(m);
      expect(fixpointStats.perCell).toBe(false);
      expect(fixpointStats.capped).toBe(false);
      expect(fixpointStats.rounds).toBeGreaterThan(2);
      expect(sameModelData(live, oracle), `origin ${k}`).toBe(true);
      // The flat solve drags the line's end with the corner.
      expect(live.edges[loose].end).not.toEqual([p[0], p[1]]);
    }
  });

  it('a linked box with a corner on a later origin: the two cells merge, the result equals the flat solve repeated', () => {
    for (const k of picks()) {
      const p = base.from[k] as [number, number];
      const m = open(base.edited);
      const pid = createPolygonProfile(m, [[p[0], p[1]], [p[0] + 300, p[1]], [p[0] + 300, p[1] + 200], [p[0], p[1] + 200]], 'Box');
      const [b0, , b2] = m.profiles[pid].edgeIds;
      const side = signedOffset({ start: m.edges[b0].start, end: m.edges[b0].end }, m.edges[b2].start) >= 0 ? 'left' : 'right';
      m.links.boxDepth = { id: 'boxDepth', type: 'parallelOffset', referenceEdgeId: b0, dependentEdgeId: b2, distance: 200, side };
      const live = resolveModel(m);
      expect(lastSolveStats.contact, `origin ${k}`).toBe(true);
      expect(lastContactStats.mergedCells).toBe(2);
      expect(lastContactStats.mergedLinks).toBeLessThan(base.linkCount / 10);
      const oracle = frozenFixpointResolve(m);
      expect(fixpointStats.perCell).toBe(false);
      expect(fixpointStats.capped).toBe(false);
      expect(sameModelData(live, oracle), `origin ${k}`).toBe(true);
      // Idempotent through the contact as well.
      expect(sameModelData(resolveModel(live), live)).toBe(true);
    }
  });
});
