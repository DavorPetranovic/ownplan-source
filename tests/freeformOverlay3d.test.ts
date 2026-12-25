// @vitest-environment jsdom
import './ui/indexedDBStub'; // must load before @state/store
/**
 * What the 3D view hands the Free form tool for one pointer position: the face
 * of the free form in edit under the ray, the snap point near the cursor on
 * screen, and the axis tolerance in mm. A real camera, no canvas.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { freeformMesh, freeformRayHit, type Freeform, type Ray3 } from '@core/index';
import type { Vec3 } from '@core/geometry/vec3';
import { useStore } from '@state/store';
import { isFrontHit } from '../src/render/scene3d/frontFace';
import { setGhostRaycast } from '../src/render/scene3d/ghostOthers';
import {
  FREEFORM_AXIS_PX,
  freeformToolInput,
  freeformToolPress,
  type FreeformPressMemory,
  mmPerPixel,
  nearestOnScreen,
  pushPullSnapPoint,
  screenPoint,
} from '../src/render/scene3d/FreeformToolOverlay3D';
import { newScenePickCache, probeScene } from '../src/render/scene3d/freeformScenePick';
import { pushPullBoxPlace, pushPullBoxText, pushPullMeasure } from '../src/render/PushPullBox';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

/** A 1 x 1 x 1 m box at the origin, faces counter-clockwise seen from outside; face 1 is the top. */
const box: Freeform = {
  id: 'ff',
  vertices: [[0, 0, 0], [1000, 0, 0], [1000, 1000, 0], [0, 1000, 0], [0, 0, 1000], [1000, 0, 1000], [1000, 1000, 1000], [0, 1000, 1000]],
  faces: [{ loop: [3, 2, 1, 0] }, { loop: [4, 5, 6, 7] }, { loop: [0, 1, 5, 4] }, { loop: [1, 2, 6, 5] }, { loop: [2, 3, 7, 6] }, { loop: [3, 0, 4, 7] }],
};

/** A camera 10 m above (500, 500), looking straight down, in an 800 x 600 canvas. */
const view = () => {
  const camera = new THREE.PerspectiveCamera(45, 800 / 600, 10, 100000);
  camera.position.set(500, 500, 10000);
  camera.up.set(0, 1, 0);
  camera.lookAt(500, 500, 0);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  return { camera, width: 800, height: 600 };
};

/** The ray through a canvas pixel. */
const rayAt = (v: ReturnType<typeof view>, px: [number, number]): Ray3 => {
  const rc = new THREE.Raycaster();
  rc.setFromCamera(new THREE.Vector2((px[0] / v.width) * 2 - 1, 1 - (px[1] / v.height) * 2), v.camera);
  const { origin: o, direction: d } = rc.ray;
  return { origin: [o.x, o.y, o.z], dir: [d.x, d.y, d.z] };
};

describe('freeformRayHit', () => {
  const mesh = freeformMesh(box);
  it('finds the first face along the ray, from either side', () => {
    expect(freeformRayHit(mesh, { origin: [500, 500, 5000], dir: [0, 0, -1] })).toEqual({ face: 1, point: [500, 500, 1000], distance: 4000 });
    expect(freeformRayHit(mesh, { origin: [500, 500, -5000], dir: [0, 0, 1] })).toMatchObject({ face: 0, distance: 5000 });
    // From inside the box the far side is hit (no back-face culling).
    expect(freeformRayHit(mesh, { origin: [500, 500, 500], dir: [1, 0, 0] })).toMatchObject({ face: 3, distance: 500 });
  });
  it('misses beside the mesh and behind the eye', () => {
    expect(freeformRayHit(mesh, { origin: [5000, 500, 5000], dir: [0, 0, -1] })).toBeNull();
    expect(freeformRayHit(mesh, { origin: [500, 500, 5000], dir: [0, 0, 1] })).toBeNull();
  });
});

describe('screen-space helpers', () => {
  it('projects a world point to canvas pixels and back through the ray', () => {
    const v = view();
    const centre = screenPoint([500, 500, 0], v)!;
    expect(centre[0]).toBeCloseTo(400, 3);
    expect(centre[1]).toBeCloseTo(300, 3);
    const corner = screenPoint([1000, 1000, 1000], v)!;
    const hit = freeformRayHit(freeformMesh(box), rayAt(v, [corner[0] - 2, corner[1] + 2]))!;
    expect(hit.face).toBe(1);
    // A point behind the camera has no pixel.
    expect(screenPoint([500, 500, 20000], v)).toBeNull();
  });

  it('a pixel is about 10 mm at 10 m with a 45 degree lens on 600 px', () => {
    expect(mmPerPixel([500, 500, 0], view())).toBeCloseTo((2 * 10000 * Math.tan(Math.PI / 8)) / 600, 6);
  });

  it('the nearest candidate within the pixel radius wins', () => {
    const v = view();
    const cands: { point: Vec3 }[] = [{ point: [0, 0, 0] }, { point: [100, 0, 0] }];
    const at = screenPoint([90, 0, 0], v)!;
    expect(nearestOnScreen(cands, at, v, 10)).toBe(cands[1]);
    expect(nearestOnScreen(cands, [at[0] + 200, at[1]], v, 10)).toBeNull();
  });

  it('of candidates about as near on screen the one nearest the camera wins; at one place the first listed', () => {
    const v = view();
    // Straight under the eye a low and a high point share a pixel: the high one is nearer the camera.
    const low = { point: [500, 500, 0] as Vec3, name: 'low' };
    const high = { point: [500, 500, 800] as Vec3, name: 'high' };
    const twin = { point: [500, 500, 800] as Vec3, name: 'twin' };
    expect(nearestOnScreen([low, high, twin], [400, 300], v, 10)).toBe(high);
    expect(nearestOnScreen([twin, low, high], [401, 300], v, 10)).toBe(twin);
    // A hidden vertex clearly nearer the cursor on screen wins over one nearer the camera.
    const front = { point: [600, 500, 800] as Vec3, name: 'front' };
    const behind = { point: [560, 500, 0] as Vec3, name: 'behind' };
    const [fx] = screenPoint(front.point, v)!;
    const [bx] = screenPoint(behind.point, v)!;
    expect(fx - bx).toBeGreaterThan(2);
    expect(nearestOnScreen([front, behind], [bx, 300], v, 10)).toBe(behind);
    expect(nearestOnScreen([behind, front], [fx, 300], v, 10)).toBe(front);
    // Within half a pixel of each other on screen, the front one wins from either side.
    const mid = { point: [500 + 100 * (10000 / 9200) + 3, 500, 0] as Vec3, name: 'mid' };
    const [mx] = screenPoint(mid.point, v)!;
    expect(Math.abs(mx - fx)).toBeLessThan(0.5);
    expect(nearestOnScreen([mid, front], [mx, 300], v, 10)).toBe(front);
    // Many candidates, listed far to near: the nearest on screen is found.
    const many = Array.from({ length: 200 }, (_, i) => ({ point: [500 + (200 - i), 500, 0] as Vec3 }));
    expect(nearestOnScreen(many, [400, 300], v, 10)).toBe(many[199]);
  });
});

describe('freeformToolInput', () => {
  const editing = () => {
    useStore.setState({ model: { ...s().model, freeforms: { ff: box } } as never });
    s().enterFreeformEdit('ff');
    s().startFreeformTool();
  };

  it('outside an edit mode it carries the ray only', () => {
    const v = view();
    useStore.setState({ model: { ...s().model, freeforms: { ff: box } } as never });
    s().startFreeformTool();
    const input = freeformToolInput(rayAt(v, [400, 300]), [400, 300], v, s());
    expect(input.planeHit).toBeUndefined();
    expect(input.snapPoint).toBeUndefined();
  });

  it('at "pick a plane" it names the face of the free form in edit under the cursor; while drawing, the corner near it', () => {
    editing();
    const v = view();
    const mid = freeformToolInput(rayAt(v, [400, 300]), [400, 300], v, s());
    expect(mid.planeHit).toMatchObject({ source: { freeformId: 'ff', face: 1 }, plane: { normal: [0, 0, 1] } });
    expect(mid.planeHit!.point[2]).toBeCloseTo(1000, 3);
    expect(mid.planeHit!.outline).toEqual([[[0, 0, 1000], [1000, 0, 1000], [1000, 1000, 1000], [0, 1000, 1000]]]);
    expect(mid.planeHit!.triangles).toHaveLength(18);
    expect(mid.snapPoint).toBeUndefined();
    expect(mid.axisTolerance).toBeCloseTo(FREEFORM_AXIS_PX * mmPerPixel(mid.planeHit!.point, v), 6);
    // The same face keeps one outline while the cursor moves over it.
    expect(freeformToolInput(rayAt(v, [410, 310]), [410, 310], v, s()).planeHit!.outline).toBe(mid.planeHit!.outline);

    // No snap point before the plane is picked: the step picks faces.
    const corner = screenPoint([1000, 1000, 1000], v)!;
    const px: [number, number] = [corner[0] - 3, corner[1] + 3];
    expect(freeformToolInput(rayAt(v, px), px, v, s()).snapPoint).toBeUndefined();

    // Through the store: the click picks the top face as the plane and the host, and places no point.
    s().freeformToolCursor(mid);
    expect(s().freeformTool?.candidate).toMatchObject({ hostFace: 1, onFloor: false, outline: mid.planeHit!.outline });
    s().freeformToolClick(mid);
    expect(s().freeformTool).toMatchObject({ hostFace: 1, plane: { normal: [0, 0, 1] }, points: [], candidate: null });
    // Then the corner near the cursor is offered, and the first point lands on it.
    const near = freeformToolInput(rayAt(v, px), px, v, s());
    expect(near.planeHit).toBeUndefined();
    expect(near.snapPoint?.kind).toBe('vertex');
    s().freeformToolClick(near);
    expect(s().freeformTool).toMatchObject({ hostFace: 1, points: [[1000, 1000, 1000]], snap: { kind: 'vertex' } });
  });

  it('a scene face in front of the free form in edit is the one picked; one at the same depth leaves the host', () => {
    editing();
    const v = view();
    const ray = rayAt(v, [400, 300]);
    const face = (z: number) => ({
      plane: { origin: [0, 0, z] as Vec3, normal: [0, 0, 1] as Vec3 },
      triangles: [0],
      positions: [0, 0, z, 9, 0, z, 9, 9, z],
      outline: [[[0, 0, z], [9, 0, z], [9, 9, z]] as Vec3[]],
      vertices: [] as Vec3[],
    });
    const above = freeformToolInput(ray, [400, 300], v, s(), { hit: { distance: 7000, point: [500, 500, 3000], face: face(3000) }, vertices: [] });
    expect(above.planeHit?.source).toBeUndefined();
    expect(above.planeHit).toMatchObject({ plane: { origin: [0, 0, 3000] }, point: [500, 500, 3000], triangles: [0, 0, 3000, 9, 0, 3000, 9, 9, 3000] });
    // The free form in edit is drawn in the scene too: its own face at the same depth is the host.
    const same = freeformToolInput(ray, [400, 300], v, s(), { hit: { distance: 9000, point: [500, 500, 1000], face: face(1000) }, vertices: [] });
    expect(same.planeHit?.source).toEqual({ freeformId: 'ff', face: 1 });
  });

  it('while drawing it snaps to a vertex of any solid at the cursor, before a midpoint of the free form in edit; Shift is passed on', () => {
    editing();
    const v = view();
    s().freeformToolClick(freeformToolInput(rayAt(v, [400, 300]), [400, 300], v, s()));
    // A vertex of another solid, 2 m above the plane, right by the top edge's midpoint on screen.
    const other: Vec3 = [520, 0, 3000];
    const at = screenPoint([500, 0, 1000], v)!;
    const alone = freeformToolInput(rayAt(v, at), at, v, s());
    expect(alone.snapPoint).toEqual({ point: [500, 0, 1000], kind: 'midpoint' });
    const seen = screenPoint(other, v)!;
    const px: [number, number] = [seen[0] + 2, seen[1]];
    const withScene = freeformToolInput(rayAt(v, px), px, v, s(), { hit: null, vertices: [other] }, true);
    expect(withScene.snapPoint).toEqual({ point: other, kind: 'vertex' });
    expect(withScene.shift).toBe(true);
    // The slice lays it into the plane: the marker and the point are its foot there.
    s().freeformToolCursor(withScene);
    expect(s().freeformTool).toMatchObject({ cursor: [520, 0, 1000], snap: { kind: 'vertex' } });
  });

  it('offers the first point of a polygon to close on once it has three points', () => {
    const v = view();
    s().setFreeformShape('polygon');
    s().startFreeformTool();
    s().freeformToolClick({ ray: { origin: [0, 0, 9000], dir: [0, 0, -1] } });
    for (const p of [[3000, 0], [4000, 0], [4000, 800]] as [number, number][]) s().freeformToolClick({ ray: { origin: [p[0], p[1], 9000], dir: [0, 0, -1] } });
    const first = screenPoint([3000, 0, 0], v)!;
    const px: [number, number] = [first[0] + 4, first[1]];
    const input = freeformToolInput(rayAt(v, px), px, v, s());
    expect(input.snapPoint).toEqual({ point: [3000, 0, 0], kind: 'close' });
    s().freeformToolClick(input);
    expect(Object.values(s().model.freeforms ?? {})).toHaveLength(1);
  });

  it('a push/pull snaps to a corner off the pushed face, never to its own', () => {
    const v = view();
    const bottom = screenPoint([1000, 1000, 0], v)!;
    const top = screenPoint([1000, 1000, 1000], v)!;
    expect(pushPullSnapPoint(box, 1, top, v)?.[2]).not.toBe(1000);
    expect(pushPullSnapPoint(box, 1, bottom, v)).toEqual([1000, 1000, 0]);
    expect(pushPullSnapPoint(box, 99, bottom, v)).toBeUndefined();
  });

  it('a push/pull snaps to a vertex of another solid, off the pushed face', () => {
    const v = view();
    const other: [number, number, number] = [2500, 400, 1800];
    const onPlane: [number, number, number] = [2500, 400, 1000];
    expect(pushPullSnapPoint(box, 1, screenPoint(other, v)!, v, [other])).toEqual(other);
    expect(pushPullSnapPoint(box, 1, screenPoint(onPlane, v)!, v, [onPlane])).not.toEqual(onPlane);
  });

  it('a push/pull and a face in progress snap to a vertex of the scene that a face covers', () => {
    const v = view();
    const solid = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    const scene = new THREE.Scene();
    // A block beside the box whose corner at (2500, 400, 1800) lies under a wide cover.
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(600, 600, 1800).translate(2800, 700, 900), solid));
    const cover = new THREE.Mesh(new THREE.PlaneGeometry(9000, 9000), solid);
    cover.position.set(500, 500, 3000);
    scene.add(cover);
    scene.updateMatrixWorld(true);
    const hidden: Vec3 = [2500, 400, 1800];
    const px = screenPoint(hidden, v)!;
    const at: [number, number] = [px[0] + 3, px[1] - 2];
    const probe = probeScene(scene, v, at, newScenePickCache(), 10);
    expect(probe.hit!.face.plane.origin[2]).toBeCloseTo(3000, 3);
    expect(pushPullSnapPoint(box, 1, at, v, probe.vertices)).toEqual(hidden);

    editing();
    s().freeformToolClick(freeformToolInput(rayAt(v, [400, 300]), [400, 300], v, s()));
    const input = freeformToolInput(rayAt(v, at), at, v, s(), probe);
    expect(input.snapPoint).toEqual({ point: hidden, kind: 'vertex' });
  });
});

describe('the second press of a double-click', () => {
  const down = (x: number, y: number): Ray3 => ({ origin: [x, y, 50000], dir: [0, 0, -1] });
  const freeforms = () => Object.values(s().model.freeforms ?? {});
  /** A left press at client (px, py) that lands on the ground at (x, y). */
  const press = (mem: FreeformPressMemory, now: number, px: number, py: number, x: number, y: number) =>
    freeformToolPress(mem, now, px, py, () => ({ ray: down(x, y) }));

  /** Arms the tool and picks the floor plane (a press long before the ones under test). */
  const arm = (mem: FreeformPressMemory) => {
    s().startFreeformTool();
    press(mem, 0, 700, 500, 0, 0);
    expect(s().freeformTool).toMatchObject({ onFloor: true, points: [] });
  };

  it('on the closing corner of a rectangle picks no plane and starts no new face', () => {
    const mem: FreeformPressMemory = { current: null };
    arm(mem);
    press(mem, 1000, 100, 100, 0, 0);
    press(mem, 3000, 400, 300, 4000, 3000);
    expect(freeforms()).toHaveLength(1);
    press(mem, 3150, 401, 300, 4000, 3000);
    expect(s().freeformTool).toMatchObject({ plane: null, points: [] });
    // The next deliberate click picks the plane of the next face, and a third quick one counts again.
    press(mem, 3300, 401, 300, 6000, 0);
    expect(s().freeformTool).toMatchObject({ plane: { normal: [0, 0, 1] }, points: [] });
    press(mem, 5000, 401, 300, 6000, 0);
    expect(s().freeformTool?.points).toEqual([[6000, 0, 0]]);
  });

  it('on the click that picked the plane places no first corner', () => {
    const mem: FreeformPressMemory = { current: null };
    s().startFreeformTool();
    press(mem, 1000, 100, 100, 0, 0);
    press(mem, 1150, 100, 100, 0, 0);
    expect(s().freeformTool).toMatchObject({ onFloor: true, points: [] });
  });

  it('on the first corner of a rectangle sends no empty rectangle', () => {
    const mem: FreeformPressMemory = { current: null };
    arm(mem);
    press(mem, 1000, 100, 100, 0, 0);
    press(mem, 1150, 100, 100, 0, 0);
    expect(s().notice).toBeNull();
    expect(s().freeformTool?.points).toEqual([[0, 0, 0]]);
    expect(freeforms()).toHaveLength(0);
  });

  it('on the first point that closed a polygon starts no new polygon', () => {
    const mem: FreeformPressMemory = { current: null };
    s().setFreeformShape('polygon');
    arm(mem);
    press(mem, 1000, 100, 100, 0, 0);
    press(mem, 2000, 300, 100, 3000, 0);
    press(mem, 3000, 300, 300, 3000, 2000);
    press(mem, 4000, 100, 100, 0, 0);
    expect(freeforms()).toHaveLength(1);
    press(mem, 4100, 100, 100, 0, 0);
    expect(s().freeformTool).toMatchObject({ plane: null, points: [] });
  });

  it('two presses apart in time or on screen both count', () => {
    const mem: FreeformPressMemory = { current: null };
    arm(mem);
    press(mem, 1000, 100, 100, 0, 0);
    press(mem, 1100, 140, 100, 4000, 3000);
    expect(freeforms()).toHaveLength(1);
    press(mem, 2000, 140, 100, 6000, 0);
    expect(s().freeformTool).toMatchObject({ onFloor: true, points: [] });
    press(mem, 2100, 180, 100, 6000, 0);
    expect(s().freeformTool?.points).toEqual([[6000, 0, 0]]);
  });
});

describe('a ghosted instanced mesh', () => {
  it('answers no ray, so it does not occlude the face behind it; its own raycast is back when the ghost ends', () => {
    const scene = new THREE.Scene();
    const face = new THREE.Mesh(new THREE.PlaneGeometry(1000, 1000), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    const lod = new THREE.InstancedMesh(new THREE.BoxGeometry(200, 200, 200), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }), 1);
    lod.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 0, 2000));
    lod.instanceMatrix.needsUpdate = true;
    scene.add(face, lod);
    scene.updateMatrixWorld(true);
    const ray = new THREE.Ray(new THREE.Vector3(0, 0, 5000), new THREE.Vector3(0, 0, -1));

    expect(isFrontHit(scene, ray, face, 5000)).toBe(false);
    setGhostRaycast(lod, true);
    expect(isFrontHit(scene, ray, face, 5000)).toBe(true);
    setGhostRaycast(lod, false);
    expect(lod.raycast).toBe(THREE.InstancedMesh.prototype.raycast);
    expect(isFrontHit(scene, ray, face, 5000)).toBe(false);
  });
});

describe('a push/pull click in the 3D view (push to distance)', () => {
  /** The overlay's click: the pull is read where the click is (the snap near it), then the click goes to the store. */
  const clickAt = (v: ReturnType<typeof view>, px: [number, number]) => {
    s().pushPullCursor3d(rayAt(v, px), pushPullSnapPoint(box, 1, px, v));
    s().pushPullClick();
  };
  const pulling = () => {
    useStore.setState({ model: { ...s().model, freeforms: { ff: box } } as never });
    s().enterFreeformEdit('ff');
    s().startPushPullFreeformFace('ff', 1); // the top, at z = 1000
    s().markPushPullToDistance();
  };
  const top = () => Math.max(...s().model.freeforms!.ff.vertices.map((p) => p[2]));

  it('a snapped click sets the reference and applies nothing; a click with the reference set applies', () => {
    const v = view();
    pulling();
    const model = s().model;
    clickAt(v, screenPoint([1000, 1000, 0], v)!);
    expect(s().model).toBe(model);
    expect(s().pushpull?.ref).toEqual({ point: [1000, 1000, 0], along: -1000, side: 1 });
    s().setPushPullRefDistance(1500); // 1.5 m over the bottom corner
    clickAt(v, screenPoint([1000, 1000, 0], v)!); // on the same snap: it applies
    expect(s().pushpull).toBeNull();
    expect(top()).toBe(1500);
  });

  it('an unsnapped click applies at once', () => {
    const v = view();
    pulling();
    clickAt(v, [650, 300]);
    expect(s().pushpull).toBeNull();
    expect(top()).not.toBe(1000);
  });
});

describe('the push/pull measure and box place', () => {
  const axis = { anchor: [500, 500, 1000] as Vec3, normal: [0, 0, 1] as Vec3 };
  it('plain: from the anchor to where the push puts it; the box at its middle, along the push direction', () => {
    const m = pushPullMeasure(axis, { distance: 600 });
    expect(m).toEqual({ from: [500, 500, 1000], to: [500, 500, 1600] });
    expect(pushPullBoxPlace(m, axis.normal)).toEqual({ at: [500, 500, 1300], dir: [0, 0, 1], part: { near: m.from, far: m.to, side: 1 } });
  });
  it('from a reference: from the reference point square to the pushed face; a box with no number keeps it at the reference', () => {
    const ref = { point: [2000, 0, 0] as Vec3, along: -1000, side: 1 as const };
    expect(pushPullMeasure(axis, { distance: 500, ref })).toEqual({ from: [2000, 0, 0], to: [2000, 0, 1500] });
    expect(pushPullMeasure(axis, { distance: NaN, ref }).to).toEqual([2000, 0, 0]);
    expect(pushPullMeasure(axis, { distance: 500, ref }, 0.3).from).toEqual([2000, 0, 0.3]);
    expect(pushPullBoxText(1499.6)).toBe('1500');
    expect(pushPullBoxText(NaN)).toBe('');
  });
});
