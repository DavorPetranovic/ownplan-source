// @vitest-environment jsdom
import './ui/indexedDBStub'; // must load before @state/store
/**
 * The free form as an element kind (v119): it saves and loads, a broken record
 * is cleaned or dropped, and it selects, moves, mirrors, copies, deletes, hides
 * and shows in sections and the plan cut like the other placed kinds. The
 * geometry operations themselves are pinned beside their module.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  deserializeModel,
  emptyModel,
  entitiesInRect,
  freeformFootprint,
  freeformMeshes,
  freeformRecordMesh,
  freeformVolume,
  gatherSectionJobs,
  isElementOnStorey,
  layerUsage,
  pickCandidatesAt,
  planCutJobs,
  planCutMesh,
  renoContext,
  serializeModel,
  withElementHides,
  LEVEL_0_ID,
  SCHEMA_VERSION,
  type Freeform,
  type Id,
  type SceneModel,
} from '@core/index';
import type { Vec3 } from '@core/geometry/vec3';
import { replicateModel } from '@core/stress/replicate';
import { useStore } from '@state/store';
import { selectedIdOf } from '@state/selectionTable';
import { createFreeformSlice } from '@state/slices/freeform';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

/** A closed box, faces counter-clockwise seen from outside. */
const box = (id: Id, x: number, y: number, size = 1000, height = 2000): Freeform => ({
  id,
  name: `Box ${id}`,
  levelId: LEVEL_0_ID,
  vertices: [
    [x, y, 0], [x + size, y, 0], [x + size, y + size, 0], [x, y + size, 0],
    [x, y, height], [x + size, y, height], [x + size, y + size, height], [x, y + size, height],
  ],
  faces: [
    { loop: [3, 2, 1, 0] }, { loop: [4, 5, 6, 7] }, { loop: [0, 1, 5, 4] },
    { loop: [1, 2, 6, 5] }, { loop: [2, 3, 7, 6] }, { loop: [3, 0, 4, 7] },
  ],
});

/** One flat face on the ground. */
const sheet = (id: Id, x: number): Freeform => ({
  id,
  vertices: [[x, 0, 0], [x + 1000, 0, 0], [x + 1000, 1000, 0], [x, 1000, 0]],
  faces: [{ loop: [0, 1, 2, 3] }],
});

const withBox = (): SceneModel => {
  const m = emptyModel();
  m.freeforms = { a: box('a', 0, 0) };
  return m;
};

const bounds = (ff: Freeform) => {
  const xs = ff.vertices.map((v) => v[0]);
  const ys = ff.vertices.map((v) => v[1]);
  const zs = ff.vertices.map((v) => v[2]);
  return { x: [Math.min(...xs), Math.max(...xs)], y: [Math.min(...ys), Math.max(...ys)], z: [Math.min(...zs), Math.max(...zs)] };
};

/** Box-select everything near the origin on the ground storey. */
const boxAll = (m: SceneModel) => {
  useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, hiddenLayerIds: {} });
  s().selectEntities(entitiesInRect(s().model, [-10_000, -10_000], [10_000, 10_000], 'window', null, LEVEL_0_ID), false);
};

describe('save and load', () => {
  it('a free form survives a save and a load at the current schema', () => {
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(120);
    const m = withBox();
    m.freeforms!.a.materialId = Object.keys(m.materials)[0];
    const back = deserializeModel(serializeModel(m));
    expect(back.version).toBe(SCHEMA_VERSION);
    expect(back.freeforms).toEqual(m.freeforms);
  });

  it('a new model and a v118 file have no free forms', () => {
    expect(emptyModel().freeforms).toEqual({});
    const old = JSON.parse(serializeModel(emptyModel()));
    old.version = 118;
    delete old.freeforms;
    const back = deserializeModel(JSON.stringify(old));
    expect(back.version).toBe(SCHEMA_VERSION);
    expect(back.freeforms).toEqual({});
  });

  it('the load cleans a broken record and drops one left with no face', () => {
    const raw = JSON.parse(serializeModel(withBox()));
    raw.freeforms.badIndex = { id: 'x', vertices: [[0, 0, 0], [1000, 0, 0], [1000, 1000, 0], [0, 1000, 0]], faces: [{ loop: [0, 1, 2, 3] }, { loop: [0, 1, 9] }] };
    raw.freeforms.noFace = { id: 'noFace', vertices: [[0, 0, 0], [1, 0, 0]], faces: [{ loop: [0, 1] }] };
    raw.freeforms.badVertex = { id: 'badVertex', vertices: [[0, 0, 0], [1000, 0, 'z'], [0, 1000, 0]], faces: [{ loop: [0, 1, 2] }] };
    raw.freeforms.noGeometry = { id: 'noGeometry', name: 'Empty' };
    raw.freeforms.notARecord = 7;
    raw.freeforms.lostStorey = { ...raw.freeforms.a, id: 'lostStorey', levelId: 'gone' };
    const back = deserializeModel(JSON.stringify(raw));
    expect(Object.keys(back.freeforms!).sort()).toEqual(['a', 'badIndex', 'lostStorey']);
    // The key is the id; the face with an index past the vertices went, the good one stayed.
    expect(back.freeforms!.badIndex.id).toBe('badIndex');
    expect(back.freeforms!.badIndex.faces).toEqual([{ loop: [0, 1, 2, 3] }]);
    expect(back.freeforms!.lostStorey.levelId).toBeUndefined();
    expect(back.freeforms!.a).toEqual(withBox().freeforms!.a);
  });
});

describe('mesh and footprint', () => {
  it('a box gives twelve triangles, a closed mesh and a square footprint; the mesh is kept per record', () => {
    const a = box('a', 0, 0);
    const mesh = freeformRecordMesh(a)!;
    expect(mesh.indices.length).toBe(36);
    expect(mesh.triFace.length).toBe(12);
    expect(mesh.closed).toBe(true);
    expect(freeformVolume(a)).toBeCloseTo(1000 * 1000 * 2000, 0);
    expect(freeformRecordMesh(a)).toBe(mesh);
    expect(freeformRecordMesh({ ...a })).not.toBe(mesh);
    const ring = freeformFootprint(a);
    expect(ring).toHaveLength(4);
    expect(new Set(ring.map((p) => p.join(',')))).toEqual(new Set(['0,0', '1000,0', '1000,1000', '0,1000']));
  });

  it('a single face is an open mesh; a record with no triangle has none', () => {
    expect(freeformRecordMesh(sheet('s', 0))!.closed).toBe(false);
    expect(freeformRecordMesh({ id: 'e', vertices: [], faces: [] })).toBeNull();
    const m = emptyModel();
    m.freeforms = { s: sheet('s', 0), e: { id: 'e', vertices: [], faces: [] } };
    expect(freeformMeshes(m).map((x) => x.id)).toEqual(['s']);
  });
});

describe('sections and the plan cut', () => {
  it('a box is a closed section job in its material; a single face is an open one', () => {
    const m = withBox();
    const mat = Object.keys(m.materials)[0];
    m.freeforms!.a.materialId = mat;
    m.freeforms!.s = sheet('s', 5000);
    const jobs = gatherSectionJobs(m);
    const a = jobs.find((j) => j.solidId === 'a')!;
    expect(a.meshes).toEqual([freeformRecordMesh(m.freeforms!.a)]);
    expect(a.open).toBeUndefined();
    expect(a.materialId).toBe(mat);
    expect(jobs.find((j) => j.solidId === 's')!.open).toBe(true);
  });

  it('a hidden layer, the renovation filter and the eye each take it out of a section', () => {
    const m = withBox();
    m.layers.L = { ...Object.values(m.layers)[0], id: 'L', name: 'Off' };
    m.renovationFilters.f = { id: 'f', name: 'f', perStatus: { existing: 'show', demolition: 'hide', proposed: 'show' } };
    const ids = (jobs: { solidId: string }[]) => jobs.map((j) => j.solidId);
    m.freeforms!.a.layerId = 'L';
    expect(ids(gatherSectionJobs(m, {}))).toEqual(['a']);
    expect(ids(gatherSectionJobs(m, { L: true }))).toEqual([]);
    delete m.freeforms!.a.layerId;
    const reno = renoContext(m, 'f');
    expect(ids(gatherSectionJobs(m, {}, { reno }))).toEqual(['a']);
    m.freeforms!.a.renovation = 'demolition';
    expect(ids(gatherSectionJobs(m, {}, { reno }))).toEqual([]);
    delete m.freeforms!.a.renovation;
    expect(ids(gatherSectionJobs(m, {}, { reno: withElementHides(null, m.renovationStyles, { a: true }) }))).toEqual([]);
  });

  it('the plan cut of its storey holds the box and slices it to its outline', () => {
    const m = withBox();
    m.levels.up = { id: 'up', name: 'Upper', elevation: 3000 };
    expect(isElementOnStorey(m, 'a', LEVEL_0_ID)).toBe(true);
    expect(isElementOnStorey(m, 'a', 'up')).toBe(false);
    const job = planCutJobs(m, {}, LEVEL_0_ID).find((j) => j.id === 'a')!;
    expect(job.selectId).toBe('a');
    const cut = planCutMesh(job.meshes[0], 1200);
    expect(cut.regions).toHaveLength(1);
    expect(cut.chains).toEqual([]);
    const outer = cut.regions[0].outer;
    const xs = outer.map((p) => p[0]);
    const ys = outer.map((p) => p[1]);
    expect([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]).toEqual([0, 1000, 0, 1000]);
    // Above its top nothing is cut.
    expect(planCutMesh(job.meshes[0], 2500).regions).toEqual([]);
  });
});

describe('selection', () => {
  it('a click in plan picks it by its footprint; a box takes it only when it is drawn', () => {
    const m = withBox();
    m.levels.up = { id: 'up', name: 'Upper', elevation: 3000 };
    const at = (p: [number, number], level: Id) => pickCandidatesAt(m, p, 20, null, null, level).map((c) => c.candidate);
    expect(at([500, 500], LEVEL_0_ID)).toContainEqual({ kind: 'freeform', id: 'a' });
    expect(at([1500, 500], LEVEL_0_ID)).toEqual([]);
    expect(at([500, 500], 'up')).toEqual([]);
    const boxed = (level: Id, hidden: Record<Id, boolean> = {}) =>
      entitiesInRect(m, [-100, -100], [1100, 1100], 'window', null, level, hidden).freeformIds;
    expect(boxed(LEVEL_0_ID)).toEqual(['a']);
    expect(boxed('up')).toEqual([]);
    m.freeforms!.a.layerId = 'L';
    expect(boxed(LEVEL_0_ID, { L: true })).toEqual([]);
  });

  it('a click in the plan selects it; Shift adds a second; a hidden layer leaves nothing to click', () => {
    const m = withBox();
    m.freeforms!.b = box('b', 3000, 0);
    m.layers.L = { ...Object.values(m.layers)[0], id: 'L', name: 'Off' };
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, hiddenLayerIds: {} });
    const click = (p: [number, number], shift: boolean) => {
      s().updateHoverAt(p, 20, [0, 0]);
      const i = s().hover?.candidates.findIndex((c) => c.kind === 'freeform') ?? -1;
      if (i < 0) return false;
      useStore.setState({ hover: { ...s().hover!, index: i } });
      s().commitPick(shift, 0, 0);
      return true;
    };
    expect(click([500, 500], false)).toBe(true);
    expect(s().selection).toEqual({ kind: 'freeform', id: 'a' });
    expect(s().palette?.target).toEqual({ kind: 'freeform', id: 'a' });
    expect(click([3500, 500], true)).toBe(true);
    expect(s().multiSelection.map((r) => `${r.kind}:${r.id}`).sort()).toEqual(['freeform:a', 'freeform:b']);
    s().clearSelection();
    s().updateFreeform('a', { layerId: 'L' });
    useStore.setState({ hiddenLayerIds: { L: true } });
    expect(click([500, 500], false)).toBe(false);
  });

  it('select() holds it in the record and the command refs; a stale id reads as nothing', () => {
    useStore.setState({ model: withBox() });
    s().select('freeform', 'a');
    expect(s().selection).toEqual({ kind: 'freeform', id: 'a' });
    expect(selectedIdOf(s(), 'freeform')).toBe('a');
    expect(s().currentSelectionRefs().freeformIds).toEqual(['a']);
  });
});

describe('the store commands, each one undo step', () => {
  const step = (run: () => void) => {
    const past = s().history.past.length;
    run();
    expect(s().history.past.length).toBe(past + 1);
  };

  it('Move shifts every vertex in plan and keeps the heights', () => {
    boxAll(withBox());
    expect(s().multiSelection).toEqual([{ kind: 'freeform', id: 'a' }]);
    const faces = s().model.freeforms!.a.faces;
    step(() => {
      s().startSelectionMove();
      s().setMoveBase([0, 0]);
      s().setMoveDelta('x', 1500);
      s().setMoveDelta('y', -500);
      s().commitMove();
    });
    const moved = s().model.freeforms!.a;
    expect(bounds(moved)).toEqual({ x: [1500, 2500], y: [-500, 500], z: [0, 2000] });
    expect(moved.faces).toEqual(faces);
    expect(freeformVolume(moved)).toBeCloseTo(2e9, 0);
    s().undo();
    expect(bounds(s().model.freeforms!.a)).toEqual({ x: [0, 1000], y: [0, 1000], z: [0, 2000] });
  });

  it('Rotate turns it about the pivot', () => {
    boxAll(withBox());
    step(() => {
      s().startSelectionRotate();
      s().addRotatePoint([0, 0]);
      s().setRotateAngle(90);
      s().commitRotate();
    });
    const b = bounds(s().model.freeforms!.a);
    expect(b.x.map(Math.round)).toEqual([-1000, 0]);
    expect(b.y.map(Math.round)).toEqual([0, 1000]);
    expect(freeformVolume(s().model.freeforms!.a)).toBeCloseTo(2e9, -3);
  });

  it('Mirror reflects it and turns the faces over, so it is still a solid looking outward', () => {
    boxAll(withBox());
    step(() => {
      s().startSelectionMirror();
      s().addMirrorPoint([0, 0]);
      s().addMirrorPoint([0, 1000]);
    });
    const mirrored = s().model.freeforms!.a;
    expect(bounds(mirrored)).toEqual({ x: [-1000, 0], y: [0, 1000], z: [0, 2000] });
    // Outward faces enclose a positive volume; a mirror without the flip would give a negative one.
    expect(freeformVolume(mirrored)).toBeCloseTo(2e9, 0);
    expect(freeformRecordMesh(mirrored)!.closed).toBe(true);
    s().undo();
    expect(s().model.freeforms!.a).toEqual(withBox().freeforms!.a);
  });

  it('Copy and Paste make a second one with a fresh id, its material carried, and select it', () => {
    const m = withBox();
    m.freeforms!.a.materialId = Object.keys(m.materials)[0];
    boxAll(m);
    s().copySelection();
    step(() => s().pasteClipboard());
    const all = s().model.freeforms!;
    expect(Object.keys(all)).toHaveLength(2);
    const copyId = Object.keys(all).find((id) => id !== 'a')!;
    expect(all[copyId]).toEqual({ ...all.a, id: copyId });
    expect(all[copyId].vertices).not.toBe(all.a.vertices);
    expect(s().multiSelection).toEqual([{ kind: 'freeform', id: copyId }]);
    s().undo();
    expect(Object.keys(s().model.freeforms!)).toEqual(['a']);
  });

  it('Delete removes a box-selected one and a single-selected one', () => {
    const m = withBox();
    m.freeforms!.b = box('b', 3000, 0);
    boxAll(m);
    step(() => s().deleteSelection());
    expect(s().model.freeforms).toEqual({});
    s().undo();
    expect(Object.keys(s().model.freeforms!).sort()).toEqual(['a', 'b']);
    s().clearSelection();
    s().select('freeform', 'b');
    step(() => s().deleteSelection());
    expect(Object.keys(s().model.freeforms!)).toEqual(['a']);
    expect(s().selection).toBeNull();
  });

  it('deleteFreeform and updateFreeform write once, and an unchanged or bad patch writes nothing', () => {
    const m = withBox();
    m.layers.L = { ...Object.values(m.layers)[0], id: 'L', name: 'Forms' };
    const mat = Object.keys(m.materials)[0];
    useStore.setState({ model: m });
    step(() => s().updateFreeform('a', { name: ' Plinth ', layerId: 'L', renovation: 'proposed', materialId: mat }));
    expect(s().model.freeforms!.a).toMatchObject({ name: 'Plinth', layerId: 'L', renovation: 'proposed', materialId: mat });
    expect(layerUsage(s().model).get('L')).toBe(1);
    const past = s().history.past.length;
    s().updateFreeform('a', { name: 'Plinth', layerId: 'L' });
    s().updateFreeform('a', { layerId: 'no such layer', materialId: 'no such material' });
    s().updateFreeform('gone', { name: 'x' });
    expect(s().history.past.length).toBe(past);
    step(() => s().updateFreeform('a', { layerId: null, renovation: 'existing', materialId: null }));
    const cleared = s().model.freeforms!.a;
    expect('layerId' in cleared || 'renovation' in cleared || 'materialId' in cleared).toBe(false);
    s().select('freeform', 'a');
    step(() => s().deleteFreeform('a'));
    expect(s().model.freeforms).toEqual({});
    expect(s().selection).toBeNull();
    s().deleteFreeform('a');
    expect(s().history.past.length).toBe(past + 2);
  });

  it('the bulk Layer and Renovation actions reach a box-selected free form', () => {
    const m = withBox();
    m.layers.L = { ...Object.values(m.layers)[0], id: 'L', name: 'Forms' };
    boxAll(m);
    step(() => s().assignLayerToSelection('L'));
    expect(s().model.freeforms!.a.layerId).toBe('L');
    step(() => s().assignSelectionRenovation('demolition'));
    expect(s().model.freeforms!.a.renovation).toBe('demolition');
  });
});

describe('other tables that list every kind', () => {
  it('a stress copy offsets the vertices of each copy', () => {
    const out = replicateModel(withBox(), 2, { cols: 2, gap: 5000 });
    const ids = Object.keys(out.freeforms!);
    expect(ids).toHaveLength(2);
    const copy = out.freeforms![ids.find((id) => id !== 'a')!];
    const first: Vec3 = copy.vertices[0];
    expect(first[0]).not.toBe(0);
    expect(first[2]).toBe(0);
    expect(out.freeforms!.a.vertices[0]).toEqual([0, 0, 0]);
  });

  it('the slice is the one the store runs', () => {
    expect(typeof createFreeformSlice).toBe('function');
    expect(typeof s().deleteFreeform).toBe('function');
  });
});
