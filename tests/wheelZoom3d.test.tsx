// @vitest-environment jsdom
/**
 * The wheel zoom to the cursor in a 3D canvas (WheelZoom3D.tsx): which wheel
 * events it takes from the orbit controls, where it puts the camera and the
 * orbit target, and what it tells the controls. The canvas state is a
 * stand-in; the scene is one box under the middle of the picture. The last
 * cases run it beside the real orbit controls, connected to the same element.
 */
import { cleanup, render } from '@testing-library/react';
import * as THREE from 'three';
import { OrbitControls } from 'three-stdlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDisplayPrefs } from '@state/displayPrefs';

const div = document.createElement('div');
const perspective = new THREE.PerspectiveCamera(45, 800 / 600, 10, 100000);
/** Controls that only count what they are told. */
const standIn = {
  target: new THREE.Vector3(),
  enabled: true,
  enableZoom: true,
  update: vi.fn(),
  dispatchEvent: vi.fn(),
};
// A stand-in for the r3f canvas state the wheel zoom reads.
const three = {
  camera: perspective as THREE.Camera,
  controls: standIn as typeof standIn | OrbitControls,
  scene: new THREE.Scene(),
  size: { width: 800, height: 600 },
  events: { connected: div },
  gl: { domElement: document.createElement('canvas') },
  get: () => three,
};
vi.mock('@react-three/fiber', () => ({
  events: () => ({}),
  useFrame: () => {},
  useThree: <T,>(sel: (s: typeof three) => T): T => sel(three),
}));
const { WheelZoom3D } = await import('@render/scene3d/WheelZoom3D');

const SOLID = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
/** A 2 x 1 x 3 m box under the middle of the picture: its top is at z 3000. */
const box = new THREE.Mesh(new THREE.BoxGeometry(2000, 1000, 3000).translate(1000, 500, 1500), SOLID);
box.position.set(-1000, -500, 0);
three.scene.add(box);
three.scene.updateMatrixWorld(true);

beforeEach(() => {
  three.camera = perspective;
  three.controls = standIn;
  perspective.position.set(0, 0, 10000);
  perspective.up.set(0, 1, 0);
  perspective.lookAt(0, 0, 0);
  perspective.far = 100000;
  perspective.updateProjectionMatrix();
  perspective.updateMatrixWorld(true);
  standIn.target.set(0, 0, 0);
  standIn.enabled = true;
  standIn.enableZoom = true;
  standIn.update.mockClear();
  standIn.dispatchEvent.mockClear();
  document.body.appendChild(div);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  div.remove();
  localStorage.clear();
  useDisplayPrefs.setState({ zoom3d: 'orbit' });
});

/** A wheel event, over the middle of the picture unless told otherwise; whether it was prevented. */
const wheel = (deltaY: number, init: WheelEventInit = {}): boolean => {
  const e = new WheelEvent('wheel', { deltaY, clientX: 400, clientY: 300, bubbles: true, cancelable: true, ...init });
  div.dispatchEvent(e);
  return e.defaultPrevented;
};
const eye = () => three.camera.position.toArray();
const target = () => three.controls.target.toArray();
const told = () => standIn.dispatchEvent.mock.calls.map((c) => (c[0] as { type: string }).type);
const expectV3 = (got: readonly number[], want: readonly number[]) => want.forEach((v, i) => expect(got[i]).toBeCloseTo(v, 3));
/** The ray through a place on the picture, from a camera of its own. */
const rayAt = (x: number, y: number): THREE.Vector3 => {
  const twin = perspective.clone();
  twin.updateMatrixWorld(true);
  const caster = new THREE.Raycaster();
  caster.setFromCamera(new THREE.Vector2((x / 800) * 2 - 1, -(y / 600) * 2 + 1), twin);
  return caster.ray.direction.clone();
};
/** The lens has taken the far plane the camera states. */
const expectLensFar = () => {
  const twin = new THREE.PerspectiveCamera(45, 800 / 600, 10, perspective.far);
  expect(perspective.projectionMatrix.elements[10]).toBeCloseTo(twin.projectionMatrix.elements[10], 12);
};

describe('WheelZoom3D', () => {
  it('with the zoom to the orbit point it leaves the wheel to the controls', () => {
    render(<WheelZoom3D />);
    expect(wheel(-100)).toBe(false);
    expect(eye()).toEqual([0, 0, 10000]);
    expect(standIn.enableZoom).toBe(true);
    expect(told()).toEqual([]);
  });

  it('with the zoom to the cursor one notch covers a tenth of the way to the face under it', () => {
    useDisplayPrefs.getState().setZoom3d('cursor');
    render(<WheelZoom3D />);
    expect(wheel(-100)).toBe(true);
    expect(standIn.enableZoom).toBe(false);
    // The top of the box is 7000 away: 6990 from the near plane.
    expectV3(eye(), [0, 0, 9300]);
    expectV3(target(), [0, 0, 3000]);
    expect(told()).toEqual(['start', 'end']);
    expect(standIn.update).toHaveBeenCalledTimes(1);
    const [start, end] = standIn.dispatchEvent.mock.invocationCallOrder;
    const [update] = standIn.update.mock.invocationCallOrder;
    expect(start).toBeLessThan(update);
    expect(update).toBeLessThan(end);
  });

  it('aims at the cursor off the middle of the picture, counted from the container', () => {
    useDisplayPrefs.getState().setZoom3d('cursor');
    vi.spyOn(div, 'getBoundingClientRect').mockReturnValue({ left: 100, top: 50 } as DOMRect);
    render(<WheelZoom3D />);
    expect(wheel(-100, { clientX: 580, clientY: 310 })).toBe(true);
    // 480, 260 on the picture: the top of the box is 7000 below the eye.
    const dir = rayAt(480, 260);
    const h = 7000 / -dir.z;
    expectV3(eye(), [dir.x * h * 0.1, dir.y * h * 0.1, 10000 + dir.z * h * 0.1]);
    expect(eye()[0]).toBeGreaterThan(0);
    expect(eye()[1]).toBeGreaterThan(0);
  });

  it('reads the camera as it stands, also before the next frame is drawn', () => {
    useDisplayPrefs.getState().setZoom3d('cursor');
    render(<WheelZoom3D />);
    // Turned since the last frame: the world matrix is still the old one.
    perspective.position.set(0, -4000, 10000);
    perspective.lookAt(0, 0, 3000);
    standIn.target.set(0, 0, 3000);
    const dir = rayAt(400, 300);
    const h = 7000 / -dir.z;
    expect(wheel(-100)).toBe(true);
    expectV3(eye(), [0, -4000 + dir.y * h * 0.1, 10000 + dir.z * h * 0.1]);
  });

  it('a face nearer than the near plane does not brake, in the middle or at a corner', () => {
    useDisplayPrefs.getState().setZoom3d('cursor');
    // 9 mm ahead of the eye, inside the near plane at 10.
    const cut = new THREE.Mesh(new THREE.PlaneGeometry(100, 100), SOLID);
    cut.position.set(0, 0, 9991);
    three.scene.add(cut);
    three.scene.updateMatrixWorld(true);
    try {
      render(<WheelZoom3D />);
      wheel(-100);
      expectV3(eye(), [0, 0, 9300]);
      perspective.position.set(0, 0, 10000);
      standIn.target.set(0, 0, 0);
      // At the corner only the cut face is under the cursor: a tenth of 10000 along the view.
      const dir = rayAt(780, 20);
      wheel(-100, { clientX: 780, clientY: 20 });
      expectV3(eye(), [(dir.x / -dir.z) * 1000, (dir.y / -dir.z) * 1000, 9000]);
    } finally {
      three.scene.remove(cut);
    }
  });

  it('a wheel turn while the middle button is held moves nothing', () => {
    useDisplayPrefs.getState().setZoom3d('cursor');
    render(<WheelZoom3D />);
    expect(wheel(-100, { buttons: 4 })).toBe(true);
    expect(eye()).toEqual([0, 0, 10000]);
    expect(target()).toEqual([0, 0, 0]);
    expect(told()).toEqual([]);
  });

  it('a pointer going down gives the controls their own zoom back (the two-finger zoom)', () => {
    useDisplayPrefs.getState().setZoom3d('cursor');
    render(<WheelZoom3D />);
    wheel(-100);
    expect(standIn.enableZoom).toBe(false);
    div.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(standIn.enableZoom).toBe(true);
  });

  it('a trackpad pinch counts ten times', () => {
    useDisplayPrefs.getState().setZoom3d('cursor');
    render(<WheelZoom3D />);
    expect(wheel(-5, { ctrlKey: true })).toBe(true);
    // Half a notch: 7000 * (1 - 0.9^0.5) = 359.217.
    expectV3(eye(), [0, 0, 9640.783]);
    expectV3(target(), [0, 0, 3000]);
  });

  it('zoomed out, the far plane follows to three times the orbit distance', () => {
    useDisplayPrefs.getState().setZoom3d('cursor');
    standIn.target.set(0, 0, -30000);
    render(<WheelZoom3D />);
    expect(wheel(100)).toBe(true);
    // 40000 / 0.9 = 44444.44, times 3.
    expect(perspective.far).toBeCloseTo(133333.33, 2);
    expectLensFar();
    expectV3(eye(), [0, 0, 14444.444]);
    expectV3(target(), [0, 0, -30000]);
  });

  it('flown away over open space, the far plane still holds the model', () => {
    useDisplayPrefs.getState().setZoom3d('cursor');
    // Level, away from the box: nothing under the cursor, and no ground ahead.
    perspective.up.set(0, 0, 1);
    perspective.lookAt(22374, 0, 10000);
    standIn.target.set(22374, 0, 10000);
    render(<WheelZoom3D />);
    for (let i = 0; i < 60; i++) wheel(-100);
    // 60 notches of a tenth of the orbit distance, which stays 22374: three times it is 67122.
    expectV3(eye(), [134244, 0, 10000]);
    expectV3(target(), [156618, 0, 10000]);
    const ball = new THREE.Box3().setFromObject(box).getBoundingSphere(new THREE.Sphere());
    expect(perspective.far).toBeGreaterThanOrEqual(perspective.position.distanceTo(ball.center) + ball.radius);
    expectLensFar();
  });

  it('controls that are switched off keep the wheel', () => {
    useDisplayPrefs.getState().setZoom3d('cursor');
    standIn.enabled = false;
    render(<WheelZoom3D />);
    expect(wheel(-100)).toBe(false);
    expect(eye()).toEqual([0, 0, 10000]);
    expect(standIn.enableZoom).toBe(true);
  });

  it('an orthographic camera keeps the zoom of the controls', () => {
    useDisplayPrefs.getState().setZoom3d('cursor');
    const flat = new THREE.OrthographicCamera(-400, 400, 300, -300, 10, 100000);
    flat.position.set(0, 0, 10000);
    flat.lookAt(0, 0, 0);
    flat.updateMatrixWorld(true);
    three.camera = flat;
    render(<WheelZoom3D />);
    expect(wheel(-100)).toBe(false);
    expect(eye()).toEqual([0, 0, 10000]);
    expect(standIn.enableZoom).toBe(true);
  });

  it('the setting is read at each event: back to the orbit point without a remount', () => {
    useDisplayPrefs.getState().setZoom3d('cursor');
    render(<WheelZoom3D />);
    expect(wheel(-100)).toBe(true);
    expect(standIn.enableZoom).toBe(false);
    const at = eye();
    useDisplayPrefs.getState().setZoom3d('orbit');
    expect(wheel(-100)).toBe(false);
    expect(standIn.enableZoom).toBe(true);
    expect(eye()).toEqual(at);
  });

  it('unmounted it gives the controls their zoom back and hears no wheel', () => {
    useDisplayPrefs.getState().setZoom3d('cursor');
    const { unmount } = render(<WheelZoom3D />);
    wheel(-100);
    expect(standIn.enableZoom).toBe(false);
    const at = eye();
    unmount();
    expect(standIn.enableZoom).toBe(true);
    expect(wheel(-100)).toBe(false);
    expect(eye()).toEqual(at);
    expect(standIn.enableZoom).toBe(true);
  });
});

describe('WheelZoom3D beside the real orbit controls', () => {
  let controls: OrbitControls;
  const heard = { start: 0, end: 0, change: 0 };
  const reach = () => perspective.position.distanceTo(controls.target);

  beforeEach(() => {
    controls = new OrbitControls(perspective);
    // Connected before the wheel zoom mounts, as drei does: their wheel listener is the older one.
    controls.connect(div);
    controls.update();
    heard.start = heard.end = heard.change = 0;
    for (const type of ['start', 'end', 'change'] as const) controls.addEventListener(type, () => void heard[type]++);
    three.controls = controls;
  });
  afterEach(() => controls.dispose());

  it('in cursor mode one notch moves the eye once, and the view keeps its direction', () => {
    useDisplayPrefs.getState().setZoom3d('cursor');
    render(<WheelZoom3D />);
    const before = perspective.getWorldDirection(new THREE.Vector3());
    expect(wheel(-100)).toBe(true);
    expect(controls.enableZoom).toBe(false);
    expectV3(eye(), [0, 0, 9300]);
    expectV3(target(), [0, 0, 3000]);
    expect(heard).toEqual({ start: 1, end: 1, change: 1 });
    expect(perspective.getWorldDirection(new THREE.Vector3()).cross(before).length()).toBeLessThan(1e-9);
  });

  it('in cursor mode another wheel listener on the element still hears the event', () => {
    useDisplayPrefs.getState().setZoom3d('cursor');
    render(<WheelZoom3D />);
    const other = vi.fn();
    div.addEventListener('wheel', other);
    wheel(-100);
    div.removeEventListener('wheel', other);
    expect(other).toHaveBeenCalledTimes(1);
  });

  it('with the zoom to the orbit point the controls take a twentieth off the orbit distance', () => {
    render(<WheelZoom3D />);
    expect(wheel(-100)).toBe(true);
    expect(reach()).toBeCloseTo(9500, 6);
    expectV3(target(), [0, 0, 0]);
    expect(heard).toEqual({ start: 1, end: 1, change: 1 });
  });

  it('back at the orbit point after a notch to the cursor, the next notch is the controls own', () => {
    useDisplayPrefs.getState().setZoom3d('cursor');
    render(<WheelZoom3D />);
    wheel(-100);
    useDisplayPrefs.getState().setZoom3d('orbit');
    const from = reach();
    expect(wheel(-100)).toBe(true);
    expect(controls.enableZoom).toBe(true);
    expect(reach() / from).toBeCloseTo(0.95, 9);
    expectV3(target(), [0, 0, 3000]);
  });
});
