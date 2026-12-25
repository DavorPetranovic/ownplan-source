/**
 * Per-element 3D derive (incremental scale stage 7, core/mesh/elementMeshCache.ts):
 * recorded signatures checked by the read recorder, signature completeness,
 * value semantics, and equality with the whole-model core functions.
 */
import { describe, expect, it } from 'vitest';
import {
  buildExtrusionMesh,
  buildExtrusionMeshFrom,
  buildWallMesh,
  buildWallMeshFrom,
  extrusionMeshInputs,
  extrusionMeshes,
  wallMeshInputs,
  wallMeshes,
  type SceneModel,
} from '@core/index';
import { ElementMeshCache, extrusionSignature, sameValue, wallSignature } from '@core/mesh/elementMeshCache';
import { emptyReadSet, readsMissingFrom, recordReads } from '@core/deps/readRecorder';
import { generateStressProject } from '@state/stress/catalog';
import { withRecorderInputs } from './helpers/recorderFixture';
import { withHoleSlabs } from './helpers/holeSlabs';

let fixture: SceneModel | null = null;
/**
 * Medium with wall types, roof-trimmed walls and height parameters (the stage 3
 * recorder fixture), plus three slabs with a hole (stage 7 review fix).
 */
const model = () => (fixture ??= withHoleSlabs(withRecorderInputs(generateStressProject('medium', 1))).model);
const holedIds = (m: SceneModel) => Object.values(m.extrusions).filter((e) => (e.holeProfileIds ?? []).length > 0).map((e) => e.id);

/**
 * The profile and edge records an extrusion signature lists, found by
 * identity in the model: what the signature itself claims the builder reads.
 */
const signatureRecords = (m: SceneModel, sig: readonly unknown[]) => {
  const profiles = new Set<string>();
  const edges = new Set<string>();
  for (const v of sig) {
    if (!v || typeof v !== 'object' || !('id' in v)) continue;
    const id = (v as { id: string }).id;
    if (m.profiles[id] === v) profiles.add(id);
    if (m.edges[id] === v) edges.add(id);
  }
  return { profiles, edges };
};

describe('sameValue', () => {
  it('compares primitives bit-exactly, arrays, typed arrays and plain objects by value, anything else by identity', () => {
    expect(sameValue(0, -0)).toBe(false);
    expect(sameValue(NaN, NaN)).toBe(true);
    expect(sameValue([1, [2, 3]], [1, [2, 3]])).toBe(true);
    expect(sameValue([1, [2, 3]], [1, [2, 4]])).toBe(false);
    expect(sameValue({ a: 1, b: [1] }, { b: [1], a: 1 })).toBe(true);
    expect(sameValue({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(sameValue(new Float32Array([1, 2]), new Float32Array([1, 2]))).toBe(true);
    expect(sameValue(new Float32Array([1, 2]), new Float64Array([1, 2]))).toBe(false);
    expect(sameValue(new Float32Array([1, 2]), [1, 2])).toBe(false);
    class Thing {
      v = 1;
    }
    const t = new Thing();
    expect(sameValue(t, t)).toBe(true);
    expect(sameValue(new Thing(), new Thing())).toBe(false);
    expect(sameValue(undefined, null)).toBe(false);
  });
});

describe('element mesh signatures', () => {
  it('cover every input the builders take', () => {
    const m = model();
    const w = wallSignature(m, Object.keys(m.walls)[0])!;
    for (const [k, v] of Object.entries(w.inputs)) {
      const covered = Array.isArray(v) ? v.every((x) => w.sig.includes(x)) || w.sig.includes(v) : w.sig.includes(v);
      expect(covered, `wall input ${k}`).toBe(true);
    }
    for (const id of Object.keys(m.extrusions)) {
      const x = extrusionSignature(m, id)!;
      for (const [k, v] of Object.entries(x.inputs)) expect(x.sig.includes(v), `${id} extrusion input ${k}`).toBe(true);
    }
  });

  it('read recorder: a wall body reads nothing through the model, an extrusion body only its profiles and their edges', () => {
    const m = model();
    let walls = 0;
    for (const id of Object.keys(m.walls)) {
      const inputs = wallMeshInputs(m, id)!;
      const { result, reads } = recordReads(m, () => buildWallMeshFrom(inputs));
      if (result) walls++;
      expect([...reads.fields], id).toEqual([]);
    }
    expect(walls).toBe(Object.keys(m.walls).length);
    // The fixture trims walls to the roof: the roof input is exercised.
    expect(Object.keys(m.walls).some((id) => wallMeshInputs(m, id)!.roofTop !== null)).toBe(true);
    let solids = 0;
    let wells = 0;
    for (const ex of Object.values(m.extrusions)) {
      const inputs = extrusionMeshInputs(m, ex);
      if (inputs.wells.length) wells++;
      const { result, reads } = recordReads(m, (mm) => buildExtrusionMeshFrom(mm, inputs));
      if (result) solids++;
      // Review fix: the declared set is what the signature lists, so a record
      // the builder reads and the signature leaves out fails here.
      const listed = signatureRecords(m, extrusionSignature(m, ex.id)!.sig);
      const declared = emptyReadSet();
      declared.fields.add('profiles');
      declared.fields.add('edges');
      declared.records.set('profiles', listed.profiles);
      declared.records.set('edges', listed.edges);
      expect(readsMissingFrom(reads, declared), ex.id).toEqual([]);
    }
    expect(solids).toBeGreaterThan(150);
    expect(wells, 'some slab is cut by a stair').toBeGreaterThan(0);
    expect(holedIds(m).length, 'some slab has a hole').toBe(3);
  });

  it('a hole-only edit rebuilds the slab (the signature lists the hole profile and its edges)', () => {
    const m = model();
    const c = new ElementMeshCache();
    c.extrusionMeshes(m);
    for (const id of holedIds(m)) {
      const hole = m.extrusions[id].holeProfileIds![0];
      const edges = { ...m.edges };
      for (const eid of m.profiles[hole].edgeIds) {
        const e = edges[eid];
        edges[eid] = { ...e, start: [e.start[0] + 40, e.start[1]], end: [e.end[0] + 40, e.end[1]] };
      }
      const moved: SceneModel = { ...m, edges };
      const want = Array.from(buildExtrusionMesh(moved, moved.extrusions[id])!.positions);
      expect(want, 'the hole moved').not.toEqual(Array.from(buildExtrusionMesh(m, m.extrusions[id])!.positions));
      expect(Array.from(c.extrusionMesh(moved, id)!.positions), id).toEqual(want);
    }
  });

  it('the cache returns what the core builds, whole-model and per element, once per model object', () => {
    const m = model();
    const c = new ElementMeshCache();
    const w = c.wallMeshes(m);
    expect(c.wallMeshes(m)).toBe(w);
    expect(Object.keys(w)).toEqual(Object.keys(wallMeshes(m)));
    for (const [id, data] of Object.entries(wallMeshes(m))) {
      expect(Array.from(w[id].positions), id).toEqual(Array.from(data.positions));
      expect(Array.from(w[id].indices), id).toEqual(Array.from(data.indices));
      expect(buildWallMesh(m, id)?.positions.length).toBe(data.positions.length);
    }
    const x = c.extrusionMeshes(m);
    expect(Object.keys(x)).toEqual(Object.keys(extrusionMeshes(m)));
    for (const ex of Object.values(m.extrusions)) {
      const data = buildExtrusionMesh(m, ex);
      if (!data) continue;
      expect(Array.from(x[ex.id].positions), ex.id).toEqual(Array.from(data.positions));
    }
    // A new model object with the same records hits every element.
    const before = { ...c.stats };
    c.wallMeshes({ ...m });
    c.extrusionMeshes({ ...m });
    expect(c.stats.wallBuilds).toBe(before.wallBuilds);
    expect(c.stats.extrusionBuilds).toBe(before.extrusionBuilds);
  });

  it('an edit rebuilds the elements whose inputs changed; going back to an earlier value rebuilds it again, never a stale body', () => {
    const m = model();
    const c = new ElementMeshCache();
    c.extrusionMeshes(m);
    const id = Object.keys(m.extrusions).find((k) => !m.extrusions[k].heightParameterId && !m.extrusions[k].variables)!;
    const ex = m.extrusions[id];
    const taller: SceneModel = { ...m, extrusions: { ...m.extrusions, [id]: { ...ex, height: ex.height + 100 } } };
    const builds = c.stats.extrusionBuilds;
    const t = c.extrusionMeshes(taller);
    expect(c.stats.extrusionBuilds).toBe(builds + 1);
    expect(Array.from(t[id].positions)).toEqual(Array.from(buildExtrusionMesh(taller, taller.extrusions[id])!.positions));
    // Undo: the old record again (by identity): a rebuild equal to the original.
    const back = c.extrusionMeshes({ ...m });
    expect(c.stats.extrusionBuilds).toBe(builds + 2);
    expect(Array.from(back[id].positions)).toEqual(Array.from(buildExtrusionMesh(m, ex)!.positions));
    // A data-equal copy of the record keeps the body (value, not identity).
    const copy: SceneModel = { ...m, extrusions: { ...m.extrusions, [id]: structuredClone(ex) } };
    expect(c.extrusionMeshes(copy)[id]).toBe(back[id]);
  });
});
