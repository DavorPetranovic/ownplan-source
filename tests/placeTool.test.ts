// @vitest-environment jsdom
/**
 * Place tool (dev-note, 2026-07-17): a toolbar-toggled left panel lists every
 * object/revolve editor; picking one drops an instance into the ACTIVE Space
 * (no space switching, unlike the editor-side "Place Object" button) and the
 * caller arms the move gesture so it hangs on the cursor. These tests cover
 * the store side: `placeObject(fromSpaceId)` / `placeRevolve(fromSpaceId)`
 * placing FROM a parked editor, the guards, and the cursor-drop handoff.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const s = () => useStore.getState();

/** Draw a closed region in the active model; returns the new extrusion id. */
const drawRegion = (pts: [number, number][]): string => {
  const before = new Set(Object.keys(s().model.extrusions));
  s().startDrawRegion('polygon');
  pts.forEach((p) => s().addDrawPoint(p));
  s().closeDraw();
  return Object.keys(s().model.extrusions).filter((id) => !before.has(id))[0];
};

/** An object editor with one extruded member, parked; back in the Model space. */
const parkedObjectEditor = (): { objId: string; modelId: string } => {
  const modelId = s().activeSpaceId;
  const objId = s().addObjectSpace();
  drawRegion([[0, 0], [1000, 0], [1000, 800], [0, 800]]);
  s().switchSpace(modelId);
  return { objId, modelId };
};

describe('placeObject(fromSpaceId): places a parked editor into the ACTIVE space', () => {
  it('mints the instance here without switching spaces, selects it, returns its id', () => {
    const { objId, modelId } = parkedObjectEditor();
    const before = Object.keys(s().model.groups).length;

    const gid = s().placeObject(objId);
    expect(gid).toBeTruthy();
    expect(s().activeSpaceId).toBe(modelId); // stayed put
    expect(Object.keys(s().model.groups)).toHaveLength(before + 1);
    const g = s().model.groups[gid!];
    expect(g.source?.spaceId).toBe(objId);
    expect(g.transform.position).toEqual([0, 0]); // minted at origin, cursor-drop moves it
    expect(s().selectedGroupId).toBe(gid);
  });

  it('the cursor-drop handoff: arm move with base [0,0], cursor + commit lands the instance', () => {
    const { objId } = parkedObjectEditor();
    const gid = s().placeObject(objId)!;
    s().startMoveGroup(gid);
    s().setMoveBase([0, 0]);
    s().moveCursor([2500, 1200]);
    s().commitMove();
    expect(s().model.groups[gid].transform.position).toEqual([2500, 1200]);
    expect(s().move).toBeNull(); // gesture finished
  });

  it('refuses to place an object into an editor space', () => {
    const { objId } = parkedObjectEditor();
    const otherEditor = s().addObjectSpace(); // active is now an editor
    expect(s().activeSpaceId).toBe(otherEditor);
    expect(s().placeObject(objId)).toBeNull();
    expect(s().notice).toMatch(/model space/i);
  });

  it('no-arg call keeps the original editor-side flow (resolve target + switch)', () => {
    const modelId = s().activeSpaceId;
    const objId = s().addObjectSpace();
    drawRegion([[0, 0], [500, 0], [500, 500], [0, 500]]);
    const gid = s().placeObject(); // from inside the editor
    expect(gid).toBeTruthy();
    expect(s().activeSpaceId).toBe(modelId); // switched to the target
    expect(s().model.groups[gid!].source?.spaceId).toBe(objId);
  });
});

describe('placeRevolve(fromSpaceId): same, for parked revolve editors', () => {
  it('places into the active model space and returns the new id', () => {
    const modelId = s().activeSpaceId;
    const revId = s().addRevolveSpace();
    drawRegion([[100, 0], [300, 0], [300, 500], [100, 500]]); // one side of the axis
    s().switchSpace(modelId);

    const rid = s().placeRevolve(revId);
    expect(rid).toBeTruthy();
    expect(s().activeSpaceId).toBe(modelId);
    const r = s().model.revolves[rid!];
    expect(r.source?.spaceId).toBe(revId);
    expect(r.axisOrigin).toEqual([0, 0]);
    expect(s().selectedRevolveId).toBe(rid);
  });

  it('refuses inside a revolve editor, allows nothing to place from an empty editor', () => {
    const modelId = s().activeSpaceId;
    const revA = s().addRevolveSpace();
    drawRegion([[100, 0], [300, 0], [300, 500], [100, 500]]);
    const revB = s().addRevolveSpace(); // active: another revolve editor
    expect(s().placeRevolve(revA)).toBeNull(); // not into a revolve editor
    s().switchSpace(modelId);
    expect(s().placeRevolve(revB)).toBeNull(); // revB is empty — nothing to place
    expect(s().notice).toMatch(/nothing to place/i);
  });
});
