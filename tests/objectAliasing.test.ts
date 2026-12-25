// @vitest-environment jsdom
/**
 * Object-editor variable flow (v56, phase 3): a member keeps its own variables
 * through placement (a leg stays parametric), and an object variable can ALIAS
 * onto a member variable (`memberVariable` target) so one value drives several
 * members' — e.g. LegRadius → each leg's Radius. Editing the alias on a placed
 * object propagates to the members without a rebuild.
 */
import './ui/indexedDBStub';
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { profileEdges } from '@core/index';
import type { VariableOwner } from '@state/slices/variables';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const s = () => useStore.getState();
const MODEL: VariableOwner = { kind: 'model' };

const drawRegion = (pts: [number, number][]): string => {
  const before = new Set(Object.keys(s().model.extrusions));
  s().startDrawRegion('polygon');
  pts.forEach((p) => s().addDrawPoint(p));
  s().closeDraw();
  return Object.keys(s().model.extrusions).filter((id) => !before.has(id))[0];
};

/** An object editor holding one revolve leg that carries a `Radius` variable
 *  (driven by a link distance). Returns the ids. */
const objectWithLeg = () => {
  const targetId = s().activeSpaceId;
  const objId = s().addObjectSpace();
  s().addRevolveSpace(); // targets the object editor
  const ex = drawRegion([[500, 0], [1500, 0], [1500, 2000], [500, 2000]]);
  const edges = profileEdges(s().model, s().model.extrusions[ex].outerProfileId);
  const left = edges.find((e) => e.start[0] === 500 && e.end[0] === 500)!;
  const right = edges.find((e) => e.start[0] === 1500 && e.end[0] === 1500)!;
  s().createParallelLink(left.id, right.id);
  const linkId = Object.keys(s().model.links)[0];
  const radius = s().addVariable(MODEL, { target: 'linkDistance', linkId }, 'Radius')!;
  s().placeRevolve(); // ⇒ object editor, leg placed
  const legId = Object.values(s().model.revolves)[0].id;
  return { objId, targetId, legId, radius };
};

describe('member variables survive placement (live, not frozen)', () => {
  it('a placed object keeps its leg\'s own variables', () => {
    const { targetId } = objectWithLeg();
    s().placeObject();
    expect(s().activeSpaceId).toBe(targetId);
    const g = Object.values(s().model.groups).find((x) => x.source)!;
    const placedLeg = s().model.componentDefs[g.defId].memberIds.find((id) => s().model.revolves[id])!;
    expect(Object.keys(s().model.revolves[placedLeg].variables ?? {}).length).toBeGreaterThan(0);
  });
});

describe('memberVariable aliasing', () => {
  it('drives the member variable value in the editor', () => {
    const { legId, radius } = objectWithLeg();
    const legRadius = s().addVariable(MODEL, { target: 'memberVariable', memberId: legId, varId: radius }, 'LegRadius')!;
    s().setVariableValue(MODEL, legRadius, 250);
    expect(s().model.revolves[legId].variables![radius].value).toBe(250);
  });

  it('drives the member on a PLACED object without rebuild', () => {
    const { legId, radius } = objectWithLeg();
    const legRadius = s().addVariable(MODEL, { target: 'memberVariable', memberId: legId, varId: radius }, 'LegRadius')!;
    s().setVariableValue(MODEL, legRadius, 300);
    s().placeObject();
    const g = Object.values(s().model.groups).find((x) => x.source)!;
    const defId0 = g.defId;
    const placedLeg = s().model.componentDefs[g.defId].memberIds.find((id) => s().model.revolves[id])!;
    // The alias carried; the placed leg's radius reflects the object value.
    expect(s().model.revolves[placedLeg].variables![radius].value).toBe(300);
    // Editing the placed object's LegRadius drives the placed leg — no rebuild.
    s().setVariableValue({ kind: 'group', id: g.id }, legRadius, 450);
    expect(s().model.revolves[placedLeg].variables![radius].value).toBe(450);
    expect(s().model.groups[g.id].defId).toBe(defId0);
  });
});
