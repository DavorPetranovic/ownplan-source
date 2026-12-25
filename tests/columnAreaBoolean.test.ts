import './ui/indexedDBStub'; // must load before @state/store
/**
 * Add area / Subtract area on a column (RegionTarget `column`): the shared draw
 * flow reshapes the column's section as drawn in plan. A shared, default or
 * catalogue profile is copied for the column first; a custom profile only this
 * column draws is reshaped in place. Holes are kept, a split is refused, and
 * the column's body never moves (its reference point follows the outline).
 * The profile editor's write-back holds every member in place the same way.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_SECTION_PROFILE_ID,
  LEVEL_0_ID,
  applyRegionBoolean,
  buildStructuralMesh,
  createStructuralMember,
  emptyModel,
  holdMembersInPlace,
  profileEdges,
  regionArea,
  reshapeCopiesProfile,
  sectionProfileRings,
  structuralPlan,
  unionRegion,
  type Column,
  type SceneModel,
  type SectionRings,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import { cloneData } from '@core/cloneData';
import { useStore } from '@state/store';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();
const start = (m: SceneModel = emptyModel()): void => useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
const col = (id: string) => s().model.structuralMembers![id] as Column;
const planOf = (id: string, m: SceneModel = s().model) => structuralPlan(m, m.structuralMembers![id])!.rings;
const area = (rings: Vec2[][]) => regionArea([{ outer: rings[0], holes: rings.slice(1) }]);
const bounds = (ring: Vec2[]) => ({
  minX: Math.min(...ring.map((p) => p[0])),
  maxX: Math.max(...ring.map((p) => p[0])),
  minY: Math.min(...ring.map((p) => p[1])),
  maxY: Math.max(...ring.map((p) => p[1])),
});
const hasPoint = (ring: Vec2[], q: Vec2, tol = 1e-3) => ring.some((p) => Math.hypot(p[0] - q[0], p[1] - q[1]) < tol);
const SPLIT_NOTICE = 'That would split the outline into pieces, or cut a hole it cannot keep.';
// A 200 x 100 custom outline (x across, y up) with no catalogue key.
const CUSTOM = { shape: 'custom' as const, outer: [[-100, -50], [100, -50], [100, 50], [-100, 50]] as Vec2[], holes: [] as Vec2[][] };

describe('Add area / Subtract area on a column', () => {
  it('the default profile is copied for the column; the body stays put; one undo step', () => {
    start();
    // 90x45 timber: 45 across (x), 90 deep (y), anchor 5 = centre.
    const id = s().addStructural({ kind: 'column', position: [1000, 1000] });
    const name = col(id).name;
    const defaultBefore = cloneData(s().model.sectionProfiles[DEFAULT_SECTION_PROFILE_ID]);
    expect(reshapeCopiesProfile(s().model, col(id))).toBe(true);
    const past = s().history.past.length;

    s().startRegionAdd({ kind: 'column', id });
    s().closeDraw([[1000, 955], [1100, 955], [1100, 1000], [1000, 1000]]);

    expect(s().history.past.length).toBe(past + 1);
    const pid = col(id).sectionProfileId!;
    expect(pid).toBeDefined();
    expect(pid).not.toBe(DEFAULT_SECTION_PROFILE_ID);
    const rec = s().model.sectionProfiles[pid];
    expect(rec.shape).toBe('custom');
    expect(rec.name).toBe(`90x45 timber (${name})`);
    expect(s().model.sectionProfiles[DEFAULT_SECTION_PROFILE_ID]).toEqual(defaultBefore);
    // The L in plan: the old column plus the added strip, every old corner where it was.
    const rings = planOf(id);
    expect(rings).toHaveLength(1);
    expect(area(rings)).toBeCloseTo(45 * 90 + 77.5 * 45, 3);
    const b = bounds(rings[0]);
    expect(b.minX).toBeCloseTo(977.5, 3);
    expect(b.maxX).toBeCloseTo(1100, 3);
    expect(b.minY).toBeCloseTo(955, 3);
    expect(b.maxY).toBeCloseTo(1045, 3);
    for (const q of [[977.5, 955], [977.5, 1045], [1022.5, 1045]] as Vec2[]) expect(hasPoint(rings[0], q)).toBe(true);
    // The reference point moved with the outline (anchor 5 = the new box centre).
    expect(col(id).position[0]).toBeCloseTo((977.5 + 1100) / 2, 3);
    expect(col(id).position[1]).toBeCloseTo(1000, 3);

    s().undo();
    expect(col(id).sectionProfileId).toBeUndefined();
    expect(s().model.sectionProfiles[pid]).toBeUndefined();
    expect(col(id).position).toEqual([1000, 1000]);
  });

  it('a custom profile only this column draws is reshaped in place, under rotation, roll, mirror and a corner anchor', () => {
    start();
    const pid = s().addSectionProfile({ ...CUSTOM, name: 'Blade' });
    const id = s().addStructural({ kind: 'column', position: [500, -300], rotation: 0.4, sectionProfileId: pid, anchor: 1, roll: 0.3, mirrored: true });
    expect(reshapeCopiesProfile(s().model, col(id))).toBe(false);
    const before = planOf(id);
    // A cutter over one corner of the placed outline, reaching outside it.
    const corner = before[0][0];
    const cutter: Vec2[] = [
      [corner[0] - 40, corner[1] - 40],
      [corner[0] + 40, corner[1] - 40],
      [corner[0] + 40, corner[1] + 40],
      [corner[0] - 40, corner[1] + 40],
    ];
    const expected = unionRegion([{ outer: before[0], holes: [] }], cutter);
    expect(expected.ok).toBe(true);
    const count = Object.keys(s().model.sectionProfiles).length;

    s().startRegionAdd({ kind: 'column', id });
    s().closeDraw(cutter);

    expect(col(id).sectionProfileId).toBe(pid);
    expect(Object.keys(s().model.sectionProfiles)).toHaveLength(count);
    expect(s().model.sectionProfiles[pid].name).toBe('Blade');
    const after = planOf(id);
    expect(area(after)).toBeCloseTo(regionArea(expected.ok ? expected.pieces : []), 1);
    // The three corners away from the cutter did not move.
    for (const q of before[0].slice(1)) expect(hasPoint(after[0], q, 2e-3)).toBe(true);
  });

  it('a profile another member draws is copied; the other member is untouched', () => {
    start();
    const pid = s().addSectionProfile({ ...CUSTOM, name: 'Blade' });
    const a = s().addStructural({ kind: 'column', position: [0, 0], sectionProfileId: pid });
    const b = s().addStructural({ kind: 'column', position: [3000, 0], sectionProfileId: pid });
    const otherBefore = planOf(b);
    const recBefore = cloneData(s().model.sectionProfiles[pid]);

    s().startRegionSubtract({ kind: 'column', id: a });
    s().closeDraw([[50, -100], [200, -100], [200, 100], [50, 100]]);

    expect(col(a).sectionProfileId).not.toBe(pid);
    expect(s().model.sectionProfiles[col(a).sectionProfileId!].name).toBe(`Blade (${col(a).name})`);
    expect(s().model.sectionProfiles[pid]).toEqual(recBefore);
    expect(col(b).sectionProfileId).toBe(pid);
    expect(planOf(b)).toEqual(otherBefore);
    // The kept part of column a stays where it was: x from -100 to 50.
    const bb = bounds(planOf(a)[0]);
    expect(bb.minX).toBeCloseTo(-100, 3);
    expect(bb.maxX).toBeCloseTo(50, 3);
  });

  it('a catalogue size is copied even when this column is its only user', () => {
    start();
    const id = s().addStructural({ kind: 'column', position: [0, 0], sectionProfileId: 'sp-89shs5' });
    expect(reshapeCopiesProfile(s().model, col(id))).toBe(true);
    const a0 = area(planOf(id));
    s().startRegionAdd({ kind: 'column', id });
    // A strip off the right wall (the wall runs from x = 39.5 to 44.5).
    s().closeDraw([[42, -20], [200, -20], [200, 20], [42, 20]]);
    const copy = s().model.sectionProfiles[col(id).sectionProfileId!];
    expect(col(id).sectionProfileId).not.toBe('sp-89shs5');
    expect(copy.catalogueKey).toBeUndefined();
    expect(copy.name).toBe(`89x89x5.0SHS (${col(id).name})`);
    expect(s().model.sectionProfiles['sp-89shs5'].catalogueKey).toBe('au:89x89x5.0SHS');
    // The hollow is kept in the copy.
    expect(copy.holes).toHaveLength(1);
    expect(planOf(id)).toHaveLength(2);
    expect(area(planOf(id))).toBeCloseTo(a0 + (200 - 44.5) * 40, 1);
    expect(bounds(planOf(id)[0]).minX).toBeCloseTo(-44.5, 3);
  });

  it('Subtract area inside the outline cuts a hole the profile keeps', () => {
    start();
    const pid = s().addSectionProfile({ ...CUSTOM, name: 'Blade' });
    const id = s().addStructural({ kind: 'column', position: [0, 0], sectionProfileId: pid });
    s().startRegionSubtract({ kind: 'column', id });
    s().closeDraw([[-20, -20], [20, -20], [20, 20], [-20, 20]]);
    expect(s().notice).toBeNull();
    const rec = s().model.sectionProfiles[pid];
    expect(rec.holes).toHaveLength(1);
    const rings = planOf(id);
    expect(rings).toHaveLength(2);
    expect(area(rings)).toBeCloseTo(200 * 100 - 40 * 40, 3);
    expect(col(id).position).toEqual([0, 0]);
  });

  it('a Subtract area that splits the column is refused with a notice, the model untouched', () => {
    start();
    const pid = s().addSectionProfile({ ...CUSTOM, name: 'Blade' });
    const id = s().addStructural({ kind: 'column', position: [0, 0], sectionProfileId: pid });
    const m0 = s().model;
    const past = s().history.past.length;
    s().startRegionSubtract({ kind: 'column', id });
    s().closeDraw([[-20, -100], [20, -100], [20, 100], [-20, 100]]);
    expect(s().notice).toBe(SPLIT_NOTICE);
    expect(s().model).toBe(m0);
    expect(s().history.past.length).toBe(past);
  });

  it('a beam, or a missing id, is not a column target', () => {
    const m = emptyModel();
    const beam = createStructuralMember(m, { kind: 'beam', start: [0, 0], end: [3000, 0] });
    const cut: Vec2[] = [[0, 0], [100, 0], [100, 100], [0, 100]];
    expect(applyRegionBoolean(m, { kind: 'column', id: beam }, 'add', cut).ok).toBe(false);
    expect(applyRegionBoolean(m, { kind: 'column', id: 'nope' }, 'add', cut).ok).toBe(false);
  });
});

describe('holding members in place when a profile is reshaped', () => {
  const vertices = (mesh: { positions: Float32Array }): [number, number, number][] => {
    const out: [number, number, number][] = [];
    for (let i = 0; i < mesh.positions.length; i += 3) out.push([mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]]);
    return out;
  };

  it('a sloped, rolled, mirrored beam keeps the untouched side of its body', () => {
    const m = emptyModel();
    m.sectionProfiles.blade = { id: 'blade', name: 'Blade', ...cloneData(CUSTOM) };
    const id = createStructuralMember(m, { kind: 'beam', start: [0, 0], end: [3000, 1000], startZ: 2400, endZ: 3000, sectionProfileId: 'blade', anchor: 3, roll: 0.3, mirrored: true });
    const before = sectionProfileRings(m.sectionProfiles.blade)!;
    const vBefore = vertices(buildStructuralMesh(m, m.structuralMembers![id])!);
    // Grow the outline 100 mm to +x in the same raw frame.
    const after: SectionRings = { outer: [[-100, -50], [200, -50], [200, 50], [-100, 50]], holes: [] };
    m.sectionProfiles.blade = { id: 'blade', name: 'Blade', shape: 'custom', outer: after.outer, holes: [] };
    holdMembersInPlace(m, [m.structuralMembers![id]], before, after);
    const vAfter = vertices(buildStructuralMesh(m, m.structuralMembers![id])!);
    const kept = vBefore.filter((p) => vAfter.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 1e-3));
    // The -x side's two corners at both ends.
    expect(kept.length).toBeGreaterThanOrEqual(4);
  });

  it('the profile editor write-back keeps a column body where it was', () => {
    start();
    const pid = s().addSectionProfile({ ...CUSTOM, name: 'Blade' });
    const id = s().addStructural({ kind: 'column', position: [1000, 0], sectionProfileId: pid });
    const b0 = bounds(planOf(id)[0]);
    s().editSectionProfile(pid);
    // Push the right edge (x = 100) out by 100.
    const fr = Object.values(s().model.filledRegions)[0];
    const right = profileEdges(s().model, fr.outerProfileId).find((e) => Math.abs(e.start[0] - 100) < 1e-6 && Math.abs(e.end[0] - 100) < 1e-6)!;
    expect(right).toBeDefined();
    s().startPushPull(right.id);
    s().setPushPullDistance(-100);
    s().commitPushPull();
    s().closeItem();
    const b1 = bounds(planOf(id)[0]);
    expect(b1.maxX - b1.minX).toBeCloseTo(b0.maxX - b0.minX + 100, 3);
    // The left edge stays: before the fix the whole column slid 50 mm left.
    expect(b1.minX).toBeCloseTo(b0.minX, 3);
    expect(b1.minY).toBeCloseTo(b0.minY, 3);
  });
});
