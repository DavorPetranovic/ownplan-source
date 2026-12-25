/**
 * Draws a moving picture with fewer pixels and spreads it over the canvas, for
 * a view without screen effects (their composer does the same by itself).
 *
 * The target passes for the canvas: three tone-maps and encodes colours in a
 * picture that is drawn straight into what it takes for a headset's target, so
 * every material keeps the program it has. An ordinary target would compile
 * each of them again, in the first frame that moves.
 */
import * as THREE from 'three';
import { drawnSize } from './renderScale';

/** Samples per pixel: the canvas itself has as many, and a large pixel needs them more. */
const SAMPLES = 4;

export interface MovingPicture {
  /** One complete frame on the canvas, with `drawnSize` pixels. */
  render(scene: THREE.Scene, camera: THREE.Camera): void;
  dispose(): void;
}

export const createMovingPicture = (gl: THREE.WebGLRenderer): MovingPicture => {
  const target = new THREE.WebGLRenderTarget(1, 1, { samples: SAMPLES, colorSpace: gl.outputColorSpace as THREE.ColorSpace });
  // Bytes as they are: without this three stores a picture with colours encoded as one that decodes them on reading.
  target.texture.internalFormat = 'RGBA8';
  (target as { isXRRenderTarget?: boolean }).isXRRenderTarget = true;
  const material = new THREE.ShaderMaterial({
    uniforms: { map: { value: target.texture } },
    vertexShader: 'varying vec2 at; void main() { at = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
    fragmentShader: 'uniform sampler2D map; varying vec2 at; void main() { gl_FragColor = texture2D( map, at ); }',
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
    toneMapped: false,
  });
  const sheet = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  sheet.frustumCulled = false;
  const flat = new THREE.Camera();
  const size = new THREE.Vector2();
  return {
    render(scene, camera) {
      drawnSize(gl, size);
      if (target.width !== size.x || target.height !== size.y) target.setSize(size.x, size.y);
      const was = gl.getRenderTarget();
      gl.setRenderTarget(target);
      try {
        gl.render(scene, camera);
      } finally {
        gl.setRenderTarget(was);
      }
      gl.render(sheet, flat);
    },
    dispose() {
      target.dispose();
      material.dispose();
      sheet.geometry.dispose();
    },
  };
};
