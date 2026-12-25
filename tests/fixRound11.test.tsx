// @vitest-environment jsdom
/**
 * Fix round 11:
 * 1. Enter in the draw HUD places the pending point only for a typed value or
 *    a cursor beyond the click repeat tolerance; the jitter of a double-click
 *    (a cursor ~3 px off the last point) finishes the path instead of adding
 *    a ~300 mm stub.
 * 2. A demand canvas repaints when the browser drops its pixels (WebGL
 *    context restored, page visible again): a plan tile stayed blank until
 *    the mouse moved over it.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useStore } from '@state/store';
import { drawEnterPlacesPoint } from '../src/render/scene2d/DrawOverlay';
import { DrawControls } from '../src/ui/DrawControls';

const three: { invalidate: () => void; gl: { domElement: HTMLCanvasElement } } = {
  invalidate: () => {},
  gl: { domElement: document.createElement('canvas') },
};
vi.mock('@react-three/fiber', () => ({
  useFrame: () => {},
  useThree: <T,>(sel: (s: typeof three) => T): T => sel(three),
}));
const { InvalidateOnStore } = await import('@render/InvalidateOnStore');

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

describe('Enter in the draw HUD', () => {
  const zoom = 1 / 103; // ~103 mm per screen px (the tester's case)
  const base = { points: [[0, 0], [5000, 0], [5000, 3000]] as [number, number][], lockX: false, lockY: false };

  it('finishes when the cursor rests within the repeat tolerance of the last point', () => {
    // 310 mm = 3 px at this zoom: the double-click's second click jitter.
    expect(drawEnterPlacesPoint({ ...base, dx: 310, dy: 0, cursorZoom: zoom })).toBe(false);
  });
  it('places a point for a cursor clearly away from the last point', () => {
    expect(drawEnterPlacesPoint({ ...base, dx: 3000, dy: 0, cursorZoom: zoom })).toBe(true);
  });
  it('places a typed short segment however close it is on screen', () => {
    expect(drawEnterPlacesPoint({ ...base, dx: 5, dy: 0, lockX: true, cursorZoom: zoom })).toBe(true);
    expect(drawEnterPlacesPoint({ ...base, dx: 0, dy: 5, lockY: true, cursorZoom: zoom })).toBe(true);
  });
  it('finishes with no delta at all', () => {
    expect(drawEnterPlacesPoint({ ...base, dx: 0, dy: 0, cursorZoom: zoom })).toBe(false);
  });

  const startWall = () => {
    s().startDrawWall();
    s().setDrawCursor([0, 0], false, zoom);
    s().addDrawPoint([0, 0]);
    s().setDrawCursor([5000, 0], false, zoom);
    s().addDrawPoint([5000, 0]);
    s().setDrawCursor([5000, 3000], false, zoom);
    s().addDrawPoint([5000, 3000]);
  };
  const enter = () => act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })));

  it('Enter after a jittered double-click ends the wall with its three points', () => {
    render(<DrawControls />);
    act(startWall);
    // The second click landed 3 px off the last point and placed nothing.
    act(() => s().setDrawCursor([5310, 3000], false, zoom));
    expect(s().draw?.points.length).toBe(3);
    enter();
    expect(s().draw).toMatchObject({ mode: 'wall', points: [] }); // armed for the next wall
    // v77: one wall per run, so three points make two walls.
    const walls = Object.values(s().model.walls ?? {});
    expect(walls).toHaveLength(2);
    expect(walls.at(-2)?.baseline[1]).toEqual(walls.at(-1)?.baseline[0]);
  });

  it('Enter with a typed 5 mm still places the short segment', () => {
    render(<DrawControls />);
    act(startWall);
    act(() => s().setDrawCursor([5000, 3001], false, zoom));
    act(() => s().setDrawDelta('x', 5));
    act(() => s().setDrawDelta('y', 0));
    enter();
    expect(s().draw?.points.length).toBe(4);
    expect(s().draw?.points.at(-1)).toEqual([5005, 3000]);
  });
});

describe('a demand canvas repaints when its pixels are dropped', () => {
  it('invalidates on webglcontextrestored and when the page becomes visible', () => {
    const calls: string[] = [];
    three.invalidate = () => calls.push('invalidate');
    render(<InvalidateOnStore />);
    calls.length = 0;
    act(() => void three.gl.domElement.dispatchEvent(new Event('webglcontextrestored')));
    expect(calls.length).toBe(1);
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    expect(calls.length).toBe(2); // jsdom reports 'visible'
    cleanup();
    three.gl.domElement.dispatchEvent(new Event('webglcontextrestored'));
    expect(calls.length).toBe(2); // listeners removed on unmount
  });
});
