/**
 * Share of a 3D canvas' pixels, along each side, that the picture is drawn with
 * before it is spread over the whole canvas. Automatic adapts during navigation and edits.
 * Laptop uses a fixed reduction. All profiles use every pixel at rest.
 *
 * The canvas itself keeps its size, so nothing blinks when the share changes.
 * Whoever makes targets or chooses detail by pixels asks here for the size that
 * counts.
 */
import * as THREE from 'three';
import type { Quality3D } from '@state/realLight';

/** The share while the camera moves. A still picture has every pixel. */
export const MOVING_SCALE: Record<Quality3D, number> = { high: 1, laptop: 0.55 };

const scales = new WeakMap<THREE.WebGLRenderer, number>();
const size = new THREE.Vector2();
const reducedDetail = new WeakSet<THREE.WebGLRenderer>();

/** Reuse shadows and simplify distant objects only on constrained Automatic frames. */
export const underPressure = (gl: THREE.WebGLRenderer): boolean => reducedDetail.has(gl);

export const renderScaleOf = (gl: THREE.WebGLRenderer): number => scales.get(gl) ?? 1;

export const setRenderScale = (gl: THREE.WebGLRenderer, scale: number, adaptive = false): void => {
  if (adaptive && scale <= 0.68) reducedDetail.add(gl);
  else reducedDetail.delete(gl);
  if (scale === 1) scales.delete(gl);
  else scales.set(gl, scale);
};

/** Pixels the picture is drawn with. */
export const drawnSize = (gl: THREE.WebGLRenderer, out: THREE.Vector2 = new THREE.Vector2()): THREE.Vector2 => {
  const s = renderScaleOf(gl);
  gl.getDrawingBufferSize(size);
  return out.set(Math.max(1, Math.round(size.x * s)), Math.max(1, Math.round(size.y * s)));
};

/** The camera counts as still this long after it last moved, ms: the steps of a wheel or a slow hand stay one movement. */
export const SETTLE_MS = 160;

/** Smaller steps than these are rounding in the controls, not a movement: of the view's axes, and of its place, mm. */
const TURN = 1e-6;
const STEP = 0.05;

const differs = (a: THREE.Matrix4, b: THREE.Matrix4): boolean => {
  for (let i = 0; i < 16; i++) if (Math.abs(a.elements[i] - b.elements[i]) > (i >= 12 ? STEP : TURN)) return true;
  return false;
};

/** Tells from the camera's matrices, once per frame, whether it is under way. */
export class MotionWatch {
  private readonly view = new THREE.Matrix4();
  private readonly projection = new THREE.Matrix4();
  private known = false;
  private last = -Infinity;

  /** True from the first frame that shows another view until `SETTLE_MS` after the last one. */
  moving(camera: THREE.Camera, now: number, editing = false): boolean {
    if (editing) this.last = now;
    if (differs(this.view, camera.matrixWorld) || differs(this.projection, camera.projectionMatrix)) {
      // The first picture of a canvas is a still one.
      if (this.known) this.last = now;
      this.known = true;
      this.view.copy(camera.matrixWorld);
      this.projection.copy(camera.projectionMatrix);
    }
    return now - this.last < SETTLE_MS;
  }
}
