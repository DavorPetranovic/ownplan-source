// @vitest-environment jsdom
/**
 * Object editor (v56, phase 1): compose primitives in an object-editor Space and
 * "Place Object" them into the target Space as one sealed component instance (a
 * Group) that carries the editor's variables + a source back-reference and
 * re-syncs when the editor changes.
 *
 * The scenario mirrors the design's table: an extruded top + a revolve leg placed
 * into the object editor, then placed as one object.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import type { VariableOwner } from '@state/slices/variables';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const s = () => useStore.getState();
const MODEL: VariableOwner = { kind: 'model' };

/** Draw a closed region in the active model; returns the new extrusion id. */
const drawRegion = (pts: [number, number][]): string => {
  const before = new Set(Object.keys(s().model.extrusions));
  s().startDrawRegion('polygon');
  pts.forEach((p) => s().addDrawPoint(p));
  s().closeDraw();
  return Object.keys(s().model.extrusions).filter((id) => !before.has(id))[0];
};

/**
 * Build an object editor holding an extruded top + one revolve leg. Returns the
 * object-editor Space id and the target (building) Space id.
 */
const buildTable = (): { objId: string; targetId: string } => {
  const targetId = s().activeSpaceId; // the initial Model space
  const objId = s().addObjectSpace(); // active ⇒ object editor, target ⇒ Model
  drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]); // the top (an extrusion)
  // A revolve leg: a revolve editor created here targets the object editor.
  s().addRevolveSpace();
  drawRegion([[0, 0], [100, 0], [100, 500], [0, 500]]); // leg section
  s().placeRevolve(); // switches to the object editor, places the leg there
  expect(s().activeSpaceId).toBe(objId);
  return { objId, targetId };
};

describe('placeObject composes members into a sealed instance', () => {
  it('copies every member into the target as one sourced group', () => {
    const { objId, targetId } = buildTable();
    expect(Object.keys(s().model.extrusions)).toHaveLength(1); // top
    expect(Object.keys(s().model.revolves)).toHaveLength(1); // leg

    s().placeObject();
    // Landed in the target Space.
    expect(s().activeSpaceId).toBe(targetId);
    const groups = Object.values(s().model.groups).filter((g) => g.source);
    expect(groups).toHaveLength(1);
    const g = groups[0];
    expect(g.source!.spaceId).toBe(objId);
    // The def holds fresh copies of both members (1 extrusion + 1 revolve).
    const def = s().model.componentDefs[g.defId];
    expect(def.memberIds).toHaveLength(2);
    const exMembers = def.memberIds.filter((id) => s().model.extrusions[id]);
    const revMembers = def.memberIds.filter((id) => s().model.revolves[id]);
    expect(exMembers).toHaveLength(1);
    expect(revMembers).toHaveLength(1);
  });

  it('member revolves are frozen (source stripped — the object governs re-sync)', () => {
    buildTable();
    s().placeObject();
    const leg = Object.values(s().model.revolves)[0];
    expect(leg.source).toBeUndefined();
  });

  it('carries object-level variables onto the placed group', () => {
    buildTable();
    const width = s().addVariable(MODEL, null, 'Width')!;
    s().setVariableValue(MODEL, width, 800);
    s().placeObject();
    const g = Object.values(s().model.groups).find((x) => x.source)!;
    expect(g.variables?.[width]?.name).toBe('Width');
    expect(g.variables?.[width]?.value).toBe(800);
  });
});

describe('placed objects are live instances', () => {
  it('does not rebuild when the editor is unchanged (hash stable)', () => {
    const { objId, targetId } = buildTable();
    s().placeObject();
    const g0 = Object.values(s().model.groups).find((x) => x.source)!;
    const defId0 = g0.defId;
    // Round-trip through the editor without editing, back to the target.
    s().switchSpace(objId);
    s().switchSpace(targetId);
    const g1 = Object.values(s().model.groups).find((x) => x.source)!;
    expect(g1.defId).toBe(defId0); // no rebuild ⇒ same def
  });

  it('rebuilds member geometry when the editor changes', () => {
    const { objId, targetId } = buildTable();
    s().placeObject();
    const g0 = Object.values(s().model.groups).find((x) => x.source)!;
    const defId0 = g0.defId;

    // Edit the object: add another region member.
    s().switchSpace(objId);
    drawRegion([[2000, 0], [2500, 0], [2500, 500], [2000, 500]]);
    s().switchSpace(targetId); // entering the target re-syncs the stale instance

    const g1 = Object.values(s().model.groups).find((x) => x.source)!;
    expect(g1.defId).not.toBe(defId0); // rebuilt ⇒ fresh def
    expect(s().model.componentDefs[g1.defId].memberIds).toHaveLength(3); // top + leg + new region
    // The stale def's geometry was torn out (no orphaned def left behind).
    expect(s().model.componentDefs[defId0]).toBeUndefined();
  });
});
