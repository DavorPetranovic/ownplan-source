import './ui/indexedDBStub'; // must load before @state/store
/**
 * The store side of Profiles and of beams and columns (v82): profile CRUD with
 * the protected default and reference cleanup, catalogue import (once), a
 * custom profile from a selected region, the Beam and Column tools with their
 * tool values, edits through updateStructural, Move, delete, and undo.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_SECTION_PROFILE_ID,
  LEVEL_0_ID,
  createSolidOp,
  createWall,
  emptyModel,
  sectionProfileRings,
  ringsArea,
  type Beam,
  type Column,
  type SceneModel,
} from '@core/index';
import { useStore } from '@state/store';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();
const start = (m: SceneModel = emptyModel()): void => useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
const members = () => Object.values(s().model.structuralMembers ?? {});

describe('profiles', () => {
  it('adds, duplicates, edits and deletes; the default stays', () => {
    start();
    const id = s().addSectionProfile();
    expect(s().model.sectionProfiles[id].name).toBe('Profile');
    const copy = s().duplicateSectionProfile(id);
    expect(s().model.sectionProfiles[copy].name).toBe('Profile copy');
    s().updateSectionProfile(id, { dims: { d: 300 } });
    expect(s().model.sectionProfiles[id].dims!.d).toBe(300);
    // A refused edit leaves the profile as it was.
    s().updateSectionProfile(id, { shape: 'ishape', dims: { tf: 1000, tw: 5 } });
    expect(s().model.sectionProfiles[id].shape).toBe('rectangle');
    s().deleteSectionProfile(DEFAULT_SECTION_PROFILE_ID);
    expect(s().model.sectionProfiles[DEFAULT_SECTION_PROFILE_ID]).toBeDefined();
  });

  it('deleting a profile sends its members back to the default, and undo restores both', () => {
    start();
    const id = s().importCatalogueProfile('au:310UB40.4');
    const beam = s().addStructural({ kind: 'beam', start: [0, 0], end: [3000, 0], sectionProfileId: id });
    expect(s().model.structuralMembers![beam].sectionProfileId).toBe(id);
    s().deleteSectionProfile(id);
    expect(s().model.sectionProfiles[id]).toBeUndefined();
    expect(s().model.structuralMembers![beam].sectionProfileId).toBeUndefined();
    s().undo();
    expect(s().model.sectionProfiles[id]).toBeDefined();
    expect(s().model.structuralMembers![beam].sectionProfileId).toBe(id);
  });

  it('imports a catalogue size once, and refuses an unknown key', () => {
    start();
    const a = s().importCatalogueProfile('au:150UC23.4');
    const b = s().importCatalogueProfile('au:150UC23.4');
    expect(a).toBe(b);
    expect(s().model.sectionProfiles[a].name).toBe('150UC23.4');
    // A seeded size is found, not duplicated.
    expect(s().importCatalogueProfile('au:200UB25.4')).toBe('sp-200ub25');
    expect(s().importCatalogueProfile('au:nope')).toBe('');
  });

  it('makes a custom profile from a selected filled region, holes included', () => {
    start();
    const st = s();
    // A 400 x 200 region with a 200 x 100 hole, drawn far from the origin.
    // Built into new tables: the published model is frozen and never written.
    const m = {
      ...st.model,
      edges: { ...st.model.edges },
      profiles: { ...st.model.profiles },
      filledRegions: { ...st.model.filledRegions },
    };
    const ring = (pts: [number, number][], pid: string): void => {
      const edgeIds: string[] = [];
      pts.forEach((p, i) => {
        const q = pts[(i + 1) % pts.length];
        const eid = `${pid}-e${i}`;
        m.edges[eid] = { id: eid, start: p, end: q } as never;
        edgeIds.push(eid);
      });
      m.profiles[pid] = { id: pid, name: pid, type: 'closedProfile', edgeIds };
    };
    ring([[5000, 5000], [5400, 5000], [5400, 5200], [5000, 5200]], 'out');
    ring([[5100, 5050], [5300, 5050], [5300, 5150], [5100, 5150]], 'hole');
    m.filledRegions['fr'] = { id: 'fr', outerProfileId: 'out', holeProfileIds: ['hole'] } as never;
    useStore.setState({ model: m, selectedFilledRegionId: 'fr' });
    const id = s().sectionProfileFromSelection('Box');
    expect(id).not.toBe('');
    const p = s().model.sectionProfiles[id];
    expect(p.shape).toBe('custom');
    expect(p.name).toBe('Box');
    const r = sectionProfileRings(p)!;
    expect(r.holes).toHaveLength(1);
    expect(ringsArea(r)).toBeCloseTo(400 * 200 - 200 * 100, 3);
    useStore.setState({ selectedFilledRegionId: null });
    expect(s().sectionProfileFromSelection()).toBe('');
  });
});

describe('the Beam and Column tools', () => {
  it('a beam takes two clicks, uses the tool values, and the next beam starts where it ended', () => {
    start();
    s().setToolDefaults('beam', { sectionProfileId: 'sp-200ub25', startZ: 3000, endZ: 3000 } as never);
    s().startBeamTool();
    expect(s().clickStructuralTool([0, 0])).toBeNull();
    const id = s().clickStructuralTool([4000, 50])!; // 0.7 degrees off: locked to the axis
    const b = s().model.structuralMembers![id] as Beam;
    expect(b.kind).toBe('beam');
    expect(b.end[1]).toBeCloseTo(0, 6);
    expect(b.startZ).toBe(3000);
    expect(b.sectionProfileId).toBe('sp-200ub25');
    expect(b.levelId).toBe(LEVEL_0_ID);
    expect(s().structuralTool?.start).toEqual(b.end);
    s().cancelStructuralTool(true);
    expect(s().structuralTool?.start).toBeNull();
    s().cancelStructuralTool();
    expect(s().structuralTool).toBeNull();
  });

  it('a column per click; the tool stays armed', () => {
    start();
    s().setToolDefaults('column', { rotation: Math.PI / 2, anchor: 1 } as never);
    s().startColumnTool();
    s().clickStructuralTool([0, 0]);
    s().clickStructuralTool([3000, 0]);
    expect(members()).toHaveLength(2);
    const c = members()[0] as Column;
    expect(c.kind).toBe('column');
    expect(c.rotation).toBeCloseTo(Math.PI / 2);
    expect(c.anchor).toBe(1);
    expect(s().structuralTool?.kind).toBe('column');
  });

  it('a new member takes the working renovation status and the tools layer', () => {
    const m = emptyModel();
    m.layers['L'] = { id: 'L', name: 'Structure' } as never;
    start(m);
    s().setToolDefaults('common', { layerId: 'L' });
    useStore.setState({ workingRenovationStatus: 'proposed' });
    const id = s().addStructural({ kind: 'column', position: [0, 0] });
    expect(s().model.structuralMembers![id].layerId).toBe('L');
    expect(s().model.structuralMembers![id].renovation).toBe('proposed');
  });
});

describe('edits, move and delete', () => {
  it('updateStructural keeps a beam a beam and ignores unknown ids', () => {
    start();
    const id = s().addStructural({ kind: 'beam', start: [0, 0], end: [1000, 0] });
    s().updateStructural(id, { endZ: 3200, anchor: 2, sectionProfileId: 'nope', position: [9, 9] });
    const b = s().model.structuralMembers![id] as Beam;
    expect(b.endZ).toBe(3200);
    expect(b.anchor).toBe(2);
    expect(b.sectionProfileId).toBeUndefined();
    expect((b as unknown as Column).position).toBeUndefined();
    // Ends that meet in plan are refused.
    s().updateStructural(id, { end: [0, 0] });
    expect((s().model.structuralMembers![id] as Beam).end).toEqual([1000, 0]);
  });

  it('Move carries the whole member; delete removes it and clears the selection', () => {
    start();
    const id = s().addStructural({ kind: 'beam', start: [0, 0], end: [1000, 0] });
    s().selectStructural(id);
    s().startMoveStructural(id);
    expect(s().move?.target).toEqual({ kind: 'structural', id });
    useStore.setState({ move: { ...s().move!, base: [0, 0], dx: 100, dy: 200 } });
    s().commitMove();
    const b = s().model.structuralMembers![id] as Beam;
    expect(b.start).toEqual([100, 200]);
    expect(b.end).toEqual([1100, 200]);
    s().selectStructural(id);
    s().deleteSelection();
    expect(s().model.structuralMembers![id]).toBeUndefined();
    expect(s().selectedStructuralId).toBeNull();
  });

  it('deleting a material clears it from members', () => {
    start();
    const mat = s().addMaterial('Steel');
    const id = s().addStructural({ kind: 'column', position: [0, 0], materialId: mat });
    expect(s().model.structuralMembers![id].materialId).toBe(mat);
    s().deleteMaterial(mat);
    expect(s().model.structuralMembers![id].materialId).toBeUndefined();
  });
});

describe('delete prunes solid operations', () => {
  it('an operator column leaves the op without it; a lone operator takes the op with it', () => {
    const m = emptyModel();
    const wall = createWall(m, [[0, 0], [4000, 0]], 'Slab');
    const other = createWall(m, [[0, 0], [0, 4000]], 'Other');
    const cutter = createWall(m, [[1000, -200], [1000, 200]], 'Cutter');
    start(m);
    const column = s().addStructural({ kind: 'column', position: [2000, 0] });
    const lone = s().addStructural({ kind: 'column', position: [0, 2000] });
    const model = structuredClone(s().model);
    const shared = createSolidOp(model, 'subtract', wall, [column, cutter])!;
    const alone = createSolidOp(model, 'subtract', other, [lone])!;
    useStore.setState({ model });
    s().deleteStructural(column);
    expect(s().model.solidOps[shared].operatorIds).toEqual([cutter]);
    s().deleteStructural(lone);
    expect(s().model.solidOps[alone]).toBeUndefined();
  });

  it('a target column takes its op with it', () => {
    const m = emptyModel();
    const cutter = createWall(m, [[1000, -200], [1000, 200]], 'Cutter');
    start(m);
    const column = s().addStructural({ kind: 'column', position: [1000, 0] });
    const model = structuredClone(s().model);
    const op = createSolidOp(model, 'subtract', column, [cutter])!;
    useStore.setState({ model });
    s().deleteStructural(column);
    expect(s().model.solidOps[op]).toBeUndefined();
    expect(Object.keys(s().model.solidOps)).toHaveLength(0);
  });
});
