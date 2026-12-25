/**
 * Planar mirrors (scene3d/mirror*.ts): finding the planes of glass and water,
 * choosing which become mirrors, the mirrored camera, and the material patch
 * against three's own shader source. Node has no WebGL, so the pixels are
 * checked in the browser.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  FADE_MS,
  FAINT,
  SCORE_OFF,
  SCORE_ON,
  SIGHT_PLACES,
  convexHull,
  emptySlot,
  liesFlat,
  mergePlanes,
  mirrorCandidates,
  mirrorLeads,
  placesInPicture,
  planesOfTriangles,
  polygonOnScreen,
  stepSlots,
  waterPlanes,
  type Candidate,
  type FacePlane,
  type MirrorPlane,
  type WaterShare,
} from '../src/render/scene3d/mirrorPlanes';
import { cropProjection, mirrorPixels, setObliqueNear, standBehind } from '../src/render/scene3d/mirrorCamera';
import { MirrorMaterials, patchMirrorFragment, patchMirrorVertex } from '../src/render/scene3d/mirrorMaterial';
import { MIRROR_QUALITY, MirrorStage, planesOfMesh } from '../src/render/scene3d/mirrorStage';
import { WaterSight } from '../src/render/scene3d/waterSight';
import { addMirrorHook, afterMirror, beforeMirror, isMirrored } from '../src/render/scene3d/mirrorHooks';
import { SolidBatcher, placementMatrix, type FaceBucketOut } from '../src/render/scene3d/solidBatch';

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** The faces of a box from a to b, turned about Z. */
const boxPlanes = (a: THREE.Vector3, b: THREE.Vector3, turn = 0): FacePlane[] => {
  const size = b.clone().sub(a);
  const g = new THREE.BoxGeometry(size.x, size.y, size.z).translate(...a.clone().add(b).multiplyScalar(0.5).toArray()).rotateZ(turn);
  return planesOfMesh(new THREE.Mesh(g));
};
const merge = (...lists: FacePlane[][]): MirrorPlane[] => {
  let id = 0;
  return mergePlanes(lists, [], () => ++id);
};
const facing = (planes: readonly FacePlane[], n: THREE.Vector3) => planes.filter((p) => p.normal.dot(n) > 0.9999);

const eyeAt = (position: THREE.Vector3, target: THREE.Vector3, aspect = 16 / 9): THREE.PerspectiveCamera => {
  const c = new THREE.PerspectiveCamera(45, aspect, 10, 200000);
  c.up.set(0, 0, 1);
  c.position.copy(position);
  c.lookAt(target);
  c.updateMatrixWorld();
  return c;
};
const viewProjection = (c: THREE.PerspectiveCamera) => new THREE.Matrix4().multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse);

describe('planes of glass', () => {
  it('finds the two large faces of a pane, each with its outline', () => {
    const planes = merge(boxPlanes(V(1000, 2000, 0), V(4000, 2006, 2700)));
    // The narrow edges of the pane are too small to mirror.
    expect(planes).toHaveLength(2);
    const [front] = facing(planes, V(0, -1, 0));
    expect(front.d).toBeCloseTo(-2000, 3);
    expect(front.area).toBeCloseTo(3000 * 2700, 0);
    expect(new THREE.Box3().setFromPoints(front.corners).getSize(new THREE.Vector3()).toArray().map(Math.round)).toEqual([3000, 0, 2700]);
  });

  it('puts panes within 5 mm of one plane in one mirror and keeps panes further off apart', () => {
    const a = boxPlanes(V(0, 0, 0), V(1500, 6, 2700));
    const near = boxPlanes(V(1600, 3, 0), V(3100, 9, 2700));
    const far = boxPlanes(V(3200, 30, 0), V(4700, 36, 2700));
    const front = facing(merge(a, near, far), V(0, -1, 0));
    expect(front.map((p) => Math.round(p.area / 1e6)).sort()).toEqual([4, 8]);
  });

  it('splits panes that turn more than 0.2 degrees from each other', () => {
    const flat = boxPlanes(V(0, 0, 0), V(1500, 6, 2700));
    const same = boxPlanes(V(0, 0, 3000), V(1500, 6, 5700), (0.1 * Math.PI) / 180);
    const turned = boxPlanes(V(0, 0, 3000), V(1500, 6, 5700), (1 * Math.PI) / 180);
    const towards = (ps: MirrorPlane[]) => ps.filter((p) => p.normal.y < -0.9);
    expect(towards(merge(flat, same))).toHaveLength(1);
    expect(towards(merge(flat, turned))).toHaveLength(2);
  });

  it('gives a single sheet both its sides', () => {
    const g = new THREE.PlaneGeometry(2000, 2000).rotateX(Math.PI / 2);
    const planes = merge(planesOfMesh(new THREE.Mesh(g)));
    expect(planes.map((p) => Math.round(p.normal.y)).sort()).toEqual([-1, 1]);
  });

  it('leaves small glass out and keeps ids over an edit', () => {
    expect(merge(boxPlanes(V(0, 0, 0), V(300, 6, 300)))).toHaveLength(0);
    let id = 0;
    const next = () => ++id;
    const wall = boxPlanes(V(0, 0, 0), V(3000, 6, 2700));
    const before = mergePlanes([wall], [], next);
    const after = mergePlanes([boxPlanes(V(9000, -8000, 0), V(9006, 0, 2700)), wall], before, next);
    for (const p of before) expect(after.find((q) => q.id === p.id)?.normal.toArray()).toEqual(p.normal.toArray());
    expect(new Set(after.map((p) => p.id)).size).toBe(after.length);
  });

  it('reads only the shown solids of a batch', () => {
    const b = new SolidBatcher();
    const spec = (y: number, ghost = false) => ({
      geom: new THREE.BoxGeometry(3000, 6, 2700),
      face: { color: '#ddeeee', metalness: 0, roughness: 0.05, polygonOffset: false, castShadow: false, receiveShadow: true, opacity: 0.2, renderOrder: 1 },
      matrix: placementMatrix([0, y, 0]),
      edgePoints: null,
      edge: null,
      ghost,
    });
    b.set({}, spec(0));
    b.set({}, spec(5000, true));
    b.flush();
    const out = b.snapshot().find((x): x is FaceBucketOut => x.kind === 'face')!;
    const mesh = new THREE.Mesh(out.geometry);
    mesh.userData.bucketOut = out;
    expect(facing(planesOfMesh(mesh), V(0, -1, 0)).map((p) => Math.round(p.d))).toEqual([3]);
  });

  it('reads the placements of an instanced mesh', () => {
    const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(2000, 6, 2000), new THREE.MeshStandardMaterial(), 2);
    inst.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 1000, 0));
    inst.setMatrixAt(1, new THREE.Matrix4().makeTranslation(0, 4000, 0));
    expect(facing(planesOfMesh(inst), V(0, 1, 0)).map((p) => Math.round(p.d))).toEqual([1003, 4003]);
  });

  it('skips empty triangles', () => {
    expect(planesOfTriangles(1, (_i, out) => void out.set(1, 1, 1))).toEqual([]);
  });
});

describe('water', () => {
  it('is the level upper face of a flat body, never its sides or underside', () => {
    const pond = boxPlanes(V(0, 0, -800), V(9000, 6000, -300));
    expect(liesFlat(pond)).toBe(true);
    const planes = merge(waterPlanes(pond));
    expect(planes).toHaveLength(1);
    expect(planes[0]).toMatchObject({ kind: 'water', d: -300 });
    expect(liesFlat(boxPlanes(V(0, 0, 0), V(9000, 12, 3000)))).toBe(false);
  });
});

describe('what shows on screen', () => {
  it('measures the box and cover of a polygon, cut at the edges of the picture', () => {
    const eye = eyeAt(V(0, -1000, 0), V(0, 0, 0), 1);
    const half = 1000 * Math.tan(Math.PI / 8);
    const quad = [V(0, 0, -half), V(5 * half, 0, -half), V(5 * half, 0, 0), V(0, 0, 0)];
    const shown = polygonOnScreen(quad, viewProjection(eye))!;
    expect(shown.cover).toBeCloseTo(0.25, 4);
    expect(shown.box.x0).toBeCloseTo(0.5, 4);
    expect(shown.box.x1).toBeCloseTo(1, 4);
    expect(shown.box.y1).toBeCloseTo(0.5, 4);
    expect(polygonOnScreen(quad.map((p) => p.clone().add(V(0, -3000, 0))), viewProjection(eye))).toBeNull();
  });

  it('copes with a polygon that passes beside and behind the eye', () => {
    const ground = [V(-9e4, -9e4, 0), V(9e4, -9e4, 0), V(9e4, 9e4, 0), V(-9e4, 9e4, 0)];
    const shown = polygonOnScreen(ground, viewProjection(eyeAt(V(0, 0, 1600), V(0, 5000, 1600))))!;
    expect(shown.cover).toBeGreaterThan(0.4);
    expect(shown.cover).toBeLessThan(0.5);
  });

  it('offers only planes that face the eye, and values glass behind glass less', () => {
    const planes = merge(
      boxPlanes(V(0, 0, 0), V(16000, 6, 3000)),
      boxPlanes(V(0, 7994, 0), V(16000, 8000, 3000)),
    );
    const eye = eyeAt(V(8000, -15000, 1600), V(8000, 0, 1600));
    const found = mirrorCandidates(planes, eye.position, viewProjection(eye)).sort((a, b) => b.score - a.score);
    expect(found.map((c) => Math.round(c.plane.normal.y))).toEqual([-1, -1]);
    expect(Math.abs(found[0].plane.d)).toBeLessThan(1e-3);
    expect(found[1].score).toBeLessThan(found[0].score * 0.1);
  });

  it('gives far water its whole mirror through a window, and as a narrow strip', () => {
    const river = waterPlanes(boxPlanes(V(-60000, 35000, -2100), V(60000, 90000, -2000)));
    const fadeFrom = (eye: THREE.PerspectiveCamera, ...more: FacePlane[][]) => {
      const slot = [emptySlot()];
      const found = mirrorCandidates(merge(river, ...more), eye.position, viewProjection(eye)).filter((c) => c.plane.kind === 'water');
      stepSlots(slot, found, 1e4);
      return slot[0].fade;
    };
    const inside = eyeAt(V(0, -5000, 1500), V(0, 60000, 1500));
    expect(fadeFrom(inside, boxPlanes(V(-8000, 0, 0), V(8000, 6, 3000)))).toBe(1);
    // So narrow that a pane of that size would be left without.
    const far = eyeAt(V(0, -60000, -1000), V(0, 0, -1000));
    expect(polygonOnScreen(river[0].corners, viewProjection(far))!.cover).toBeLessThan(SCORE_ON);
    expect(fadeFrom(far)).toBe(1);
  });

  it('gives the one water mirror to the pool in the room, not to the lake behind its window', () => {
    const lake = waterPlanes(boxPlanes(V(-60000, -60000, -700), V(60000, -3000, -600)));
    const pool = waterPlanes(boxPlanes(V(-1200, 6000, -100), V(1200, 8500, -20)));
    const planes = merge(lake, pool, boxPlanes(V(-9000, 0, 0), V(9000, 12, 3000)));
    const eye = eyeAt(V(0, 11500, 1600), V(0, 0, 300));
    const slot = [emptySlot()];
    const found = mirrorCandidates(planes, eye.position, viewProjection(eye)).filter((c) => c.plane.kind === 'water');
    expect(found).toHaveLength(2);
    stepSlots(slot, found, 1e4);
    expect(planes.find((p) => p.id === slot[0].id)?.d).toBe(-20);
    expect(slot[0].fade).toBe(1);
  });

  it('counts glass before a lake for an eye close behind it, and not for one far off in the garden', () => {
    const lake = waterPlanes(boxPlanes(V(-60000, -60000, -700), V(60000, -3000, -600)));
    const pond = waterPlanes(boxPlanes(V(-4000, 4000, -100), V(4000, 8500, -20)));
    const screen = boxPlanes(V(-60000, 0, -700), V(60000, 12, 9000));
    /** What the lake weighs beside itself without the screen, from `y` before it. */
    const weight = (y: number): number => {
      const eye = eyeAt(V(0, y, 1600), V(0, 0, 300));
      const [free, behind] = [merge(lake, pond), merge(lake, pond, screen)].map((planes) => mirrorCandidates(planes, eye.position, viewProjection(eye)).find((c) => c.plane.d === -600)!);
      expect(behind.score).toBe(free.score);
      return behind.claim / free.claim;
    };
    expect(weight(11500)).toBeCloseTo(0.06, 6);
    expect(weight(45000)).toBe(1);
    // In between it changes little by little: walking away hands no mirror over at one step.
    const walk = Array.from({ length: 41 }, (_, i) => weight(8000 + 800 * i));
    walk.slice(1).forEach((w, i) => {
      expect(w).toBeGreaterThanOrEqual(walk[i] - 1e-9);
      expect(w - walk[i]).toBeLessThan(0.1);
    });
  });

  describe('with a wall round the window', () => {
    const pool = waterPlanes(boxPlanes(V(-1200, 6000, -100), V(1200, 8500, -20)));
    /** The level of the water that gets the mirror, from an eye at `x`, where the wall of y = 0 hides all but what the window shows. */
    const chosen = (lake: FacePlane[], sill: number, x: number): number | undefined => {
      const planes = merge(lake, pool, boxPlanes(V(-5000, 0, sill), V(5000, 12, 3000)));
      const eye = eyeAt(V(x, 11500, 1600), V(0, 0, 300));
      const shows = (p: THREE.Vector3): boolean => {
        if (p.y > 0) return true;
        const at = eye.position.clone().lerp(p, eye.position.y / (eye.position.y - p.y));
        return Math.abs(at.x) < 5000 && at.z > sill && at.z < 3000;
      };
      const share: WaterShare = (_, places, worth) => {
        expect(places).toHaveLength(SIGHT_PLACES);
        return { share: places.reduce((sum, p, i) => sum + (shows(p) ? worth[i] : 0), 0) / places.length, sure: true };
      };
      const slot = [emptySlot()];
      stepSlots(slot, mirrorCandidates(planes, eye.position, viewProjection(eye), share).filter((c) => c.plane.kind === 'water'), 1e4);
      return planes.find((p) => p.id === slot[0].id)?.d;
    };
    const walk = Array.from({ length: 11 }, (_, i) => -2500 + 500 * i);

    it('leaves the mirror to the pool when the middle of the lake lies behind the wall', () => {
      const aside = waterPlanes(boxPlanes(V(-60000 + 25000, -60000, -700), V(60000 + 25000, -3000, -600)));
      expect(walk.map((x) => chosen(aside, 0, x))).toEqual(walk.map(() => -20));
    });

    it('leaves it to the pool when the sill hides most of a pond', () => {
      const pond = waterPlanes(boxPlanes(V(-9000, -20000, -700), V(9000, -3000, -600)));
      expect(walk.map((x) => chosen(pond, 900, x))).toEqual(walk.map(() => -20));
    });

    it('gives it to the lake where nothing of the pool shows', () => {
      const lake = waterPlanes(boxPlanes(V(-60000, -60000, -700), V(60000, -3000, -600)));
      const planes = merge(lake, pool);
      const eye = eyeAt(V(0, 11500, 1600), V(0, 0, 300));
      const slot = [emptySlot()];
      stepSlots(slot, mirrorCandidates(planes, eye.position, viewProjection(eye), (p) => ({ share: p.d === -20 ? 0 : 0.3, sure: true })), 1e4);
      expect(planes.find((p) => p.id === slot[0].id)?.d).toBe(-600);
    });
  });

  it('spreads the places of a water over the part of it that the picture holds', () => {
    const [lake] = merge(waterPlanes(boxPlanes(V(-60000, -90000, -700), V(60000, 90000, -600))));
    const eye = eyeAt(V(0, 0, 1600), V(0, -9000, 0));
    const places = placesInPicture(lake, eye.position, viewProjection(eye));
    expect(places).toHaveLength(SIGHT_PLACES);
    const seen = places.map((p) => p.clone().applyMatrix4(viewProjection(eye)));
    for (const [i, p] of places.entries()) {
      expect(p.z).toBeCloseTo(-600, 3);
      expect(Math.max(Math.abs(seen[i].x), Math.abs(seen[i].y))).toBeLessThan(1);
    }
    for (const side of [-1, 1]) expect(seen.filter((p) => p.x * side > 0).length).toBeGreaterThan(SIGHT_PLACES / 4);
  });

  it('gives a door leaf the mirror of the fixed glass beside it, whichever shows more', () => {
    const fixed = boxPlanes(V(0, 0, 0), V(8000, 6, 3000));
    const planes = merge(fixed, boxPlanes(V(8000, 60, 0), V(10000, 66, 3000)), boxPlanes(V(10000, 400, 0), V(12000, 406, 3000)));
    const look = (x: number) => {
      const eye = eyeAt(V(x, -2500, 1600), V(x, 0, 1600));
      return mirrorCandidates(planes, eye.position, viewProjection(eye));
    };
    // Fixed glass and leaf share one; the pane further back keeps its own.
    expect(look(9000).map((c) => Math.round(c.plane.d)).sort((a, b) => a - b)).toEqual([-400, 0]);
    const ids = [1000, 5000, 9000].map((x) => look(x).find((c) => Math.abs(c.plane.d) < 1)!.id);
    expect(new Set(ids).size).toBe(1);
    const shared = look(9000).find((c) => Math.abs(c.plane.d) < 1)!;
    expect(shared.box.x1).toBeGreaterThan(0.7);
    for (const [p, lead] of mirrorLeads(planes)) expect(lead.normal.dot(p.normal)).toBeGreaterThan(0.999);
  });
});

describe('choice of mirrors', () => {
  const c = (id: number, score: number, claim = score): Candidate => ({ id, score, claim, plane: {} as MirrorPlane, box: { x0: 0, y0: 0, x1: 1, y1: 1 } });

  it('settles at once after a rest', () => {
    const slots = [emptySlot(), emptySlot()];
    expect(stepSlots(slots, [c(1, 0.1), c(2, 0.3), c(3, 0.2)], 1e4)).toBe(false);
    expect(slots.map((s) => s.id)).toEqual([2, 3]);
    expect(slots.map((s) => s.fade)).toEqual([1, 1]);
    expect(stepSlots(slots, [c(1, 0.9), c(2, 0.3), c(3, 0.1)], 1e4)).toBe(false);
    expect(slots.map((s) => s.id).sort()).toEqual([1, 2]);
  });

  it('chooses by one number and fades by the other', () => {
    const slots = [emptySlot()];
    // The lake shows strongly where it is mirrored, but the pool in the room weighs more.
    stepSlots(slots, [c(1, 0.5, 0.01), c(2, 0.3, 0.08)], 1e4);
    expect(slots[0]).toMatchObject({ id: 2, fade: 1 });
    stepSlots(slots, [c(1, 0.5, 0.01)], 1e4);
    expect(slots[0]).toMatchObject({ id: 1, fade: 1 });
    stepSlots(slots, [c(1, 0.5, 0.01), c(2, 0.3, 0.08)], 1e4);
    expect(slots[0]).toMatchObject({ id: 2, fade: 1 });
  });

  it('lets no water take a mirror that another has while one of their answers is open', () => {
    const slots = [emptySlot()];
    const two = (a: number, b: number, sure: [boolean, boolean]) => [a, b].map((claim, i) => ({ ...c(i + 1, 0.5, claim), sure: sure[i] }));
    // Nobody has it yet: the better guess gets it.
    stepSlots(slots, two(0.3, 0.1, [false, false]), 1e4);
    expect(slots[0]).toMatchObject({ id: 1, fade: 1 });
    for (const sure of [[false, false], [true, false], [false, true]] as [boolean, boolean][]) {
      expect(stepSlots(slots, two(0.01, 0.4, sure), 40)).toBe(false);
      expect(slots[0]).toMatchObject({ id: 1, fade: 1 });
    }
    // Once begun it goes on, with the next answer open or a little less clear than the last.
    stepSlots(slots, two(0.1, 0.4, [true, true]), 40);
    const steps = [slots[0].fade];
    stepSlots(slots, two(0.1, 0.11, [false, false]), 40);
    steps.push(slots[0].fade);
    stepSlots(slots, two(0.1, 0.12, [true, true]), 40);
    steps.push(slots[0].fade);
    expect(steps.map((f) => +f.toFixed(2))).toEqual([0.75, 0.5, 0.25]);
    stepSlots(slots, two(0.1, 0.12, [true, true]), 1e4);
    expect(slots[0]).toMatchObject({ id: 2, fade: 1 });
  });

  it('keeps a plane against one that is only a little better', () => {
    const slots = [emptySlot()];
    stepSlots(slots, [c(1, 0.1)], 1e4);
    for (let i = 0; i < 50; i++) stepSlots(slots, [c(1, 0.1), c(2, i % 2 ? 0.12 : 0.09)], 16);
    expect(slots[0]).toMatchObject({ id: 1, fade: 1, leaving: false });
  });

  it('fades the old plane out before the new one comes in, in small steps', () => {
    const slots = [emptySlot()];
    stepSlots(slots, [c(1, 0.1)], 1e4);
    const seen: [number | null, number][] = [];
    let frames = 0;
    while (stepSlots(slots, [c(1, 0.1), c(2, 0.3)], 16) && frames++ < 100) seen.push([slots[0].id, slots[0].fade]);
    expect(slots[0].id).toBe(2);
    expect(slots[0].fade).toBeCloseTo(1, 6);
    // Signed: the old plane counts down to 0, the new one up from it.
    const path = [-1, ...seen.map(([i, f]) => (i === 2 ? f : -f)), 1];
    const steps = path.slice(1).map((f, i) => f - path[i]);
    expect(Math.min(...steps)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...steps)).toBeLessThanOrEqual(16 / FADE_MS + 1e-6);
  });

  it('lets a plane that turns away go gently and drops it out of view', () => {
    const slots = [emptySlot()];
    stepSlots(slots, [c(1, 0.1)], 1e4);
    stepSlots(slots, [c(1, (SCORE_OFF + SCORE_ON) / 2)], 1e4);
    expect(slots[0].fade).toBeGreaterThan(0);
    expect(slots[0].fade).toBeLessThan(0.5);
    stepSlots(slots, [], 16);
    expect(slots[0].id).toBeNull();
  });

  it('does not hand a mirror to and fro between two that are worth nothing', () => {
    const slots = [emptySlot()];
    stepSlots(slots, [c(1, 0.3, 0), c(2, 0.3, 0)], 1e4);
    const { id } = slots[0];
    for (let i = 0; i < 5; i++) expect(stepSlots(slots, [c(1, 0.3, 0), c(2, 0.3, 0)], 1e4)).toBe(false);
    expect(slots[0].id).toBe(id);
  });

  it('takes nothing too small to see', () => {
    const slots = [emptySlot()];
    expect(stepSlots(slots, [c(1, SCORE_ON / 2)], 16)).toBe(false);
    expect(slots[0].id).toBeNull();
  });
});

describe('the mirrored camera', () => {
  const normal = V(Math.sin(0.4), -Math.cos(0.4), 0);
  const d = 1234;
  const eye = eyeAt(V(9000, -12000, 2300), V(1000, 500, 1500));
  const behind = new THREE.PerspectiveCamera();
  standBehind(behind, eye, normal, d, 6);
  const mirrored = (p: THREE.Vector3) => p.clone().addScaledVector(normal, -2 * (normal.dot(p) - d));
  const ndc = (p: THREE.Vector3, m: THREE.Matrix4) => p.clone().applyMatrix4(m);

  it('sees a point where the eye sees its mirror image, turned left to right', () => {
    for (const p of [V(3000, -4000, 800), V(-2000, -3000, 3500), V(6000, -2500, 0)]) {
      const own = ndc(p, viewProjection(behind));
      const image = ndc(mirrored(p), viewProjection(eye));
      expect(own.x).toBeCloseTo(-image.x, 6);
      expect(own.y).toBeCloseTo(image.y, 6);
    }
  });

  it('keeps triangles wound as they were', () => {
    expect(behind.matrixWorld.determinant()).toBeCloseTo(1, 6);
  });

  it('cuts at the plane: the skin in front of it is the nearest depth', () => {
    const on = normal.clone().multiplyScalar(d);
    const depth = (off: number) => ndc(on.clone().addScaledVector(normal, off), viewProjection(behind)).z;
    expect(depth(6)).toBeCloseTo(-1, 6);
    expect(depth(0)).toBeLessThan(-1);
    expect(depth(500)).toBeGreaterThan(-1);
    expect(depth(500)).toBeLessThan(1);
  });

  it('leaves the picture of an oblique projection as it was, and the far corner in view', () => {
    const p = new THREE.PerspectiveCamera(50, 1.5, 10, 50000).projectionMatrix;
    const o = setObliqueNear(p.clone(), new THREE.Vector4(0.2, 0.1, -1, -800).multiplyScalar(1 / Math.hypot(0.2, 0.1, 1)));
    for (const i of [0, 1, 3, 4, 5, 7, 8, 9, 11]) expect(o.elements[i]).toBe(p.elements[i]);
    const corner = V(1, 1, 1).applyMatrix4(p.clone().invert());
    expect(corner.applyMatrix4(o).z).toBeCloseTo(1, 4);
  });

  it('crops to some pixels without moving them', () => {
    const [w, h] = [1920, 1080];
    const part = mirrorPixels({ x0: 0.625, y0: 0.25, x1: 0.875, y1: 0.5 }, w, h, 0);
    expect(part).toEqual({ x: 240, y: 270, w: 480, h: 270 });
    const cropped = cropProjection(behind.projectionMatrix.clone(), part, w, h).multiply(behind.matrixWorldInverse);
    const p = V(3000, -4000, 800);
    const whole = ndc(p, viewProjection(behind));
    const own = ndc(p, cropped);
    expect(part.x + (own.x / 2 + 0.5) * part.w).toBeCloseTo((whole.x / 2 + 0.5) * w, 3);
    expect(part.y + (own.y / 2 + 0.5) * part.h).toBeCloseTo((whole.y / 2 + 0.5) * h, 3);
    expect(own.z).toBeCloseTo(whole.z, 6);
  });
});

describe('the material patch', () => {
  it('fits the standard shader of three and goes away again', () => {
    const src = THREE.ShaderLib.standard.fragmentShader;
    const out = patchMirrorFragment(src);
    expect(out.indexOf('mirCover')).toBeLessThan(out.indexOf('#include <opaque_fragment>'));
    expect(out.indexOf('mirCover')).toBeGreaterThan(out.indexOf('vec3 outgoingLight'));
    expect(() => patchMirrorFragment(out.replace('#include <opaque_fragment>', ''))).toThrow(/anchor/);
    // Water without an image shows a dark far bank low over the horizon, and the room it lies in.
    expect(out).toMatch(/if \( level \) far = mix\( 0\.12 \* light, far, smoothstep\([^)]*dir\.z \) \)/);
    // The look-ups that take long to compile stand once each, for glass and water together.
    const added = `${out.slice(out.indexOf('#define MIRROR_GLASS'), out.indexOf('void main'))}${out.slice(out.indexOf('bool mirLevel'))}`;
    for (const look of ['getIBLRadiance(', 'getIBLIrradiance(', 'skyOpen( ', 'roomPane( ', 'mirAround( mir']) expect(added.split(look).length - 1).toBe(1);
    // Far water never looks past the line of the far shore, where its image ends.
    expect(out).toContain('at.y = min( at.y, level.y );');
    // The waves it is too far to draw smear the picture one way only: taken from the other side too, the
    // bright sky under the far shore came back as a band on the water.
    expect(out).toContain('at - vec2( 0.0, spread');
    expect(out).not.toContain('at + vec2( 0.0, spread');

    const all = new MirrorMaterials({});
    const plain = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.2 });
    const custom = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.2 });
    const own = vi.fn();
    custom.onBeforeCompile = own;
    custom.customProgramCacheKey = () => 'mine';
    const keys = [plain.customProgramCacheKey(), custom.customProgramCacheKey()];
    all.patch(plain, false);
    all.patch(custom, true);
    all.patch(custom, true);
    expect(all.size).toBe(2);
    const sh = { uniforms: {} as Record<string, unknown>, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: src };
    custom.onBeforeCompile(sh as never, {} as never);
    expect(own).toHaveBeenCalledOnce();
    expect(sh.uniforms.mirWater).toEqual({ value: 1 });
    expect(custom.customProgramCacheKey()).toBe('mine|mirror');
    expect(plain.customProgramCacheKey()).not.toBe(keys[0]);
    all.release();
    // The key and the shader are those of before; the uniforms stay (see the next test).
    expect([plain.customProgramCacheKey(), custom.customProgramCacheKey()]).toEqual(keys);
    const bare = { uniforms: {} as Record<string, unknown>, vertexShader: 'v', fragmentShader: src };
    custom.onBeforeCompile(bare as never, {} as never);
    expect(own).toHaveBeenCalledTimes(2);
    expect([bare.vertexShader, bare.fragmentShader]).toEqual(['v', src]);
  });

  it('keeps its uniforms when realistic light goes off and on, whatever was compiled in between', () => {
    const m = new THREE.MeshStandardMaterial();
    // What three's getProgram does (WebGLRenderer.js, r169): a program it had before comes back with the
    // uniforms of the last one it compiled.
    const programs = new Map<string, { fragment: string; vertex: string }>();
    let uniforms: Record<string, unknown> = {};
    let compiled = 0;
    const draw = (lights: string) => {
      const key = `${m.customProgramCacheKey()}|${lights}`;
      if (!programs.has(key)) {
        const sh = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
        m.onBeforeCompile(sh as never, {} as never);
        programs.set(key, { fragment: sh.fragmentShader, vertex: sh.vertexShader });
        uniforms = sh.uniforms;
        compiled++;
      }
      return programs.get(key)!.fragment.includes('mirCover');
    };
    const scene = new THREE.Scene();
    let stage = new MirrorMaterials(scene);
    stage.patch(m, true);
    expect(draw('sky')).toBe(true);
    const before = compiled;
    for (let i = 0; i < 3; i++) {
      stage.release();
      // Another set of lights, so a program of its own.
      expect(draw('plain')).toBe(false);
      stage = new MirrorMaterials(scene);
      stage.patch(m, true);
      expect(draw('sky')).toBe(true);
      for (const k of Object.keys(stage.uniforms).filter((k) => k !== 'blank')) expect(uniforms[k]).toBe(stage.uniforms[k as never]);
      expect(uniforms.mirWater).toEqual({ value: 1 });
    }
    // However often it is switched, no program is added.
    expect(compiled).toBe(before + 1);
  });

  it('fits the vertex shader of three', () => {
    const out = patchMirrorVertex(THREE.ShaderLib.standard.vertexShader);
    expect(out.indexOf('mirSheet = mirrorSheet;')).toBeGreaterThan(out.indexOf('void main'));
  });

  it('meets the same uniforms when mirrors go off and on, since three keeps those of a program it had', () => {
    const scene = new THREE.Scene();
    const m = new THREE.MeshStandardMaterial();
    const uniforms = () => {
      const all = new MirrorMaterials(scene);
      all.patch(m, false);
      new MirrorMaterials({}).patch(m, true);
      const sh = { uniforms: {} as Record<string, unknown>, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
      m.onBeforeCompile(sh as never, {} as never);
      all.release();
      return sh.uniforms;
    };
    const first = uniforms();
    const again = uniforms();
    for (const k of Object.keys(first)) expect(again[k]).toBe(first[k]);
    expect(first.mirWater).toEqual({ value: 0 });
  });

  it('completes the uniforms three kept from a program without mirrors', () => {
    const all = new MirrorMaterials({});
    const [m, unseen] = [new THREE.MeshStandardMaterial(), new THREE.MeshStandardMaterial()];
    all.patch(m, true);
    all.patch(unseen, false);
    const kept: Record<string, unknown> = { opacity: { value: 1 } };
    const gl = { properties: { get: (o: object) => (o === m ? { uniforms: kept } : {}) } };
    all.complete(gl as never);
    expect(kept.mirPlane).toBe(all.uniforms.mirPlane);
    expect(kept.mirWater).toEqual({ value: 1 });
    expect(kept.opacity).toEqual({ value: 1 });
  });

  it('patches a disposed material anew when it is drawn again', () => {
    const all = new MirrorMaterials({});
    const m = new THREE.MeshStandardMaterial();
    all.patch(m, false);
    m.dispose();
    expect(all.size).toBe(0);
    all.patch(m, false);
    const sh = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
    expect(() => m.onBeforeCompile(sh as never, {} as never)).not.toThrow();
  });
});

describe('the stage', () => {
  // Every reading of the clock is a full fade later: a mirror is there or it is not.
  let clock = 0;
  beforeEach(() => void vi.spyOn(performance, 'now').mockImplementation(() => (clock += FADE_MS)));
  afterEach(() => void vi.restoreAllMocks());

  /** A renderer that records what it is asked to draw. */
  const fakeGl = () => {
    const draws: { camera: THREE.Camera; visible: boolean[]; shadows: boolean }[] = [];
    const watch: THREE.Object3D[] = [];
    let target: unknown = 'screen';
    const gl = {
      autoClear: false,
      properties: { get: () => ({}) },
      shadowMap: { enabled: true, autoUpdate: true },
      getDrawingBufferSize: (v: THREE.Vector2) => v.set(800, 450),
      getRenderTarget: () => target,
      getActiveCubeFace: () => 0,
      getActiveMipmapLevel: () => 0,
      setRenderTarget: (t: unknown) => void (target = t),
      getClearColor: (c: THREE.Color) => c,
      getClearAlpha: () => 0,
      setClearColor: () => undefined,
      render(scene: THREE.Scene, camera: THREE.Camera) {
        scene.updateMatrixWorld();
        scene.onBeforeRender(gl as never, scene, camera, undefined as never, undefined as never, undefined as never);
        draws.push({ camera, visible: watch.map((o) => o.visible), shadows: gl.shadowMap.autoUpdate });
        scene.onAfterRender(gl as never, scene, camera, undefined as never, undefined as never, undefined as never);
      },
      target: () => target,
    };
    return { gl, draws, watch };
  };

  const setup = () => {
    const scene = new THREE.Scene();
    const glass = new THREE.Mesh(new THREE.BoxGeometry(6000, 6, 3000), new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.2, roughness: 0.05 }));
    const grid = new THREE.GridHelper(1000, 10);
    const marker = new THREE.Group();
    marker.userData = { mirror: 'skip' };
    scene.add(glass, grid, marker);
    const eye = eyeAt(V(0, -8000, 1500), V(0, 0, 0));
    const more = vi.fn();
    const stage = new MirrorStage(scene, () => eye, more, MIRROR_QUALITY.high);
    const { gl, draws, watch } = fakeGl();
    watch.push(grid, marker, glass);
    return { scene, glass, eye, stage, gl, draws, more, grid, marker };
  };

  it('shows what states a role of its own, whatever editing flags it has', () => {
    const { scene, eye, stage, gl, draws } = setup();
    const plants = new THREE.Group();
    plants.userData = { freeformOverlay: true, mirror: 'none' };
    const handles = new THREE.Group();
    handles.userData = { freeformOverlay: true };
    scene.add(plants, handles);
    const seen: boolean[][] = [];
    const leave = addMirrorHook({ beforeMirror: () => void seen.push([plants.visible, handles.visible]) });
    stage.nextFrame();
    gl.render(scene, eye);
    leave();
    expect(draws).toHaveLength(2);
    expect(seen).toEqual([[true, false]]);
  });

  it('gives cloth no mirror, however smooth', () => {
    const { scene, glass, eye, stage, gl, draws } = setup();
    glass.material.userData.finish = { opacity: 0.2, roughness: 0.05, metalness: 0, surface: { cloth: true } };
    stage.nextFrame();
    gl.render(scene, eye);
    expect(draws).toHaveLength(1);
  });

  it('draws the mirror before the picture, once per frame, without helpers and with one shadow map', () => {
    const { scene, eye, stage, gl, draws, grid, marker } = setup();
    const order: string[] = [];
    const leave = addMirrorHook({ beforeMirror: (c) => order.push(c === eye ? 'eye' : 'mirror'), afterMirror: (c) => order.push(c === eye ? 'back' : 'wrong') });
    stage.nextFrame();
    gl.render(scene, eye);
    gl.render(scene, eye);
    leave();
    expect(draws.map((d) => d.camera === eye)).toEqual([false, true, true]);
    expect(draws[0].visible).toEqual([false, false, true]);
    expect(draws[1].visible).toEqual([true, true, true]);
    expect([grid.visible, marker.visible]).toEqual([true, true]);
    expect(draws.map((d) => d.shadows)).toEqual([true, false, true]);
    expect(order).toEqual(['mirror', 'back']);
    expect(gl.target()).toBe('screen');
    expect(gl.autoClear).toBe(false);
    stage.nextFrame();
    gl.render(scene, eye);
    expect(draws).toHaveLength(5);
  });

  it('does not draw a mirror that has faded to nearly nothing', () => {
    const { scene, glass, stage, gl, draws, eye } = setup();
    const at = (x: number) => {
      // Moved aside, less and less of the pane stays in the picture.
      glass.position.x = x;
      draws.length = 0;
      stage.nextFrame();
      gl.render(scene, eye);
      const [slot] = (stage as unknown as { glass: { id: number | null; fade: number }[] }).glass;
      return { fade: slot.id === null ? 0 : slot.fade, mirrors: draws.length - 1 };
    };
    const seen = Array.from({ length: 1400 }, (_, i) => at(i * 10));
    expect(seen[10]).toEqual({ fade: 1, mirrors: 1 });
    const faint = seen.filter((s) => s.fade > 0 && s.fade <= FAINT);
    expect(faint.length).toBeGreaterThan(0);
    expect(faint.every((s) => s.mirrors === 0)).toBe(true);
    expect(seen.filter((s) => s.fade > FAINT).every((s) => s.mirrors === 1)).toBe(true);
  });

  it('brings water out from behind a wall with the mirror it had, and draws none meanwhile', () => {
    const { scene, eye, stage, gl } = setup();
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 40));
    const lake = new THREE.Mesh(new THREE.BoxGeometry(20000, 20000, 100).translate(0, 4000, -200), new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.93, roughness: 0.05 }));
    lake.userData = { mirror: 'water' };
    scene.add(lake);
    let hidden = false;
    vi.spyOn(WaterSight.prototype, 'hidden').mockImplementation(() => hidden);
    const frame = () => {
      stage.nextFrame();
      gl.render(scene, eye);
      return stage.stats.drawn.filter((d) => d.kind === 'water').map((d) => d.fade);
    };
    for (let i = 0; i < 12; i++) frame();
    expect(frame()).toEqual([1]);
    hidden = true;
    expect([frame(), frame()]).toEqual([[], []]);
    hidden = false;
    expect(frame()).toEqual([1]);
  });

  it('gives each pane its place among the planes anew when its shape changes', () => {
    const { scene, glass, eye, stage, gl } = setup();
    const frame = () => {
      // Out with the old plane, in with the new.
      for (let i = 0; i < 12; i++) {
        stage.nextFrame();
        gl.render(scene, eye);
      }
      return stage.stats.drawn[0];
    };
    const y = (d: number) => Math.round(d);
    expect(y(frame().d)).toBe(3);
    glass.position.y = 500;
    expect(y(frame().d)).toBe(-497);
    glass.geometry = new THREE.BoxGeometry(6000, 20, 3000);
    expect(y(frame().d)).toBe(-490);
    // The mirror pass placed nothing itself and leaves that to the picture.
    expect(scene.matrixWorldAutoUpdate).toBe(true);
  });

  it('mirrors glass nobody gave a finish, and neither frosted glass nor cloth', () => {
    const drawn = (opacity: number, roughness: number) => {
      const { scene, glass, eye, stage, gl, draws } = setup();
      Object.assign(glass.material as THREE.MeshStandardMaterial, { opacity, roughness });
      stage.nextFrame();
      gl.render(scene, eye);
      return [draws.length - 1, isMirrored(glass.material)];
    };
    expect(drawn(0.2, 0.9)).toEqual([1, true]);
    expect(drawn(0.2, 0.5)).toEqual([0, false]);
    expect(drawn(0.85, 0.85)).toEqual([0, false]);
  });

  it('draws nothing more when no pane is in view, hidden, rough, or seen by another camera', () => {
    const { scene, glass, eye, stage, gl, draws } = setup();
    const frame = (camera: THREE.Camera = eye) => {
      for (let i = 0; i < 12; i++) {
        draws.length = 0;
        stage.nextFrame();
        gl.render(scene, camera);
      }
      return draws.length - 1;
    };
    expect(frame()).toBe(1);
    expect(frame(eyeAt(V(0, -8000, 0), V(0, 0, 0)))).toBe(0);
    glass.visible = false;
    expect(frame()).toBe(0);
    glass.visible = true;
    glass.position.set(0, -20000, 0);
    expect(frame()).toBe(0);
    glass.position.set(0, 0, 0);
    const pane = glass.material as THREE.MeshStandardMaterial;
    pane.roughness = 0.6;
    expect(frame()).toBe(0);
    // An image of where it is dull does not take its mirror away.
    pane.roughness = 0.05;
    pane.roughnessMap = new THREE.Texture();
    expect(frame()).toBe(1);
    glass.userData.mirror = 'none';
    expect(frame()).toBe(0);
  });

  it('leaves the scene and its materials as it found them', () => {
    const { scene, glass, eye, stage, gl, draws } = setup();
    stage.nextFrame();
    gl.render(scene, eye);
    expect(stage.materials.size).toBe(1);
    expect(isMirrored(glass.material)).toBe(true);
    stage.dispose();
    expect(isMirrored(glass.material)).toBe(false);
    expect(stage.materials.size).toBe(0);
    expect(Object.prototype.hasOwnProperty.call(scene, 'onBeforeRender')).toBe(false);
    expect(glass.material.customProgramCacheKey()).toBe(new THREE.MeshStandardMaterial().customProgramCacheKey());
    draws.length = 0;
    gl.render(scene, eye);
    expect(draws).toHaveLength(1);
  });
});

describe('hooks', () => {
  it('reach who joined until they leave', () => {
    const before = vi.fn();
    const leave = addMirrorHook({ beforeMirror: before });
    const c = new THREE.PerspectiveCamera();
    beforeMirror(c);
    afterMirror(c);
    leave();
    beforeMirror(c);
    expect(before).toHaveBeenCalledOnce();
  });

  it('hull keeps the outline only', () => {
    expect(convexHull([[0, 0], [2, 0], [2, 2], [0, 2], [1, 1], [1, 0]])).toHaveLength(4);
  });
});
