// @vitest-environment jsdom
/**
 * Freeze and Bake links (stage 13, decision 3) and shared definitions with
 * per-instance values (stage 13, decision 2).
 *
 * Every store commit here runs under verifyCommits (on in vitest): the scoped
 * passes against the full passes on a clone.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { serializeModel, linkViolations, type Group, type Id, type SceneModel } from '@core/index';
import { generateStressProject } from '@state/stress/catalog';
import { frozenLinkCount, frozenLinkErrors, linksInScope, defEdgeIds } from '@core/linkFreeze';
import { sharedDefConflicts, instanceSignature } from '@core/sharedDefs';
import { verifyPassesOn } from '@core/linkVerify';
import { linkDistanceOf } from '@core/solver/drivers';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();
const m = (): SceneModel => s().model;

const medium = generateStressProject('medium', 1);
const load = () => s().loadJson(serializeModel(medium));
const cupboardParam = () => Object.values(m().parameters).find((x) => x.name === 'Overhead cupboard depth')!;

/** Endpoints of every link's dependent edge. */
const dependents = (x: SceneModel) => Object.values(x.links).map((l) => JSON.stringify([x.edges[l.dependentEdgeId]?.start, x.edges[l.dependentEdgeId]?.end]));

describe('Freeze links', () => {
  it('a frozen Space keeps every link, solves none, reports none; unfreezing gives the live result', () => {
    load();
    const links = Object.keys(m().links).length;
    const p = cupboardParam();
    // The live reference: the same parameter edit with links live.
    s().setParameterValue(p.id, p.value + 60);
    const live = m();
    s().undo();
    const steps = s().history.past.length;
    s().freezeLinks('space', true);
    expect(s().history.past.length).toBe(steps + 1);
    expect(frozenLinkCount(m())).toBe(links + Object.keys(m().filletLinks ?? {}).length);
    const before = dependents(m());
    s().setParameterValue(p.id, p.value + 60);
    expect(Object.keys(m().links).length).toBe(links);
    expect(dependents(m())).toEqual(before); // nothing solved
    expect(s().linkWarnings).toBeNull(); // frozen links are not reported...
    expect(frozenLinkErrors(m()).length).toBeGreaterThan(0); // ...but measure on demand
    expect(verifyPassesOn(m()).diffs).toEqual([]);
    s().freezeLinks('space', false);
    expect(frozenLinkCount(m())).toBe(0);
    expect(dependents(m())).toEqual(dependents(live));
    expect(s().linkWarnings ?? []).toEqual(linkViolations(m()));
    // Undo of the unfreeze brings the frozen model back.
    s().undo();
    expect(frozenLinkCount(m())).toBeGreaterThan(0);
  });

  it('an object definition scope freezes only that object type\'s links (every instance)', () => {
    load();
    const g = Object.values(m().groups).find((x) => linksInScope(m(), { kind: 'def', defId: x.defId }).links.length > 0)!;
    const scoped = linksInScope(m(), { kind: 'def', defId: g.defId });
    s().freezeLinks({ defId: g.defId }, true);
    const frozen = Object.values(m().links).filter((l) => l.frozen).map((l) => l.id);
    expect(frozen.sort()).toEqual([...scoped.links].sort());
    expect(frozen.length).toBeLessThan(Object.keys(m().links).length);
    const edges = new Set(defEdgeIds(m(), g.defId));
    for (const id of frozen) expect(edges.has(m().links[id].dependentEdgeId)).toBe(true);
  });

  it('the selection scope freezes the links of the selected edges', () => {
    load();
    const l = Object.values(m().links)[0];
    useStore.setState({ selectedEdgeIds: [l.dependentEdgeId] });
    s().freezeLinks('selection', true);
    expect(m().links[l.id].frozen).toBe(true);
    expect(frozenLinkCount(m())).toBe(linksInScope(m(), { kind: 'edges', edgeIds: [l.dependentEdgeId] }).links.length);
  });
});

describe('Bake links', () => {
  it('deletes an object type\'s links, keeps the geometry, drops the bindings that drove them, as one undoable step', () => {
    load();
    const g = Object.values(m().groups).find((x) =>
      Object.values(x.variables ?? {}).some((v) => v.bindings.some((b) => b.target === 'linkDistance')) && linksInScope(m(), { kind: 'def', defId: x.defId }).links.length > 0,
    )!;
    const { links } = linksInScope(m(), { kind: 'def', defId: g.defId });
    const before = m();
    const steps = s().history.past.length;
    s().bakeLinks({ defId: g.defId });
    expect(s().history.past.length).toBe(steps + 1);
    for (const id of links) expect(m().links[id]).toBeUndefined();
    expect(m().edges).toEqual(before.edges);
    const gone = new Set(links);
    for (const x of Object.values(m().groups)) for (const v of Object.values(x.variables ?? {})) for (const b of v.bindings) if (b.target === 'linkDistance') expect(gone.has(b.linkId)).toBe(false);
    s().undo();
    expect(m()).toBe(before);
  });
});

describe('shared definitions with per-instance values (decision 2)', () => {
  /** A shared def whose instances drive a member placement through a plain variable. */
  const sharedWithOffset = (): { def: Id; a: Group; varId: Id } | null => {
    const byDef = new Map<Id, Group[]>();
    for (const g of Object.values(m().groups)) byDef.set(g.defId, [...(byDef.get(g.defId) ?? []), g]);
    for (const [def, gs] of byDef) {
      if (gs.length < 2) continue;
      const v = Object.values(gs[0].variables ?? {}).find((x) => x.bindings.some((b) => b.target === 'memberOffsetZ'));
      if (v) return { def, a: gs[0], varId: v.id };
    }
    return null;
  };

  it('medium has none in conflict; editing one instance gives it its own definition and leaves the others as they were', () => {
    load();
    expect(sharedDefConflicts(m())).toEqual([]);
    const found = sharedWithOffset();
    expect(found).not.toBeNull();
    const { def, a, varId } = found!;
    const siblings = Object.values(m().groups).filter((x) => x.defId === def && x.id !== a.id).map((x) => x.id);
    const siblingMembers = m().componentDefs[def].memberIds;
    const before = m();
    s().setVariableExpr({ kind: 'group', id: a.id }, varId, '120');
    expect(m().groups[a.id].defId).not.toBe(def);
    for (const id of siblings) expect(m().groups[id].defId).toBe(def);
    expect(sharedDefConflicts(m())).toEqual([]);
    expect(s().sharedDefWarnings).toBeNull();
    // The siblings' members did not move; the edited instance's own members follow its value.
    for (const id of siblingMembers) {
      expect(m().extrusions[id] ?? m().revolves[id]).toEqual(before.extrusions[id] ?? before.revolves[id]);
      expect(m().memberPlacements?.[id]).toEqual(before.memberPlacements?.[id]);
    }
    const sig = instanceSignature(m(), m().groups[a.id]);
    expect([...sig.values()]).toContain(120);
    // Its bindings name its own members.
    const own = new Set(m().componentDefs[m().groups[a.id].defId].memberIds);
    for (const x of Object.values(m().groups[a.id].variables!)) for (const b of x.bindings) if ('memberId' in b) expect(own.has(b.memberId)).toBe(true);
    expect(verifyPassesOn(m()).diffs).toEqual([]);
    expect(s().linkWarnings ?? []).toEqual(linkViolations(m()));
  });

  it('an existing conflict is reported (and cleared once the instance has its own definition)', () => {
    load();
    const { a, varId } = sharedWithOffset()!;
    // A conflicting model as an older file could hold it: one instance's value changed without the copy on write.
    const g = m().groups[a.id];
    const conflicted: SceneModel = { ...m(), groups: { ...m().groups, [a.id]: { ...g, variables: { ...g.variables, [varId]: { ...g.variables![varId], expr: '(30)' } } } } };
    expect(sharedDefConflicts(conflicted).map((c) => c.defId)).toEqual([g.defId]);
    s().loadJson(serializeModel(conflicted));
    s().setParameterValue(cupboardParam().id, cupboardParam().value + 1);
    expect(s().sharedDefWarnings?.map((c) => c.defId)).toEqual([g.defId]);
    // Its next edit gives it its own definition.
    s().setVariableExpr({ kind: 'group', id: a.id }, varId, '31');
    expect(m().groups[a.id].defId).not.toBe(g.defId);
    expect(s().sharedDefWarnings).toBeNull();
  });

  /** A two-instance def whose links' back-ref names one instance (the owner) through a linkDistance variable. */
  const backRefPair = (): { owner: Group; sibling: Group; varId: Id; linkIds: Id[] } => {
    const byDef = new Map<Id, Group[]>();
    for (const g of Object.values(m().groups)) byDef.set(g.defId, [...(byDef.get(g.defId) ?? []), g]);
    for (const gs of byDef.values()) {
      if (gs.length !== 2) continue;
      for (const g of gs) {
        const v = Object.values(g.variables ?? {}).find((x) => x.bindings.some((b) => b.target === 'linkDistance'));
        if (!v) continue;
        const linkIds = v.bindings.flatMap((b) => (b.target === 'linkDistance' ? [b.linkId] : []));
        if (m().links[linkIds[0]]?.distanceVariable?.ownerId !== g.id) continue;
        return { owner: g, sibling: gs.find((x) => x.id !== g.id)!, varId: v.id, linkIds };
      }
    }
    throw new Error('medium has no two-instance def with a link back-ref');
  };

  it('editing the instance the links point at leaves the sibling driving the original links (review fix)', () => {
    load();
    const { owner, sibling, varId, linkIds } = backRefPair();
    // Both instances at 450: equal values, no conflict, and different from the links' stored distance.
    const file = structuredClone(m());
    for (const g of [owner, sibling]) file.groups[g.id].variables![varId].expr = '(450)';
    expect(sharedDefConflicts(file)).toEqual([]);
    s().loadJson(serializeModel(file));
    expect(linkIds.map((id) => linkDistanceOf(m(), m().links[id]))).toEqual(linkIds.map(() => 450));
    const deps = (x: SceneModel) => linkIds.map((id) => JSON.stringify([x.edges[x.links[id].dependentEdgeId].start, x.edges[x.links[id].dependentEdgeId].end]));
    const before = deps(m());
    s().setVariableExpr({ kind: 'group', id: owner.id }, varId, '520');
    expect(m().groups[owner.id].defId).not.toBe(m().groups[sibling.id].defId);
    // The originals now follow the sibling: same distances, its geometry did not move.
    for (const id of linkIds) expect(m().links[id].distanceVariable).toEqual({ ownerId: sibling.id, varId });
    expect(linkIds.map((id) => linkDistanceOf(m(), m().links[id]))).toEqual(linkIds.map(() => 450));
    expect(deps(m())).toEqual(before);
    // The owner's copies follow the owner's new value.
    const own = m().groups[owner.id].variables![varId].bindings.flatMap((b) => (b.target === 'linkDistance' ? [b.linkId] : []));
    expect(own.some((id) => linkIds.includes(id))).toBe(false);
    for (const id of own) expect(linkDistanceOf(m(), m().links[id])).toBe(520);
    // The sibling's own variable still drives its links.
    s().setVariableExpr({ kind: 'group', id: sibling.id }, varId, '260');
    expect(linkIds.map((id) => linkDistanceOf(m(), m().links[id]))).toEqual(linkIds.map(() => 260));
    for (const id of own) expect(linkDistanceOf(m(), m().links[id])).toBe(520);
    expect(verifyPassesOn(m()).diffs).toEqual([]);
  });

  it('a conflict is found whatever the table order, an instance with the value unbound in between (review fix)', () => {
    load();
    const { def, a, varId } = sharedWithOffset()!;
    const base = structuredClone(m());
    const ga = base.groups[a.id];
    const mk = (id: Id, expr: string | null): Group => {
      const g = structuredClone(ga);
      g.id = id;
      if (expr === null) g.variables = {};
      else g.variables![varId].expr = expr;
      return g;
    };
    const others = Object.fromEntries(Object.entries(base.groups).filter(([, g]) => g.defId !== def));
    const A = mk('gA', '(100)');
    const B = mk('gB', null);
    const C = mk('gC', '(200)');
    for (const order of [[A, B, C], [B, A, C], [B, C, A], [C, B, A]]) {
      const x: SceneModel = { ...base, groups: { ...others, ...Object.fromEntries(order.map((g) => [g.id, g])) } };
      expect(sharedDefConflicts(x).map((c) => c.defId)).toEqual([def]);
    }
    // Agreeing values with an unbound instance first: no conflict.
    const x: SceneModel = { ...base, groups: { ...others, gB: B, gA: A, gA2: mk('gA2', '(100)') } };
    expect(sharedDefConflicts(x)).toEqual([]);
  });

  it('the warning follows the model on load and on a Space switch (review fix)', () => {
    load();
    const { a, varId } = sharedWithOffset()!;
    const g = m().groups[a.id];
    const conflicted: SceneModel = { ...m(), groups: { ...m().groups, [a.id]: { ...g, variables: { ...g.variables, [varId]: { ...g.variables![varId], expr: '(30)' } } } } };
    // A conflicted file shows its warning as it opens.
    s().loadJson(serializeModel(conflicted));
    expect(s().sharedDefWarnings?.map((c) => c.defId)).toEqual([g.defId]);
    // A new (empty) Space has none; switching back shows the host's again.
    const host = s().activeSpaceId;
    s().addSpace('Other', '2d');
    expect(s().sharedDefWarnings).toBeNull();
    s().switchSpace(host);
    expect(s().sharedDefWarnings?.map((c) => c.defId)).toEqual([g.defId]);
    // A clean file clears it.
    load();
    expect(sharedDefConflicts(m())).toEqual([]);
    expect(s().sharedDefWarnings).toBeNull();
  });
});
