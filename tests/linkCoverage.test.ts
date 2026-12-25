// @vitest-environment jsdom
/**
 * Link coverage in the stress projects (incremental scale, stage 3;
 * core/stress/linkCoverage.ts): the generated medium project carries every
 * link kind the solver knows, stays a fixed point of the commit passes, and
 * each kind is live (an edit through the commit moves what it should).
 */
import './ui/indexedDBStub'; // must load before @state/store
import { describe, expect, it } from 'vitest';
import type { Id, SceneModel } from '@core/index';
import { stressLinkCensus } from '@core/stress/linkCoverage';
import { signedOffset } from '@core/geometry/offset';
import { sameModelData } from '@core/changeSet';
import { generateStressProject } from '@state/stress/catalog';
import { frozenResolveStats } from './oracle/frozenSolver/resolve';
import { referenceCommit, settle } from './oracle/referenceCommit';

const medium = generateStressProject('medium', 1);
const census = stressLinkCensus(medium);

const byName = (m: SceneModel, name: string): Id[] => Object.values(m.extrusions).filter((e) => e.name === name).map((e) => e.id);
const edgesOfExtrusion = (m: SceneModel, id: Id) => m.profiles[m.extrusions[id].outerProfileId].edgeIds.map((e) => m.edges[e]);

describe('link coverage: medium', () => {
  it('carries every link kind', () => {
    expect(census).toEqual({
      parallelFixed: 34,
      parallelParameter: 5,
      parallelVariable: 229,
      rigidFixed: 2,
      rigidParameter: 2,
      vertex: 8,
      vertexSnapped: 6,
      vertexOnDrivenEdge: 2,
      filletFixed: 4,
      filletParameter: 4,
      filletVariable: 3,
      arcParameter: 3,
      arcVariable: 1,
      glueLine: 5,
      gluePoint: 5,
      revolves: 3,
      revolveLinks: 3,
      crossObjectChains: 14,
      memberEdgeReferences: 9,
      twoLinkCycles: 2,
      sharedDefs: 9,
      sharedInstances: 19,
      mirroredDoors: 8,
    });
  });

  it('is a fixed point of the commit passes (a no-op commit changes nothing)', () => {
    expect(settle(medium).rounds).toBe(0);
    expect(frozenResolveStats.passes).toBe(1);
  });

  it('one global parameter drives every overhead cupboard depth', () => {
    const p = Object.values(medium.parameters).find((x) => x.name === 'Overhead cupboard depth')!;
    const r = referenceCommit(medium, (d) => ((d.parameters[p.id] = { ...d.parameters[p.id], value: 400 }), d));
    const ids = byName(r.model, 'Overhead cupboard');
    expect(ids.length).toBe(census.parallelParameter);
    for (const id of ids) {
      const ys = [...new Set(edgesOfExtrusion(r.model, id).flatMap((e) => [e.start[1], e.end[1]]))];
      expect(Math.abs(Math.max(...ys) - Math.min(...ys))).toBeCloseTo(400, 6);
    }
    expect(r.violations).toBeNull();
  });

  it('a glued cupboard follows its wall when the wall moves', () => {
    const glue = Object.values(medium.glues).find((g) => g.a.kind === 'wall')!;
    const a = glue.a as { kind: 'wall'; wallId: Id; segIndex: number };
    const b = glue.b as { kind: 'edge'; edgeId: Id };
    const r = referenceCommit(medium, (d) => {
      const w = d.walls[a.wallId];
      d.walls[a.wallId] = { ...w, baseline: w.baseline.map((p) => [p[0], p[1] + 50] as [number, number]) };
      return d;
    });
    expect(r.refusal).toBeNull();
    const before = medium.edges[b.edgeId];
    const after = r.model.edges[b.edgeId];
    expect(after.start[1] - before.start[1]).toBeCloseTo(50, 6);
  });

  it('a scribe strip linked to a member moved by memberOffset lagged one commit until stage 12 (order case 3 in the stress data)', () => {
    // A scribe's first link references an edge of a member whose memberOffsetX/Y a group variable drives.
    const scribe = byName(medium, 'Scribe')[0];
    const dep = edgesOfExtrusion(medium, scribe)[0];
    const link = Object.values(medium.links).find((l) => l.dependentEdgeId === dep.id)!;
    const refEdge = medium.edges[link.referenceEdgeId];
    const member = Object.values(medium.extrusions).find((e) => medium.profiles[e.outerProfileId].edgeIds.includes(refEdge.id))!;
    const g = Object.values(medium.groups).find((x) => medium.componentDefs[x.defId].memberIds.includes(member.id))!;
    // The member's offset is a calculated variable of the object's Width (e.g. "- Width / 2").
    const offset = Object.values(g.variables!).find((x) => x.bindings.some((b) => (b.target === 'memberOffsetX' || b.target === 'memberOffsetY') && 'memberId' in b && b.memberId === member.id) && x.expr);
    const v = Object.values(g.variables!).find((x) => x.name === 'Width' && !x.expr)!;
    expect(offset?.expr).toContain(`@${v.id}`);
    const edit = (d: SceneModel) => {
      const gg = d.groups[g.id];
      gg.variables = { ...gg.variables, [v.id]: { ...gg.variables![v.id], value: v.value + 100 } };
      return d;
    };
    // Up to stage 11 the scribe lagged one commit (warned, then caught up by the next commit).
    const old = referenceCommit(medium, edit, { mode: 'stage11' });
    expect(old.violations?.some((x) => x.linkId === link.id)).toBe(true);
    const old1 = referenceCommit(old.model, (d) => d, { mode: 'stage11' });
    expect(old1.violations?.some((x) => x.linkId === link.id) ?? false).toBe(false);
    // Stage 12 fix 2: the solver runs again after reposition in the same commit.
    const r = referenceCommit(medium, edit);
    expect(r.violations?.some((x) => x.linkId === link.id) ?? false).toBe(false);
    expect(sameModelData(r.model, old1.model)).toBe(true);
    expect(referenceCommit(r.model, (d) => d).unchanged).toBe(true);
  });

  it('an edit to an angled ceiling panel runs 66 passes (a cell-sized cap would stop it short); healing then undid part of it until stage 12', () => {
    const panel = byName(medium, 'Ceiling panel')[0];
    const [e0, , e2] = edgesOfExtrusion(medium, panel);
    const link = Object.values(medium.links).find((l) => l.referenceEdgeId === e0.id && l.dependentEdgeId === e2.id)!;
    const edit = (d: SceneModel) => ((d.links[link.id] = { ...d.links[link.id], distance: 700 } as never), d);
    const offsets = (m: SceneModel) => {
      const top = m.edges[e2.id];
      const bottom = m.edges[e0.id];
      const seg = { start: bottom.start, end: bottom.end };
      return [signedOffset(seg, top.start), signedOffset(seg, top.end)];
    };
    // Before stage 12 (one solve per commit): the link loop converges inside the global cap
    // (links + 8 = 288 on medium) in 66 passes, and the free end of the top edge reaches the
    // new depth, but corner healing (the left edge's start was left behind by the parallel
    // link) and the pin's re-assert move the pinned corner to 625, a 37.5 mm warning that
    // later commits closed gradually.
    const old = referenceCommit(medium, edit, { mode: 'stage11' });
    expect(frozenResolveStats.passes).toBe(66);
    expect(frozenResolveStats.maxPasses).toBe(288);
    expect(offsets(old.model)[0]).toBeCloseTo(700, 6);
    expect(offsets(old.model)[1]).toBeCloseTo(625, 6);
    expect(old.violations).toEqual([{ linkId: link.id, error: expect.closeTo(37.5, 6) }]);
    expect(referenceCommit(old.model, (d) => d, { mode: 'stage11' }).violations![0].error).toBeLessThan(37.5);
    // Stage 12 (idempotent cells): the cell repeats links, healing and the re-assert until
    // nothing moves (44 rounds), so the panel is at its depth in the edit's own commit.
    const r = referenceCommit(medium, edit);
    expect(offsets(r.model)[0]).toBeCloseTo(700, 4);
    expect(offsets(r.model)[1]).toBeCloseTo(700, 4);
    expect(r.violations).toBeNull();
    expect(referenceCommit(r.model, (d) => d).unchanged).toBe(true);
    // The live solver computes the same (a cell-sized pass cap would not).
    const cur = referenceCommit(medium, edit, { solver: 'current' });
    expect(sameModelData(cur.model, r.model)).toBe(true);
  });

  it('places shared defs and mirrored doors', () => {
    const shared = Object.values(medium.groups).filter((g) => Object.values(medium.groups).some((o) => o !== g && o.defId === g.defId));
    expect(shared.every((g) => /landscape/.test(g.source?.spaceId ?? ''))).toBe(true);
    expect(Object.values(medium.openings ?? {}).some((o) => o.flipHinge)).toBe(true);
    expect(Object.values(medium.openings ?? {}).some((o) => o.flipSwing)).toBe(true);
  });
});
