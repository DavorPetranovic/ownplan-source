// @vitest-environment jsdom
/**
 * Ring handles (plan region outline, reference clip): a drag whose pointer-up
 * never reaches the capture plane still ends, and takes its axis-lock anchor
 * with it. A stuck anchor kept the arrow keys and locked the next command to
 * a corner long let go (2026-11-28 review).
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { act } from 'react';

type Handlers = Record<'onPointerDown' | 'onPointerMove' | 'onPointerUp', ((e: unknown) => void) | undefined>;
const plane: { h: Handlers | null } = vi.hoisted(() => ({ h: null }));
vi.mock('@react-three/drei', () => ({ Line: () => null }));
vi.mock('../../src/render/scene2d/capturePlane', () => ({
  CapturePlane: (p: Handlers) => {
    plane.h = p;
    return null;
  },
}));
vi.mock('../../src/render/scene2d/planSnap', () => ({
  usePlanSnap: () => ({ zoom: 1, origin: [0, 0], resolve: (p: [number, number]) => ({ active: p, kind: null, snapped: false }) }),
  OriginMarker: () => null,
}));
vi.mock('../../src/render/scene2d/useOverlayScale', () => ({ useOverlayScale: () => ({ px: (n: number) => n }) }));

import { useStore } from '@state/store';
import { axisLockRunning } from '@state/axisLock';
import { RingEditHandles } from '../../src/render/scene2d/RingEditHandles';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const ev = (x: number, y: number, buttons = 1) => ({
  button: 0,
  point: { x, y },
  stopPropagation: () => {},
  nativeEvent: { clientX: 0, clientY: 0, buttons },
});
let dragging = false;
const onRelease = vi.fn(() => (dragging = false));
const onDragTo = vi.fn();
const mount = () =>
  render(
    <RingEditHandles
      rings={[[[0, 0], [1000, 0], [1000, 1000]]]}
      drag={null}
      isDragging={() => dragging}
      ringColor={() => '#000'}
      onGrabVertex={() => (dragging = true)}
      onInsertVertex={() => (dragging = true)}
      onDragTo={onDragTo}
      onRelease={onRelease}
      onDeleteVertex={() => {}}
    />,
  );
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {}); // three tags in jsdom
  dragging = false;
  onRelease.mockClear();
  onDragTo.mockClear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useStore.setState(INITIAL_STATE, true);
});
const press = () => {
  act(() => plane.h!.onPointerDown!(ev(1000, 0)));
  expect(s().axisLockAnchor).toEqual([1000, 0]);
  expect(dragging).toBe(true);
};
const ended = () => {
  expect(s().axisLockAnchor).toBeNull();
  expect(axisLockRunning(s())).toBe(false);
  expect(dragging).toBe(false);
  expect(onRelease).toHaveBeenCalledTimes(1);
};

describe('a ring handle drag ends', () => {
  it('when the button is let go over another element', () => {
    mount();
    press();
    act(() => void window.dispatchEvent(new Event('pointerup')));
    ended();
  });

  it('when the browser cancels the pointer', () => {
    mount();
    press();
    act(() => void window.dispatchEvent(new Event('pointercancel')));
    ended();
  });

  it('when the pointer comes back with no button down', () => {
    mount();
    press();
    act(() => plane.h!.onPointerMove!(ev(500, 500)));
    expect(onDragTo).toHaveBeenCalledTimes(1);
    act(() => plane.h!.onPointerMove!(ev(600, 600, 0)));
    expect(onDragTo).toHaveBeenCalledTimes(1);
    ended();
  });

  it('when the handles unmount mid-drag: the anchor goes, nothing is written', () => {
    const r = mount();
    press();
    r.unmount();
    expect(s().axisLockAnchor).toBeNull();
    expect(onRelease).not.toHaveBeenCalled();
  });

  it('once: a later pointer-up belongs to someone else', () => {
    mount();
    press();
    act(() => void window.dispatchEvent(new Event('pointerup')));
    act(() => s().setAxisLockAnchor([1, 2]));
    act(() => void window.dispatchEvent(new Event('pointerup')));
    expect(s().axisLockAnchor).toEqual([1, 2]);
    expect(onRelease).toHaveBeenCalledTimes(1);
  });
});
