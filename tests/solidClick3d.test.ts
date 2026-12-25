/**
 * Dev Note 7f422ecd: the click on a 3D solid drawn outside the batch buckets
 * (its own faces, the terrain, LOD instances). A left click always stops at the
 * nearest drawn solid, selectable or not, so it never reads as an empty click
 * (which deselects); it commits only on the front face.
 */
import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { solidClick3d, type SolidClickEvent } from '../src/render/scene3d/solidClick3d';

const box = (x: number): THREE.Mesh => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(100, 100, 100), new THREE.MeshBasicMaterial());
  m.position.set(x, 0, 0);
  m.updateMatrixWorld(true);
  return m;
};

const setup = () => {
  const scene = new THREE.Scene();
  const near = box(500);
  const far = box(1000);
  scene.add(near, far);
  scene.updateMatrixWorld(true);
  const ray = new THREE.Ray(new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 0, 0));
  const event = (over: Partial<SolidClickEvent> = {}): SolidClickEvent & { stopPropagation: ReturnType<typeof vi.fn> } => ({
    button: 0,
    delta: 0,
    ray,
    eventObject: near,
    distance: 450,
    stopPropagation: vi.fn(),
    nativeEvent: { shiftKey: true, clientX: 7, clientY: 9 },
    ...over,
  }) as never;
  return { scene, near, far, event };
};

describe('solidClick3d', () => {
  it('a left click on the front solid stops there and commits with Shift and the screen point', () => {
    const { scene, event } = setup();
    const commit = vi.fn();
    const e = event();
    solidClick3d(e, () => scene, commit);
    expect(e.stopPropagation).toHaveBeenCalledOnce();
    expect(commit).toHaveBeenCalledWith(true, 7, 9);
  });

  it('a solid that selects nothing still takes the click (no empty-click deselect)', () => {
    const { scene, event } = setup();
    const e = event();
    solidClick3d(e, () => scene, undefined);
    expect(e.stopPropagation).toHaveBeenCalledOnce();
  });

  it('a solid behind another takes the click but commits nothing', () => {
    const { scene, far, event } = setup();
    const commit = vi.fn();
    const e = event({ eventObject: far, distance: 950 });
    solidClick3d(e, () => scene, commit);
    expect(e.stopPropagation).toHaveBeenCalledOnce();
    expect(commit).not.toHaveBeenCalled();
  });

  it('a right click or the release of an orbit drag is ignored and passes on', () => {
    const { scene, event } = setup();
    const commit = vi.fn();
    for (const e of [event({ button: 2 }), event({ button: 1 }), event({ delta: 12 })]) {
      solidClick3d(e, () => scene, commit);
      expect(e.stopPropagation).not.toHaveBeenCalled();
    }
    expect(commit).not.toHaveBeenCalled();
  });
});
