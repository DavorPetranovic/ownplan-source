// @vitest-environment jsdom
/**
 * Terrain3D geometry lifetime (final review of stream/scale). The 3D view
 * left 15 WebGL buffers alive per wall move since stage 0 (5 geometries; the
 * plan share was found in stage 15, the 3D share never traced). Traced in the
 * final review: Terrain3D built every terrain slice's BufferGeometry again on
 * every model change and passed it as a prop, which R3F never disposes.
 *
 * Now a slice's geometry is kept while its source is the same object (the
 * terrain record, or the cached cut slices of a boolean target), and every
 * geometry the scene no longer draws is disposed. Oracle: the mounted meshes
 * carry the same positions, indices, normals and colours as a fresh mount of
 * the same model.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { act, createElement } from 'react';
import * as THREE from 'three';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRoot, extend, useThree } from '@react-three/fiber';
import { serializeModel, type SceneModel } from '@core/index';
import { generateStressProject } from '@state/stress/catalog';
import { useStore } from '@state/store';
import { Terrain3D } from '../src/render/scene3d/Terrain3D';
import { fuzzEdits } from './helpers/fuzz2d';

extend(THREE as unknown as Record<string, unknown>);
const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();

const stubGl = (canvas: unknown) =>
  ({
    domElement: canvas,
    setPixelRatio() {},
    setSize() {},
    render() {},
    getPixelRatio: () => 1,
    shadowMap: { enabled: false, type: 0 },
    xr: { enabled: false, isPresenting: false, addEventListener() {}, removeEventListener() {}, setAnimationLoop() {} },
    info: { render: {} },
    outputColorSpace: 'srgb',
    toneMapping: 0,
    dispose() {},
    forceContextLoss() {},
  }) as unknown as THREE.WebGLRenderer;

let actWas: boolean | undefined;
beforeAll(() => {
  actWas = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = actWas;
  useStore.setState(INITIAL_STATE, true);
});

/** Mount Terrain3D in a stub R3F root; `scene()` is its scene. */
const mount = async () => {
  let scene: THREE.Scene | null = null;
  const Capture = () => {
    scene = useThree((st) => st.scene);
    return null;
  };
  const root = createRoot(document.createElement('canvas'));
  root.configure({ gl: stubGl, frameloop: 'never', size: { width: 800, height: 600, top: 0, left: 0 } });
  await act(async () => void root.render(createElement('group', null, createElement(Capture), createElement(Terrain3D))));
  return { scene: () => scene!, unmount: () => act(async () => void root.unmount()) };
};

const terrainMeshes = (scene: THREE.Scene): THREE.Mesh[] => {
  const out: THREE.Mesh[] = [];
  scene.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) out.push(o as THREE.Mesh);
  });
  return out;
};

/** What a mesh draws, as plain data. */
const drawn = (m: THREE.Mesh) => {
  const g = m.geometry;
  const mat = m.material as THREE.MeshStandardMaterial;
  return {
    position: Array.from(g.getAttribute('position').array as Float32Array),
    normal: Array.from(g.getAttribute('normal').array as Float32Array),
    index: Array.from(g.index!.array as Uint32Array),
    color: mat.color.getHexString(),
  };
};

describe('Terrain3D geometry lifetime (final review)', () => {
  it('keeps an unchanged terrain slice, disposes what it stops drawing, and draws what a fresh mount draws', async () => {
    s().loadJson(serializeModel(generateStressProject('medium', 1)));
    expect(Object.keys(s().model.terrains).length).toBeGreaterThan(0);
    const view = await mount();
    const disposed = new Set<THREE.BufferGeometry>();
    const watch = (ms: THREE.Mesh[]) => {
      for (const m of ms) if (!m.geometry.hasEventListener('dispose', onDispose)) m.geometry.addEventListener('dispose', onDispose);
    };
    function onDispose(this: unknown, e: { target: THREE.BufferGeometry }) {
      disposed.add(e.target);
    }
    const first = terrainMeshes(view.scene());
    expect(first.length).toBeGreaterThan(0);
    watch(first);
    const firstGeoms = first.map((m) => m.geometry);

    // A wall move does not touch any terrain: every slice keeps its geometry, none is disposed.
    let seed = 99;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const wallMove = fuzzEdits(rnd).find(([n]) => n === 'wall move')![1];
    for (let i = 0; i < 4; i++) await act(async () => void wallMove());
    const afterMoves = terrainMeshes(view.scene());
    expect(afterMoves.length).toBe(firstGeoms.length);
    expect(afterMoves.filter((m, i) => m.geometry !== firstGeoms[i]).length, 'slices rebuilt by a wall move').toBe(0);
    expect(disposed.size).toBe(0);

    // A terrain edit rebuilds that terrain's slices and disposes the old ones.
    const t = Object.values(s().model.terrains)[0];
    const moved: SceneModel['terrains'] = {
      ...s().model.terrains,
      [t.id]: { ...t, points: Object.fromEntries(Object.entries(t.points).map(([k, p]) => [k, { ...p, position: [p.position[0], p.position[1], p.position[2] + 100] as typeof p.position }])) },
    };
    await act(async () => void useStore.setState({ model: { ...s().model, terrains: moved } }));
    const afterEdit = terrainMeshes(view.scene());
    watch(afterEdit);
    for (const g of firstGeoms) if (!afterEdit.some((m) => m.geometry === g)) expect(disposed.has(g)).toBe(true);
    expect(afterEdit.some((m) => !firstGeoms.includes(m.geometry))).toBe(true);

    // Oracle: the kept and rebuilt slices draw what a fresh mount of the same model draws.
    const fresh = await mount();
    expect(terrainMeshes(fresh.scene()).map(drawn)).toEqual(afterEdit.map(drawn));
    await fresh.unmount();

    // Unmounting disposes every geometry the view still drew.
    await view.unmount();
    for (const m of afterEdit) expect(disposed.has(m.geometry)).toBe(true);
  });
});
