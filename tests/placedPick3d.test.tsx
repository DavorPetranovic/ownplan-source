// @vitest-environment jsdom
/**
 * Dev Note 7f422ecd (basic selection in 3D): stairs, roofs, beams and columns,
 * railings and imported models hand SolidMesh a pick (read at click time, by
 * the plan's rules in core pick3d.ts) and show a Shift-built selection
 * (`multiSelection`) as well as their own selection slot. Far imported models
 * draw as LOD instances; a click on one maps its instance to the model.
 * SolidMesh is replaced by a prop recorder.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { act, cleanup, render } from '@testing-library/react';
import { createElement, type ComponentType } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createRailing,
  createRoof,
  createStair,
  createStructuralMember,
  emptyModel,
  encodeMesh,
  importedContentRev,
  importedOrientedParts,
  LEVEL_0_ID,
  type ImportedModelPart,
  type MeshData,
  type PickCandidate,
  type SceneModel,
} from '@core/index';
import { useStore, type SelectedKind } from '@state/store';
import type { PickSource } from '../src/render/scene3d/solidBatch';
import { squareTerrain } from './terrainSolid.helpers';

const three = { invalidate: () => {}, scene: null, camera: null };
vi.mock('@react-three/fiber', () => ({
  useFrame: () => {},
  flushSync: <R,>(fn: () => R): R => fn(),
  useThree: <T,>(sel: (s: typeof three) => T): T => sel(three),
}));

const seen: { pick?: PickSource; selected?: boolean; surface?: object }[] = [];
vi.mock('../src/render/scene3d/SolidMesh', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/render/scene3d/SolidMesh')>();
  return {
    ...real,
    SolidMesh: (p: { pick?: PickSource; selected?: boolean; surface?: object }) => {
      seen.push({ pick: p.pick, selected: p.selected, surface: p.surface });
      return null;
    },
  };
});

const { Stairs3D } = await import('../src/render/scene3d/Stairs3D');
const { Roofs3D } = await import('../src/render/scene3d/Roofs3D');
const { Structural3D } = await import('../src/render/scene3d/Structural3D');
const { Railings3D } = await import('../src/render/scene3d/Railings3D');
const { ImportedModels3D, buildLodClasses, lodInstanceModelId, lodInstanceCommit } = await import('../src/render/scene3d/ImportedModels3D');
const { terrainCommit } = await import('../src/render/scene3d/Terrain3D');
const { ImportedLodStore } = await import('../src/render/scene3d/importedLod');

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  seen.length = 0;
  useStore.setState(INITIAL_STATE, true);
});

const box = (size = 1000): MeshData => {
  const p: number[] = [];
  for (const z of [0, size]) for (const y of [0, size]) for (const x of [0, size]) p.push(x, y, z);
  const quads = [
    [0, 2, 3, 1],
    [4, 5, 7, 6],
    [0, 1, 5, 4],
    [2, 6, 7, 3],
    [0, 4, 6, 2],
    [1, 3, 7, 5],
  ];
  const idx: number[] = [];
  for (const [a, b, c, d] of quads) idx.push(a, b, c, a, c, d);
  return { positions: new Float32Array(p), indices: new Uint32Array(idx) };
};

const site = () => {
  const m: SceneModel = emptyModel();
  m.sectionProfiles.sq = { id: 'sq', name: 'SHS 100', shape: 'rect', dims: { d: 100, b: 100 } } as never;
  const stair = createStair(m, { position: [1000, 1000], rotation: 0, levelId: LEVEL_0_ID });
  const structural = createStructuralMember(m, {
    kind: 'column',
    position: [8000, 8000],
    rotation: 0,
    sectionProfileId: 'sq',
    levelId: LEVEL_0_ID,
  } as never);
  const roof = createRoof(m, { footprint: [[20000, 0], [26000, 0], [26000, 5000], [20000, 5000]], levelId: LEVEL_0_ID });
  const railing = createRailing(m, { path: [[12000, 12000], [14000, 12000]], levelId: LEVEL_0_ID });
  const parts: ImportedModelPart[] = [{ mesh: encodeMesh(box()) }];
  m.importedModelDefs.d = { id: 'd', fileName: 'box.glb', format: 'glb', parts, rev: importedContentRev(parts) };
  m.importedModels.im = { id: 'im', name: 'Box', defId: 'd', position: [30000, 0], rotation: 0 };
  return { m, ids: { stair, structural, roof, railing, importedModel: 'im' } };
};

const pickNow = (p: PickSource | undefined): PickCandidate | null | undefined => (typeof p === 'function' ? p() : p);

const CASES: { kind: SelectedKind & keyof ReturnType<typeof site>['ids']; slot: string; View: ComponentType }[] = [
  { kind: 'stair', slot: 'selectedStairId', View: Stairs3D },
  { kind: 'roof', slot: 'selectedRoofId', View: Roofs3D },
  { kind: 'structural', slot: 'selectedStructuralId', View: Structural3D },
  { kind: 'railing', slot: 'selection', View: Railings3D },
  { kind: 'importedModel', slot: 'selectedImportedModelId', View: ImportedModels3D },
];

const drawn = (View: ComponentType) => {
  seen.length = 0;
  act(() => void render(createElement(View)));
  const out = [...seen];
  cleanup();
  return out;
};

describe('placed elements select in 3D (Dev Note 7f422ecd)', () => {
  for (const { kind, slot, View } of CASES) {
    it(`${kind}: picks as itself, highlights its own and a Shift-built selection`, () => {
      const { m, ids } = site();
      const id = ids[kind];
      useStore.setState({ model: m, multiSelection: [], hiddenLayerIds: {}, activeGroupId: null, activeTerrainId: null });
      let out = drawn(View);
      expect(out.length).toBeGreaterThan(0);
      expect(out.every((d) => d.selected === false)).toBe(true);
      expect(out.map((d) => pickNow(d.pick))).toEqual(out.map(() => ({ kind, id })));

      // The pick reads the context at click time: inside an open group it selects nothing.
      useStore.setState({ activeGroupId: 'g' });
      expect(out.every((d) => pickNow(d.pick) === null)).toBe(true);
      useStore.setState({ activeGroupId: null });

      useStore.setState(slot === 'selection' ? { selection: { kind: 'railing', id } as never } : { [slot]: id });
      out = drawn(View);
      expect(out.every((d) => d.selected === true)).toBe(true);

      useStore.setState({ ...(slot === 'selection' ? { selection: null } : { [slot]: null }), multiSelection: [{ kind, id }] });
      out = drawn(View);
      expect(out.every((d) => d.selected === true)).toBe(true);
    });
  }

  it('a stair hands on the surface of its materials, part by part', () => {
    const { m, ids } = site();
    const own = { clearCoat: 0.5, reflection: 2 };
    m.materials.shiny = { id: 'shiny', name: 'Lacquer', color: '#ffffff', roughness: 0.3, metalness: 0, ...own } as never;
    useStore.setState({ model: m, multiSelection: [], hiddenLayerIds: {}, activeGroupId: null, activeTerrainId: null });
    expect(drawn(Stairs3D).every((d) => d.surface === undefined)).toBe(true);
    const parts = { concrete: 'shiny', tread: 'shiny', riser: 'shiny', stringer: 'shiny', post: 'shiny' };
    useStore.setState({ model: { ...m, stairs: { [ids.stair]: { ...m.stairs![ids.stair], materials: parts } } } });
    const out = drawn(Stairs3D);
    expect(out.length).toBeGreaterThan(0);
    for (const d of out) expect(d.surface).toMatchObject(own);
  });

  it('a LOD instance maps to the imported model it draws', async () => {
    const { m } = site();
    m.importedModels.im2 = { ...m.importedModels.im, id: 'im2', position: [40000, 0] };
    const parts = importedOrientedParts(m, m.importedModels.im);
    const at = (id: string, x: number) => ({
      id,
      parts,
      tris: 12,
      color: '#888888',
      metalness: 0,
      roughness: 1,
      position: [x, 0, 0] as [number, number, number],
      rotation: [0, 0, 0] as [number, number, number],
    });
    const lod = new ImportedLodStore(null);
    const classes = buildLodClasses([at('im', 30000), at('im2', 40000)], new Map([['im', 'box'], ['im2', 'box']]), lod, () => undefined, 30);
    expect(classes).toHaveLength(1);
    expect(classes[0].ids).toEqual(['im', 'im2']);
    expect(lodInstanceModelId(classes[0], 1)).toBe('im2');
    expect(lodInstanceModelId(classes[0], 5)).toBeNull();
    expect(lodInstanceModelId(classes[0], undefined)).toBeNull();

    // The click commits the model it maps to, by the plan's rules at click time.
    useStore.setState({ model: m, activeGroupId: null, activeTerrainId: null });
    expect(lodInstanceCommit(classes[0], 5)).toBeUndefined();
    lodInstanceCommit(classes[0], 1)!(false, 3, 4);
    expect(useStore.getState().selectedImportedModelId).toBe('im2');
    lodInstanceCommit(classes[0], 0)!(true, 3, 4);
    expect(useStore.getState().multiSelection).toEqual(
      expect.arrayContaining([
        { kind: 'importedModel', id: 'im' },
        { kind: 'importedModel', id: 'im2' },
      ]),
    );
    // Inside an open group it selects nothing (and changes nothing).
    useStore.setState({ selectedImportedModelId: null, multiSelection: [], activeGroupId: 'g' });
    lodInstanceCommit(classes[0], 1)!(false, 3, 4);
    expect(useStore.getState().selectedImportedModelId).toBeNull();
  });

  it('a click on the terrain selects it at top level, and nothing inside its own context', () => {
    const m: SceneModel = emptyModel();
    m.terrains.t = squareTerrain('t', 40000, () => -500, {}, [-10000, -10000]);
    useStore.setState({ model: m, activeGroupId: null, activeTerrainId: null, selectedTerrainId: null });
    terrainCommit('t')(false, 1, 2);
    expect(useStore.getState().selectedTerrainId).toBe('t');
    useStore.setState({ selectedTerrainId: null, palette: null, activeTerrainId: 't' });
    terrainCommit('t')(false, 1, 2);
    expect(useStore.getState().selectedTerrainId).toBeNull();
    expect(useStore.getState().palette).toBeNull();
  });
});
