/**
 * The planar face under a ray on anything the 3D scene draws: what the Free
 * form tool highlights at "pick a plane" and where it takes snap vertices from.
 * Plain three objects, no React (tested headless).
 *
 * It does not use the canvas events' raycast: a ghost answers no ray there
 * (`setGhostRaycast`, a ghost bucket's `noRaycast`), a solid outside the open
 * context answers but selects nothing, and a merged bucket hides some of its
 * solids in its palette. Here every visible face mesh is asked by three's own
 * prototype raycast (so a per-object override does not count), and the merged
 * buckets through their trees with the palette flags of what they draw
 * (`bucketPick.ts`). Lines, the tool's own overlay and helper quads
 * (`userData.freeformOverlay`), unseen meshes and fully transparent pick
 * surfaces are skipped.
 *
 * A mesh that draws its own faces and is large (a terrain, an imported model
 * at full detail) is asked through a tree of its triangles, built on its first
 * ray and kept with its geometry (`plainBvh`), for the ray and for the
 * triangles near the hit face's plane: three's own raycast and the face flood
 * would read every triangle of it on each pointer move.
 *
 * The face is the coplanar, edge-connected set of triangles around the hit
 * triangle (`core/freeform/planePick.ts`), in world space: a mesh's world
 * matrix and an instance's matrix are applied.
 *
 * The snap vertices are every vertex the scene draws near the cursor on
 * screen, covered by a face or in the open (`verticesNearCursor`).
 */
import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { coplanarFace, planeFacing, type CoplanarFace, type TriangleSource } from '@core/freeform';
import type { Vec3 } from '@core/geometry/vec3';
import { bucketBvh, instBoxTree, raycastFaceBucketDrawn, raycastInstBucket, vertexDrawn, type DrawnFlags } from './bucketPick';
import { isSolidFace, shown } from './frontFace';
import { FLAG_GHOST, FLAG_SHOWN, type FaceBucketOut, type InstBucketOut } from './solidBatch';

/** A face of the scene under a ray. */
export interface SceneFaceHit {
  /** Along the ray, world mm. */
  distance: number;
  point: Vec3;
  /** The planar face around the hit triangle; its plane looks at the ray's origin. */
  face: CoplanarFace;
}

type Bucket = FaceBucketOut | InstBucketOut;

/** A mesh the scene draws, with the bucket it draws for (if any) and which of the bucket's solids it shows. */
interface Drawable {
  mesh: THREE.Mesh;
  bucket: Bucket | null;
  drawn: DrawnFlags;
}

const materialDrawn = (material: THREE.Material | THREE.Material[] | undefined): boolean => {
  const one = (m: THREE.Material | undefined): boolean => !!m && m.visible !== false && !(m.transparent && m.opacity <= 0);
  return Array.isArray(material) ? material.some(one) : one(material);
};

/** Every face mesh the scene draws now. The two meshes of one bucket (its shown and its ghost pass) count once. */
export const sceneDrawables = (scene: THREE.Object3D): Drawable[] => {
  const out: Drawable[] = [];
  const byBucket = new Map<Bucket, Drawable>();
  scene.traverse((o) => {
    if (!isSolidFace(o) || o.userData.freeformOverlay || !shown(o)) return;
    const mesh = o as THREE.Mesh;
    if (!materialDrawn(mesh.material)) return;
    const bucket = (o.userData.bucketOut as Bucket | undefined) ?? null;
    if (!bucket || (bucket.kind !== 'face' && bucket.kind !== 'inst')) {
      out.push({ mesh, bucket: null, drawn: { shown: true, ghost: false } });
      return;
    }
    let d = byBucket.get(bucket);
    if (!d) {
      d = { mesh, bucket, drawn: { shown: false, ghost: false } };
      byBucket.set(bucket, d);
      out.push(d);
    }
    if (o.userData.batch === 'ghost') d.drawn.ghost = true;
    else d.drawn.shown = true;
  });
  return out;
};

interface RawHit {
  drawable: Drawable;
  distance: number;
  point: THREE.Vector3;
  triangle: number;
  instance: number | null;
}

const _inverse = new THREE.Matrix4();
const _local = new THREE.Ray();
const _sphere = new THREE.Sphere();
const _matrix = new THREE.Matrix4();
const _instance = new THREE.Matrix4();
const _center = new THREE.Vector3();
const _half = new THREE.Vector3();

/** A mesh that draws its own faces is asked through a tree from this many triangles on. */
export const PLAIN_BVH_TRIANGLES = 20000;

/** Count of trees built for plain meshes, for tests. */
export const plainBvhStats = { built: 0 };

const plainTrees = new WeakMap<THREE.BufferGeometry, { stamp: string; bvh: MeshBVH | null }>();

/** How many indices (or vertices) of a geometry are drawn as triangles, from the first. */
const drawnCount = (g: THREE.BufferGeometry, pos: { count: number }): number => {
  const all = g.index ? g.index.count : pos.count;
  // A draw range from the start limits the triangles; one that starts later is read whole.
  return g.drawRange.start === 0 ? Math.min(all, g.drawRange.count) : all;
};

/** Changes when the triangles a geometry draws do: a new geometry object, rewritten positions or indices, another draw range. */
const geometryStamp = (g: THREE.BufferGeometry, pos: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): string => {
  const version = (pos as THREE.InterleavedBufferAttribute).data?.version ?? (pos as THREE.BufferAttribute).version ?? 0;
  return `${g.uuid}:${version}:${g.index?.version ?? ''}:${drawnCount(g, pos)}`;
};

/**
 * The tree of a large plain mesh's triangles, built on first use and again
 * when the geometry's triangles change; null for a small mesh, one that draws
 * part of its geometry, or one that is deformed when drawn (those are read by
 * three's own raycast). The geometry is not touched (an indirect tree).
 */
export const plainBvh = (mesh: THREE.Mesh): MeshBVH | null => {
  const g = mesh.geometry;
  const pos = g?.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!pos || (mesh as unknown as THREE.SkinnedMesh).isSkinnedMesh || g.morphAttributes.position) return null;
  const all = g.index ? g.index.count : pos.count;
  if (all < PLAIN_BVH_TRIANGLES * 3 || drawnCount(g, pos) < all) return null;
  const stamp = geometryStamp(g, pos);
  const had = plainTrees.get(g);
  if (had && had.stamp === stamp) return had.bvh;
  let bvh: MeshBVH | null = null;
  try {
    bvh = new MeshBVH(g, { indirect: true });
    plainBvhStats.built++;
  } catch {
    bvh = null; // a geometry the tree cannot index is read the plain way
  }
  plainTrees.set(g, { stamp, bvh });
  return bvh;
};

/** The triangles of a tree that may lie near a plane of the mesh's own frame (`TriangleSource.nearPlane`). */
const nearPlaneOf = (bvh: MeshBVH): NonNullable<TriangleSource['nearPlane']> => (normal, offset, tolerance) => {
  const out: number[] = [];
  bvh.shapecast({
    intersectsBounds: (box) => {
      box.getCenter(_center);
      _half.subVectors(box.max, box.min).multiplyScalar(0.5);
      const reach = Math.abs(normal[0]) * _half.x + Math.abs(normal[1]) * _half.y + Math.abs(normal[2]) * _half.z;
      return Math.abs(normal[0] * _center.x + normal[1] * _center.y + normal[2] * _center.z + offset) <= reach + tolerance;
    },
    intersectsRange: (start, count) => {
      for (let i = start; i < start + count; i++) out.push(bvh.resolveTriangleIndex(i));
      return false;
    },
  });
  return out;
};

/** The nearest hit of `ray` on a large plain mesh, through its tree (each instance of an instanced one in turn). */
const castTree = (d: Drawable, bvh: MeshBVH, ray: THREE.Ray): RawHit | null => {
  const mesh = d.mesh;
  const g = mesh.geometry;
  const material = Array.isArray(mesh.material) ? (g.groups.length ? mesh.material : mesh.material[0]) : mesh.material;
  if (!material) return null;
  if (!g.boundingSphere) g.computeBoundingSphere();
  const instanced = (mesh as THREE.InstancedMesh).isInstancedMesh ? (mesh as THREE.InstancedMesh) : null;
  let best: RawHit | null = null;
  for (let i = 0, n = instanced ? instanced.count : 1; i < n; i++) {
    _matrix.copy(mesh.matrixWorld);
    if (instanced) {
      instanced.getMatrixAt(i, _instance);
      _matrix.multiply(_instance);
    }
    _sphere.copy(g.boundingSphere!).applyMatrix4(_matrix);
    if (!ray.intersectsSphere(_sphere)) continue;
    _inverse.copy(_matrix).invert();
    _local.copy(ray).applyMatrix4(_inverse);
    const hit = bvh.raycastFirst(_local, material);
    if (!hit || hit.faceIndex == null) continue;
    const point = hit.point.clone().applyMatrix4(_matrix);
    const distance = ray.origin.distanceTo(point);
    if (!best || distance < best.distance) best = { drawable: d, distance, point, triangle: hit.faceIndex, instance: instanced ? i : null };
  }
  return best;
};

/** The nearest hit of `ray` on one drawable. */
const castOne = (d: Drawable, raycaster: THREE.Raycaster): RawHit | null => {
  const { mesh, bucket } = d;
  const ray = raycaster.ray;
  if (bucket?.kind === 'face') {
    const g = bucket.geometry;
    if (!g.boundingSphere) g.computeBoundingSphere();
    _sphere.copy(g.boundingSphere!).applyMatrix4(mesh.matrixWorld);
    if (!ray.intersectsSphere(_sphere)) return null;
    _inverse.copy(mesh.matrixWorld).invert();
    _local.copy(ray).applyMatrix4(_inverse);
    const hit = raycastFaceBucketDrawn(bucket, _local, d.drawn);
    if (!hit) return null;
    const point = hit.point.clone().applyMatrix4(mesh.matrixWorld);
    return { drawable: d, distance: ray.origin.distanceTo(point), point, triangle: hit.triangle, instance: null };
  }
  if (bucket?.kind === 'inst') {
    if (bucket.count === 0 || bucket.sphere.isEmpty() || !ray.intersectsSphere(bucket.sphere)) return null;
    const hit = raycastInstBucket(bucket, ray, 0, Infinity, d.drawn);
    return hit ? { drawable: d, distance: hit.distance, point: hit.point, triangle: hit.triangle, instance: hit.instance } : null;
  }
  const tree = plainBvh(mesh);
  if (tree) return castTree(d, tree, ray);
  const hits: THREE.Intersection[] = [];
  const instanced = (mesh as THREE.InstancedMesh).isInstancedMesh;
  // The prototype's raycast: a ghost's own is switched off, and a ghost is drawn.
  (instanced ? THREE.InstancedMesh.prototype.raycast : THREE.Mesh.prototype.raycast).call(mesh, raycaster, hits);
  let best: THREE.Intersection | null = null;
  for (const h of hits) if (h.faceIndex != null && (!best || h.distance < best.distance)) best = h;
  if (!best) return null;
  return { drawable: d, distance: best.distance, point: best.point, triangle: best.faceIndex!, instance: instanced ? best.instanceId ?? null : null };
};

/** Plain x, y, z positions of an attribute (an interleaved or odd-sized one is copied once per version). */
const copied = new WeakMap<object, { version: number; array: Float32Array }>();
const positionArray = (attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): ArrayLike<number> => {
  const plain = attr as THREE.BufferAttribute;
  if (!(attr as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute && plain.itemSize === 3 && !plain.normalized) return plain.array;
  const version = (attr as THREE.InterleavedBufferAttribute).data?.version ?? plain.version ?? 0;
  const had = copied.get(attr);
  if (had && had.version === version) return had.array;
  const array = new Float32Array(attr.count * 3);
  for (let i = 0; i < attr.count; i++) {
    array[i * 3] = attr.getX(i);
    array[i * 3 + 1] = attr.getY(i);
    array[i * 3 + 2] = attr.getZ(i);
  }
  copied.set(attr, { version, array });
  return array;
};

/** The triangles a hit's mesh draws, and a stamp that changes when they do. */
const sourceOf = (hit: RawHit): { source: TriangleSource; stamp: string } | null => {
  const { mesh, bucket, drawn } = hit.drawable;
  if (bucket?.kind === 'face') {
    const pos = bucket.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (!pos) return null;
    const count = Math.min(pos.count, bucket.geometry.drawRange.count);
    return {
      source: {
        positions: pos.array,
        matrix: mesh.matrixWorld.elements,
        triangles: Math.floor(count / 3),
        accept: (t) => vertexDrawn(bucket, t * 3, drawn),
      },
      stamp: `${bucket.revision}:${bucket.palette.version}:${count}:${drawn.shown ? 1 : 0}${drawn.ghost ? 1 : 0}`,
    };
  }
  if (bucket?.kind === 'inst') {
    const pos = bucket.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (!pos || hit.instance === null) return null;
    _instance.fromArray(bucket.instanceMatrix.array as Float32Array, hit.instance * 16);
    _matrix.multiplyMatrices(mesh.matrixWorld, _instance);
    return {
      source: { positions: pos.array, matrix: _matrix.toArray(), triangles: Math.floor(pos.count / 3) },
      stamp: `${bucket.revision}:${pos.version}`,
    };
  }
  const g = mesh.geometry;
  const pos = g?.getAttribute('position') as THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined;
  if (!pos) return null;
  let matrix: ArrayLike<number> = mesh.matrixWorld.elements;
  if (hit.instance !== null) {
    (mesh as THREE.InstancedMesh).getMatrixAt(hit.instance, _instance);
    matrix = _matrix.multiplyMatrices(mesh.matrixWorld, _instance).toArray();
  }
  const tree = plainBvh(mesh);
  return {
    source: {
      positions: positionArray(pos),
      indices: g.index ? g.index.array : null,
      matrix,
      triangles: Math.floor(drawnCount(g, pos) / 3),
      ...(tree ? { nearPlane: nearPlaneOf(tree) } : {}),
    },
    // The geometry's own identity is part of it: a mesh that is handed a new geometry has new faces.
    stamp: geometryStamp(g, pos),
  };
};

interface Remembered {
  mesh: THREE.Object3D;
  instance: number | null;
  stamp: string;
  matrix: number[];
  triangles: Set<number>;
  face: CoplanarFace;
}

/** The faces found lately, so the cursor moving over one face (or back to a neighbour) floods nothing again. */
export interface ScenePickCache {
  faces: Remembered[];
}
export const newScenePickCache = (): ScenePickCache => ({ faces: [] });
const CACHE_SIZE = 8;

const sameMatrix = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => {
  for (let i = 0; i < 16; i++) if (a[i] !== b[i]) return false;
  return true;
};

const faceOf = (hit: RawHit, cache?: ScenePickCache): CoplanarFace | null => {
  const src = sourceOf(hit);
  if (!src) return null;
  const matrix = src.source.matrix ?? [];
  const mesh = hit.drawable.mesh;
  const had = cache?.faces.find(
    (f) => f.mesh === mesh && f.instance === hit.instance && f.stamp === src.stamp && f.triangles.has(hit.triangle) && sameMatrix(f.matrix, matrix),
  );
  if (had) return had.face;
  const face = coplanarFace(src.source, hit.triangle);
  if (face && cache) {
    cache.faces.unshift({ mesh, instance: hit.instance, stamp: src.stamp, matrix: Array.from(matrix), triangles: new Set(face.triangles), face });
    if (cache.faces.length > CACHE_SIZE) cache.faces.length = CACHE_SIZE;
  }
  return face;
};

/** The nearest face of `drawables` along `ray`, or null over empty space. */
export const castSceneFace = (drawables: readonly Drawable[], ray: THREE.Ray, cache?: ScenePickCache): SceneFaceHit | null => {
  const raycaster = new THREE.Raycaster(ray.origin, ray.direction);
  let best: RawHit | null = null;
  for (const d of drawables) {
    const hit = castOne(d, raycaster);
    if (hit && (!best || hit.distance < best.distance)) best = hit;
  }
  if (!best) return null;
  const face = faceOf(best, cache);
  if (!face) return null;
  const eye: Vec3 = [ray.origin.x, ray.origin.y, ray.origin.z];
  return {
    distance: best.distance,
    point: [best.point.x, best.point.y, best.point.z],
    face: { ...face, plane: planeFacing(face.plane, eye) },
  };
};

/** How far along `ray` the nearest face the scene draws is, world mm; null over empty space. No face is read: the wheel zoom asks on every notch. */
export const sceneRayDistance = (scene: THREE.Object3D, ray: THREE.Ray): number | null => {
  const raycaster = new THREE.Raycaster(ray.origin, ray.direction);
  let best: number | null = null;
  for (const d of sceneDrawables(scene)) {
    // The sky and a lamp's body are no part of the model.
    if (d.mesh.userData.notModel) continue;
    const distance = castOne(d, raycaster)?.distance;
    if (distance !== undefined && (best === null || distance < best)) best = distance;
  }
  // The ground under a planting area is drawn too, but it is no drawable above: the tool picks no plane on it.
  const hits: THREE.Intersection[] = [];
  scene.traverse((o) => {
    if (!o.userData.plantingGround || !isSolidFace(o) || !shown(o)) return;
    hits.length = 0;
    THREE.Mesh.prototype.raycast.call(o, raycaster, hits);
    for (const h of hits) if (best === null || h.distance < best) best = h.distance;
  });
  return best;
};

/** The planar face of the scene under `ray` (see the module note), or null over empty space. */
export const sceneFaceHit = (scene: THREE.Object3D, ray: THREE.Ray, cache?: ScenePickCache): SceneFaceHit | null =>
  castSceneFace(sceneDrawables(scene), ray, cache);

/** What the Free form tool reads of the scene at one cursor position. */
export interface SceneProbe {
  /** The face under the cursor. */
  hit: SceneFaceHit | null;
  /**
   * The vertices to snap to (world space). Read with a reach (`aroundPx`):
   * every vertex the scene draws within that many pixels of the cursor,
   * covered by a face or in the open, the nearest on screen first. Read
   * without one: the vertices of the face under the cursor.
   */
  vertices: Vec3[];
}

interface View {
  camera: THREE.Camera;
  width: number;
  height: number;
}

/**
 * The most vertices one read near the cursor keeps: the nearest on screen (of
 * those the same half pixel away, the nearest to the camera). A model zoomed
 * out to a few pixels, or a dense mesh at a distance, puts thousands of
 * vertices inside the reach; the tool snaps to the nearest, so the rest are
 * dropped as they are met, with no key, no entry and no sort slot of their own.
 */
export const MAX_NEAR_VERTICES = 256;

/** Numbers kept per vertex: rank bin (half pixels), depth (clip range), squared px, world x, y, z. */
const KEPT = 6;

/**
 * The best `MAX_NEAR_VERTICES` vertices met so far, as a heap with the worst
 * on top: once it is full, a vertex no better than the worst kept is turned
 * away on a compare.
 */
interface Nearest {
  data: Float64Array;
  count: number;
}

/** Whether slot `a` ranks after slot `b`: farther on screen by half pixels, then deeper, then farther. */
const after = (d: Float64Array, a: number, b: number): boolean =>
  d[a] !== d[b] ? d[a] > d[b] : d[a + 1] !== d[b + 1] ? d[a + 1] > d[b + 1] : d[a + 2] > d[b + 2];

const swapKept = (d: Float64Array, a: number, b: number): void => {
  for (let k = 0; k < KEPT; k++) {
    const t = d[a + k];
    d[a + k] = d[b + k];
    d[b + k] = t;
  }
};

const siftDown = (h: Nearest): void => {
  const d = h.data;
  for (let i = 0; ; ) {
    const l = 2 * i + 1;
    const r = l + 1;
    let worst = i;
    if (l < h.count && after(d, l * KEPT, worst * KEPT)) worst = l;
    if (r < h.count && after(d, r * KEPT, worst * KEPT)) worst = r;
    if (worst === i) return;
    swapKept(d, i * KEPT, worst * KEPT);
    i = worst;
  }
};

/** One read of the vertices near the cursor: the cursor, its reach and the thin frustum through the reach's screen box. */
interface Reach {
  cx: number;
  cy: number;
  radius: number;
  halfWidth: number;
  halfHeight: number;
  /** Projection times view. */
  viewProjection: THREE.Matrix4;
  /** The same, zoomed onto the screen box around the cursor: its frustum is the pick frustum. */
  pick: THREE.Matrix4;
  /** The pick frustum in world space. */
  frustum: THREE.Frustum;
  nearest: Nearest;
}

/** Vertices closer than this (mm) are one vertex in the result. */
const SAME_VERTEX_MM = 0.1;

const _zoom = new THREE.Matrix4();
const _world = new THREE.Matrix4();
const _mvp = new THREE.Matrix4();
const _localFrustum = new THREE.Frustum();
const _box = new THREE.Box3();

const reachOf = (view: View, cursor: [number, number], radius: number): Reach => {
  const width = Math.max(1, view.width);
  const height = Math.max(1, view.height);
  const viewProjection = new THREE.Matrix4().multiplyMatrices(view.camera.projectionMatrix, view.camera.matrixWorldInverse);
  // The cursor in clip coordinates and the reach's half size there.
  const nx = (cursor[0] / width) * 2 - 1;
  const ny = 1 - (cursor[1] / height) * 2;
  const hx = (radius * 2) / width;
  const hy = (radius * 2) / height;
  _zoom.set(1 / hx, 0, 0, -nx / hx, 0, 1 / hy, 0, -ny / hy, 0, 0, 1, 0, 0, 0, 0, 1);
  const pick = new THREE.Matrix4().multiplyMatrices(_zoom, viewProjection);
  return {
    cx: cursor[0],
    cy: cursor[1],
    radius,
    halfWidth: width / 2,
    halfHeight: height / 2,
    viewProjection,
    pick,
    frustum: new THREE.Frustum().setFromProjectionMatrix(pick),
    nearest: { data: new Float64Array(MAX_NEAR_VERTICES * KEPT), count: 0 },
  };
};

/**
 * Takes the vertex (x, y, z) of a mesh's own frame when it projects within
 * the reach and lies between the camera's near and far planes. `e` is the
 * mesh's projection (projection, view, world), `w` its world matrix.
 */
const take = (reach: Reach, e: ArrayLike<number>, w: ArrayLike<number>, x: number, y: number, z: number): void => {
  const cw = e[3] * x + e[7] * y + e[11] * z + e[15];
  if (!(cw > 0)) return; // behind the eye
  const cz = e[2] * x + e[6] * y + e[10] * z + e[14];
  if (!(cz > -cw && cz < cw)) return;
  const dx = ((e[0] * x + e[4] * y + e[8] * z + e[12]) / cw + 1) * reach.halfWidth - reach.cx;
  if (dx > reach.radius || dx < -reach.radius) return;
  const dy = (1 - (e[1] * x + e[5] * y + e[9] * z + e[13]) / cw) * reach.halfHeight - reach.cy;
  const d2 = dx * dx + dy * dy;
  if (d2 > reach.radius * reach.radius) return;
  const h = reach.nearest;
  const d = h.data;
  const bin = Math.round(Math.sqrt(d2) * 2);
  const depth = cz / cw;
  const full = h.count === MAX_NEAR_VERTICES;
  // Full: only a vertex that ranks before the worst kept one gets in, in its place.
  if (full && (bin !== d[0] ? bin > d[0] : depth !== d[1] ? depth > d[1] : d2 >= d[2])) return;
  let at = full ? 0 : h.count++;
  let o = at * KEPT;
  d[o] = bin;
  d[o + 1] = depth;
  d[o + 2] = d2;
  d[o + 3] = w[0] * x + w[4] * y + w[8] * z + w[12];
  d[o + 4] = w[1] * x + w[5] * y + w[9] * z + w[13];
  d[o + 5] = w[2] * x + w[6] * y + w[10] * z + w[14];
  if (full) return siftDown(h);
  while (at > 0) {
    const parent = (at - 1) >> 1;
    if (!after(d, o, parent * KEPT)) break;
    swapKept(d, o, parent * KEPT);
    at = parent;
    o = at * KEPT;
  }
};

/** The vertices of the triangles of a tree whose boxes meet the pick frustum (given in the tree's own frame). */
const treeVertices = (bvh: MeshBVH, index: ArrayLike<number> | null, frustum: THREE.Frustum, vertex: (v: number) => void): void => {
  bvh.shapecast({
    intersectsBounds: (box) => frustum.intersectsBox(box),
    intersectsRange: (start, count) => {
      for (let i = start; i < start + count; i++) {
        const t = bvh.resolveTriangleIndex(i) * 3;
        for (let k = 0; k < 3; k++) vertex(index ? index[t + k] : t + k);
      }
      return false;
    },
  });
};

/** The world matrix `world` as the reach projects it, and the pick frustum in that frame. */
const frameOf = (reach: Reach, world: THREE.Matrix4): { e: ArrayLike<number>; w: ArrayLike<number>; local: () => THREE.Frustum } => ({
  e: _mvp.multiplyMatrices(reach.viewProjection, world).elements,
  w: world.elements,
  local: () => _localFrustum.setFromProjectionMatrix(_matrix.multiplyMatrices(reach.pick, world)),
});

/** The vertices near the cursor of a mesh that draws its own faces (each instance of an instanced one). */
const plainVertices = (d: Drawable, reach: Reach): void => {
  const mesh = d.mesh;
  const g = mesh.geometry;
  const pos = g?.getAttribute('position') as THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined;
  if (!pos || pos.count === 0) return;
  if (!g.boundingSphere) g.computeBoundingSphere();
  const instanced = (mesh as THREE.InstancedMesh).isInstancedMesh ? (mesh as THREE.InstancedMesh) : null;
  if (instanced) {
    // The sphere around every instance rejects the whole mesh at once.
    if (!instanced.boundingSphere) instanced.computeBoundingSphere();
    _sphere.copy(instanced.boundingSphere!).applyMatrix4(mesh.matrixWorld);
    if (!reach.frustum.intersectsSphere(_sphere)) return;
  }
  const tree = plainBvh(mesh);
  const positions = positionArray(pos);
  const index = g.index ? g.index.array : null;
  const drawnIndices = drawnCount(g, pos);
  for (let i = 0, n = instanced ? instanced.count : 1; i < n; i++) {
    _world.copy(mesh.matrixWorld);
    if (instanced) {
      instanced.getMatrixAt(i, _instance);
      _world.multiply(_instance);
    }
    _sphere.copy(g.boundingSphere!).applyMatrix4(_world);
    if (!reach.frustum.intersectsSphere(_sphere)) continue;
    const { e, w, local } = frameOf(reach, _world);
    const vertex = (v: number) => take(reach, e, w, positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]);
    if (tree) treeVertices(tree, index, local(), vertex);
    else if (index && drawnIndices < index.length) for (let k = 0; k < drawnIndices; k++) vertex(index[k]);
    else for (let v = 0, count = index ? pos.count : drawnIndices; v < count; v++) vertex(v);
  }
};

/** The vertices near the cursor of the solids a merged face bucket draws, through the bucket's tree. */
const faceBucketVertices = (d: Drawable, bucket: FaceBucketOut, reach: Reach): void => {
  const g = bucket.geometry;
  const pos = g.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!pos) return;
  if (!g.boundingSphere) g.computeBoundingSphere();
  _sphere.copy(g.boundingSphere!).applyMatrix4(d.mesh.matrixWorld);
  if (!reach.frustum.intersectsSphere(_sphere)) return;
  const tree = bucketBvh(bucket);
  const index = tree?.geometry.index;
  if (!tree || !index) return;
  const positions = pos.array;
  const { e, w, local } = frameOf(reach, _world.copy(d.mesh.matrixWorld));
  treeVertices(tree, index.array, local(), (v) => {
    if (vertexDrawn(bucket, v, d.drawn)) take(reach, e, w, positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]);
  });
};

/** The vertices near the cursor of the instances an instanced class draws, through the class's box tree. */
const instBucketVertices = (d: Drawable, bucket: InstBucketOut, reach: Reach): void => {
  if (bucket.count === 0 || bucket.sphere.isEmpty() || !reach.frustum.intersectsSphere(bucket.sphere)) return;
  const pos = bucket.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!pos) return;
  const positions = pos.array;
  const slots = (bucket.geometry.getAttribute('batchSlot') as THREE.BufferAttribute).array;
  const palette = bucket.palette.image.data as unknown as Float32Array;
  const mats = bucket.instanceMatrix.array as Float32Array;
  const meets = (boxes: ArrayLike<number>, at: number): boolean => {
    _box.min.set(boxes[at], boxes[at + 1], boxes[at + 2]);
    _box.max.set(boxes[at + 3], boxes[at + 4], boxes[at + 5]);
    return reach.frustum.intersectsBox(_box);
  };
  const instance = (k: number): void => {
    if (k >= bucket.count) return;
    const flag = palette[slots[k] * 4 + 3];
    if (!((flag === FLAG_SHOWN && d.drawn.shown) || (flag === FLAG_GHOST && d.drawn.ghost))) return;
    if (!meets(bucket.boxes, k * 6)) return;
    _world.multiplyMatrices(d.mesh.matrixWorld, _instance.fromArray(mats, k * 16));
    const { e, w } = frameOf(reach, _world);
    for (let v = 0; v < pos.count; v++) take(reach, e, w, positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]);
  };
  const tree = instBoxTree(bucket);
  if (tree.count === 0) return;
  const stack = [0];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (!meets(tree.bounds, node * 6)) continue;
    const a = tree.kids[node * 2];
    const b = tree.kids[node * 2 + 1];
    if (a >= 0) stack.push(a, b);
    else for (let i = -a - 1, end = -a - 1 + b; i < end; i++) instance(tree.order[i]);
  }
};

/**
 * Every vertex `drawables` draw that projects within `radius` pixels of
 * `cursor` (canvas pixels) and lies between the camera's near and far planes,
 * in world mm. A face in front of a vertex does not hide it: nothing is cast.
 * A bucket gives the vertices of the solids it draws (shown ones, ghosts with
 * a ghost pass), never those of parked or hidden ones. Vertices at one place
 * come back once. The nearest on screen comes first; of those the same half
 * pixel away, the nearest to the camera. With more than `MAX_NEAR_VERTICES`
 * in the reach (a triangle corner counts once per triangle that draws it)
 * only the first that many of that order are kept, so the work past the
 * projection does not grow with the model.
 *
 * Cost: a mesh, an instance or a bucket whose bounds miss the thin frustum
 * through the cursor's screen box is passed over; a large mesh and a bucket
 * are read through their triangle trees, an instanced class through its box
 * tree, so only the vertices near the frustum are projected. A mesh under
 * `PLAIN_BVH_TRIANGLES` that meets the frustum has all its vertices projected.
 * Measured: a whole probe (the face cast and these vertices) takes about
 * 0.6 ms on a 200 000 triangle mesh once its tree stands
 * (tests/freeformScenePick.test.ts).
 */
export const verticesNearCursor = (drawables: readonly Drawable[], view: View, cursor: [number, number], radius: number): Vec3[] => {
  if (!(radius > 0)) return [];
  const reach = reachOf(view, cursor, radius);
  for (const d of drawables) {
    if (d.bucket?.kind === 'face') faceBucketVertices(d, d.bucket, reach);
    else if (d.bucket?.kind === 'inst') instBucketVertices(d, d.bucket, reach);
    else plainVertices(d, reach);
  }
  const { data, count } = reach.nearest;
  const order: number[] = [];
  for (let i = 0; i < count; i++) order.push(i * KEPT);
  // The keys past the depth (squared px, then the place) make the order the same whatever order the meshes come in.
  order.sort(
    (a, b) =>
      data[a] - data[b] || data[a + 1] - data[b + 1] || data[a + 2] - data[b + 2] || data[a + 3] - data[b + 3] || data[a + 4] - data[b + 4] || data[a + 5] - data[b + 5],
  );
  const seen = new Set<string>();
  const out: Vec3[] = [];
  for (const o of order) {
    const key = `${Math.round(data[o + 3] / SAME_VERTEX_MM)},${Math.round(data[o + 4] / SAME_VERTEX_MM)},${Math.round(data[o + 5] / SAME_VERTEX_MM)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push([data[o + 3], data[o + 4], data[o + 5]]);
  }
  return out;
};

/**
 * The face under the cursor and the vertices to snap to. With `aroundPx`
 * (while a face is drawn, while a push/pull runs) those are every vertex the
 * scene draws within that many pixels of the cursor, also one behind a face
 * (`verticesNearCursor`). Without it (at "pick a plane") they are the
 * vertices of the face under the cursor. `cursor` is in canvas pixels.
 */
export const probeScene = (scene: THREE.Object3D, view: View, cursor: [number, number], cache?: ScenePickCache, aroundPx = 0): SceneProbe => {
  const drawables = sceneDrawables(scene);
  const rc = new THREE.Raycaster();
  rc.setFromCamera(new THREE.Vector2((cursor[0] / Math.max(1, view.width)) * 2 - 1, 1 - (cursor[1] / Math.max(1, view.height)) * 2), view.camera);
  const hit = castSceneFace(drawables, rc.ray, cache);
  if (aroundPx > 0) return { hit, vertices: verticesNearCursor(drawables, view, cursor, aroundPx) };
  return { hit, vertices: hit ? [...hit.face.vertices] : [] };
};
