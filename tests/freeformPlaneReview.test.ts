// @vitest-environment jsdom
import './ui/indexedDBStub'; // must load before @state/store
/**
 * Regressions of the plane pick review:
 * - a large mesh that draws its own faces is read through a tree (same hits,
 *   the geometry untouched), and the face flood reads only the triangles the
 *   tree names near the plane;
 * - a mesh handed a new geometry gives its new faces, not the remembered ones;
 * - the camera to go back to lives per tile outside the canvas: it survives a
 *   remount, is what a save records meanwhile, and is forgotten with no move
 *   back when the tile takes a saved view's camera or the model is swapped;
 * - a pick on floor far past the view keeps the view over its orbit target;
 * - another active storey releases a picked floor plane;
 * - the status bar names the lock by the axis the plane axis runs along.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { coplanarFace, type OrbitPose, type Plane3, type Ray3 } from '@core/freeform';
import type { Vec3 } from '@core/geometry/vec3';
import { useStore } from '@state/store';
import { captureSessionCameras } from '@state/slices/spaces';
import { handleGlobalKey } from '@ui/globalKeys';
import { hintWithLock } from '@ui/StatusBar';
import {
  noteCamera3dTaken,
  onCamera3dTaken,
  parkCamera3d,
  registerCamera3dGetter,
  restCamera3d,
  setRestCamera3d,
} from '../src/render/cameraBridge';
import { FLOOR_PICK_REACH, floorPickFrame } from '../src/render/scene3d/FreeformToolOverlay3D';
import { PLANE_CAMERA_MS, planeCameraChange, planeCameraDriver, type PlaneCameraEnv } from '../src/render/scene3d/freeformPlaneCamera';
import { PLAIN_BVH_TRIANGLES, newScenePickCache, plainBvh, plainBvhStats, probeScene, sceneFaceHit } from '../src/render/scene3d/freeformScenePick';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
  setRestCamera3d(null);
  setRestCamera3d(null, 'tile-a');
  registerCamera3dGetter(null);
});
const s = () => useStore.getState();

const SOLID = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
const downAt = (x: number, y: number, z = 50000) => new THREE.Ray(new THREE.Vector3(x, y, z), new THREE.Vector3(0, 0, -1));
const close = (a: readonly number[], b: readonly number[], eps = 1e-3) => a.every((v, i) => Math.abs(v - b[i]) < eps);

/**
 * A 12 x 12 m ground of `n` x `n` cells (100 mm apart at n = 120), bumpy all
 * over except a flat 1 x 1 m plateau at height 500 whose corner sits at
 * (2000, 2000). Indexed, 2 n n triangles.
 */
const bumpyGround = (n = 120): THREE.BufferGeometry => {
  const g = new THREE.PlaneGeometry(12000, 12000, n, n).translate(6000, 6000, 0);
  const pos = g.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const flat = x >= 1999 && x <= 3001 && y >= 1999 && y <= 3001;
    pos.setZ(i, flat ? 500 : 40 * Math.sin(x * 0.013) + 35 * Math.cos(y * 0.017) + ((i * 7919) % 13));
  }
  g.computeBoundingSphere();
  g.computeBoundingBox();
  return g;
};

describe('a large mesh that draws its own faces', () => {
  it('is read through a tree built once: the same hits as three, the plateau face whole, the geometry untouched', () => {
    const g = bumpyGround();
    expect(g.index!.count / 3).toBeGreaterThanOrEqual(PLAIN_BVH_TRIANGLES);
    const index = g.index!.array.slice();
    const mesh = new THREE.Mesh(g, SOLID);
    mesh.position.set(100, -200, 30);
    mesh.rotation.z = 0.3;
    const scene = new THREE.Scene().add(mesh);
    scene.updateMatrixWorld(true);

    const built = plainBvhStats.built;
    const cache = newScenePickCache();
    for (const [x, y] of [[4000, 5000], [7300, 2100], [1500, 9000], [6000, 6000]] as const) {
      const ray = downAt(x, y);
      const own: THREE.Intersection[] = [];
      THREE.Mesh.prototype.raycast.call(mesh, new THREE.Raycaster(ray.origin, ray.direction), own);
      own.sort((a, b) => a.distance - b.distance);
      const hit = sceneFaceHit(scene, ray, cache)!;
      expect(hit.distance).toBeCloseTo(own[0].distance, 3);
      expect(hit.face.triangles).toContain(own[0].faceIndex);
    }
    expect(plainBvhStats.built).toBe(built + 1);
    // An indirect tree: the drawn geometry keeps its index as it was.
    expect(Array.from(g.index!.array)).toEqual(Array.from(index));

    // The plateau: 10 x 10 cells, the same face the plain flood finds over every triangle.
    const at = new THREE.Vector3(2500, 2500, 500).applyMatrix4(mesh.matrixWorld);
    const flat = sceneFaceHit(scene, downAt(at.x, at.y), cache)!;
    expect(flat.face.triangles).toHaveLength(200);
    const plain = coplanarFace(
      { positions: g.getAttribute('position').array, indices: g.index!.array, matrix: mesh.matrixWorld.elements },
      flat.face.triangles[0],
    )!;
    expect([...flat.face.triangles].sort((a, b) => a - b)).toEqual([...plain.triangles].sort((a, b) => a - b));
    expect(flat.face.outline).toHaveLength(1);
    expect(flat.face.plane.normal).toEqual([0, 0, 1]);
    expect(flat.face.plane.origin[2]).toBeCloseTo(530, 3);
  });

  it('gives the instance under the ray of a large instanced mesh, and no tree for a small mesh or a part-drawn one', () => {
    const g = bumpyGround();
    const lod = new THREE.InstancedMesh(g, SOLID, 2);
    lod.setMatrixAt(0, new THREE.Matrix4());
    lod.setMatrixAt(1, new THREE.Matrix4().makeTranslation(50000, 0, 1000));
    lod.instanceMatrix.needsUpdate = true;
    const scene = new THREE.Scene().add(lod);
    scene.updateMatrixWorld(true);
    const hit = sceneFaceHit(scene, downAt(52500, 2500))!;
    expect(hit.face.triangles).toHaveLength(200);
    expect(hit.face.plane.origin[2]).toBeCloseTo(1500, 3);
    expect(hit.face.outline[0].every((p) => p[0] >= 51999 && p[0] <= 53001)).toBe(true);

    expect(plainBvh(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), SOLID))).toBeNull();
    const part = bumpyGround();
    part.setDrawRange(0, 300);
    expect(plainBvh(new THREE.Mesh(part, SOLID))).toBeNull();
  });

  it('the flood reads only the triangles its index names near the plane', () => {
    // Two coplanar quads sharing an edge (four triangles) and one far off the plane.
    const positions = [0, 0, 0, 1000, 0, 0, 1000, 1000, 0, 0, 1000, 0, 2000, 0, 0, 2000, 1000, 0, 0, 0, 900, 1000, 0, 900, 0, 1000, 900];
    const indices = [0, 1, 2, 0, 2, 3, 1, 4, 5, 1, 5, 2, 6, 7, 8];
    const asked: number[][] = [];
    const whole = coplanarFace({ positions, indices }, 0)!;
    expect(whole.triangles).toHaveLength(4);
    const all = coplanarFace({ positions, indices, nearPlane: (n, offset, tol) => (asked.push([...n, offset, tol]), [3, 2, 1, 0]) }, 0)!;
    expect(all.triangles).toEqual(whole.triangles);
    expect(all.outline).toEqual(whole.outline);
    // The plane it asked for: z = 0, within the pick tolerance.
    expect(asked).toHaveLength(1);
    expect(close(asked[0], [0, 0, 1, 0, 0.5], 1e-9)).toBe(true);
    // What the index leaves out is not read (the hit triangle always is).
    expect(coplanarFace({ positions, indices, nearPlane: () => [1] }, 0)!.triangles).toEqual([0, 1]);
    expect(coplanarFace({ positions, indices, nearPlane: () => null }, 0)!.triangles).toHaveLength(4);
  });
});

describe('the remembered faces of the scene', () => {
  it('a mesh handed a new geometry of the same size gives the new face', () => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1000, 1000, 1000).translate(0, 0, 500), SOLID);
    const scene = new THREE.Scene().add(mesh);
    scene.updateMatrixWorld(true);
    const cache = newScenePickCache();
    const side = new THREE.Ray(new THREE.Vector3(20000, 0, 400), new THREE.Vector3(-1, 0, 0));
    const before = sceneFaceHit(scene, side, cache)!;
    expect(Math.max(...before.face.vertices.map((p) => p[2]))).toBeCloseTo(1000, 3);
    // A push/pull or an undo: React hands the same mesh a new geometry (versions start again).
    mesh.geometry = new THREE.BoxGeometry(1000, 1000, 2000).translate(0, 0, 1000);
    const after = sceneFaceHit(scene, side, cache)!;
    expect(after.face).not.toBe(before.face);
    expect(Math.max(...after.face.vertices.map((p) => p[2]))).toBeCloseTo(2000, 3);
  });
});

describe('probeScene around the cursor', () => {
  it('gives the vertices within reach of the cursor on screen, of every solid, also those the face under it covers', () => {
    const scene = new THREE.Scene();
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(1000, 1000, 1000).translate(500, 500, 500), SOLID));
    // A second, lower box that shares the first one's corner edge.
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(1000, 1000, 200).translate(1500, 1500, 100), SOLID));
    scene.updateMatrixWorld(true);
    const camera = new THREE.PerspectiveCamera(45, 800 / 600, 10, 100000);
    camera.position.set(500, 500, 10000);
    camera.up.set(0, 1, 0);
    camera.lookAt(500, 500, 0);
    camera.updateMatrixWorld(true);
    camera.updateProjectionMatrix();
    const v = { camera, width: 800, height: 600 };
    const q = new THREE.Vector3(1000, 1000, 1000).project(camera);
    const corner: [number, number] = [((q.x + 1) / 2) * v.width, ((1 - q.y) / 2) * v.height];
    // Just inside the top's corner: that corner, and under the top the low box's corner and the shared bottom corner (once).
    const inside = probeScene(scene, v, [corner[0] - 3, corner[1] + 3], newScenePickCache(), 10);
    expect(inside.vertices).toHaveLength(3);
    for (const z of [1000, 200, 0]) expect(inside.vertices.some((p) => close(p, [1000, 1000, z]))).toBe(true);
    // In the middle of the top no vertex is within reach; the face is still read.
    const middle = probeScene(scene, v, [400, 300], newScenePickCache(), 10);
    expect(middle.vertices).toHaveLength(0);
    expect(middle.hit!.face.plane.origin[2]).toBeCloseTo(1000, 3);
    // Just outside the corner the low box's top is the face under the cursor; the tall box's corner is within reach.
    const outside = probeScene(scene, v, [corner[0] + 5, corner[1] - 5], newScenePickCache(), 10);
    expect(outside.hit!.face.plane.origin[2]).toBeCloseTo(200, 3);
    expect(outside.vertices.some((p) => close(p, [1000, 1000, 1000]))).toBe(true);
  });
});

/** A canvas stand-in for the camera driver: a perspective camera, frames run by hand. */
const fakeCanvas = (tileId: string | undefined, start: OrbitPose) => {
  const state = { pose: start, taken: 0, time: 0, reduced: false, alive: true };
  const frames = new Map<number, () => void>();
  let ids = 0;
  const env: PlaneCameraEnv = {
    tileId,
    pose: () => state.pose,
    lens: () => ({ kind: 'perspective', fovDeg: 45, aspect: 4 / 3 }),
    ortho: () => null,
    setZoom: () => {},
    take: (pose) => {
      if (!state.alive) return false;
      state.pose = pose;
      state.taken++;
      return true;
    },
    reducedMotion: () => state.reduced,
    now: () => state.time,
    requestFrame: (fn) => (frames.set(++ids, fn), ids),
    cancelFrame: (id) => void frames.delete(id),
  };
  /** Runs the frames due while the clock goes on `ms`. */
  const run = (ms: number) => {
    for (let t = 0; t < ms; t += 25) {
      state.time += 25;
      const due = [...frames.entries()];
      frames.clear();
      for (const [, fn] of due) fn();
    }
  };
  return { env, state, run, pending: () => frames.size };
};

const START: OrbitPose = { position: [12000, -12000, 9000], target: [2000, 1500, 0] };
const WALL: Plane3 = { origin: [0, 0, 0], normal: [0, -1, 0] };
const WALL_FACE: Vec3[] = [[0, 0, 0], [4000, 0, 0], [4000, 0, 3000], [0, 0, 3000]];
const samePose = (a: OrbitPose, b: OrbitPose) => close(a.position, b.position) && close(a.target, b.target);

describe('the camera of a picked plane', () => {
  it('turns square to the plane, and goes back to the camera of before the pick when the plane is released', () => {
    const c = fakeCanvas('tile-a', START);
    const cam = planeCameraDriver(c.env);
    cam.squareTo(WALL, WALL_FACE);
    expect(restCamera3d('tile-a')?.camera).toEqual(START);
    c.run(PLANE_CAMERA_MS + 50);
    expect(cam.moving()).toBe(false);
    expect(close(c.state.pose.target, [2000, 0, 1500])).toBe(true);
    expect(c.state.pose.position[1]).toBeLessThan(-1000);
    cam.restore();
    // Still the way back while the move is in flight (a save records it, a pick keeps it).
    expect(restCamera3d('tile-a')?.camera).toEqual(START);
    c.run(PLANE_CAMERA_MS + 50);
    expect(samePose(c.state.pose, START)).toBe(true);
    expect(restCamera3d('tile-a')).toBeNull();
    // Nothing to go back to: a second release moves nothing.
    const taken = c.state.taken;
    cam.restore();
    expect(c.pending()).toBe(0);
    expect(c.state.taken).toBe(taken);
  });

  it('a saved view shown in the tile ends the move and leaves nothing to go back to', () => {
    const c = fakeCanvas('tile-a', START);
    const cam = planeCameraDriver(c.env);
    const off = onCamera3dTaken(cam.superseded, 'tile-a'); // as the canvas hook listens
    cam.squareTo(WALL, WALL_FACE);
    c.run(PLANE_CAMERA_MS + 50);
    // The plane is released and the move back starts; then CameraSync3D takes the view's camera.
    cam.restore();
    c.run(50);
    expect(cam.moving()).toBe(true);
    const view: OrbitPose = { position: [100, 200, 300], target: [0, 0, 0] };
    c.state.pose = view;
    noteCamera3dTaken('tile-a');
    expect(cam.moving()).toBe(false);
    const taken = c.state.taken;
    c.run(PLANE_CAMERA_MS + 50);
    expect(c.state.taken).toBe(taken);
    expect(c.state.pose).toEqual(view);
    expect(restCamera3d('tile-a')).toBeNull();
    // With the plane still picked: the view's camera stays when the plane is released later.
    cam.squareTo(WALL, WALL_FACE);
    c.run(PLANE_CAMERA_MS + 50);
    c.state.pose = view;
    noteCamera3dTaken('tile-a');
    cam.restore();
    c.run(PLANE_CAMERA_MS + 50);
    expect(c.state.pose).toEqual(view);
    off();
  });

  it('a model swap forgets the camera instead of going back to it; a release alone restores', () => {
    const picked = { modelEpoch: 3, freeformTool: { plane: WALL } };
    expect(planeCameraChange({ modelEpoch: 4, freeformTool: null }, picked)).toBe('forget');
    expect(planeCameraChange({ modelEpoch: 3, freeformTool: null }, picked)).toBe('restore');
    expect(planeCameraChange({ modelEpoch: 3, freeformTool: { plane: null } }, picked)).toBe('restore');
    expect(planeCameraChange({ modelEpoch: 3, freeformTool: { plane: WALL } }, picked)).toBeNull();
    // The store side: a new epoch clears every tile's camera to go back to.
    setRestCamera3d({ camera: START, zoom: null }, 'tile-a');
    useStore.setState({ modelEpoch: s().modelEpoch + 1, freeformTool: null });
    expect(restCamera3d('tile-a')).toBeNull();
  });

  it('survives the canvas: a new canvas of the tile still goes back, and a move cut off by the unmount ends on its pose', () => {
    const first = fakeCanvas('tile-a', START);
    const a = planeCameraDriver(first.env);
    a.squareTo(WALL, WALL_FACE);
    first.run(100);
    expect(a.moving()).toBe(true);
    // The tile leaves 3D mid-turn: the move ends on the squared pose, not in between.
    a.dispose();
    expect(a.moving()).toBe(false);
    expect(close(first.state.pose.target, [2000, 0, 1500])).toBe(true);
    expect(restCamera3d('tile-a')?.camera).toEqual(START);
    // Back in 3D with the plane still picked; the new canvas opened somewhere else.
    const second = fakeCanvas('tile-a', { position: [0, -30000, 20000], target: [0, 0, 0] });
    const b = planeCameraDriver(second.env);
    b.restore();
    second.run(PLANE_CAMERA_MS + 50);
    expect(samePose(second.state.pose, START)).toBe(true);
    expect(restCamera3d('tile-a')).toBeNull();
  });

  it('a pick during the way back keeps the camera of before the first pick; a hand orbit during it gives the way back up', () => {
    const c = fakeCanvas(undefined, START);
    const cam = planeCameraDriver(c.env);
    cam.squareTo(WALL, WALL_FACE);
    c.run(PLANE_CAMERA_MS + 50);
    cam.restore();
    c.run(100);
    cam.squareTo(WALL, WALL_FACE);
    expect(restCamera3d()?.camera).toEqual(START);
    c.run(PLANE_CAMERA_MS + 50);
    cam.restore();
    c.run(100);
    cam.handTookOver();
    expect(cam.moving()).toBe(false);
    expect(restCamera3d()).toBeNull();
    // An orbit while the plane is picked keeps the way back.
    cam.squareTo(WALL, WALL_FACE);
    c.run(50);
    cam.handTookOver();
    expect(restCamera3d()).not.toBeNull();
  });

  it('with reduced motion both moves land at once', () => {
    const c = fakeCanvas(undefined, START);
    c.state.reduced = true;
    const cam = planeCameraDriver(c.env);
    cam.squareTo(WALL, WALL_FACE);
    expect(c.pending()).toBe(0);
    expect(close(c.state.pose.target, [2000, 0, 1500])).toBe(true);
    cam.restore();
    expect(samePose(c.state.pose, START)).toBe(true);
    expect(restCamera3d()).toBeNull();
  });

  it('a save records the camera of before the pick while the plane holds the view turned', () => {
    const squared: OrbitPose = { position: [2000, -9000, 1500], target: [2000, 0, 1500] };
    registerCamera3dGetter(() => squared);
    expect(parkCamera3d()).toEqual(squared);
    setRestCamera3d({ camera: START, zoom: null });
    expect(parkCamera3d()).toEqual(START);
    expect(captureSessionCameras({ ...s(), tiles: undefined as never }).camera3d).toEqual(START);
    setRestCamera3d(null);
    expect(captureSessionCameras({ ...s(), tiles: undefined as never }).camera3d).toEqual(squared);
  });
});

describe('a pick on empty floor', () => {
  const FLOOR: Plane3 = { origin: [0, 0, 0], normal: [0, 0, 1] };
  const eye: Vec3 = [12000, -12000, 9000];
  const target: Vec3 = [2000, 1500, 600];
  const reach = Math.hypot(10000, -13500, 8400);

  it('centres a point within the view at the eye distance to it', () => {
    const at: Vec3 = [5000, 3000, 0];
    const frame = floorPickFrame(FLOOR, at, eye, target);
    expect(frame.centre).toEqual(at);
    expect(frame.distance).toBeCloseTo(Math.hypot(7000, -15000, 9000), 6);
  });

  it('a point near the horizon keeps the view over its orbit target, at the distance it had', () => {
    // A ray half a degree under the horizon meets the floor about a kilometre away.
    const at: Vec3 = [12000 - 700000, -12000 + 700000, 0];
    const frame = floorPickFrame(FLOOR, at, eye, target);
    expect(frame.centre).toEqual([2000, 1500, 0]);
    expect(frame.distance).toBeCloseTo(reach, 6);
    // The limit is a few times the orbit distance.
    const edge: Vec3 = [eye[0], eye[1] + Math.sqrt((reach * FLOOR_PICK_REACH) ** 2 - 9000 ** 2) - 1, 0];
    expect(floorPickFrame(FLOOR, edge, eye, target).centre).toEqual(edge);
    // No controls yet: the point is taken as given.
    expect(floorPickFrame(FLOOR, at, eye, null).centre).toEqual(at);
  });
});

const down = (x: number, y: number): Ray3 => ({ origin: [x, y, 50000], dir: [0, 0, -1] });
const press = (key: string) => handleGlobalKey(s(), new KeyboardEvent('keydown', { key, cancelable: true }));

describe('the active storey changes under a picked plane', () => {
  it('releases a floor plane (the face would be homed on the new storey at the old height); a plane taken from a solid stays', () => {
    const ground = s().activeLevelId;
    const upper = s().addLevel('Level 1', 3000);
    s().setActiveLevel(ground);
    s().setFreeformShape('rectangle');
    s().startFreeformTool();
    s().freeformToolClick({ ray: down(0, 0) });
    expect(s().freeformTool).toMatchObject({ onFloor: true, plane: { origin: [0, 0, 0] } });
    s().setActiveLevel(upper);
    expect(s().freeformTool).toMatchObject({ plane: null, points: [] });
    // The next pick is the new storey's floor, and the face lands there.
    s().freeformToolClick({ ray: down(0, 0) });
    expect(s().freeformTool?.plane?.origin[2]).toBe(3000);
    s().freeformToolClick({ ray: down(0, 0) });
    s().freeformToolClick({ ray: down(2000, 1000) });
    const made = Object.values(s().model.freeforms ?? {})[0];
    expect(made.levelId).toBe(upper);
    expect(made.vertices.every((v) => v[2] === 3000)).toBe(true);

    s().exitFreeformEdit();
    s().cancelFreeformTool();
    s().startFreeformTool();
    const wall: Plane3 = { origin: [0, 0, 0], normal: [0, -1, 0] };
    s().freeformToolClick({ ray: { origin: [500, -9000, 500], dir: [0, 1, 0] }, planeHit: { plane: wall, point: [500, 0, 500], outline: [WALL_FACE] } });
    expect(s().freeformTool?.plane).toEqual(wall);
    s().setActiveLevel(ground);
    expect(s().freeformTool?.plane).toEqual(wall);
  });
});

describe('the status bar names the lock of a picked plane', () => {
  const pick = (plane: Plane3, eye: Vec3) =>
    s().freeformToolClick({ ray: { origin: eye, dir: [0 - plane.normal[0], 0 - plane.normal[1], 0 - plane.normal[2]] }, planeHit: { plane, point: plane.origin, outline: [] } });

  it('by the world axis the plane axis runs along, as the rubber band colours it', () => {
    s().setFreeformShape('polygon');
    s().startFreeformTool();
    // A wall face along world X, seen from the south: u is X, v is Z.
    pick({ origin: [0, 0, 0], normal: [0, -1, 0] }, [0, -9000, 0]);
    press('ArrowUp');
    expect(hintWithLock(s())).toMatch(/locked to Z \(↑\/↓ frees\)$/);
    expect(hintWithLock(s())).not.toMatch(/locked to Y/);
    press('ArrowRight');
    expect(hintWithLock(s())).toMatch(/locked to X \(←\/→ frees\)$/);
    // A wall face along world Y: Left / Right holds Y.
    s().cancelFreeformTool(true);
    pick({ origin: [0, 0, 0], normal: [1, 0, 0] }, [9000, 0, 0]);
    press('ArrowRight');
    expect(hintWithLock(s())).toMatch(/locked to Y \(←\/→ frees\)$/);
  });

  it('by its direction on the face where the plane axis is no world axis', () => {
    s().setFreeformShape('polygon');
    s().startFreeformTool();
    // A roof slope: v runs up the slope, between Y and Z; a turned wall: u runs between X and Y.
    pick({ origin: [0, 0, 0], normal: [0, -Math.SQRT1_2, Math.SQRT1_2] }, [0, -9000, 9000]);
    press('ArrowUp');
    expect(hintWithLock(s())).toMatch(/locked up the face \(↑\/↓ frees\)$/);
    s().cancelFreeformTool(true);
    pick({ origin: [0, 0, 0], normal: [Math.SQRT1_2, -Math.SQRT1_2, 0] }, [9000, -9000, 0]);
    press('ArrowLeft');
    expect(hintWithLock(s())).toMatch(/locked across the face \(←\/→ frees\)$/);
    // On the floor the plan's names stand.
    s().cancelFreeformTool(true);
    s().freeformToolClick({ ray: down(0, 0) });
    press('ArrowUp');
    expect(hintWithLock(s())).toMatch(/locked to Y \(↑\/↓ frees\)$/);
  });
});
