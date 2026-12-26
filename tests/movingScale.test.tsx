// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { previewMode } from '../src/render/scene3d/adaptiveScale';
import { renderScaleOf, SETTLE_MS, underPressure } from '../src/render/scene3d/renderScale';
import { useMovingScale } from '../src/render/scene3d/useMovingScale';

const gl = {} as THREE.WebGLRenderer;
const state = { gl, invalidate: vi.fn() };
const camera = new THREE.PerspectiveCamera();
const store = { model: {} };
let draw: (frame: { camera: THREE.Camera }) => void;
vi.mock('@state/store', () => ({ useStore: { getState: () => store } }));
vi.mock('@react-three/fiber', () => ({
  useThree: <T,>(pick: (s: typeof state) => T) => pick(state),
  useFrame: (fn: typeof draw) => { draw = fn; },
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('3D interaction on a demand canvas', () => {
  it('requests a final full frame after an edit even if input stops, then stays idle', () => {
    vi.useFakeTimers();
    renderHook(() => useMovingScale('high', previewMode(true, true, 'high')));
    draw({ camera });
    expect(renderScaleOf(gl)).toBe(1);
    store.model = {};
    draw({ camera });
    expect(renderScaleOf(gl)).toBe(0.82);
    vi.advanceTimersByTime(SETTLE_MS - 1);
    expect(state.invalidate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(20);
    expect(state.invalidate).toHaveBeenCalledTimes(1);
    draw({ camera });
    expect(renderScaleOf(gl)).toBe(1);
    vi.advanceTimersByTime(1000);
    expect(state.invalidate).toHaveBeenCalledTimes(1);
  });

  it('cancels queued work and releases reduced detail when the canvas closes', () => {
    vi.useFakeTimers();
    const view = renderHook(() => useMovingScale('laptop', previewMode(true, true, 'laptop')));
    draw({ camera });
    camera.position.x++;
    draw({ camera });
    expect(underPressure(gl)).toBe(true);
    view.unmount();
    expect(renderScaleOf(gl)).toBe(1);
    expect(underPressure(gl)).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(state.invalidate).not.toHaveBeenCalled();
  });

  it.each([
    [false, true, 'laptop', 1],
    [false, false, 'laptop', 1],
    [false, true, 'high', 1],
    [true, false, 'high', 1],
    [true, false, 'laptop', 0.55],
  ] as const)('respects live=%s, automatic=%s, profile=%s', (live, automatic, quality, scale) => {
    vi.useFakeTimers();
    renderHook(() => useMovingScale(quality, previewMode(live, automatic, quality)));
    draw({ camera });
    camera.position.x++;
    draw({ camera });
    expect(renderScaleOf(gl)).toBe(scale);
    expect(underPressure(gl)).toBe(false);
  });
});
