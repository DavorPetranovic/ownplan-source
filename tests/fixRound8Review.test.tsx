// @vitest-environment jsdom
/**
 * Round 8 review:
 * 1. the capture plane takes a pick cast from a camera whose position moved
 *    but whose world matrix (refreshed only by a frame) has not, the state a
 *    tile is in between a camera move and its next frame;
 * 2. the status bar keeps Renovation in an open definition and hides both
 *    pickers in a 2D drawing or a sheet template. Storey stays off in a
 *    definition since Dev Notes 5beb54bf (an object has no storeys).
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import * as THREE from 'three';
import { useStore } from '@state/store';
import { StatusBar } from '@ui/StatusBar';
import { captureRaycast, fitCapturePlane } from '../src/render/scene2d/capturePlane';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

describe('1. capture plane with a world matrix a frame behind', () => {
  it('still takes the pick, at the point under the drawn view', () => {
    const cam = new THREE.OrthographicCamera(-800, 800, 450, -450, 0.1, 10000);
    cam.position.set(0, 0, 1000);
    cam.zoom = 0.05;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial());
    fitCapturePlane(mesh, cam, 1);
    mesh.raycast = captureRaycast(1, () => undefined);
    // A camera move sets the position at once; the world matrix waits for a frame.
    cam.position.set(500_000, -300_000, 1000);
    const rc = new THREE.Raycaster();
    rc.setFromCamera(new THREE.Vector2(0.5, -0.5), cam);
    const hits = rc.intersectObject(mesh);
    expect(hits.length).toBe(1);
    expect(hits[0].point.z).toBeCloseTo(1);
    // The ray (and so the drawn frame) still stands at the old camera.
    expect(Math.abs(hits[0].point.x)).toBeLessThan(20_000);
  });
});

describe('2. status bar pickers in an open definition', () => {
  it('show in a definition, hide in a 2D drawing', () => {
    const s = useStore.getState();
    const host = s.activeSpaceId;
    useStore.setState({
      spaces: { ...s.spaces, def1: { id: 'def1', name: 'Chair', kind: '2d3d', object: { targetSpaceId: host } } as never },
      spaceOrder: [...s.spaceOrder, 'def1'],
      activeSpaceId: 'def1',
    });
    const { rerender } = render(<StatusBar />);
    expect(screen.queryByText(/Storey/)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Renovation/)).toBeInTheDocument();
    useStore.setState({
      spaces: { ...useStore.getState().spaces, d2: { id: 'd2', name: 'Detail', kind: '2d' } },
      activeSpaceId: 'd2',
    });
    rerender(<StatusBar />);
    expect(screen.queryByText(/Storey/)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Renovation/)).not.toBeInTheDocument();
  });
});
