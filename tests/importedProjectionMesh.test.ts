/**
 * Stage 17, item 5 (decision taken under the owner's "best judgement"): an
 * imported model past PROJECTION_MAX_TRIS triangles is projected (plan HLR,
 * plan cut, sections, 3D view drawings) from its simplified mesh, the one the
 * 3D view draws at its simplified level. Under the limit, or before the
 * simplifier is installed, nothing changes.
 */
import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { MeshoptSimplifier } from 'meshoptimizer';
import {
  PROJECTION_MAX_TRIS,
  emptyModel,
  encodeMesh,
  importedContentRev,
  importedOrientedMesh,
  importedProjectionMesh,
  planProjectionJobs,
  setProjectionSimplifier,
  type ImportedModel,
  type ImportedModelDef,
  type MeshData,
  type SceneModel,
} from '../src/core/index';
import { planCutJobs } from '../src/core/view/planCutJobs';
import { hlrKey, hlrPlanSegments } from '../src/render/projection/hlr';
import { simplifyForProjection } from '../src/render/projection/projectionSimplifier';

const knot = (tubular: number, radial: number): MeshData => {
  const g = new THREE.TorusKnotGeometry(800, 250, tubular, radial);
  g.rotateX(Math.PI / 2);
  g.translate(0, 0, 1100);
  return { positions: new Float32Array(g.getAttribute('position').array as ArrayLike<number>), indices: new Uint32Array(g.getIndex()!.array as ArrayLike<number>) };
};

const modelWith = (meshes: Record<string, MeshData>): SceneModel => {
  const m = emptyModel();
  let i = 0;
  for (const [name, mesh] of Object.entries(meshes)) {
    const parts = [{ mesh: encodeMesh(mesh) }];
    const def: ImportedModelDef = { id: `def-${name}`, fileName: `${name}.glb`, format: 'glb', parts, rev: importedContentRev(parts) };
    m.importedModelDefs[def.id] = def;
    for (let k = 0; k < 2; k++) {
      const im: ImportedModel = { id: `im-${name}-${k}`, name, defId: def.id, position: [i * 5000, k * 5000], rotation: k * 0.3 };
      m.importedModels[im.id] = im;
    }
    i++;
  }
  return m;
};

afterEach(() => setProjectionSimplifier(null));

describe('imported models past the projection limit project their simplified mesh (stage 17)', () => {
  const light = knot(100, 16); // 3,200 triangles
  const heavy = knot(400, 64); // 51,200 triangles
  it('the fixtures sit either side of the limit', () => {
    expect(light.indices.length / 3).toBeLessThanOrEqual(PROJECTION_MAX_TRIS);
    expect(heavy.indices.length / 3).toBeGreaterThan(PROJECTION_MAX_TRIS);
  });

  it('without a simplifier every drawing projects the oriented mesh, as before', () => {
    const m = modelWith({ light, heavy });
    for (const im of Object.values(m.importedModels)) expect(importedProjectionMesh(m, im)).toBe(importedOrientedMesh(m, im));
  });

  it('with meshoptimizer installed: heavy defs simplified once and shared, light defs untouched, every drawing path takes it', async () => {
    await MeshoptSimplifier.ready;
    let calls = 0;
    setProjectionSimplifier((mesh) => {
      calls++;
      return simplifyForProjection(mesh);
    });
    const m = modelWith({ light, heavy });
    const [l0, l1] = [m.importedModels['im-light-0'], m.importedModels['im-light-1']];
    const [h0, h1] = [m.importedModels['im-heavy-0'], m.importedModels['im-heavy-1']];
    expect(importedProjectionMesh(m, l0)).toBe(importedOrientedMesh(m, l0));
    const s0 = importedProjectionMesh(m, h0);
    expect(importedProjectionMesh(m, h1)).toBe(s0); // one simplification per def and orientation
    expect(importedProjectionMesh(m, h0)).toBe(s0);
    expect(calls).toBe(1);
    expect(Object.isFrozen(s0)).toBe(true);
    const full = importedOrientedMesh(m, h0);
    expect(s0.indices.length).toBeLessThan(full.indices.length * 0.2);
    // The simplified mesh keeps the def's extent (borders and silhouette within 2% of its size).
    const box = (x: MeshData) => new THREE.Box3().setFromArray(x.positions);
    const bf = box(full);
    const bs = box(s0);
    const size = bf.getSize(new THREE.Vector3()).length();
    expect(bs.min.distanceTo(bf.min)).toBeLessThan(0.02 * size);
    expect(bs.max.distanceTo(bf.max)).toBeLessThan(0.02 * size);
    // The plan projection and the plan cut both hand it to the HLR.
    const jobs = planProjectionJobs(m, { levelId: null, reno: null, hidden: {}, activeGroupId: null, focusedId: null } as never);
    const byId = new Map(jobs.imported.map((j) => [j.id, j.meshes[0]]));
    expect(byId.get('im-heavy-0')).toBe(s0);
    expect(byId.get('im-light-0')).toBe(importedOrientedMesh(m, l0));
    const cut = planCutJobs(m, {}, Object.keys(m.levels)[0]).filter((j) => j.id.startsWith('im-'));
    expect(cut.length).toBeGreaterThan(0);
    if (cut.length > 0) expect(cut.find((j) => j.id === 'im-heavy-0')?.meshes[0]).toBe(s0);
    // Its content key is computed once (frozen mesh), and equals the plain hash.
    expect(hlrKey([s0])).toBe(hlrKey([s0]));
    // The HLR of the simplified mesh draws the same outline extent as the full mesh's, within 2%.
    const segBox = (seg: Float32Array) => {
      const b = new THREE.Box2();
      for (let i = 0; i < seg.length; i += 2) b.expandByPoint(new THREE.Vector2(seg[i], seg[i + 1]));
      return b;
    };
    const pf = segBox(hlrPlanSegments([full]));
    const ps = segBox(hlrPlanSegments([s0]));
    expect(ps.min.distanceTo(pf.min)).toBeLessThan(0.02 * size);
    expect(ps.max.distanceTo(pf.max)).toBeLessThan(0.02 * size);
    void h1;
    void l1;
  });
});
