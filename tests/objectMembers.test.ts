// @vitest-environment jsdom
/**
 * Object-editor member positioning (v56, phase 2): a member's placement offset —
 * fixed or variable-driven — moves its geometry live via the reposition pass in
 * commit(), with no re-placement and no render-path changes. On a placed object
 * the same mechanism runs off the group's own variable table, so editing the
 * placed instance's Width moves its members; a variable-driven offset never
 * changes the definition hash (base geometry is hashed).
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

/** Min X of an extrusion's outer profile (in the active model). */
const minX = (exId: string): number => {
  const ex = s().model.extrusions[exId];
  return Math.min(...profileEdges(s().model, ex.outerProfileId).map((e) => e.start[0]));
};

describe('fixed member offset', () => {
  it('moves the member geometry by the offset (via commit reposition)', () => {
    s().addObjectSpace();
    const ex = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    expect(minX(ex)).toBe(0);
    s().setMemberOffset(ex, 'x', 500);
    expect(minX(ex)).toBe(500);
    // Setting a new absolute offset moves incrementally to the new position.
    s().setMemberOffset(ex, 'x', 200);
    expect(minX(ex)).toBe(200);
  });
});

describe('member rotation offset', () => {
  it('rotates the member about the editor origin', () => {
    s().addObjectSpace();
    const ex = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    s().setMemberOffset(ex, 'rotation', 90); // CCW about origin ⇒ x-extent flips to −1000..0
    expect(minX(ex)).toBeCloseTo(-1000);
  });
});

describe('variable-driven member offset', () => {
  it('adding a bound variable does not move the member; editing the value does', () => {
    s().addObjectSpace();
    const ex = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    const legX = s().addVariable(MODEL, { target: 'memberOffsetX', memberId: ex }, 'LegX')!;
    expect(minX(ex)).toBe(0); // seeded at current offset (0) — no jump
    s().setVariableValue(MODEL, legX, 300);
    expect(minX(ex)).toBe(300);
    s().setVariableValue(MODEL, legX, 500);
    expect(minX(ex)).toBe(500);
  });

  it('a calculated offset variable positions the member', () => {
    s().addObjectSpace();
    const ex = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    const width = s().addVariable(MODEL, null, 'Width')!;
    s().setVariableValue(MODEL, width, 1200);
    const legX = s().addVariable(MODEL, { target: 'memberOffsetX', memberId: ex }, 'LegX')!;
    s().setVariableExpr(MODEL, legX, 'Width / 2'); // 600
    expect(minX(ex)).toBe(600);
    s().setVariableValue(MODEL, width, 2000); // LegX ⇒ 1000
    expect(minX(ex)).toBe(1000);
  });
});

describe('member height driven by a variable', () => {
  it('drives the extrusion height in the editor and on a placed instance (live)', () => {
    const targetId = s().activeSpaceId;
    s().addObjectSpace();
    const ex = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    s().setExtrusionHeight(ex, 500);
    const h = s().addVariable(MODEL, { target: 'memberHeight', memberId: ex }, 'TopThickness')!;
    expect(s().model.extrusions[ex].height).toBe(500); // seeded at current — no jump
    s().setVariableValue(MODEL, h, 800);
    expect(s().model.extrusions[ex].height).toBe(800);

    s().placeObject();
    expect(s().activeSpaceId).toBe(targetId);
    const g = Object.values(s().model.groups).find((x) => x.source)!;
    const defId0 = g.defId;
    const placedEx = s().model.componentDefs[g.defId].memberIds.find((id) => s().model.extrusions[id])!;
    expect(s().model.extrusions[placedEx].height).toBe(800); // carried

    s().setVariableValue({ kind: 'group', id: g.id }, h, 1200);
    expect(s().model.extrusions[placedEx].height).toBe(1200); // live, no rebuild
    expect(s().model.groups[g.id].defId).toBe(defId0);
  });
});

describe('placed object: member offset is live + hash-stable', () => {
  const buildPlaced = () => {
    const targetId = s().activeSpaceId;
    const objId = s().addObjectSpace();
    const ex = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    const legX = s().addVariable(MODEL, { target: 'memberOffsetX', memberId: ex }, 'LegX')!;
    s().setVariableValue(MODEL, legX, 400);
    s().placeObject(); // ⇒ target space
    return { objId, targetId, legX };
  };

  it('editing the placed object variable moves its member without rebuild', () => {
    const { legX } = buildPlaced();
    const g = Object.values(s().model.groups).find((x) => x.source)!;
    const defId0 = g.defId;
    const placedEx = s().model.componentDefs[g.defId].memberIds.find((id) => s().model.extrusions[id])!;
    expect(minX(placedEx)).toBe(400); // carried offset

    // Edit the placed instance's own LegX (group-owned variable table).
    s().setVariableValue({ kind: 'group', id: g.id }, legX, 700);
    expect(minX(placedEx)).toBe(700);
    // No re-sync happened (same def) — this is a live value edit, not a rebuild.
    expect(s().model.groups[g.id].defId).toBe(defId0);
  });

  it('a variable-driven offset value change in the editor does not rebuild instances', () => {
    const { objId, targetId, legX } = buildPlaced();
    const defId0 = Object.values(s().model.groups).find((x) => x.source)!.defId;
    s().switchSpace(objId);
    s().setVariableValue(MODEL, legX, 900); // moves the member in the editor
    s().switchSpace(targetId); // re-sync check on entry
    // Base geometry (offset removed) is unchanged ⇒ hash stable ⇒ no rebuild.
    expect(Object.values(s().model.groups).find((x) => x.source)!.defId).toBe(defId0);
  });
});
