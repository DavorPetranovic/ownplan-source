import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createMovingPicture } from '../src/render/scene3d/movingPicture';
import { drawnSize, MotionWatch, MOVING_SCALE, renderScaleOf, setRenderScale, SETTLE_MS } from '../src/render/scene3d/renderScale';

const renderer = (w: number, h: number) => ({ getDrawingBufferSize: (v: THREE.Vector2) => v.set(w, h) }) as unknown as THREE.WebGLRenderer;

describe('pixels of a moving picture', () => {
  it('belong to one canvas, and are all there at rest', () => {
    const [a, b] = [renderer(1921, 1080), renderer(800, 600)];
    expect(drawnSize(a).toArray()).toEqual([1921, 1080]);
    setRenderScale(a, 0.5);
    expect(drawnSize(a).toArray()).toEqual([961, 540]);
    expect(renderScaleOf(b)).toBe(1);
    expect(drawnSize(b).toArray()).toEqual([800, 600]);
    setRenderScale(a, 1);
    expect(drawnSize(a).toArray()).toEqual([1921, 1080]);
    setRenderScale(a, 0.0001);
    expect(drawnSize(a).toArray()).toEqual([1, 1]);
  });

  it('keep the fixed High and Laptop overrides', () => {
    expect(MOVING_SCALE.high).toBe(1);
    expect(MOVING_SCALE.laptop).toBeLessThan(1);
  });

  it('are spread over the canvas with the programs the canvas has', () => {
    const drawn: { target: THREE.WebGLRenderTarget | null; scene: THREE.Object3D }[] = [];
    let target: THREE.WebGLRenderTarget | null = null;
    const gl = Object.assign(renderer(1000, 500), {
      outputColorSpace: THREE.SRGBColorSpace,
      getRenderTarget: () => target,
      setRenderTarget: (t: THREE.WebGLRenderTarget | null) => void (target = t),
      render: (scene: THREE.Object3D) => void drawn.push({ target, scene }),
    }) as unknown as THREE.WebGLRenderer;
    setRenderScale(gl, 0.5);
    const scene = new THREE.Scene();
    const picture = createMovingPicture(gl);
    picture.render(scene, new THREE.PerspectiveCamera());
    expect(drawn.map((d) => d.scene === scene)).toEqual([true, false]);
    const small = drawn[0].target!;
    expect([small.width, small.height, drawn[1].target]).toEqual([500, 250, null]);
    // What three asks of a target before it tone-maps and encodes into it as into the canvas.
    expect((small as { isXRRenderTarget?: boolean }).isXRRenderTarget).toBe(true);
    expect([small.texture.colorSpace, small.texture.internalFormat]).toEqual([THREE.SRGBColorSpace, 'RGBA8']);
    expect(THREE.REVISION).toBe('169');
    picture.dispose();
  });

  it('come back once the camera has stood still for a moment', () => {
    const camera = new THREE.PerspectiveCamera();
    const at = (x: number) => {
      camera.position.x = x;
      camera.updateMatrixWorld();
      return camera;
    };
    const watch = new MotionWatch();
    // The first picture of a canvas is a still one.
    expect(watch.moving(at(5000), 0)).toBe(false);
    expect(watch.moving(at(5001), 1000)).toBe(true);
    expect(watch.moving(camera, 1000 + SETTLE_MS - 1)).toBe(true);
    expect(watch.moving(camera, 1000 + SETTLE_MS)).toBe(false);
    // Rounding in the controls is no movement; a lens is.
    expect(watch.moving(at(5001.01), 2000)).toBe(false);
    camera.fov = 30;
    camera.updateProjectionMatrix();
    expect(watch.moving(camera, 3000)).toBe(true);
  });
});
