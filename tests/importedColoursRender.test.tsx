// @vitest-environment jsdom
/**
 * Imported part colours, drawing wiring: what ImportedModels3D hands SolidMesh
 * at full detail, and what the LOD classes and their instanced material are at
 * the simplified and box levels. A def with a glass part FIRST (opacity 0.6),
 * a painted part and an uncoloured part:
 * - full detail: each part's colour and opacity reach SolidMesh, the
 *   uncoloured part draws in the placement material, the outline rides on the
 *   first opaque part (never the glass), and the glass face material blends
 *   (transparent, no depth write, drawn after the opaque faces);
 * - simplified: one class per look keeps colour and opacity, the glass class
 *   blends the same way; box: the average colour;
 * - member focus: every LOD class ghosts in the neutral grey whatever its colour.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { act, cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  emptyModel,
  encodeMesh,
  importedContentRev,
  importedOrientedParts,
  type ImportedModelPart,
  type MeshData,
  type SceneModel,
} from '@core/index';
import { useStore } from '@state/store';
import { COLORS } from '../src/render/edgeStyle';
import { ImportedLodStore, type LodLevel } from '../src/render/scene3d/importedLod';
import type { SolidBody } from '../src/render/scene3d/solidBody';
import { ownFaceMaterial } from './helpers/drawList3d';

const three = { invalidate: () => {} };
vi.mock('@react-three/fiber', () => ({
  useFrame: () => {},
  flushSync: <R,>(fn: () => R): R => fn(),
  useThree: <T,>(sel: (s: typeof three) => T): T => sel(three),
}));

interface Recorded {
  body: SolidBody;
  color: string;
  opacity?: number;
  map?: unknown;
  renoTint?: string;
  metalness?: number;
  roughness?: number;
  selected?: boolean;
  ghost?: boolean;
}
const calls: Recorded[] = [];
vi.mock('../src/render/scene3d/SolidMesh', async () => {
  const body = await import('../src/render/scene3d/solidBody');
  return {
    ...body,
    solidMeshRenders: { n: 0 },
    SolidMesh: (p: Recorded) => {
      calls.push(p);
      return null;
    },
  };
});
const { ImportedModels3D, buildLodClasses, lodLook } = await import('../src/render/scene3d/ImportedModels3D');

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

/** A closed box (outline edges on every side), corner at (0, 0, z0). */
const box = (z0: number, size = 1000): MeshData => {
  const p: number[] = [];
  for (const z of [z0, z0 + size]) for (const y of [0, size]) for (const x of [0, size]) p.push(x, y, z);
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

const GLASS = '#373737';
const PAINT = '#002f68';
const PLACEMENT = '#cc3333';

const fixture = (): SceneModel => {
  const m = emptyModel();
  m.materials['mat-red'] = { id: 'mat-red', name: 'Red', color: PLACEMENT, roughness: 0.4, metalness: 0.2 };
  const parts: ImportedModelPart[] = [
    { mesh: encodeMesh(box(2000)), color: GLASS, opacity: 0.6 },
    { mesh: encodeMesh(box(0)), color: PAINT },
    { mesh: encodeMesh(box(4000)) },
  ];
  m.importedModelDefs['imdef-c'] = { id: 'imdef-c', fileName: 'car.fbx', format: 'fbx', parts, rev: importedContentRev(parts) };
  m.importedModels['imodel-c'] = { id: 'imodel-c', name: 'Car', defId: 'imdef-c', position: [0, 0], rotation: 0, materialId: 'mat-red' };
  return m;
};

const STYLE = { faceStyle: 'by-material' as const, edges: true, edgeWidth: 1, shadows: true };

describe('imported part colours: full detail', () => {
  it('hands SolidMesh each part colour and opacity, and the outline to the first opaque part', () => {
    useStore.setState({ model: fixture() });
    calls.length = 0;
    act(() => void render(createElement(ImportedModels3D)));
    expect(calls.map((c) => [c.color, c.opacity])).toEqual([
      [GLASS, 0.6],
      [PAINT, 1],
      [PLACEMENT, 1],
    ]);
    expect(calls.map((c) => c.body.edgePoints.length > 0)).toEqual([false, true, false]);
    const faces = calls.map((c) => ownFaceMaterial({ ...c, selected: false, ghost: false } as never, STYLE));
    expect(faces.map((f) => [f.color, f.transparent, f.depthWrite, f.renderOrder, f.opacity, f.castShadow])).toEqual([
      [GLASS, true, false, 1, 0.6, false],
      [PAINT, false, true, 0, 1, true],
      [PLACEMENT, false, true, 0, 1, true],
    ]);
  });
});

describe('imported part colours: levels of detail', () => {
  const placementsOf = (m: SceneModel) => {
    const im = m.importedModels['imodel-c'];
    const parts = importedOrientedParts(m, im);
    return [
      { id: 'a', parts, tris: 36, color: PLACEMENT, metalness: 0.2, roughness: 0.4, position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number] },
      { id: 'b', parts, tris: 36, color: PLACEMENT, metalness: 0.2, roughness: 0.4, position: [5000, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number] },
    ];
  };

  it('keeps one class per look at the simplified level; glass blends after the opaque faces', async () => {
    const m = fixture();
    const placements = placementsOf(m);
    const lod = new ImportedLodStore(null);
    expect(lod.simplified(placements[0].parts)).toBeNull();
    await lod.idle();
    const levels = new Map<string, LodLevel>([
      ['a', 'simplified'],
      ['b', 'simplified'],
    ]);
    const classes = buildLodClasses(placements, levels, lod, () => undefined, 30);
    // Both placements share a def: three classes, two instances each.
    expect(classes.map((c) => [c.color, c.opacity, c.matrices.length])).toEqual([
      [GLASS, 0.6, 2],
      [PAINT, 1, 2],
      [PLACEMENT, 1, 2],
    ]);
    const looks = classes.map((c) => lodLook(c, false, 'by-material', true)!);
    expect(looks.map((l) => [l.color, l.transparent, l.depthWrite, l.renderOrder, l.opacity, l.castShadow])).toEqual([
      [GLASS, true, false, 1, 0.6, false],
      [PAINT, false, true, 0, 1, true],
      [PLACEMENT, false, true, 0, 1, true],
    ]);
    // X-ray dims every class alike; wireframe draws none.
    expect(classes.map((c) => lodLook(c, false, 'transparent', true)!.opacity)).toEqual([0.35, 0.35, 0.35]);
    expect(lodLook(classes[0], false, 'wireframe', true)).toBeNull();
  });

  it('draws the box in the average colour, and every class ghosts in the neutral grey', async () => {
    const m = fixture();
    const placements = placementsOf(m);
    const lod = new ImportedLodStore(null);
    lod.simplified(placements[0].parts);
    await lod.idle();
    const levels = new Map<string, LodLevel>([
      ['a', 'simplified'],
      ['b', 'box'],
    ]);
    const classes = buildLodClasses(placements, levels, lod, () => undefined, 30);
    expect(classes).toHaveLength(4);
    const boxClass = classes[3];
    expect(boxClass.key.startsWith('box|')).toBe(true);
    expect(boxClass.color).not.toBe(PLACEMENT);
    expect(boxClass.opacity).toBe(1);
    for (const c of classes) {
      const ghost = lodLook(c, true, 'by-material', true)!;
      expect([ghost.ghost, ghost.color, ghost.renderOrder, ghost.depthWrite, ghost.castShadow]).toEqual([true, COLORS.gridMajor, 0, false, false]);
    }
  });
});
