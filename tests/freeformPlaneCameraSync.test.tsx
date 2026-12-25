// @vitest-environment jsdom
/**
 * The 3D camera sync and the Free form tool's picked plane: a saved 3D view
 * shown in the canvas is that canvas's camera from then on, so the camera
 * remembered at the pick is dropped and whoever listens is told to end its
 * move; a parked camera (a remount, a split) and a pose a command hands in
 * itself leave the remembered camera alone.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { act, cleanup, render } from '@testing-library/react';
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ViewCamera3D } from '@core/index';
import { useStore } from '@state/store';
import { onCamera3dTaken, restCamera3d, setRestCamera3d, takeCamera3d } from '@render/cameraBridge';

// A stand-in for the r3f canvas state the camera sync reads.
const three = {
  camera: new THREE.PerspectiveCamera(45, 4 / 3, 10, 100000) as THREE.Camera,
  controls: { target: new THREE.Vector3(), update: () => {} },
  invalidate: () => {},
  size: { width: 800, height: 600 },
  scene: new THREE.Scene(),
};
vi.mock('@react-three/fiber', () => ({
  useFrame: () => {},
  useThree: <T,>(sel: (s: typeof three) => T): T => sel(three),
}));
const { CameraSync3D } = await import('@render/scene3d/CameraSync3D');

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
  setRestCamera3d(null);
});
const s = () => useStore.getState();

const BEFORE_PICK: ViewCamera3D = { position: [12000, -12000, 9000], target: [2000, 1500, 0] };
const SQUARED: ViewCamera3D = { position: [2000, -9000, 1500], target: [2000, 0, 1500] };
const eye = () => three.camera.position.toArray();

describe('CameraSync3D while a picked plane holds the camera turned', () => {
  it('a saved view shown in the canvas drops the camera to go back to and tells the listener; other cameras do not', () => {
    const viewCam: ViewCamera3D = { position: [500, 600, 700], target: [10, 20, 30] };
    const viewId = s().saveCurrentView3d(viewCam);
    act(() => useStore.setState({ activeView3dId: null }));
    three.camera.position.set(...BEFORE_PICK.position);
    render(<CameraSync3D />);
    let told = 0;
    const off = onCamera3dTaken(() => told++);

    // The pick: the remembered camera, and the squared pose handed in by the tool.
    setRestCamera3d({ camera: BEFORE_PICK, zoom: null });
    expect(takeCamera3d(SQUARED)).toBe(true);
    expect(eye()).toEqual(SQUARED.position);
    expect(restCamera3d()?.camera).toEqual(BEFORE_PICK);
    expect(told).toBe(0);

    // A parked camera applied to the canvas is not a reason to forget it.
    act(() => useStore.setState({ pendingCamera3d: { position: [1, 2, 3], target: [0, 0, 0] } }));
    expect(eye()).toEqual([1, 2, 3]);
    expect(restCamera3d()?.camera).toEqual(BEFORE_PICK);
    expect(told).toBe(0);

    // The user shows a saved 3D view: its camera stands, nothing to go back to.
    act(() => useStore.setState({ activeView3dId: viewId }));
    expect(eye()).toEqual(viewCam.position);
    expect(restCamera3d()).toBeNull();
    expect(told).toBe(1);
    off();
  });
});
