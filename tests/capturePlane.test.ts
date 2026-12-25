/**
 * The 2D pointer-capture plane must take a pick as soon as it is fitted, with
 * no frame drawn in between: a pen or touch tap arrives as pointerdown, up and
 * click with no pointer move first, and the plan canvas draws on demand.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { fitCapturePlane } from '../src/render/scene2d/capturePlane';

/** A plan camera looking down at a point far from the origin. */
const planCamera = (x: number, y: number): THREE.OrthographicCamera => {
  const cam = new THREE.OrthographicCamera(-800, 800, 450, -450, 0.1, 10000);
  cam.position.set(x, y, 1000);
  cam.zoom = 0.05;
  cam.updateProjectionMatrix();
  cam.updateMatrixWorld();
  return cam;
};

const plane = (): THREE.Mesh =>
  new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial());

/** Raycast from a normalised screen point, as the canvas does on pointerdown. */
const hits = (mesh: THREE.Mesh, cam: THREE.Camera, ndc: [number, number]): number => {
  const ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2(ndc[0], ndc[1]), cam);
  return ray.intersectObject(mesh).length;
};

describe('capture plane fit', () => {
  it('an unfitted plane misses a tap away from the origin (the failure the fit prevents)', () => {
    const cam = planCamera(50_000, 20_000);
    expect(hits(plane(), cam, [0.9, -0.9])).toBe(0);
  });

  it('a fitted plane takes a tap anywhere in the view before any frame draws', () => {
    const cam = planCamera(50_000, 20_000);
    const mesh = plane();
    fitCapturePlane(mesh, cam, 1);
    for (const p of [[0, 0], [0.9, -0.9], [-0.99, 0.99], [0.99, 0.99]] as [number, number][]) {
      expect(hits(mesh, cam, p)).toBeGreaterThan(0);
    }
    expect(mesh.position.z).toBe(1);
  });
});
