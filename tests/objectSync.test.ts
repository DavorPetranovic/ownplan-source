// @vitest-environment jsdom
/**
 * Object-editor live-sync hardening + sealing (v56, phase 4):
 *  - a placed object is SEALED (can't be entered for hand-editing);
 *  - per-instance member variable values survive a re-sync;
 *  - RECURSIVE collection — editing a leg's revolve editor cascades to placed
 *    objects even when the object editor was never re-entered.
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

/** An object editor holding one revolve leg (with a Radius variable). Returns ids. */
const objectWithLeg = () => {
  const targetId = s().activeSpaceId;
  const objId = s().addObjectSpace();
  const revId = s().addRevolveSpace(); // targets the object editor
  const ex = drawRegion([[500, 0], [1500, 0], [1500, 2000], [500, 2000]]);
  const edges = profileEdges(s().model, s().model.extrusions[ex].outerProfileId);
  const left = edges.find((e) => e.start[0] === 500 && e.end[0] === 500)!;
  const right = edges.find((e) => e.start[0] === 1500 && e.end[0] === 1500)!;
  s().createParallelLink(left.id, right.id);
  const radius = s().addVariable(MODEL, { target: 'linkDistance', linkId: Object.keys(s().model.links)[0] }, 'Radius')!;
  s().placeRevolve();
  return { objId, targetId, revId, radius };
};

const placedGroup = () => Object.values(s().model.groups).find((g) => g.source)!;
const placedLegId = () => s().model.componentDefs[placedGroup().defId].memberIds.find((id) => s().model.revolves[id])!;

describe('sealed placed objects', () => {
  it('cannot be entered for editing', () => {
    objectWithLeg();
    s().placeObject();
    const g = placedGroup();
    s().enterGroup(g.id);
    expect(s().activeGroupId).toBeNull(); // refused — a placed object is sealed
  });
});

describe('member value preservation across re-sync', () => {
  it('keeps a per-instance member variable value when the object rebuilds', () => {
    const { objId, targetId, radius } = objectWithLeg();
    s().placeObject();
    const leg0 = placedLegId();
    s().setVariableValue({ kind: 'revolve', id: leg0 }, radius, 999);

    // Change the object definition (a new object variable ⇒ hash change) without
    // touching the leg's member slot, forcing a rebuild.
    s().switchSpace(objId);
    s().addVariable(MODEL, null, 'Dummy');
    s().switchSpace(targetId);

    const leg1 = placedLegId();
    expect(s().model.revolves[leg1].variables![radius].value).toBe(999);
  });
});

describe('recursive collection cascade', () => {
  it('rebuilds a placed object when its leg editor changes (object editor not re-entered)', () => {
    const { targetId, revId } = objectWithLeg();
    s().placeObject();
    const defId0 = placedGroup().defId;

    // Edit the LEG's revolve editor directly (add a section) — never entering the
    // object editor — then return to the model space.
    s().switchSpace(revId);
    drawRegion([[2000, 0], [2600, 0], [2600, 500], [2000, 500]]);
    s().switchSpace(targetId);

    // The placed object picked up the changed leg via recursive collection.
    expect(placedGroup().defId).not.toBe(defId0);
  });
});
