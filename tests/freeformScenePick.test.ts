/**
 * The Free form tool's read of the 3D scene (freeformScenePick.ts): the planar
 * face under a ray on whatever is drawn. Plain three objects and a real
 * SolidBatcher, no canvas.
 *
 * - a mesh in a moved, turned group gives a world plane and a world outline;
 * - an instanced mesh gives the face of the instance hit;
 * - a ghost whose own raycast is switched off is still picked (it is drawn);
 * - unseen meshes, the tool's overlay, fully transparent pick surfaces and fat
 *   lines are passed through;
 * - a merged face bucket and an instanced class answer for their shown solids,
 *   for their ghosts only where a ghost pass draws them, never for parked ones;
 * - with a reach, every drawn vertex within it on screen is given to snap to,
 *   also one behind a face; none outside the reach, behind the camera, or of a
 *   solid a bucket does not draw.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { SolidBatcher, placementMatrix, type BatchEntrySpec, type FaceBucketOut, type FaceLook, type InstBucketOut } from '../src/render/scene3d/solidBatch';
import { setGhostRaycast } from '../src/render/scene3d/ghostOthers';
import { MAX_NEAR_VERTICES, newScenePickCache, probeScene, sceneDrawables, sceneFaceHit, sceneRayDistance } from '../src/render/scene3d/freeformScenePick';

const SOLID = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
const downAt = (x: number, y: number, z = 50000) => new THREE.Ray(new THREE.Vector3(x, y, z), new THREE.Vector3(0, 0, -1));
const close = (a: readonly number[], b: readonly number[], eps = 1e-6) => a.every((v, i) => Math.abs(v - b[i]) < eps);

/** A 2 x 1 x 3 m box whose base corner sits at the origin of its own frame. */
const boxMesh = (): THREE.Mesh => new THREE.Mesh(new THREE.BoxGeometry(2000, 1000, 3000).translate(1000, 500, 1500), SOLID);

type View = { camera: THREE.Camera; width: number; height: number };
/** An 800 x 600 view straight down on (x, y) from 10 m up, 45 degree lens. */
const view = (x = 500, y = 500): View => {
  const camera = new THREE.PerspectiveCamera(45, 800 / 600, 10, 100000);
  camera.position.set(x, y, 10000);
  camera.up.set(0, 1, 0);
  camera.lookAt(x, y, 0);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  return { camera, width: 800, height: 600 };
};
const pixelOf = (p: readonly number[], v: View): [number, number] => {
  const q = new THREE.Vector3(p[0], p[1], p[2]).project(v.camera);
  return [((q.x + 1) / 2) * v.width, ((1 - q.y) / 2) * v.height];
};
const has = (vertices: readonly (readonly number[])[], p: readonly number[]) => vertices.some((q) => close(q, p, 1e-3));

describe('sceneFaceHit on plain meshes', () => {
  it('reads the face of a mesh in a moved and turned group in world space', () => {
    const scene = new THREE.Scene();
    const group = new THREE.Group();
    group.position.set(5000, 2000, 100);
    group.rotation.z = Math.PI / 2; // the box's +X runs along world +Y
    group.add(boxMesh());
    scene.add(group);
    scene.updateMatrixWorld(true);

    const top = sceneFaceHit(scene, downAt(4500, 3000))!;
    expect(top.distance).toBeCloseTo(50000 - 3100, 6);
    expect(close(top.point, [4500, 3000, 3100])).toBe(true);
    expect(top.face.plane.normal).toEqual([0, 0, 1]);
    expect(top.face.triangles).toHaveLength(2);
    expect(top.face.outline).toHaveLength(1);
    const xs = top.face.outline[0].map((p) => p[0]).sort((a, b) => a - b);
    const ys = top.face.outline[0].map((p) => p[1]).sort((a, b) => a - b);
    expect(close([xs[0], xs[3], ys[0], ys[3]], [4000, 5000, 2000, 4000], 1e-3)).toBe(true);

    // From the east the side at world x = 5000 is hit; its plane looks at the eye.
    const side = sceneFaceHit(scene, new THREE.Ray(new THREE.Vector3(20000, 3000, 1500), new THREE.Vector3(-1, 0, 0)))!;
    expect(side.face.plane.normal).toEqual([1, 0, 0]);
    expect(side.face.plane.origin[0]).toBeCloseTo(5000, 3);
    // Over empty space there is no face.
    expect(sceneFaceHit(scene, downAt(-9000, -9000))).toBeNull();
  });

  it('a plane hit from behind is turned to the eye (a double-sided face seen from below)', () => {
    const scene = new THREE.Scene();
    const slab = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000), SOLID);
    slab.position.z = 2700;
    scene.add(slab);
    scene.updateMatrixWorld(true);
    const below = sceneFaceHit(scene, new THREE.Ray(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 1)))!;
    expect(below.face.plane.normal).toEqual([0, 0, -1]);
    expect(sceneFaceHit(scene, downAt(0, 0))!.face.plane.normal).toEqual([0, 0, 1]);
  });

  it('reads the instance that was hit of an instanced mesh, also while it is a ghost that answers no ray', () => {
    const scene = new THREE.Scene();
    const lod = new THREE.InstancedMesh(new THREE.BoxGeometry(200, 200, 200), SOLID, 2);
    lod.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 0, 100));
    lod.setMatrixAt(1, new THREE.Matrix4().makeRotationZ(Math.PI / 4).setPosition(3000, 0, 1100));
    lod.instanceMatrix.needsUpdate = true;
    scene.add(lod);
    scene.updateMatrixWorld(true);

    const second = sceneFaceHit(scene, downAt(3000, 0))!;
    expect(second.face.plane.normal).toEqual([0, 0, 1]);
    expect(second.face.plane.origin[2]).toBeCloseTo(1200, 3);
    // The outline is the turned square of that instance: its corners sit on the axes through its centre.
    const reach = second.face.outline[0].map((p) => Math.hypot(p[0] - 3000, p[1])).map((d) => Math.round(d));
    expect(reach).toEqual([141, 141, 141, 141]);
    expect(sceneFaceHit(scene, downAt(0, 0))!.face.plane.origin[2]).toBeCloseTo(200, 3);

    setGhostRaycast(lod, true);
    expect(new THREE.Raycaster(new THREE.Vector3(0, 0, 5000), new THREE.Vector3(0, 0, -1)).intersectObject(lod)).toHaveLength(0);
    expect(sceneFaceHit(scene, downAt(0, 0))!.face.plane.origin[2]).toBeCloseTo(200, 3);
  });

  it('passes through what is not a drawn face: unseen meshes, the overlay, transparent pick surfaces, fat lines', () => {
    const scene = new THREE.Scene();
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(9000, 9000), SOLID);
    scene.add(floor);
    const cover = (z: number, set: (m: THREE.Mesh) => void) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(9000, 9000), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
      m.position.z = z;
      set(m);
      scene.add(m);
      return m;
    };
    cover(100, (m) => (m.visible = false)); // the capture surface
    cover(200, (m) => (m.userData.freeformOverlay = true)); // a tint, a datum quad
    cover(300, (m) => Object.assign(m.material, { transparent: true, opacity: 0 })); // an unseen pick surface
    cover(400, (m) => ((m as unknown as { isLine2: boolean }).isLine2 = true)); // a fat edge line
    const hidden = new THREE.Group();
    hidden.visible = false;
    hidden.add(new THREE.Mesh(new THREE.PlaneGeometry(9000, 9000), SOLID));
    hidden.position.z = 500;
    scene.add(hidden);
    scene.updateMatrixWorld(true);

    expect(sceneDrawables(scene).map((d) => d.mesh)).toEqual([floor]);
    expect(sceneFaceHit(scene, downAt(10, 10))!.face.plane.origin[2]).toBe(0);
    // A translucent ghost is drawn, so it is a face.
    cover(600, (m) => Object.assign(m.material, { transparent: true, opacity: 0.2 }));
    scene.updateMatrixWorld(true);
    expect(sceneFaceHit(scene, downAt(10, 10))!.face.plane.origin[2]).toBe(600);
  });

  it('keeps a face while the cursor stays on it, and floods again when the mesh moves', () => {
    const scene = new THREE.Scene();
    const mesh = boxMesh();
    scene.add(mesh);
    scene.updateMatrixWorld(true);
    const cache = newScenePickCache();
    const a = sceneFaceHit(scene, downAt(500, 500), cache)!;
    const b = sceneFaceHit(scene, downAt(1500, 800), cache)!;
    expect(b.face.triangles).toBe(a.face.triangles);
    expect(cache.faces).toHaveLength(1);
    mesh.position.z = 400;
    scene.updateMatrixWorld(true);
    const c = sceneFaceHit(scene, downAt(500, 500), cache)!;
    expect(c.face.triangles).not.toBe(a.face.triangles);
    expect(c.face.plane.origin[2]).toBeCloseTo(3400, 3);
  });
});

describe('sceneRayDistance', () => {
  const sceneWith = (set?: (m: THREE.Mesh) => void): THREE.Scene => {
    const scene = new THREE.Scene();
    const mesh = boxMesh();
    set?.(mesh);
    scene.add(mesh);
    scene.updateMatrixWorld(true);
    return scene;
  };

  it('gives the distance to the nearest drawn face, null over empty space', () => {
    expect(sceneRayDistance(sceneWith(), downAt(500, 500))).toBeCloseTo(50000 - 3000, 6);
    expect(sceneRayDistance(new THREE.Scene(), downAt(500, 500))).toBeNull();
  });

  it('of two meshes under the ray the nearer answers, whichever the scene holds first', () => {
    /** The box at a third of its height: its top is at z 1000. */
    const low = (): THREE.Mesh => {
      const m = boxMesh();
      m.scale.z = 1 / 3;
      return m;
    };
    for (const meshes of [[boxMesh(), low()], [low(), boxMesh()]]) {
      const scene = new THREE.Scene();
      scene.add(...meshes);
      scene.updateMatrixWorld(true);
      expect(sceneRayDistance(scene, downAt(500, 500))).toBeCloseTo(50000 - 3000, 6);
    }
  });

  it('passes through what is no part of the model (the sky, a lamp body) and the overlay of the tool', () => {
    expect(sceneRayDistance(sceneWith((m) => (m.userData.notModel = true)), downAt(500, 500))).toBeNull();
    expect(sceneRayDistance(sceneWith((m) => (m.userData.freeformOverlay = true)), downAt(500, 500))).toBeNull();
  });

  it('the ground under a planting area answers, though it is flagged as overlay and its own raycast is off', () => {
    const ground = (m: THREE.Mesh): void => {
      m.raycast = () => {};
      Object.assign(m.userData, { freeformOverlay: true, plantingGround: true });
    };
    expect(sceneRayDistance(sceneWith(ground), downAt(500, 500))).toBeCloseTo(50000 - 3000, 6);
    // Hidden with its group, it is not drawn.
    const scene = sceneWith(ground);
    const group = new THREE.Group();
    group.add(...scene.children);
    group.visible = false;
    scene.add(group);
    expect(sceneRayDistance(scene, downAt(500, 500))).toBeNull();
  });

  it('a ghost whose own raycast is switched off still answers: it is drawn', () => {
    const scene = sceneWith((m) => setGhostRaycast(m, true));
    expect(new THREE.Raycaster(new THREE.Vector3(500, 500, 50000), new THREE.Vector3(0, 0, -1)).intersectObjects(scene.children)).toHaveLength(0);
    expect(sceneRayDistance(scene, downAt(500, 500))).toBeCloseTo(50000 - 3000, 6);
  });
});

describe('sceneFaceHit on the merged buckets', () => {
  const LOOK: FaceLook = { color: '#94a3b8', metalness: 0.05, roughness: 0.85, polygonOffset: false, castShadow: false, receiveShadow: false };
  const unit = (): THREE.BufferGeometry => new THREE.BoxGeometry(1000, 1000, 1000).translate(500, 500, 500).toNonIndexed();
  const spec = (geom: THREE.BufferGeometry, at: [number, number, number], name: string, ghost = false): BatchEntrySpec => ({
    geom,
    face: LOOK,
    edgePoints: null,
    edge: null,
    matrix: placementMatrix(at),
    pick: { candidate: { kind: 'wall', id: name } },
    ...(ghost ? { ghost: true } : {}),
  });
  /** The meshes SolidBatchLayer mounts for a bucket: its shown pass, and its ghost pass when asked. */
  const mount = (scene: THREE.Scene, out: FaceBucketOut | InstBucketOut, ghostPass: boolean) => {
    const make = (ghost: boolean) => {
      const m =
        out.kind === 'face'
          ? new THREE.Mesh(ghost ? out.ghostGeometry : out.geometry, SOLID)
          : Object.assign(new THREE.InstancedMesh(out.geometry, SOLID, 0), { instanceMatrix: out.instanceMatrix });
      m.raycast = () => undefined;
      m.userData = { batch: ghost ? 'ghost' : out.kind, bucketOut: out };
      scene.add(m);
    };
    make(false);
    if (ghostPass) make(true);
    scene.updateMatrixWorld(true);
  };

  it('a face bucket: two solids standing flush share one top face; a parked one is no face; a ghost only with its pass', () => {
    const b = new SolidBatcher();
    const tokens = [{}, {}, {}, {}];
    const g = unit();
    b.set(tokens[0], spec(g, [0, 0, 0], 'a'));
    b.set(tokens[1], spec(g, [1000, 0, 0], 'b')); // flush with a
    b.set(tokens[2], spec(g, [5000, 0, 0], 'parked'));
    b.set(tokens[3], spec(g, [8000, 0, 0], 'ghost', true));
    b.flush();
    b.park(tokens[2]);
    b.flush();
    const out = b.snapshot().find((x): x is FaceBucketOut => x.kind === 'face')!;

    const scene = new THREE.Scene();
    mount(scene, out, false);
    expect(sceneDrawables(scene)).toHaveLength(1);
    const top = sceneFaceHit(scene, downAt(500, 500))!;
    expect(top.face.plane.origin[2]).toBeCloseTo(1000, 3);
    expect(top.face.triangles).toHaveLength(4);
    const xs = top.face.outline.flat().map((p) => p[0]);
    expect([Math.min(...xs), Math.max(...xs)]).toEqual([0, 2000]);
    expect(sceneFaceHit(scene, downAt(5500, 500))).toBeNull();
    expect(sceneFaceHit(scene, downAt(8500, 500))).toBeNull();

    // With the ghost pass mounted (an edit mode ghosts the rest) the ghost is drawn, so it is a face.
    const ghosted = new THREE.Scene();
    mount(ghosted, out, true);
    expect(sceneDrawables(ghosted)).toHaveLength(1);
    expect(sceneFaceHit(ghosted, downAt(8500, 500))!.face.plane.origin[2]).toBeCloseTo(1000, 3);
    expect(sceneFaceHit(ghosted, downAt(5500, 500))).toBeNull();
  });

  it('an instanced class: the face of the instance under the ray, in world space', () => {
    const b = new SolidBatcher({ instancing: { promote: 2, demote: 1 } });
    const g = unit();
    for (let i = 0; i < 4; i++) b.set({ i }, spec(g, [i * 3000, 0, i * 100], `s${i}`));
    b.flush();
    const out = b.snapshot().find((x): x is InstBucketOut => x.kind === 'inst');
    expect(out).toBeDefined();
    const scene = new THREE.Scene();
    mount(scene, out!, false);
    const hit = sceneFaceHit(scene, downAt(6500, 500))!;
    expect(hit.face.plane.normal).toEqual([0, 0, 1]);
    expect(hit.face.plane.origin[2]).toBeCloseTo(1200, 3);
    expect(hit.face.triangles).toHaveLength(2);
    const xs = hit.face.outline[0].map((p) => p[0]);
    expect([Math.min(...xs), Math.max(...xs)].map(Math.round)).toEqual([6000, 7000]);
  });

  it('a face bucket gives the vertices of the solids it draws near the cursor: no parked one, a ghost only with its pass', () => {
    const b = new SolidBatcher();
    const tokens = [{}, {}, {}];
    const g = unit();
    b.set(tokens[0], spec(g, [0, 0, 0], 'a'));
    b.set(tokens[1], spec(g, [5000, 0, 0], 'parked'));
    b.set(tokens[2], spec(g, [8000, 0, 0], 'ghost', true));
    b.flush();
    b.park(tokens[1]);
    b.flush();
    const out = b.snapshot().find((x): x is FaceBucketOut => x.kind === 'face')!;
    const near = (scene: THREE.Scene, p: [number, number, number]) => {
      const v = view(p[0], p[1]);
      return probeScene(scene, v, pixelOf(p, v), newScenePickCache(), 10).vertices;
    };

    const scene = new THREE.Scene();
    mount(scene, out, false);
    // The shown solid's top corner, and the bottom corner under it (straight below the eye, so on the same pixel).
    const shown = near(scene, [1000, 1000, 1000]);
    expect(shown).toHaveLength(2);
    expect(close(shown[0], [1000, 1000, 1000], 1e-3)).toBe(true);
    expect(close(shown[1], [1000, 1000, 0], 1e-3)).toBe(true);
    expect(near(scene, [6000, 1000, 1000])).toHaveLength(0);
    expect(near(scene, [9000, 1000, 1000])).toHaveLength(0);

    const ghosted = new THREE.Scene();
    mount(ghosted, out, true);
    expect(has(near(ghosted, [9000, 1000, 1000]), [9000, 1000, 1000])).toBe(true);
    expect(near(ghosted, [6000, 1000, 1000])).toHaveLength(0);
  });

  it('an instanced class gives the vertices of the instance near the cursor in world space, none of a parked instance', () => {
    const b = new SolidBatcher({ instancing: { promote: 2, demote: 1 } });
    const g = unit();
    const tokens = [0, 1, 2, 3].map((i) => ({ i }));
    tokens.forEach((t, i) => b.set(t, spec(g, [i * 3000, 0, i * 100], `s${i}`)));
    b.flush();
    const out = b.snapshot().find((x): x is InstBucketOut => x.kind === 'inst')!;
    const scene = new THREE.Scene();
    mount(scene, out, false);
    const v = view(7000, 1000);
    const corner = probeScene(scene, v, pixelOf([7000, 1000, 1200], v), newScenePickCache(), 10).vertices;
    expect(corner).toHaveLength(2);
    expect(close(corner[0], [7000, 1000, 1200], 1e-3)).toBe(true);
    expect(close(corner[1], [7000, 1000, 200], 1e-3)).toBe(true);
    // Between two instances nothing is within reach.
    expect(probeScene(scene, v, pixelOf([5000, 1000, 1200], v), newScenePickCache(), 10).vertices).toHaveLength(0);

    b.park(tokens[2]);
    b.flush();
    const after = b.snapshot().find((x): x is InstBucketOut => x.kind === 'inst')!;
    const parked = new THREE.Scene();
    mount(parked, after, false);
    expect(probeScene(parked, v, pixelOf([7000, 1000, 1200], v), newScenePickCache(), 10).vertices).toHaveLength(0);
    const w = view(4000, 1000);
    expect(has(probeScene(parked, w, pixelOf([4000, 1000, 1100], w), newScenePickCache(), 10).vertices, [4000, 1000, 1100])).toBe(true);
  });
});

describe('probeScene', () => {
  const unitBox = () => new THREE.Mesh(new THREE.BoxGeometry(1000, 1000, 1000).translate(500, 500, 500), SOLID);
  const sceneOf = (...meshes: THREE.Object3D[]) => {
    const scene = new THREE.Scene();
    scene.add(...meshes);
    scene.updateMatrixWorld(true);
    return scene;
  };

  it('at "pick a plane" (no reach) it gives the face under the cursor and that face\'s vertices', () => {
    const scene = sceneOf(unitBox());
    const v = view();
    const centre = probeScene(scene, v, [400, 300], newScenePickCache());
    expect(centre.hit!.face.plane.origin[2]).toBeCloseTo(1000, 3);
    expect(centre.vertices).toHaveLength(4);
    const corner = pixelOf([1000, 1000, 1000], v);
    const outside = probeScene(scene, v, [corner[0] + 5, corner[1] - 5], newScenePickCache());
    expect(outside.hit).toBeNull();
    expect(outside.vertices).toHaveLength(0);
  });

  it('with a reach it gives the vertices within it on screen, each once, from over the face and from beside the solid', () => {
    const scene = sceneOf(unitBox());
    const v = view();
    // In the middle of the top no vertex is within reach; the face is still read.
    const centre = probeScene(scene, v, [400, 300], newScenePickCache(), 10);
    expect(centre.hit!.face.plane.origin[2]).toBeCloseTo(1000, 3);
    expect(centre.vertices).toHaveLength(0);
    // A box corner is three vertices of the geometry: it comes back once.
    const corner = pixelOf([1000, 1000, 1000], v);
    const tight = probeScene(scene, v, corner, newScenePickCache(), 3).vertices;
    expect(tight).toHaveLength(1);
    expect(close(tight[0], [1000, 1000, 1000], 1e-3)).toBe(true);
    // Just outside the outline no face is under the cursor; the corner is still within reach.
    const outside = probeScene(scene, v, [corner[0] + 5, corner[1] - 5], newScenePickCache(), 10);
    expect(outside.hit).toBeNull();
    expect(has(outside.vertices, [1000, 1000, 1000])).toBe(true);
  });

  it('a vertex behind a face is given: the corner under a cover, and the far corner behind the near one, nearest on screen first', () => {
    const cover = new THREE.Mesh(new THREE.PlaneGeometry(9000, 9000), SOLID);
    cover.position.set(500, 500, 2000);
    const scene = sceneOf(unitBox(), cover);
    const v = view();
    const corner = pixelOf([1000, 1000, 1000], v);
    const probe = probeScene(scene, v, corner, newScenePickCache(), 10);
    // The cover is the face under the cursor; the box corners under it are offered all the same.
    expect(probe.hit!.face.plane.origin[2]).toBeCloseTo(2000, 3);
    expect(probe.vertices).toHaveLength(2);
    expect(close(probe.vertices[0], [1000, 1000, 1000], 1e-3)).toBe(true);
    // The bottom corner sits a few pixels inwards (it is farther from the eye) and behind the box's own top.
    expect(close(probe.vertices[1], [1000, 1000, 0], 1e-3)).toBe(true);
    // On the bottom corner's pixel that one comes first.
    const low = probeScene(scene, v, pixelOf([1000, 1000, 0], v), newScenePickCache(), 10).vertices;
    expect(close(low[0], [1000, 1000, 0], 1e-3)).toBe(true);
  });

  it('a vertex outside the reach is not given, nor one of an unseen mesh or of the tool\'s own overlay', () => {
    const hidden = unitBox();
    hidden.position.x = 3000;
    hidden.visible = false;
    const overlay = unitBox();
    overlay.position.x = -3000;
    overlay.userData.freeformOverlay = true;
    const scene = sceneOf(unitBox(), hidden, overlay);
    const v = view();
    const corner = pixelOf([1000, 1000, 1000], v);
    expect(probeScene(scene, v, [corner[0] + 30, corner[1]], newScenePickCache(), 10).vertices).toHaveLength(0);
    expect(probeScene(scene, v, [corner[0] + 9, corner[1]], newScenePickCache(), 10).vertices).toHaveLength(1);
    expect(probeScene(scene, v, [corner[0] + 11, corner[1]], newScenePickCache(), 10).vertices).toHaveLength(0);
    expect(probeScene(scene, v, pixelOf([4000, 1000, 1000], v), newScenePickCache(), 10).vertices).toHaveLength(0);
    expect(probeScene(scene, v, pixelOf([-2000, 1000, 1000], v), newScenePickCache(), 10).vertices).toHaveLength(0);
  });

  it('a vertex behind the camera is not given, though its projection lands on the cursor', () => {
    const above = unitBox();
    above.position.z = 20000; // the eye is at z = 10000 looking down
    const scene = sceneOf(above);
    const v = view();
    const p = [1000, 1000, 21000];
    // The mirrored pixel a plain divide by w gives for a point behind the eye.
    const mirrored = pixelOf(p, v);
    expect(mirrored.every(Number.isFinite)).toBe(true);
    expect(probeScene(scene, v, mirrored, newScenePickCache(), 10).vertices).toHaveLength(0);
    // Seen from the other side the same vertex is given.
    const up = new THREE.PerspectiveCamera(45, 800 / 600, 10, 100000);
    up.position.set(500, 500, 10000);
    up.up.set(0, 1, 0);
    up.lookAt(500, 500, 30000);
    up.updateMatrixWorld(true);
    const w: View = { camera: up, width: 800, height: 600 };
    expect(has(probeScene(scene, w, pixelOf(p, w), newScenePickCache(), 10).vertices, p)).toBe(true);
  });

  it('an instanced mesh gives the vertices of each instance in world space; an orthographic view reads the same way', () => {
    const lod = new THREE.InstancedMesh(new THREE.BoxGeometry(200, 200, 200), SOLID, 2);
    lod.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 0, 100));
    lod.setMatrixAt(1, new THREE.Matrix4().makeRotationZ(Math.PI / 4).setPosition(3000, 0, 1100));
    lod.instanceMatrix.needsUpdate = true;
    const group = new THREE.Group();
    group.position.y = 500;
    group.add(lod);
    const scene = sceneOf(group);
    // The turned instance's corner on the +X side of its centre.
    const corner = [3000 + Math.SQRT2 * 100, 500, 1200];
    const v = view(3000, 500);
    expect(has(probeScene(scene, v, pixelOf(corner, v), newScenePickCache(), 6).vertices, corner)).toBe(true);

    const camera = new THREE.OrthographicCamera(-4000, 4000, 3000, -3000, 10, 100000);
    camera.position.set(3000, 500, 10000);
    camera.up.set(0, 1, 0);
    camera.lookAt(3000, 500, 0);
    camera.updateMatrixWorld(true);
    camera.updateProjectionMatrix();
    const o: View = { camera, width: 800, height: 600 };
    const found = probeScene(scene, o, pixelOf(corner, o), newScenePickCache(), 6).vertices;
    // Straight down, the top and the bottom corner share a pixel: the top one is nearer the eye.
    expect(found).toHaveLength(2);
    expect(close(found[0], corner, 1e-3)).toBe(true);
    expect(close(found[1], [corner[0], corner[1], 1000], 1e-3)).toBe(true);
    expect(probeScene(scene, o, [pixelOf(corner, o)[0] + 8, pixelOf(corner, o)[1]], newScenePickCache(), 6).vertices).toHaveLength(0);
  });

  it('on a 200 000 triangle mesh a probe reads the vertices near the cursor through the mesh\'s tree', { retry: 3 }, () => {
    const n = 317; // 2 n n = 200 978 triangles
    const g = new THREE.PlaneGeometry(31700, 31700, n, n).translate(15850, 15850, 0);
    const pos = g.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) pos.setZ(i, 300 * Math.sin(pos.getX(i) / 900) * Math.cos(pos.getY(i) / 700));
    expect(g.index!.count / 3).toBeGreaterThan(200000);
    const scene = sceneOf(new THREE.Mesh(g, SOLID));
    const v = view(15850, 15850);
    const at = (i: number): number[] => [pos.getX(i), pos.getY(i), pos.getZ(i)];
    // A grid vertex near the middle of the view (the grid is 100 mm, about 8 px here).
    const mid = 159 * (n + 1) + 159;
    const cache = newScenePickCache();
    const first = probeScene(scene, v, pixelOf(at(mid), v), cache, 10); // builds the tree
    expect(has(first.vertices, at(mid))).toBe(true);
    expect(close(first.vertices[0], at(mid), 1e-2)).toBe(true);
    expect(first.vertices.length).toBeLessThan(20);

    const rounds = 200;
    const t0 = performance.now();
    let seen = 0;
    for (let k = 0; k < rounds; k++) {
      const p = pixelOf(at(mid + (k % 40) - 20), v);
      seen += probeScene(scene, v, [p[0] + (k % 7), p[1] + (k % 5)], cache, 10).vertices.length;
    }
    const each = (performance.now() - t0) / rounds;
    expect(seen).toBeGreaterThan(rounds);
    // Measured 2026-12-12: about 0.6 ms a probe (face cast and vertices). The bound is generous for a loaded machine.
    console.info(`probeScene on ${g.index!.count / 3} triangles: ${each.toFixed(3)} ms a probe`);
    expect(each).toBeLessThan(20);
  });

  it('a whole 200 000 triangle mesh inside the reach: the probe keeps the nearest vertices only, each once, and stays quick', { retry: 3 }, () => {
    const n = 317;
    const g = new THREE.PlaneGeometry(31700, 31700, n, n).translate(15850, 15850, 0);
    const pos = g.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) pos.setZ(i, 300 * Math.sin(pos.getX(i) / 900) * Math.cos(pos.getY(i) / 700));
    const scene = sceneOf(new THREE.Mesh(g, SOLID));
    // From 2 km up the 31.7 m mesh is about 11 px wide: every one of its 101 124 vertices is within 10 px of its middle.
    const camera = new THREE.PerspectiveCamera(45, 800 / 600, 10, 1e7);
    camera.position.set(15850, 15850, 2000000);
    camera.up.set(0, 1, 0);
    camera.lookAt(15850, 15850, 0);
    camera.updateMatrixWorld(true);
    camera.updateProjectionMatrix();
    const v: View = { camera, width: 800, height: 600 };
    const cursor: [number, number] = [400.3, 299.6];
    const px = (p: readonly number[]): number => Math.hypot(pixelOf(p, v)[0] - cursor[0], pixelOf(p, v)[1] - cursor[1]);
    let inReach = 0;
    let least = Infinity;
    for (let i = 0; i < pos.count; i++) {
      const d = px([pos.getX(i), pos.getY(i), pos.getZ(i)]);
      if (d <= 10) inReach++;
      if (d < least) least = d;
    }
    expect(inReach).toBeGreaterThan(100000);

    const cache = newScenePickCache();
    const first = probeScene(scene, v, cursor, cache, 10).vertices; // builds the tree
    expect(first.length).toBeGreaterThan(0);
    expect(first.length).toBeLessThanOrEqual(MAX_NEAR_VERTICES);
    // The nearest vertex of the whole mesh leads, and no vertex is given twice.
    expect(px(first[0])).toBeLessThan(least + 0.5);
    expect(new Set(first.map((p) => p.map((c) => Math.round(c * 10)).join(','))).size).toBe(first.length);
    // What is kept is the nearest on screen: nothing kept is farther than the cut by more than a rank bin.
    const cut = Math.max(...first.map(px));
    let nearer = 0;
    for (let i = 0; i < pos.count; i++) if (px([pos.getX(i), pos.getY(i), pos.getZ(i)]) < cut - 0.5) nearer++;
    expect(nearer).toBeLessThanOrEqual(first.length);

    const rounds = 10;
    const t0 = performance.now();
    for (let k = 0; k < rounds; k++) probeScene(scene, v, [cursor[0] + (k % 3) * 0.2, cursor[1]], cache, 10);
    const each = (performance.now() - t0) / rounds;
    // Measured 2026-12-12: about 15 ms a probe (600 000 triangle corners projected, 256 kept). The bound is generous for a loaded machine.
    console.info(`probeScene with ${inReach} vertices in reach: ${each.toFixed(2)} ms a probe`);
    expect(each).toBeLessThan(120);
  });
});
