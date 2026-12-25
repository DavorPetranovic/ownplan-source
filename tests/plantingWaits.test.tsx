// @vitest-environment jsdom
/** Planting whose pictures take long: what stands in for it, for how long, and what a picture for a sheet waits for. */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { emptyModel, type SceneModel } from '@core/index';
import { useStore } from '@state/store';
import { usePreparing } from '@state/preparing';
import { useVegetation3d } from '@state/vegetation3d';
import type { Standing } from '../src/render/vegetation/pictured';

vi.mock('@react-three/fiber', async (real) => {
  const state = { gl: { domElement: document.createElement('canvas') }, scene: {}, invalidate: () => {} };
  return { ...(await real<object>()), useThree: (pick: (s: object) => unknown) => pick(state), useFrame: () => {} };
});
let tell: (s: Standing | null) => void = () => {};
vi.mock('../src/render/scene3d/Vegetation3D', () => ({
  default: ({ onPictured }: { onPictured: typeof tell }) => {
    tell = onPictured;
    return null;
  },
}));
const { Planting3D } = await import('../src/render/scene3d/Planting3D');
const { plantingUnderway, useDrawnElsewhere } = await import('../src/render/vegetation/pictured');

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useStore.setState(INITIAL_STATE, true);
});

const [oak, elm] = ['quercus-rubra', 'ulmus-americana'];
const plant = (id: string, speciesId: string) => ({ id, speciesId, form: 'tree', position: [0, 0], height: 9000, spread: 6000, seed: 1 });

describe('plant pictures that do not come', () => {
  const open = async () => {
    vi.useFakeTimers();
    useStore.setState({ model: { ...emptyModel(), plants: { a: plant('a', oak), b: plant('b', elm) } } as unknown as SceneModel });
    let drawn: boolean[] = [];
    const Probe = () => {
      const elsewhere = useDrawnElsewhere();
      drawn = [elsewhere(oak), elsewhere(elm)];
      return null;
    };
    const { container, unmount } = render(<><Planting3D /><Probe /></>);
    await act(() => vi.advanceTimersByTimeAsync(100));
    const now = () => ({ pale: container.querySelectorAll('mesh[renderorder]').length > 0, drawn, waits: plantingUnderway.size > 0 });
    return { now, unmount, pass: (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms)) };
  };

  it('leave the pale shapes for ten seconds, then the simple bodies; a picture for a sheet goes on waiting', async () => {
    const { now, pass, unmount } = await open();
    expect(now()).toEqual({ pale: true, drawn: [true, true], waits: true });
    await pass(9000);
    expect(now()).toEqual({ pale: true, drawn: [true, true], waits: true });
    await pass(2000);
    expect(now()).toEqual({ pale: false, drawn: [false, false], waits: true });
    act(() => tell({ drawn: new Set([oak, elm]), awaited: new Set() }));
    expect(now()).toEqual({ pale: false, drawn: [true, true], waits: false });
    unmount();
  });

  it('keep only the species that miss them pale, and no longer than that', async () => {
    const { now, pass, unmount } = await open();
    await pass(3000);
    act(() => tell({ drawn: new Set([oak]), awaited: new Set([elm]) }));
    expect(now()).toEqual({ pale: true, drawn: [true, true], waits: true });
    await pass(8000);
    expect(now()).toEqual({ pale: false, drawn: [true, false], waits: true });
    // It has no picture: its simple body is all there is.
    act(() => tell({ drawn: new Set([oak]), awaited: new Set() }));
    expect(now()).toEqual({ pale: false, drawn: [true, false], waits: false });
    // Another wait has its own ten seconds.
    act(() => tell({ drawn: new Set([oak]), awaited: new Set([elm]) }));
    expect(now()).toEqual({ pale: true, drawn: [true, true], waits: true });
    unmount();
    expect(plantingUnderway.size).toBe(0);
  });

  it('are not waited for where none are shown in full, whatever is switched on and off', async () => {
    const { pass, unmount } = await open();
    const coming = () => [...usePreparing.getState().views.values()].some((v) => v.plants);
    expect(coming()).toBe(true);
    const { model } = useStore.getState();
    const toggle = async () => {
      for (const detailed of [false, true]) {
        act(() => useVegetation3d.setState({ detailed }));
        await pass(50);
      }
    };
    // All of it hidden.
    const plants = Object.fromEntries(Object.entries(model.plants!).map(([id, p]) => [id, { ...p, layerId: 'garden' }]));
    act(() => useStore.setState({ model: { ...model, plants }, hiddenLayerIds: { garden: true } }));
    await pass(50);
    expect(coming()).toBe(false);
    await toggle();
    expect(coming()).toBe(false);
    act(() => useStore.setState({ model }));
    await pass(50);
    expect(coming()).toBe(true);
    // Simple bodies are there at once.
    act(() => useVegetation3d.setState({ detailed: false }));
    await pass(50);
    expect(coming()).toBe(false);
    act(() => useVegetation3d.setState({ detailed: true }));
    unmount();
    expect(coming()).toBe(false);
  });
});
