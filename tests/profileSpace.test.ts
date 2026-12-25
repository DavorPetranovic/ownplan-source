import './ui/indexedDBStub'; // must load before @state/store
/**
 * Profile editor (Dev Note 0994667d): a section profile's outline drawn in a
 * 2D definition item, written back to the host profile when the user goes
 * back to the model.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  LEVEL_0_ID,
  SECTION_CATALOGUE,
  createFilledRegion,
  customSectionFromRings,
  emptyModel,
  parametricRings,
  profileEdges,
  profileRing,
  projectItemsOf,
  sectionProfileOutline,
  sectionProfileRings,
  sectionRingsMatch,
  structuralZBounds,
  type SceneModel,
} from '@core/index';
import { cloneData } from '@core/cloneData';
import { useStore, itemBackTarget } from '@state/store';
import { PROFILE_ONE_OUTLINE_NOTICE, seedProfileModel } from '@state/slices/profileSpace';
import { closedRingsOf } from '@state/slices/sectionProfiles';
import { menuFor, type NavNode } from '@ui/navigator/navModel';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();
const start = (m: SceneModel = emptyModel()): void => useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });

const RHS = { shape: 'rhs' as const, dims: { d: 100, b: 50, t: 4, ro: 8, ri: 4 } };

/** The one closed outline in the active (editor) model. */
const editorRings = () => {
  const r = closedRingsOf(s().model);
  expect(r).toHaveLength(1);
  return r[0];
};

describe('profile outline seeds', () => {
  it('every catalogue size seeds an outline that reads back as the same profile', () => {
    for (const e of SECTION_CATALOGUE) {
      const rec = { id: 'p', name: e.name, shape: e.shape, dims: e.dims };
      const m = seedProfileModel(rec, {})!;
      expect(m).not.toBeNull();
      const [r] = closedRingsOf(m);
      const back = customSectionFromRings(r.outer, r.holes, 'p', e.name)!;
      expect(sectionRingsMatch(sectionProfileRings(back)!, parametricRings(e.shape, e.dims)!)).toBe(true);
    }
  });

  it('fillets and circles seed as arc edges, not tessellated polylines', () => {
    const rhs = sectionProfileOutline(RHS)!;
    expect(rhs.outer.points).toHaveLength(8);
    expect(rhs.outer.sweeps.filter((x) => x !== 0)).toHaveLength(4);
    expect(rhs.holes).toHaveLength(1);
    expect(rhs.holes[0].points).toHaveLength(8);
    const chs = sectionProfileOutline({ shape: 'chs', dims: { d: 100, t: 5 } })!;
    expect(chs.outer.points).toHaveLength(4);
    expect(chs.holes[0].sweeps.every((x) => Math.abs(Math.abs(x) - Math.PI / 2) < 1e-9)).toBe(true);
    const ub = sectionProfileOutline({ shape: 'ishape', dims: { d: 200, b: 100, tf: 8, tw: 6, r1: 9 } })!;
    expect(ub.outer.points).toHaveLength(16);
  });
});

describe('profile editor', () => {
  it('opens a 2D definition seeded with the profile outline, one region with its hole', () => {
    start();
    const pid = s().addSectionProfile({ name: 'Box', ...RHS });
    const hostId = s().activeSpaceId;
    const ed = s().editSectionProfile(pid)!;
    expect(ed).toBeTruthy();
    expect(s().activeSpaceId).toBe(ed);
    expect(s().spaces[ed].kind).toBe('2d');
    expect(s().spaces[ed].profile).toMatchObject({ hostSpaceId: hostId, profileId: pid });
    const frs = Object.values(s().model.filledRegions);
    expect(frs).toHaveLength(1);
    expect(frs[0].holeProfileIds).toHaveLength(1);
    const r = editorRings();
    const want = sectionProfileRings({ ...RHS })!;
    expect(sectionRingsMatch({ outer: r.outer, holes: r.holes }, want)).toBe(true);
    // Listed as a definition (profile editor), never as a 2D drawing.
    const items = projectItemsOf(s());
    expect(items.drawings2d.map((i) => i.id)).not.toContain(ed);
    expect(items.definitions.find((i) => i.id === ed)?.editor).toBe('profile');
    // The back crumb leads to the host even with no trail.
    useStore.setState({ itemTrail: [] });
    expect(itemBackTarget(s())).toBe(hostId);
  });

  it('push-pull in the editor, then back: the profile turns custom and its members change', () => {
    start();
    const pid = s().importCatalogueProfile('au:310UB40.4');
    const beam = s().addStructural({ kind: 'beam', start: [0, 0], end: [3000, 0], sectionProfileId: pid });
    const before = cloneData(s().model.sectionProfiles[pid]);
    const zBefore = structuralZBounds(s().model, s().model.structuralMembers![beam])!;
    const hostId = s().activeSpaceId;
    const pastBefore = s().history.past.length;

    s().editSectionProfile(pid);
    // The bottom flange's underside: the lowest straight edge of the outer ring.
    const fr = Object.values(s().model.filledRegions)[0];
    const edges = profileEdges(s().model, fr.outerProfileId);
    const minY = Math.min(...edges.map((e) => e.start[1]));
    const bottom = edges.find((e) => !e.sweep && Math.abs(e.start[1] - minY) < 1e-6 && Math.abs(e.end[1] - minY) < 1e-6)!;
    expect(bottom).toBeDefined();
    s().startPushPull(bottom.id);
    s().setPushPullDistance(-40);
    s().commitPushPull();
    const depth = (m: SceneModel) => {
      const ring = profileRing(m, Object.values(m.filledRegions)[0].outerProfileId);
      return Math.max(...ring.map((p) => p[1])) - Math.min(...ring.map((p) => p[1]));
    };
    expect(Math.abs(depth(s().model) - before.dims!.d!)).toBeGreaterThan(30);

    s().closeItem();
    expect(s().activeSpaceId).toBe(hostId);
    const after = s().model.sectionProfiles[pid];
    expect(after.shape).toBe('custom');
    expect(after.catalogueKey).toBeUndefined();
    expect(after.dims).toBeUndefined();
    expect(sectionRingsMatch(sectionProfileRings(after)!, sectionProfileRings(before)!)).toBe(false);
    const zAfter = structuralZBounds(s().model, s().model.structuralMembers![beam])!;
    expect(Math.abs(zAfter.maxZ - zAfter.minZ - (zBefore.maxZ - zBefore.minZ))).toBeGreaterThan(30);
    expect(s().history.past.length).toBe(pastBefore + 1);

    // Undo in the host restores the profile; the editor then opens on it again.
    s().undo();
    expect(s().model.sectionProfiles[pid]).toEqual(before);
    s().editSectionProfile(pid);
    expect(Math.abs(depth(s().model) - before.dims!.d!)).toBeLessThan(1e-6);
    s().closeItem();
    expect(s().model.sectionProfiles[pid]).toEqual(before);
  });

  it('a round trip with no edit leaves a parametric profile as it was, with no undo step', () => {
    start();
    const ub = s().addSectionProfile({ name: 'UB', shape: 'ishape', dims: { d: 200, b: 100, tf: 8, tw: 6, r1: 9 } });
    const box = s().addSectionProfile({ name: 'Box', ...RHS });
    const before = cloneData(s().model.sectionProfiles);
    const past = s().history.past.length;
    for (const id of [ub, box, ub]) {
      s().editSectionProfile(id);
      s().closeItem();
    }
    expect(s().model.sectionProfiles).toEqual(before);
    expect(s().history.past.length).toBe(past);
  });

  it('reopening a profile reuses its editor, edits kept until written back', () => {
    start();
    const pid = s().addSectionProfile({ name: 'Box', ...RHS });
    const a = s().editSectionProfile(pid);
    s().closeItem();
    const n = s().spaceOrder.length;
    const b = s().editSectionProfile(pid);
    expect(b).toBe(a);
    expect(s().spaceOrder.length).toBe(n);
  });

  it('a profile changed in the host since the editor last synced: the editor shows it, and never writes the old outline back', () => {
    start();
    const pid = s().addSectionProfile({ name: 'Box', ...RHS });
    s().editSectionProfile(pid);
    s().closeItem();
    // A dims edit in the host while the editor sits unchanged.
    s().updateSectionProfile(pid, { dims: { ...RHS.dims, d: 160 } });
    const changed = cloneData(s().model.sectionProfiles[pid]);
    const past = s().history.past.length;
    s().editSectionProfile(pid);
    const r = editorRings();
    expect(sectionRingsMatch({ outer: r.outer, holes: r.holes }, sectionProfileRings(changed)!)).toBe(true);
    s().closeItem();
    expect(s().model.sectionProfiles[pid]).toEqual(changed);
    expect(s().history.past.length).toBe(past);
  });

  it('two regions, or none, leave the profile untouched and say so', () => {
    start();
    const pid = s().addSectionProfile({ name: 'Box', ...RHS });
    const before = cloneData(s().model.sectionProfiles[pid]);

    s().editSectionProfile(pid);
    const two = cloneData(s().model);
    createFilledRegion(two, [[200, 0], [300, 0], [300, 100]], 'extra');
    useStore.setState({ model: two });
    s().closeItem();
    expect(s().model.sectionProfiles[pid]).toEqual(before);
    expect(s().notice).toContain(PROFILE_ONE_OUTLINE_NOTICE);

    useStore.setState({ notice: null });
    s().editSectionProfile(pid);
    // The editor kept the unwritten edit (two regions), so it was not reseeded.
    expect(Object.keys(s().model.filledRegions)).toHaveLength(2);
    const none = cloneData(s().model);
    none.filledRegions = {};
    useStore.setState({ model: none });
    s().closeItem();
    expect(s().model.sectionProfiles[pid]).toEqual(before);
    expect(s().notice).toContain(PROFILE_ONE_OUTLINE_NOTICE);
  });

  it('the Navigator row of a profile editor offers no Duplicate or Place into', () => {
    const base = { key: 'def:x', label: 'x', target: { t: 'definition' as const, id: 'x' } };
    const ids = (n: NavNode) => menuFor(n, { sheetOpen: false, host: emptyModel() }).map((i) => i.id);
    expect(ids(base as NavNode)).toContain('duplicate');
    const profile = ids({ ...base, profileEditor: true } as NavNode);
    expect(profile).not.toContain('duplicate');
    expect(profile).not.toContain('placeInto');
    expect(profile).toContain('delete');
  });

  it('the default profile is not opened, and no editor opens inside an editor', () => {
    start();
    expect(s().editSectionProfile('sp-default')).toBeNull();
    const pid = s().addSectionProfile({ name: 'Box', ...RHS });
    s().editSectionProfile(pid);
    const ed = s().activeSpaceId;
    expect(s().editSectionProfile(pid)).toBeNull();
    expect(s().activeSpaceId).toBe(ed);
  });
});
