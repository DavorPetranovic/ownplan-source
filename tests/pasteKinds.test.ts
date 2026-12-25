/**
 * Copy and paste of the kinds a box selection now holds (2026-12-02 review of
 * the box selection package):
 *  - a paste into an open group adopts only what a group can hold (solids,
 *    lathe solids, lines, fills); every other kind lands at top level where it
 *    was; a member copied inside a group pastes at top level where it showed;
 *  - a paste into another Space brings the section profiles, materials and
 *    stair styles the copied elements use;
 *  - a pasted fill is selected, like every other pasted kind.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import {
  createFilledRegion,
  createOpenPathProfile,
  createPolygonProfile,
  createRailing,
  createRevolve,
  createRoof,
  createStair,
  createStructuralMember,
  createWall,
  emptyModel,
  LEVEL_0_ID,
  type Id,
  type SceneModel,
} from '@core/index';
import { useStore } from '@state/store';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

const revolveAt = (m: SceneModel, x: number): Id => {
  const pid = createPolygonProfile(m, [[x + 100, -200], [x + 400, -200], [x + 400, 200], [x + 100, 200]], 'section');
  return createRevolve(m, [{ profileId: pid }], { axisOrigin: [x, 0], axisDir: [0, 1], levelId: LEVEL_0_ID });
};

describe('paste with a group open', () => {
  // Group g: placed at (10000, 0), turned a quarter turn. Local (x, y) shows at
  // world (10000 - y, x).
  const rotatedGroup = (m: SceneModel) => {
    m.componentDefs.def_g = { id: 'def_g', name: 'Def', memberIds: [] };
    m.groups.g = { id: 'g', name: 'G', transform: { position: [10_000, 0], rotation: Math.PI / 2 }, defId: 'def_g' };
  };
  const toWorld = (p: [number, number]): [number, number] => [10_000 - p[1], p[0]];
  const firstPt = (m: SceneModel, profileId: Id) => m.edges[m.profiles[profileId].edgeIds[0]].start;

  it('a stair and a wall land at top level where they were; a fill joins the group where it was', () => {
    const m = emptyModel();
    rotatedGroup(m);
    const stair = createStair(m, { position: [1000, 1000], rotation: 0, levelId: LEVEL_0_ID });
    const wall = createWall(m, [[0, 5000], [3000, 5000]], 'W', { levelId: LEVEL_0_ID });
    const fill = createFilledRegion(m, [[0, 0], [100, 0], [100, 100], [0, 100]], 'F', { levelId: LEVEL_0_ID });
    useStore.setState({
      model: m,
      activeLevelId: LEVEL_0_ID,
      multiSelection: [
        { kind: 'stair', id: stair },
        { kind: 'wall', id: wall },
        { kind: 'filledRegion', id: fill },
      ],
    });
    s().copySelection();
    s().enterGroup('g');
    s().pasteClipboard();
    const out = s().model;
    const newStair = Object.values(out.stairs!).find((x) => x.id !== stair)!;
    const newWall = Object.values(out.walls).find((x) => x.id !== wall)!;
    const newFill = Object.values(out.filledRegions).find((x) => x.id !== fill)!;
    expect(newStair.position[0]).toBeCloseTo(1000);
    expect(newStair.position[1]).toBeCloseTo(1000);
    expect(newWall.baseline[0][0]).toBeCloseTo(0);
    expect(newWall.baseline[0][1]).toBeCloseTo(5000);
    expect(newWall.baseline[1][0]).toBeCloseTo(3000);
    expect(newWall.baseline[1][1]).toBeCloseTo(5000);
    // The fill is a member now: stored local, shown where it was copied.
    expect(out.componentDefs.def_g.memberIds).toEqual([newFill.id]);
    const fillStart = toWorld(firstPt(out, newFill.outerProfileId));
    expect(fillStart[0]).toBeCloseTo(0);
    expect(fillStart[1]).toBeCloseTo(0);
    // Like a fill drawn in the group: the group's storey governs it.
    expect(newFill.levelId).toBeUndefined();
    expect(s().multiSelection).toContainEqual({ kind: 'filledRegion', id: newFill.id });
  });

  it('a member fill copied inside the group pastes at top level where it showed', () => {
    const m = emptyModel();
    rotatedGroup(m);
    const fill = createFilledRegion(m, [[1000, 2000], [2000, 2000], [2000, 3000], [1000, 3000]], 'F', {});
    m.componentDefs.def_g.memberIds.push(fill);
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
    s().enterGroup('g');
    useStore.setState({ multiSelection: [{ kind: 'filledRegion', id: fill }] });
    s().copySelection();
    s().exitGroup();
    s().pasteClipboard();
    const out = s().model;
    const newFill = Object.values(out.filledRegions).find((x) => x.id !== fill)!;
    const p = firstPt(out, newFill.outerProfileId);
    expect(p[0]).toBeCloseTo(8000);
    expect(p[1]).toBeCloseTo(1000);
    expect(out.componentDefs.def_g.memberIds).toEqual([fill]);
    expect(newFill.levelId).toBe(LEVEL_0_ID);
  });

  it('a member fill copied inside one group pastes into another at the same spot', () => {
    const m = emptyModel();
    rotatedGroup(m);
    m.componentDefs.def_h = { id: 'def_h', name: 'H', memberIds: [] };
    m.groups.h = { id: 'h', name: 'H', transform: { position: [0, 5000], rotation: 0 }, defId: 'def_h' };
    const fill = createFilledRegion(m, [[1000, 2000], [2000, 2000], [2000, 3000], [1000, 3000]], 'F', {});
    m.componentDefs.def_g.memberIds.push(fill);
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
    s().enterGroup('g');
    useStore.setState({ multiSelection: [{ kind: 'filledRegion', id: fill }] });
    s().copySelection();
    s().exitGroup();
    s().enterGroup('h');
    s().pasteClipboard();
    const out = s().model;
    const newFill = Object.values(out.filledRegions).find((x) => x.id !== fill)!;
    expect(out.componentDefs.def_h.memberIds).toEqual([newFill.id]);
    // Shown at world (8000, 1000), which is (8000, -4000) in h's frame.
    const p = firstPt(out, newFill.outerProfileId);
    expect(p[0]).toBeCloseTo(8000);
    expect(p[1]).toBeCloseTo(-4000);
  });

  it('a member solid copied inside the group pastes at top level where it showed', () => {
    const m = emptyModel();
    rotatedGroup(m);
    const pid = createPolygonProfile(m, [[1000, 2000], [2000, 2000], [2000, 3000], [1000, 3000]], 'P');
    m.extrusions.ex = { id: 'ex', name: 'S', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 3000 };
    m.componentDefs.def_g.memberIds.push('ex');
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
    s().enterGroup('g');
    useStore.setState({ multiSelection: [{ kind: 'extrusion', id: 'ex' }] });
    s().copySelection();
    s().exitGroup();
    s().pasteClipboard();
    const out = s().model;
    const nx = Object.values(out.extrusions).find((x) => x.id !== 'ex')!;
    const p = firstPt(out, nx.outerProfileId);
    expect(p[0]).toBeCloseTo(8000);
    expect(p[1]).toBeCloseTo(1000);
  });

  it('a lathe solid copied at top level joins the open group, in its local frame', () => {
    const m = emptyModel();
    m.componentDefs.def_g = { id: 'def_g', name: 'Def', memberIds: [] };
    m.groups.g = { id: 'g', name: 'G', transform: { position: [10_000, 0], rotation: 0 }, defId: 'def_g' };
    const rev = revolveAt(m, 12_000);
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, multiSelection: [{ kind: 'revolve', id: rev }] });
    s().copySelection();
    s().enterGroup('g');
    s().pasteClipboard();
    const out = s().model;
    const members = out.componentDefs.def_g.memberIds;
    expect(members).toHaveLength(1);
    expect(out.revolves[members[0]].axisOrigin[0]).toBeCloseTo(2000);
  });

  it('with a group open only the pasted members stay selected, so a Move moves what it shows', () => {
    const m = emptyModel();
    rotatedGroup(m);
    const wall = createWall(m, [[0, 5000], [3000, 5000]], 'W', { levelId: LEVEL_0_ID });
    const fill = createFilledRegion(m, [[0, 0], [100, 0], [100, 100], [0, 100]], 'F', { levelId: LEVEL_0_ID });
    useStore.setState({
      model: m,
      activeLevelId: LEVEL_0_ID,
      multiSelection: [
        { kind: 'wall', id: wall },
        { kind: 'filledRegion', id: fill },
      ],
    });
    s().copySelection();
    s().enterGroup('g');
    s().pasteClipboard();
    const newWall = Object.values(s().model.walls).find((x) => x.id !== wall)!;
    const newFill = Object.values(s().model.filledRegions).find((x) => x.id !== fill)!;
    expect(s().multiSelection).not.toContainEqual({ kind: 'wall', id: newWall.id });
    expect(s().multiSelection).toContainEqual({ kind: 'filledRegion', id: newFill.id });
    // A Move in the open group's frame (MoveOverlay passes local points).
    s().startSelectionMove();
    s().setMoveBase([0, 0]);
    s().moveCursor([1000, 0]);
    s().commitMove();
    const out = s().model;
    const w = out.walls[newWall.id];
    expect(w.baseline[0][0]).toBeCloseTo(0);
    expect(w.baseline[0][1]).toBeCloseTo(5000);
    // The fill moved 1000 along local x, which shows as +1000 world y.
    const fillStart = toWorld(firstPt(out, newFill.outerProfileId));
    expect(fillStart[0]).toBeCloseTo(0);
    expect(fillStart[1]).toBeCloseTo(1000);
  });

  it('a member copied inside a group and pasted into another Space lands where it showed', () => {
    const m = emptyModel();
    rotatedGroup(m);
    const fill = createFilledRegion(m, [[1000, 2000], [2000, 2000], [2000, 3000], [1000, 3000]], 'F', {});
    m.componentDefs.def_g.memberIds.push(fill);
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
    s().enterGroup('g');
    useStore.setState({ multiSelection: [{ kind: 'filledRegion', id: fill }] });
    s().copySelection();
    s().exitGroup();
    s().addSpace('Other', '2d3d');
    s().pasteClipboard();
    const out = s().model;
    const newFill = Object.values(out.filledRegions)[0];
    expect(newFill).toBeTruthy();
    const p = firstPt(out, newFill.outerProfileId);
    expect(p[0]).toBeCloseTo(8000);
    expect(p[1]).toBeCloseTo(1000);
  });
});

describe('copying a whole group copies every member', () => {
  it('a member fill is cloned with the group, never shared with the original', () => {
    const m = emptyModel();
    m.componentDefs.def_g = { id: 'def_g', name: 'Def', memberIds: [] };
    m.groups.g = { id: 'g', name: 'G', transform: { position: [0, 0], rotation: 0 }, defId: 'def_g', levelId: LEVEL_0_ID };
    const line = createOpenPathProfile(m, [[0, 0], [500, 0]], 'L');
    const fill = createFilledRegion(m, [[0, 0], [100, 0], [100, 100], [0, 100]], 'F', {});
    const pid = createPolygonProfile(m, [[1000, 0], [2000, 0], [2000, 1000], [1000, 1000]], 'P');
    m.extrusions.ex = { id: 'ex', name: 'S', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 3000 };
    const rev = revolveAt(m, 5000);
    m.componentDefs.def_g.memberIds.push(line, fill, 'ex', rev);
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, multiSelection: [{ kind: 'group', id: 'g' }] });
    s().copySelection();
    s().pasteClipboard();
    const out = s().model;
    const newGroup = Object.values(out.groups).find((x) => x.id !== 'g')!;
    const members = out.componentDefs[newGroup.defId].memberIds;
    expect(members).toHaveLength(4);
    for (const id of [line, fill, 'ex', rev]) expect(members).not.toContain(id);
    const newFill = members.find((id) => !!out.filledRegions[id]);
    expect(newFill).toBeTruthy();
    // Like the original member: the group's storey governs it.
    expect(out.filledRegions[newFill!].levelId).toBeUndefined();
    // The pasted member fill is reached through its group, not selected on its own.
    expect(s().multiSelection).toEqual([{ kind: 'group', id: newGroup.id }]);
  });
});

describe('paste into another Space brings what the copies refer to', () => {
  it('section profiles, materials and stair styles are seeded in the target', () => {
    const m = emptyModel();
    m.sectionProfiles.ang = { id: 'ang', name: 'L 150x90', shape: 'angle', dims: { d: 150, b: 90, t: 10 } };
    const base = Object.values(m.materials)[0];
    m.materials.steel = { ...structuredClone(base), id: 'steel', name: 'Steel' };
    m.materials.glass = { ...structuredClone(base), id: 'glass', name: 'Glass' };
    m.materials.tile = { ...structuredClone(base), id: 'tile', name: 'Tile' };
    const baseStyle = Object.values(m.stairStyles)[0];
    m.stairStyles.sty = { ...structuredClone(baseStyle), id: 'sty', name: 'Mine' };
    const beam = createStructuralMember(m, {
      kind: 'beam', start: [0, 0], end: [2000, 0], startZ: 2400, endZ: 2400, sectionProfileId: 'ang', levelId: LEVEL_0_ID,
    });
    m.structuralMembers![beam].materialId = 'steel';
    const rail = createRailing(m, { path: [[0, 1000], [2000, 1000]], levelId: LEVEL_0_ID });
    m.railings![rail].materialId = 'steel';
    m.railings![rail].panelMaterialId = 'glass';
    const roof = createRoof(m, { footprint: [[0, 0], [6000, 0], [6000, 5000], [0, 5000]], levelId: LEVEL_0_ID });
    m.roofs![roof].materialId = 'tile';
    const stair = createStair(m, { position: [1000, 1000], rotation: 0, levelId: LEVEL_0_ID });
    m.stairs![stair].styleId = 'sty';
    useStore.setState({
      model: m,
      activeLevelId: LEVEL_0_ID,
      multiSelection: [
        { kind: 'structural', id: beam },
        { kind: 'railing', id: rail },
        { kind: 'roof', id: roof },
        { kind: 'stair', id: stair },
      ],
    });
    s().copySelection();
    s().addSpace('Other', '2d3d');
    const before = s().model;
    expect(before.sectionProfiles.ang).toBeUndefined();
    expect(before.materials.steel).toBeUndefined();
    expect(before.stairStyles.sty).toBeUndefined();
    s().pasteClipboard();
    const out = s().model;
    expect(out.sectionProfiles.ang?.shape).toBe('angle');
    expect(out.materials.steel?.name).toBe('Steel');
    expect(out.materials.glass?.name).toBe('Glass');
    expect(out.materials.tile?.name).toBe('Tile');
    expect(out.stairStyles.sty?.name).toBe('Mine');
    const pb = Object.values(out.structuralMembers!)[0];
    expect(pb.sectionProfileId).toBe('ang');
    expect(pb.materialId).toBe('steel');
    expect(Object.values(out.stairs!)[0].styleId).toBe('sty');
  });

  it('a target that has its own entry under the same id keeps it', () => {
    const m = emptyModel();
    m.sectionProfiles.ang = { id: 'ang', name: 'Source', shape: 'angle', dims: { d: 150, b: 90, t: 10 } };
    const beam = createStructuralMember(m, {
      kind: 'beam', start: [0, 0], end: [2000, 0], startZ: 2400, endZ: 2400, sectionProfileId: 'ang', levelId: LEVEL_0_ID,
    });
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, multiSelection: [{ kind: 'structural', id: beam }] });
    s().copySelection();
    s().addSpace('Other', '2d3d');
    useStore.setState({
      model: { ...s().model, sectionProfiles: { ...s().model.sectionProfiles, ang: { id: 'ang', name: 'Target', shape: 'angle', dims: { d: 100, b: 50, t: 8 } } } },
    });
    s().pasteClipboard();
    expect(s().model.sectionProfiles.ang.name).toBe('Target');
  });
});

describe('a pasted fill is selected', () => {
  it('copy and paste of a box-selected fill leaves the new fill selected', () => {
    const m = emptyModel();
    const fill = createFilledRegion(m, [[0, 0], [100, 0], [100, 100], [0, 100]], 'F', { levelId: LEVEL_0_ID });
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, multiSelection: [{ kind: 'filledRegion', id: fill }] });
    s().copySelection();
    s().pasteClipboard();
    const newFill = Object.keys(s().model.filledRegions).find((id) => id !== fill)!;
    expect(newFill).toBeTruthy();
    expect(s().multiSelection).toContainEqual({ kind: 'filledRegion', id: newFill });
  });

  it('a pasted lathe solid and imported model read as selected', () => {
    const m = emptyModel();
    const revolve = revolveAt(m, 8000);
    m.importedModelDefs.def = { id: 'def', fileName: 'box.glb', format: 'glb', parts: [], textures: [], rev: 'r1' };
    m.importedModels.im = { id: 'im', name: 'Box', defId: 'def', position: [9000, 3000], rotation: 0, levelId: LEVEL_0_ID };
    const p = { revolve, imported: 'im' };
    useStore.setState({
      model: m,
      activeLevelId: LEVEL_0_ID,
      multiSelection: [
        { kind: 'revolve', id: p.revolve },
        { kind: 'importedModel', id: p.imported },
      ],
    });
    s().copySelection();
    s().pasteClipboard();
    const refs = s().currentSelectionRefs();
    expect(refs.revolveIds).toHaveLength(1);
    expect(refs.revolveIds[0]).not.toBe(p.revolve);
    expect(refs.importedModelIds).toHaveLength(1);
    expect(refs.importedModelIds![0]).not.toBe(p.imported);
  });
});
