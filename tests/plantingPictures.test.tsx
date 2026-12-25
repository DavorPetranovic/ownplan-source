// @vitest-environment jsdom
/** Planting in a 3D canvas whose pictures do not load, or do not cover every species. */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { SCATTER_STRIDE, emptyModel, speciesOr, type PlantingArea, type SceneModel, type ScatterResult } from '@core/index';
import { useStore } from '@state/store';
import { scatterBodies } from '../src/render/vegetation/usePlanting';

vi.mock('@react-three/fiber', async (real) => {
  const state = { gl: { domElement: document.createElement('canvas') }, scene: {}, invalidate: () => {} };
  return { ...(await real<object>()), useThree: (pick: (s: object) => unknown) => pick(state), useFrame: () => {} };
});
vi.mock('../src/render/scene3d/Vegetation3D', () => {
  throw new Error('gone since the last deploy');
});
const { Planting3D } = await import('../src/render/scene3d/Planting3D');
const { comingStrength } = await import('../src/render/scene3d/ComingPlants3D');
const { useDrawnElsewhere, usePlantsStand } = await import('../src/render/vegetation/pictured');

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const scatter = (species: string[], each: number): ScatterResult => {
  const count = species.length * each;
  const data = new Float32Array(count * SCATTER_STRIDE);
  for (let i = 0; i < count; i++) data.set([i, 0, 0, 500, 0, 0.5, 0, i % species.length], i * SCATTER_STRIDE);
  return { data, count, species, perSpecies: species.map(() => each), limited: false };
};

describe('planting without pictures', () => {
  // The first of them: once a chunk has failed, it fails at once.
  it('shows pale shapes while the pictures load, and the simple bodies when they cannot', async () => {
    const shrubs = { id: 'a', name: 'Shrubs', kind: 'plants', seed: 1, boundary: [[0, 0], [9000, 0], [9000, 9000], [0, 9000]], plants: [{ speciesId: 'viburnum-lentago', share: 1 }], density: 1 } as unknown as PlantingArea;
    const oak = { id: 'p', speciesId: 'quercus-rubra', form: 'tree', position: [0, 0], height: 9000, spread: 6000, seed: 1 };
    useStore.setState({ model: { ...emptyModel(), plantingAreas: { a: shrubs }, plants: { p: oak } } as unknown as SceneModel });
    const said = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const states: [boolean, boolean][] = [];
    const Probe = () => {
      const elsewhere = useDrawnElsewhere();
      states.push([elsewhere('quercus-rubra'), usePlantsStand()]);
      return null;
    };
    const { container, unmount } = render(<><Planting3D /><Probe /></>);
    const pale = (): number => container.querySelectorAll('mesh[renderorder]').length;
    // Nobody draws the body of the oak, and nobody is told that plants stand.
    expect(states.at(-1)).toEqual([true, false]);
    expect(pale()).toBe(2);
    await waitFor(() => expect(said).toHaveBeenCalled());
    await waitFor(() => expect(states.at(-1)).toEqual([false, false]));
    expect(pale()).toBe(0);
    unmount();
  });

  it('stays in view as plain ground when the pictures cannot load', async () => {
    const lawn = { id: 'a', name: 'Lawn', kind: 'lawn', seed: 1, boundary: [[0, 0], [5000, 0], [5000, 5000], [0, 5000]] } as unknown as PlantingArea;
    useStore.setState({ model: { ...emptyModel(), plantingAreas: { a: lawn } } });
    const said = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { container } = render(<Planting3D />);
    const meshes = (): number => container.querySelectorAll('mesh').length;
    // The ground is worked out a piece at a time, after the first picture.
    await waitFor(() => expect(meshes()).toBe(2));
    await waitFor(() => expect(said).toHaveBeenCalled());
    expect(meshes()).toBe(2);
  });

  it('brings the pale shapes up after a moment, never at once', () => {
    expect(comingStrength(0)).toBe(0);
    expect(comingStrength(300)).toBe(0);
    expect(comingStrength(800)).toBeGreaterThan(0);
    expect(comingStrength(800)).toBeLessThan(1);
    expect(comingStrength(5_000)).toBe(1);
  });

  it('gives a body to every scattered plant that has no picture, thinned evenly when they are many', () => {
    const [tree, low] = ['quercus-rubra', 'echinacea-purpurea'];
    expect([speciesOr(tree, 'plant').form, speciesOr(low, 'plant').form]).toEqual(['tree', 'plant']);
    const some = [scatter([tree, low], 100)];
    // A view without any picture shows trees and shrubs.
    expect(scatterBodies(some).map((b) => b.plant.speciesId)).toEqual(Array(100).fill(tree));
    expect(scatterBodies(some, new Set([tree])).map((b) => b.plant.speciesId)).toEqual(Array(100).fill(low));
    expect(scatterBodies(some, new Set([tree, low]))).toEqual([]);
    const many = scatterBodies([scatter([low], 6000), scatter([low], 3000)], new Set());
    expect(many.length).toBeGreaterThan(1490);
    expect(many.length).toBeLessThanOrEqual(1500);
    expect(many.filter((b, i) => i > 0 && b.plant.position[0] < many[i - 1].plant.position[0])).toHaveLength(1);
    expect(many[999].plant.position[0]).toBeGreaterThan(5900);
  });
});
