// @vitest-environment jsdom
/**
 * Object-editor reference planes (v57, stage 1a): an axis-aligned cross-view
 * DATUM whose offset is drivable like a link distance. The thesis this validates:
 * a single object variable positions the datum AND every member pinned to it, so
 * "linking a member to a datum in elevation" is just driving `memberOffsetZ` /
 * `memberHeight` from the datum's variable — reusing the whole variable substrate.
 * Datums are editor-scoped; on placement the driving variable (not the datum)
 * carries, so the placed member follows its own value live.
 */
import './ui/indexedDBStub';
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { resolvedPlaneOffset } from '@core/index';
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

/** The Z base of an extrusion (where the reposition pass lands its memberOffsetZ). */
const baseZ = (exId: string): number => s().model.extrusions[exId].baseOffset ?? 0;

describe('reference plane offset resolution', () => {
  it('resolves fixed, then follows a bound variable, and bakes on unbind', () => {
    s().addObjectSpace();
    const plane = s().addReferencePlane('z', 450)!;
    expect(resolvedPlaneOffset(s().model, s().model.referencePlanes![plane])).toBe(450);

    // A variable driving the datum wins over the fixed offset.
    const h = s().addVariable(MODEL, { target: 'planeOffset', planeId: plane }, 'SeatHeight')!;
    expect(s().model.referencePlanes![plane].offsetVariable?.varId).toBe(h);
    s().setVariableValue(MODEL, h, 600);
    expect(resolvedPlaneOffset(s().model, s().model.referencePlanes![plane])).toBe(600);

    // A fixed-offset edit is ignored while a variable drives it …
    s().setReferencePlaneOffset(plane, 999);
    expect(resolvedPlaneOffset(s().model, s().model.referencePlanes![plane])).toBe(600);
    // … then unbinding bakes the current driven value into the fixed offset.
    s().unbindVariable(MODEL, h, { target: 'planeOffset', planeId: plane });
    expect(s().model.referencePlanes![plane].offsetVariable).toBeUndefined();
    expect(resolvedPlaneOffset(s().model, s().model.referencePlanes![plane])).toBe(600);
  });
});

describe('a datum drives a member (the elevation thesis)', () => {
  it('one variable positions both the datum and a member pinned to it', () => {
    s().addObjectSpace();
    const ex = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    const plane = s().addReferencePlane('z', 450)!;
    // One object variable drives the datum's height AND the member's Z base.
    const h = s().addVariable(MODEL, { target: 'planeOffset', planeId: plane }, 'SeatHeight')!;
    s().bindVariable(MODEL, h, { target: 'memberOffsetZ', memberId: ex });
    expect(baseZ(ex)).toBe(450); // member pinned to the datum
    expect(resolvedPlaneOffset(s().model, s().model.referencePlanes![plane])).toBe(450);

    s().setVariableValue(MODEL, h, 720); // move the datum ⇒ member follows
    expect(baseZ(ex)).toBe(720);
    expect(resolvedPlaneOffset(s().model, s().model.referencePlanes![plane])).toBe(720);
  });
});

describe('placed object: datum-driven member is live + hash-stable', () => {
  const buildPlaced = () => {
    const targetId = s().activeSpaceId;
    const objId = s().addObjectSpace();
    const ex = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    const plane = s().addReferencePlane('z', 300)!;
    const h = s().addVariable(MODEL, { target: 'planeOffset', planeId: plane }, 'SeatHeight')!;
    s().bindVariable(MODEL, h, { target: 'memberOffsetZ', memberId: ex });
    s().placeObject(); // ⇒ target space
    return { objId, targetId, h };
  };

  it('editing the placed object variable moves its member without rebuild', () => {
    const { h } = buildPlaced();
    const g = Object.values(s().model.groups).find((x) => x.source)!;
    const defId0 = g.defId;
    const placedEx = s().model.componentDefs[g.defId].memberIds.find((id) => s().model.extrusions[id])!;
    expect(baseZ(placedEx)).toBe(300); // carried, datum-driven Z

    // The datum itself doesn't carry (editor-scoped), but the driving variable does.
    expect(s().model.referencePlanes?.[Object.keys(s().model.referencePlanes ?? {})[0]]).toBeUndefined();
    s().setVariableValue({ kind: 'group', id: g.id }, h, 500);
    expect(baseZ(placedEx)).toBe(500); // live
    expect(s().model.groups[g.id].defId).toBe(defId0); // no rebuild
  });

  it('a datum offset value change in the editor does not rebuild instances', () => {
    const { objId, targetId, h } = buildPlaced();
    const defId0 = Object.values(s().model.groups).find((x) => x.source)!.defId;
    s().switchSpace(objId);
    s().setVariableValue(MODEL, h, 800); // moves the datum + member in the editor
    s().switchSpace(targetId);
    expect(Object.values(s().model.groups).find((x) => x.source)!.defId).toBe(defId0);
  });

  it('adding a new datum in the editor rebuilds instances (definition changed)', () => {
    const { objId, targetId } = buildPlaced();
    const defId0 = Object.values(s().model.groups).find((x) => x.source)!.defId;
    s().switchSpace(objId);
    s().addReferencePlane('z', 100); // a new datum is part of the definition
    s().switchSpace(targetId);
    expect(Object.values(s().model.groups).find((x) => x.source)!.defId).not.toBe(defId0);
  });
});

describe('linkMemberToDatum (the elevation click-to-constrain)', () => {
  it('drives both the datum and the member Z from one variable (mints it when Fixed)', () => {
    s().addObjectSpace();
    const ex = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    const plane = s().addReferencePlane('z', 450)!;
    expect(s().model.referencePlanes![plane].offsetVariable).toBeUndefined();

    s().linkMemberToDatum(ex, 'bottom', plane);
    // A driver variable now exists, bound to BOTH the datum offset and the member Z.
    const driver = Object.values(s().model.variables ?? {}).find((v) =>
      v.bindings.some((b) => b.target === 'planeOffset'),
    )!;
    expect(driver.bindings.some((b) => b.target === 'memberOffsetZ')).toBe(true);
    expect(baseZ(ex)).toBe(450); // member sits on the datum
    expect(resolvedPlaneOffset(s().model, s().model.referencePlanes![plane])).toBe(450);

    // Editing the driver moves both the datum and the member.
    s().setVariableValue(MODEL, driver.id, 700);
    expect(baseZ(ex)).toBe(700);
    expect(resolvedPlaneOffset(s().model, s().model.referencePlanes![plane])).toBe(700);
  });

  it('reuses the datum’s existing offset variable', () => {
    s().addObjectSpace();
    const ex = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    const plane = s().addReferencePlane('z', 300)!;
    const h = s().addVariable(MODEL, { target: 'planeOffset', planeId: plane }, 'SeatHeight')!;
    s().linkMemberToDatum(ex, 'bottom', plane);
    // No second variable minted — the member binds to the existing one.
    expect(Object.keys(s().model.variables ?? {})).toHaveLength(1);
    expect(s().model.variables![h].bindings.some((b) => b.target === 'memberOffsetZ')).toBe(true);
    expect(baseZ(ex)).toBe(300);
  });

  it('a TOP-face link drives the extrusion height so its top reaches the datum', () => {
    s().addObjectSpace();
    const ex = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    s().setExtrusionHeight(ex, 200);
    const plane = s().addReferencePlane('z', 750)!;
    s().linkMemberToDatum(ex, 'top', plane);
    // Member authored at base 0 ⇒ height driven to the datum so top = 750.
    expect(s().model.extrusions[ex].height).toBe(750);
    const driver = Object.values(s().model.variables ?? {}).find((v) =>
      v.bindings.some((b) => b.target === 'planeOffset'),
    )!;
    expect(driver.bindings.some((b) => b.target === 'memberHeight')).toBe(true);
  });
});

describe('removing a datum', () => {
  it('drops its planeOffset binding but keeps the variable and its member binding', () => {
    s().addObjectSpace();
    const ex = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    const plane = s().addReferencePlane('z', 450)!;
    const h = s().addVariable(MODEL, { target: 'planeOffset', planeId: plane }, 'SeatHeight')!;
    s().bindVariable(MODEL, h, { target: 'memberOffsetZ', memberId: ex });

    s().removeReferencePlane(plane);
    expect(s().model.referencePlanes?.[plane]).toBeUndefined();
    const v = s().model.variables![h];
    expect(v).toBeTruthy();
    expect(v.bindings.some((b) => b.target === 'planeOffset')).toBe(false);
    expect(v.bindings.some((b) => b.target === 'memberOffsetZ')).toBe(true);
    // The member still follows the (now datum-less) variable.
    s().setVariableValue(MODEL, h, 720);
    expect(baseZ(ex)).toBe(720);
  });
});
