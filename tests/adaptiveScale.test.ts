import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { AdaptiveScale } from '../src/render/scene3d/adaptiveScale';
import { MotionWatch, renderScaleOf, SETTLE_MS, setRenderScale, underPressure } from '../src/render/scene3d/renderScale';

const feed = (controller: AdaptiveScale, ms: number, n: number) => {
  for (let i = 0; i < n; i++) controller.sample(ms);
};

describe('Automatic 3D quality', () => {
  it('reduces on sustained load, more quickly below 30 fps, and bounds the resolution', () => {
    const c = new AdaptiveScale('high');
    expect(c.scale).toBe(0.82);
    feed(c, 25, 4);
    expect(c.scale).toBe(0.82);
    c.sample(25);
    expect(c.scale).toBe(0.68);
    feed(c, 40, 3);
    expect(c.scale).toBe(0.55);
    feed(c, 90, 40);
    expect(c.scale).toBe(0.42);
  });

  it('keeps its scale through a pause but requires sustained headroom to increase it', () => {
    const c = new AdaptiveScale('laptop');
    feed(c, 38, 3);
    feed(c, 16.7, 47);
    c.rest();
    feed(c, 16.7, 47);
    expect(c.scale).toBe(0.42);
    c.sample(16.7);
    expect(c.scale).toBe(0.55);
    feed(c, 5, 96);
    expect(c.scale).toBe(0.55);
  });

  it('ignores isolated stalls and hidden or invalid samples', () => {
    const c = new AdaptiveScale('high');
    for (let i = 0; i < 10; i++) {
      for (const ms of [NaN, -1, 0, 500, Infinity, 120]) c.sample(ms);
      feed(c, 16.7, 7);
    }
    expect(c.scale).toBe(0.82);
  });

  it('treats edits with a fixed camera as interaction and settles after the last edit', () => {
    const watch = new MotionWatch();
    const camera = new THREE.PerspectiveCamera();
    expect(watch.moving(camera, 0)).toBe(false);
    expect(watch.moving(camera, 50, true)).toBe(true);
    expect(watch.moving(camera, 100, true)).toBe(true);
    expect(watch.moving(camera, 100 + SETTLE_MS - 1)).toBe(true);
    expect(watch.moving(camera, 100 + SETTLE_MS)).toBe(false);
  });

  it('reserves extra reductions for pressured automatic frames on the affected canvas', () => {
    const gl = {} as THREE.WebGLRenderer;
    const still = {} as THREE.WebGLRenderer;
    setRenderScale(gl, 0.55);
    expect(underPressure(gl)).toBe(false);
    setRenderScale(gl, 0.68, true);
    expect(underPressure(gl)).toBe(true);
    expect(underPressure(still)).toBe(false);
    expect(renderScaleOf(still)).toBe(1);
    setRenderScale(gl, 1);
    expect(underPressure(gl)).toBe(false);
    expect(renderScaleOf(gl)).toBe(1);
  });
});
