// @vitest-environment jsdom
/** The canvas side of the plant engine: while many areas are being built, no picture for a sheet is taken, and what stands in for plants goes when their programs are there. */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import * as THREE from 'three';
import { emptyModel, groundReader, serializeModel } from '@core/index';
import { useStore } from '@state/store';
import { useVegetation3d } from '@state/vegetation3d';
import type { ShownPlanting } from '../src/render/vegetation/usePlanting';

const done: string[] = [];
/** Steps that building takes. */
let steps = 0;
/** How often packs without an answer were asked for again. */
let again = 0;
vi.mock('@react-three/fiber', async (real) => {
  const canvas = document.createElement('canvas');
  const state = { gl: { domElement: canvas }, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), invalidate: () => {}, get: () => state };
  return { ...(await real<object>()), useThree: (pick: (s: object) => unknown) => pick(state), useFrame: () => {} };
});
vi.mock('../src/render/vegetation/packSource', () => ({
  streamPictures: (_: unknown, show: (p: Map<string, never[]>) => void) => {
    const t = setTimeout(() => show(new Map()), 50);
    return { again: () => void again++, stop: () => clearTimeout(t) };
  },
}));
vi.mock('../src/render/vegetation/plantingScene', () => ({
  PlantingScene: class {
    root = new THREE.Group();
    still = false;
    *prepare() {
      while (steps > 0) {
        steps--;
        // Longer than a turn of the page may take.
        vi.setSystemTime(Date.now() + 20);
        yield;
      }
    }
    *syncing() {
      done.push('syncing');
      yield;
    }
    sync = () => void done.push('sync');
    hold = (on: boolean) => void done.push(on ? 'held' : 'let go');
    aimCasters = () => false;
    setQuality = () => {};
    setWind = () => {};
    dispose = () => {};
  },
}));
/** The gate of the canvas, as far as it is asked here. */
let gate: { tells: boolean; whole: (() => void) | null } | null = null;
const wait = (then: () => void) => {
  gate!.whole = then;
  return () => void (gate!.whole = null);
};
vi.mock('../src/render/scene3d/programGate', () => ({ programGateOf: () => gate && { tells: gate.tells, afterWhole: wait, whenReady: wait, askFor: () => {} } }));
const { default: Vegetation3D } = await import('../src/render/scene3d/Vegetation3D');
const { plantingUnderway } = await import('../src/render/vegetation/pictured');

const shown = (): ShownPlanting => ({ plants: [], areas: [], ground: groundReader(emptyModel()) });
beforeEach(() => {
  vi.useFakeTimers();
  done.length = 0;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useVegetation3d.setState({ still: false });
  gate = null;
});

describe('many areas that are new in a view', () => {
  it('are under way until they are shown', async () => {
    steps = 6;
    const told = vi.fn();
    const view = render(<Vegetation3D shown={shown()} quality="high" onPictured={told} />);
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect([plantingUnderway.size, done]).toEqual([1, []]);
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect([plantingUnderway.size, done]).toEqual([0, ['syncing', 'sync']]);
    expect(told).toHaveBeenLastCalledWith({ drawn: new Set(), awaited: new Set() });
    // Gone in the middle of it: nobody waits for what never comes.
    steps = 6;
    view.rerender(<Vegetation3D shown={shown()} quality="high" onPictured={told} />);
    expect(plantingUnderway.size).toBe(1);
    view.unmount();
    expect(plantingUnderway.size).toBe(0);
  });

  it('are built at once where pictures for sheets are taken', async () => {
    useVegetation3d.setState({ still: true });
    steps = 6;
    render(<Vegetation3D shown={shown()} quality="high" onPictured={() => {}} />);
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect([plantingUnderway.size, steps, done]).toEqual([0, 6, ['sync']]);
  });

  it('stand in for their plants until a frame has all their programs', async () => {
    gate = { tells: true, whole: null };
    const told = vi.fn();
    const view = render(<Vegetation3D shown={shown()} quality="high" onPictured={told} />);
    await act(() => vi.advanceTimersByTimeAsync(50));
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect([done, told.mock.calls.length]).toEqual([['syncing', 'sync', 'let go'], 0]);
    act(() => gate!.whole!());
    expect(told.mock.calls).toEqual([[{ drawn: new Set(), awaited: new Set() }]]);
    // An edit has the same pictures: it waits for no frame.
    gate.whole = null;
    view.rerender(<Vegetation3D shown={shown()} quality="high" onPictured={told} />);
    expect([done.length, done.at(-1), gate.whole, told.mock.calls.length]).toEqual([4, 'sync', null, 1]);
    view.unmount();
    expect(told).toHaveBeenLastCalledWith(null);
  });
});

describe('plant packs that got no answer', () => {
  it('are asked for again when another view or project is shown, not at an edit', () => {
    const view = render(<Vegetation3D shown={shown()} quality="high" onPictured={() => {}} />);
    const { model } = useStore.getState();
    act(() => useStore.setState({ model: { ...model, views: { ...model.views, v2: { id: 'v2', name: 'Garden', kind: '3d' } } } as never }));
    again = 0;
    act(() => useStore.setState({ activeView3dId: 'v2' }));
    expect(again).toBe(1);
    act(() => useStore.getState().loadJson(serializeModel(emptyModel())));
    expect(again).toBe(2);
    view.rerender(<Vegetation3D shown={shown()} quality="high" onPictured={() => {}} />);
    act(() => useStore.setState({ model: { ...useStore.getState().model } }));
    expect(again).toBe(2);
  });
});
