/**
 * The batched solids of a model's 3D view, built headless the way Walls3D,
 * Extrusions3D and OpeningObjects3D register them (same bodies, same
 * placement matrices, same pick candidates), plus the two pick paths the
 * stage 1 tests compare:
 *
 * - the reference: one three Mesh per solid under its placement (the
 *   per-solid path before #105 batched them), raycast by three itself;
 * - the batched path: the SolidBatcher's face buckets, each mesh raycasting
 *   through its tree (`bucketRaycast`), as the 3D view does now.
 *
 * Edges are left out: picks read faces only. Used by tests/bucketPickScene.test.ts
 * and by the stage 1 probes.
 */
import * as THREE from 'three';
import {
  extrusionMeshes,
  isBooleanTarget,
  isOperator,
  pickCandidate3d,
  solidPlacements,
  wallMeshes,
  DEFAULT_MATERIAL_ID,
  type Pick3dContext,
  type SceneModel,
} from '@core/index';
import { buildSolidBody, type SolidBody } from '../../src/render/scene3d/solidBody';
import { openingItems3d } from '../../src/render/scene3d/openingParts3d';
import {
  SolidBatcher,
  placementMatrix,
  type BatchEntrySpec,
  type BatchPick,
  type FaceBucketOut,
  type InstBucketOut,
  type InstancingPolicy,
} from '../../src/render/scene3d/solidBatch';
import { bucketRaycast, instRaycast, type BucketIntersection } from '../../src/render/scene3d/bucketPick';

export const TOP_LEVEL: Pick3dContext = { activeGroupId: null, activeTerrainId: null, focusMemberId: null, lockedLayerIds: {} };

export interface SceneSolid {
  label: string;
  spec: BatchEntrySpec & { pick: BatchPick };
}

const look = (color: string) => ({ color, metalness: 0.05, roughness: 0.85, polygonOffset: true, castShadow: false, receiveShadow: false });

/** Every batched solid of `m`'s 3D view (no renovation filter, no hidden layers). */
export const sceneSolids = (m: SceneModel, ctx: Pick3dContext = TOP_LEVEL, smoothAngle = 30): SceneSolid[] => {
  const out: SceneSolid[] = [];
  const push = (label: string, body: SolidBody, color: string, matrix: THREE.Matrix4, pick: BatchPick) =>
    out.push({ label, spec: { geom: body.geom, face: look(color), edgePoints: null, edge: null, matrix, pick } });

  for (const [id, data] of Object.entries(wallMeshes(m))) {
    if (isBooleanTarget(m, id) || isOperator(m, id)) continue;
    const mat = m.materials[m.walls[id]?.materialId ?? DEFAULT_MATERIAL_ID];
    push(`wall:${id}`, buildSolidBody(data, smoothAngle), mat?.color ?? '#94a3b8', new THREE.Matrix4(), {
      candidate: pickCandidate3d(m, { kind: 'wall', id }, ctx),
    });
  }

  const meshes = extrusionMeshes(m);
  const bodies = new Map<string, SolidBody>();
  for (const p of solidPlacements(m)) {
    if (isBooleanTarget(m, p.extrusionId) || isOperator(m, p.extrusionId)) continue;
    const data = meshes[p.extrusionId];
    if (!data) continue;
    let body = bodies.get(p.extrusionId);
    if (!body) bodies.set(p.extrusionId, (body = buildSolidBody(data, smoothAngle)));
    const ex = m.extrusions[p.extrusionId];
    const mat = m.materials[ex?.materialId ?? DEFAULT_MATERIAL_ID];
    push(
      `extrusion:${p.groupId ?? 'top'}:${p.extrusionId}${p.copy ? `:${p.copy}` : ''}`,
      body,
      mat?.color ?? '#94a3b8',
      placementMatrix(p.position, [0, 0, p.rotation]),
      { candidate: pickCandidate3d(m, { kind: 'extrusion', id: p.extrusionId, groupId: p.groupId }, ctx) },
    );
  }

  const partBodies = new Map<unknown, SolidBody>();
  for (const item of openingItems3d(m, null, {})) {
    const candidate = pickCandidate3d(m, { kind: 'opening', id: item.id }, ctx);
    for (const part of item.parts) {
      let body = partBodies.get(part.mesh);
      if (!body) partBodies.set(part.mesh, (body = buildSolidBody(part.mesh, smoothAngle)));
      push(`opening:${item.id}:${part.key}`, body, part.color, placementMatrix(item.position, item.rotation, item.scale), { candidate });
    }
  }
  return out;
};

/** The reference: one DoubleSide mesh per solid, as SolidMesh drew it. */
export const referenceMeshes = (solids: readonly SceneSolid[]): THREE.Mesh[] => {
  const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  return solids.map((s) => {
    const mesh = new THREE.Mesh(s.spec.geom!, material);
    mesh.matrixAutoUpdate = false;
    mesh.matrix.copy(s.spec.matrix);
    mesh.matrixWorld.copy(s.spec.matrix);
    mesh.userData.solid = s;
    return mesh;
  });
};

/** The batched scene: a flushed batcher and one mesh per face bucket. `bvh`
 *  false leaves three's own linear raycast on the bucket meshes (the state #105 left). */
export const bucketMeshes = (
  solids: readonly SceneSolid[],
  bvh = true,
  instancing: InstancingPolicy | null = null,
): { batcher: SolidBatcher; buckets: FaceBucketOut[]; meshes: THREE.Mesh[]; insts: InstBucketOut[] } => {
  const batcher = new SolidBatcher({ instancing });
  solids.forEach((s) => batcher.set(s, s.spec));
  batcher.flush();
  const buckets = batcher.snapshot().filter((b): b is FaceBucketOut => b.kind === 'face');
  const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const meshes = buckets.map((b) => {
    const mesh = new THREE.Mesh(b.geometry, material);
    if (bvh) mesh.raycast = bucketRaycast(b);
    mesh.updateMatrixWorld();
    return mesh;
  });
  // Stage 16: the instanced classes, one mesh each raycasting its instances.
  const insts = batcher.snapshot().filter((b): b is InstBucketOut => b.kind === 'inst');
  for (const b of insts) {
    const mesh = new THREE.Mesh(b.geometry, material);
    mesh.raycast = instRaycast(b);
    mesh.updateMatrixWorld();
    meshes.push(mesh);
  }
  return { batcher, buckets, meshes, insts };
};

/** The pick both paths agree on: the solid's spec.pick object and the distance. */
export interface PickResult {
  pick: BatchPick | null;
  distance: number;
}

export const referencePick = (meshes: THREE.Object3D[], ray: THREE.Ray): PickResult | null => {
  const hit = new THREE.Raycaster(ray.origin, ray.direction).intersectObjects(meshes, false)[0];
  return hit ? { pick: (hit.object.userData.solid as SceneSolid).spec.pick, distance: hit.distance } : null;
};

/** Every solid the reference ray meets within `tol` of the nearest hit (ties of coplanar faces). */
export const referenceFront = (meshes: THREE.Object3D[], ray: THREE.Ray, tol: number): Set<BatchPick> => {
  const hits = new THREE.Raycaster(ray.origin, ray.direction).intersectObjects(meshes, false);
  const out = new Set<BatchPick>();
  if (!hits.length) return out;
  for (const h of hits) if (h.distance <= hits[0].distance + tol) out.add((h.object.userData.solid as SceneSolid).spec.pick);
  return out;
};

export const bucketPick = (meshes: THREE.Object3D[], ray: THREE.Ray): PickResult | null => {
  const hit = new THREE.Raycaster(ray.origin, ray.direction).intersectObjects(meshes, false)[0] as BucketIntersection | undefined;
  return hit ? { pick: hit.batchEntry?.spec.pick ?? null, distance: hit.distance } : null;
};

/** Seeded rays aimed at the solids from around and above the model. */
export const sceneRays = (solids: readonly SceneSolid[], count: number, seed = 7): THREE.Ray[] => {
  let s = seed >>> 0;
  const rnd = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
  const all = new THREE.Box3();
  const boxes = solids.map((x) => {
    const g = x.spec.geom!;
    if (!g.boundingBox) g.computeBoundingBox();
    const b = g.boundingBox!.clone().applyMatrix4(x.spec.matrix);
    all.union(b);
    return b;
  });
  const centre = all.getCenter(new THREE.Vector3());
  const radius = all.getSize(new THREE.Vector3()).length() * 0.75;
  const rays: THREE.Ray[] = [];
  for (let i = 0; i < count; i++) {
    const b = boxes[Math.floor(rnd() * boxes.length)];
    const target = new THREE.Vector3(
      b.min.x + (b.max.x - b.min.x) * rnd(),
      b.min.y + (b.max.y - b.min.y) * rnd(),
      b.min.z + (b.max.z - b.min.z) * rnd(),
    );
    // Directions over the upper hemisphere mostly (an orbit camera), some from below.
    const az = rnd() * Math.PI * 2;
    const el = (rnd() * 1.1 - 0.15) * (Math.PI / 2);
    const dir = new THREE.Vector3(Math.cos(el) * Math.cos(az), Math.cos(el) * Math.sin(az), Math.sin(el));
    const origin = centre.clone().addScaledVector(dir, radius);
    // Aim from that point through the target: the ray starts outside the model.
    const toTarget = target.clone().sub(origin).normalize();
    rays.push(new THREE.Ray(origin, toTarget));
  }
  return rays;
};
