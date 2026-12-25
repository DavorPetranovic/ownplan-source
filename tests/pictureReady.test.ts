/**
 * When a 3D view is ready for its picture (v129): a frame whose channels only
 * flicker by a step or two stands still, a slow change does not, and the
 * simplified shapes of large imported models are waited for.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import Module from 'manifold-3d';
import { emptyModel, parallelPictureCamera, view3dFrame, view3dImagePoint, setBooleanEngine, type OrientedPart, type View } from '@core/index';
import type { Vec3 } from '../src/core/geometry/vec3';
import { stillFrame, viewLoading } from '@render/picture/stillFrame';
import { workTime } from '@state/workTime';
import { sharedImportedLod } from '@render/scene3d/importedLod';
import { eyeUpClose, farEyeNear, isFarEye } from '@render/scene3d/farEye';
import { lightUnderway } from '@render/scene3d/lightUnderway';
import { plantingUnderway } from '@render/vegetation/pictured';

const look = (...v: number[]) => Uint8ClampedArray.from(v);
/** The time the frames of `at` count as still, or null within a minute. */
const stillAt = (at: (i: number) => Uint8ClampedArray): number | null => {
  const s = stillFrame();
  for (let t = 0; t < 60_000; t += 120) if (s.seen(t, at(t / 120))) return t;
  return null;
};

describe('a still frame', () => {
  it('is one unchanged for a second and a half', () => {
    expect(stillAt(() => look(10, 20, 30))).toBe(1560);
  });
  it('may flicker by a step or two of a colour', () => {
    expect(stillAt((i) => look(10, 20 + (i % 2), 30 - (i % 3)))).toBe(1560);
  });
  it('is not one that changes slowly or still shows something new', () => {
    expect(stillAt((i) => look(10, Math.floor(i / 3), 30))).toBeNull();
    expect(stillAt((i) => look(10, i < 50 ? (i % 2) * 40 : 0, 30))).toBe(50 * 120 + 1560);
  });
  it('starts over after a restart', () => {
    const s = stillFrame();
    s.seen(0, look(1));
    s.restart();
    expect(s.seen(1600, look(1))).toBe(false);
    expect(s.seen(3200, look(1))).toBe(true);
  });
});

describe('the time a page has been at work', () => {
  it('counts frames, slow ones too, and not an hour asleep', () => {
    const worked = workTime(1000);
    expect(worked(1120)).toBe(120);
    expect(worked(4120)).toBe(3120);
    expect(worked(4120 + 3_600_000)).toBeLessThan(10_000);
  });
});

describe('what a view still loads', () => {
  it('counts the simplified shapes of large imported models', async () => {
    const wasm = await Module();
    wasm.setup();
    setBooleanEngine(wasm);
    expect(viewLoading()).toBe(false);
    const mesh = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) };
    expect(sharedImportedLod().simplified([{ mesh, uvs: null }] as OrientedPart[])).toBeNull();
    expect(viewLoading()).toBe(true);
    await sharedImportedLod().idle();
    expect(viewLoading()).toBe(false);
  });
  it('counts planting that is on its way or being built', () => {
    const canvas = {};
    plantingUnderway.add(canvas);
    expect(viewLoading()).toBe(true);
    plantingUnderway.delete(canvas);
    expect(viewLoading()).toBe(false);
  });
  it('counts light that is still being drawn', () => {
    const canvas = {};
    lightUnderway.add(canvas);
    expect(viewLoading()).toBe(true);
    lightUnderway.delete(canvas);
    expect(viewLoading()).toBe(false);
  });
});

describe('a parallel view', () => {
  const view: View = {
    ...Object.values(emptyModel().views)[0],
    id: 'v',
    name: 'Axo',
    kind: '3d',
    scale: 100,
    projection3d: 'parallel',
    camera3d: { position: [-9000, -12_000, 5000], target: [4000, 2500, 1500] },
  };
  /** A frame 12 m high and 18 m wide at the target. */
  const H = 12_000;
  const camera = () => {
    const cam = parallelPictureCamera(view, H)!;
    const c = new THREE.PerspectiveCamera(cam.fov, 1.5, 1000, 1e8);
    c.up.set(0, 0, 1);
    c.position.set(...cam.position);
    c.lookAt(...cam.target);
    c.updateMatrixWorld(true);
    c.updateProjectionMatrix();
    return { c, target: new THREE.Vector3(...cam.target) };
  };

  it('is taken as its line drawing shows it, near and far alike', () => {
    const { c } = camera();
    const frame = view3dFrame(view);
    const points: Vec3[] = [[4000, 2500, 1500], [0, 0, 0], [8000, 5000, 3000], [8000, 0, 0], [0, 5000, 3000]];
    for (const p of points) {
      const line = view3dImagePoint(p, frame)!;
      const at = new THREE.Vector3(...p).project(c);
      // Within half a percent of the frame: a millimetre on a 12 cm high picture.
      expect(Math.abs((at.x * 1.5 * H) / 2 - line[0])).toBeLessThan(H * 0.005);
      expect(Math.abs((at.y * H) / 2 - line[1])).toBeLessThan(H * 0.005);
    }
  });
  it('has no such camera in perspective', () => {
    expect(parallelPictureCamera({ ...view, projection3d: undefined }, H)).toBeNull();
  });
  it('keeps depth and shadows to the model, not to the way there', () => {
    const { c, target } = camera();
    expect(isFarEye(c)).toBe(true);
    const away = c.position.distanceTo(target);
    expect(farEyeNear(away)).toBeGreaterThan(500_000);
    // An ordinary lens sees 12 m from some 14 m off.
    expect(eyeUpClose(c, target).distanceTo(target)).toBeCloseTo(H / 2 / Math.tan(Math.PI / 8), 0);
    const near = new THREE.PerspectiveCamera(45);
    near.position.set(0, -9000, 0);
    expect(eyeUpClose(near, target)).toBe(near.position);
  });
});
