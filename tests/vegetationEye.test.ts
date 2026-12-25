import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { useSunLight } from '@state/sunLight';
import { lightOf } from '@render/scene3d/plantLight';

describe('who looks at the plant shadows', () => {
  const gl = { domElement: { height: 900 } } as THREE.WebGLRenderer;
  const scene = new THREE.Scene();
  // A lamp keeps the sun's two lights casting also while shadows are off.
  for (let i = 0; i < 2; i++) scene.add(Object.assign(new THREE.DirectionalLight(), { castShadow: true }));
  const camera = new THREE.PerspectiveCamera();

  it('the eye counts only with shadows on and a sun in the sky, so an orbit asks for no map without them', () => {
    useSunLight.setState({ intensity: 2 });
    expect(lightOf(scene, camera, gl, true).eye).toBe(camera);
    expect(lightOf(scene, camera, gl, false).eye).toBeUndefined();
    useSunLight.setState({ intensity: 0 });
    expect(lightOf(scene, camera, gl, true).eye).toBeUndefined();
  });
});
