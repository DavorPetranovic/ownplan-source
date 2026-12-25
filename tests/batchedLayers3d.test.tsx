// @vitest-environment jsdom
/**
 * Stage 9 review: the layers that newly draw through the palette buckets and
 * that neither the stage 7 draw-list golden nor a parity shot covers (revolves,
 * imported models, sweeps, lofts, boolean solids). Each layer renders a small
 * fixture (a revolve placed by a rotated group, an imported model rotated and
 * mirrored, a sweep, a loft, a boolean target) with SolidMesh replaced by a
 * recorder; every recorded solid is then drawn both ways:
 *
 * - on its own, as SolidMesh draws it: a group (position, rotation) holding a
 *   mesh (scale), the outline in the group, the face material SolidMesh sets;
 * - through a real SolidBatcher with the plan SolidMesh computes, decoded from
 *   the bucket arrays and palette.
 *
 * Both must draw the same world triangles, normals, outline segments, face
 * material and colour, in every face style, with edges off and under member
 * focus. Imported models keep their faces out of the batch (stage 9 review:
 * every placement shares one geometry), only their outline batches.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { act, cleanup, render } from '@testing-library/react';
import { createElement, type FC } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  createGroup,
  createLoft,
  createOpenPathProfile,
  createPolygonProfile,
  createRevolve,
  createSolidOp,
  createSweep,
  emptyModel,
  encodeMesh,
  importedContentRev,
  LEVEL_0_ID,
  resolveLook,
  setMaterialTexture,
  type MeshData,
  type ResolvedTexture,
  type SceneModel,
} from '@core/index';
import { useStore } from '@state/store';
import { COLORS } from '../src/render/edgeStyle';
import { decodeBucket, FLAG_GHOST, FLAG_SHOWN, linearRgb, SolidBatcher, type BucketOut } from '../src/render/scene3d/solidBatch';
import { solidBatchPlan, type PlanStyle } from '../src/render/scene3d/solidPlan';
import type { SolidBody } from '../src/render/scene3d/solidBody';
import { newBatchedFaceMaterial, ownFaceMaterial } from './helpers/drawList3d';

const three = { invalidate: () => {} };
vi.mock('@react-three/fiber', () => ({
  useFrame: () => {},
  flushSync: <R,>(fn: () => R): R => fn(),
  useThree: <T,>(sel: (s: typeof three) => T): T => sel(three),
}));

interface Recorded {
  body: SolidBody;
  color: string;
  renoTint?: string;
  map?: THREE.Texture;
  alphaMode?: 'mask' | 'blend';
  metalness?: number;
  roughness?: number;
  texture?: ResolvedTexture | null;
  position?: [number, number, number];
  rotation?: [number, number, number];
  scale?: [number, number, number];
  opacity?: number;
  selected?: boolean;
  ghost?: boolean;
  onPick?: unknown;
  batch?: boolean;
  unbatchedFaces?: boolean;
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
const { Revolves3D } = await import('../src/render/scene3d/Revolves3D');
const { ImportedModels3D } = await import('../src/render/scene3d/ImportedModels3D');
const { Sweeps3D } = await import('../src/render/scene3d/Sweeps3D');
const { Lofts3D } = await import('../src/render/scene3d/Lofts3D');
const { BooleanSolids3D } = await import('../src/render/scene3d/BooleanSolids3D');
const { Freeforms3D } = await import('../src/render/scene3d/Freeforms3D');

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

/** A 1000 x 600 x 1500 mm box, corner at the origin (indexed). */
const boxMesh = (): MeshData => {
  const p: number[] = [];
  for (const z of [0, 1500]) for (const y of [0, 600]) for (const x of [0, 1000]) p.push(x, y, z);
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

const rect = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

const fixture = (): SceneModel => {
  const m = emptyModel();
  m.materials['mat-red'] = { id: 'mat-red', name: 'Red', color: '#cc3333', roughness: 0.4, metalness: 0.2 };
  // A revolve, placed by a group turned 0.6 rad and moved.
  const rp = createPolygonProfile(m, rect(500, 0, 900, 1200), 'revolve section');
  const rev = createRevolve(m, [{ profileId: rp, materialId: 'mat-red' }], { sweepAngle: Math.PI * 1.5, name: 'Revolve' });
  const gid = createGroup(m, [rev], 'Revolve group');
  m.groups[gid].transform = { ...m.groups[gid].transform, position: [4000, 2500], rotation: 0.6 };
  // A sweep along a bent rail, a loft through two sections.
  const section = createPolygonProfile(m, rect(-100, -100, 100, 100), 'sweep section');
  const rail = createOpenPathProfile(m, [[0, 6000], [2000, 6000], [3000, 7500]], 'rail', LEVEL_0_ID);
  createSweep(m, section, rail, { name: 'Sweep' });
  const l0 = createPolygonProfile(m, rect(8000, 0, 9000, 1000), 'loft base');
  const l1 = createPolygonProfile(m, rect(8200, 200, 8700, 700), 'loft top');
  createLoft(m, [l0, l1], { name: 'Loft' });
  // A boolean target (the engine is not loaded in tests: it draws its plain body).
  const ext = (id: string, pts: [number, number][], height: number) => {
    m.extrusions[id] = {
      id,
      name: id,
      type: 'extrudeRegion',
      outerProfileId: createPolygonProfile(m, pts, `${id} outline`),
      holeProfileIds: [],
      height,
      levelId: LEVEL_0_ID,
      baseOffset: 0,
      materialId: 'mat-red',
    };
  };
  ext('extrusion-target', rect(-6000, -6000, -3000, -4000), 2000);
  ext('extrusion-cutter', rect(-5000, -6500, -4500, -3500), 3000);
  expect(createSolidOp(m, 'subtract', 'extrusion-target', ['extrusion-cutter'])).not.toBeNull();
  // A free form: a box held as a polygon mesh (v119).
  m.freeforms = {
    'ff-box': {
      id: 'ff-box',
      materialId: 'mat-red',
      vertices: [[20000, 0, 0], [21000, 0, 0], [21000, 800, 0], [20000, 800, 0], [20000, 0, 1200], [21000, 0, 1200], [21000, 800, 1200], [20000, 800, 1200]],
      faces: [{ loop: [3, 2, 1, 0] }, { loop: [4, 5, 6, 7] }, { loop: [0, 1, 5, 4] }, { loop: [1, 2, 6, 5] }, { loop: [2, 3, 7, 6] }, { loop: [3, 0, 4, 7] }],
    },
  };
  // An imported model, turned and mirrored.
  const parts = [{ mesh: encodeMesh(boxMesh()) }];
  m.importedModelDefs['imdef-box'] = { id: 'imdef-box', fileName: 'box.glb', format: 'glb', parts, rev: importedContentRev(parts) };
  m.importedModels['imodel-box'] = { id: 'imodel-box', name: 'Box', defId: 'imdef-box', position: [12000, -3000], rotation: 0.7, mirrored: true };
  return m;
};

const LAYERS: [string, FC][] = [
  ['revolve', Revolves3D],
  ['imported', ImportedModels3D],
  ['sweep', Sweeps3D],
  ['loft', Lofts3D],
  ['boolean', BooleanSolids3D],
  ['freeform', Freeforms3D],
];

/** The recorded SolidMesh props of each layer for the fixture (member focus on or off). */
const record = (focus: boolean): Map<string, Recorded[]> => {
  useStore.setState({ model: fixture(), objectMemberFocus: focus ? { memberId: 'nothing', kind: 'extrusion' } : null });
  const out = new Map<string, Recorded[]>();
  // The boolean layer's cutter ghost is a raw <mesh>: react-dom warns about the tag.
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
  for (const [name, Layer] of LAYERS) {
    calls.length = 0;
    act(() => void render(createElement(Layer)));
    out.set(name, [...calls]);
    cleanup();
  }
  quiet.mockRestore();
  return out;
};

/** SolidMesh drawing on its own: group(position, rotation) > mesh(scale). */
const ownMatrices = (p: Recorded) => {
  const group = new THREE.Group();
  if (p.position) group.position.set(...p.position);
  if (p.rotation) group.rotation.set(...p.rotation);
  const mesh = new THREE.Mesh();
  if (p.scale) mesh.scale.set(...p.scale);
  group.add(mesh);
  group.updateMatrixWorld(true);
  return { face: mesh.matrixWorld.clone(), group: group.matrixWorld.clone() };
};

/** World triangles (position and unit normal per vertex) of the solid drawn on its own. */
const ownFaces = (p: Recorded): number[] => {
  const { face } = ownMatrices(p);
  const nm = new THREE.Matrix3().getNormalMatrix(face);
  const g = p.body.geom;
  const pos = g.getAttribute('position');
  const nor = g.getAttribute('normal');
  const idx = g.index;
  const n = idx ? idx.count : pos.count;
  const v = new THREE.Vector3();
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const k = idx ? idx.getX(i) : i;
    v.fromBufferAttribute(pos, k).applyMatrix4(face);
    out.push(v.x, v.y, v.z);
    v.fromBufferAttribute(nor, k).applyMatrix3(nm).normalize();
    out.push(v.x, v.y, v.z);
  }
  return out;
};

/** World outline segments of the solid drawn on its own (points scaled, then the group). */
const ownEdges = (p: Recorded): number[] => {
  const { group } = ownMatrices(p);
  const s = p.scale ?? [1, 1, 1];
  const out: number[] = [];
  const v = new THREE.Vector3();
  for (const [x, y, z] of p.body.edgePoints) {
    v.set(x * s[0], y * s[1], z * s[2]).applyMatrix4(group);
    out.push(v.x, v.y, v.z);
  }
  return out;
};

const closeTo = (got: number[], want: number[], label: string) => {
  expect(got.length, label).toBe(want.length);
  let worst = 0;
  for (let i = 0; i < want.length; i++) worst = Math.max(worst, Math.abs(got[i] - want[i]) / (i % 6 >= 3 ? 1 : Math.max(1, Math.abs(want[i]) * 1e-3)));
  // Float32 world positions in mm (within 0.01 mm at these sizes) and normals.
  expect(worst, label).toBeLessThan(0.01);
};

const STYLES: [string, PlanStyle][] = [
  ['by-material, shadows', { faceStyle: 'by-material', edges: true, edgeWidth: 1, shadows: true }],
  ['edges off', { faceStyle: 'by-material', edges: false, edgeWidth: 1, shadows: false }],
  ['white', { faceStyle: 'white', edges: true, edgeWidth: 2, shadows: false }],
  ['x-ray', { faceStyle: 'transparent', edges: true, edgeWidth: 1, shadows: true }],
  ['wireframe', { faceStyle: 'wireframe', edges: true, edgeWidth: 1, shadows: false }],
];

describe('stage 9: revolves, imported models, sweeps, lofts and boolean solids batch what they drew alone', () => {
  it('in every face style, with edges off and under member focus', () => {
    let compared = 0;
    let batchedFaces = 0;
    let batchedEdges = 0;
    let ghosts = 0;
    for (const focus of [false, true]) {
      const layers = record(focus);
      for (const [name] of LAYERS) expect(layers.get(name)!.length, `${name} draws`).toBeGreaterThan(0);
      for (const [name, rec] of layers)
        for (const p of rec) {
          expect(p.batch, name).toBe(true);
          expect(!!p.unbatchedFaces, name).toBe(name === 'imported');
          for (const [styleName, style] of STYLES) {
            const label = `${name} / ${styleName}${focus ? ' / focus' : ''}`;
            const plan = solidBatchPlan(
              { ...p, mapOn: !!p.map, alphaBlend: p.alphaMode === 'blend', pickable: !!p.onPick },
              style,
              true,
              true,
            );
            const b = new SolidBatcher();
            if (plan.spec) b.set({}, plan.spec);
            b.flush();
            const out = b.snapshot();
            const faceOut = out.filter((o): o is Extract<BucketOut, { kind: 'face' }> => o.kind === 'face');
            const edgeOut = out.filter((o) => o.kind === 'edge');
            // Imported models: never faces in a bucket (shown or ghost), in any style.
            if (name === 'imported') expect(faceOut, label).toHaveLength(0);
            if (plan.batchFaces && plan.spec?.face) {
              expect(faceOut, label).toHaveLength(1);
              const [slot] = decodeBucket(faceOut[0]);
              closeTo(slot.data, ownFaces(p), label);
              if (p.ghost) {
                expect(slot.flag, label).toBe(FLAG_GHOST);
                ghosts++;
              } else {
                expect(slot.flag, label).toBe(FLAG_SHOWN);
                const item = { ...p, selected: false, ghost: false, opacity: p.opacity ?? 1, metalness: p.metalness ?? 0.05, roughness: p.roughness ?? 0.85 };
                const own = ownFaceMaterial(item as never, style);
                const batched = newBatchedFaceMaterial(plan.spec.face);
                expect(batched, label).toEqual(own);
                expect(slot.rgb, label).toEqual(linearRgb(own.color).map((x) => Math.fround(x)));
                batchedFaces++;
              }
            } else expect(faceOut, label).toHaveLength(0);
            const edgesDrawn = !p.ghost && (style.edges || style.faceStyle === 'wireframe') && p.body.edgePoints.length > 0;
            if (edgesDrawn) {
              expect(edgeOut, label).toHaveLength(1);
              const [seg] = decodeBucket(edgeOut[0]);
              closeTo(seg.data, ownEdges(p).slice(0, seg.data.length), label);
              expect(seg.data.length, label).toBe(Math.floor(ownEdges(p).length / 6) * 6);
              expect(plan.spec!.edge, label).toEqual({ color: COLORS.edge3d, width: style.edgeWidth });
              batchedEdges++;
            } else expect(edgeOut, label).toHaveLength(0);
            compared++;
          }
        }
    }
    if (process.env.DEBUG_LAYERS) console.log({ compared, batchedFaces, batchedEdges, ghosts });
    expect(compared).toBeGreaterThan(40);
    expect(batchedFaces).toBeGreaterThan(5);
    expect(batchedEdges).toBeGreaterThan(20);
    expect(ghosts).toBeGreaterThan(2);
  });
});

describe('the image of a material', () => {
  it('reaches a free form, and a material that is gone falls back to the default look', () => {
    const m = fixture();
    m.materials.brick = { ...Object.values(m.materials)[0], id: 'brick', name: 'Brick', color: '#aa4422' };
    setMaterialTexture(m, 'brick', { name: 'b.jpg', image: { mime: 'image/jpeg', data: 'QUJD'.repeat(40) }, px: [512, 256] });
    const id = Object.keys(m.freeforms!)[0];
    const drawn = (materialId: string): Recorded => {
      calls.length = 0;
      act(() => useStore.setState({ model: { ...m, freeforms: { [id]: { ...m.freeforms![id], materialId } } } }));
      cleanup();
      calls.length = 0;
      render(createElement(Freeforms3D));
      return calls[calls.length - 1];
    };
    expect(drawn('brick')).toMatchObject({ color: '#aa4422' });
    expect(drawn('brick').texture).toBeTruthy();
    expect(drawn('gone').color).toBe(resolveLook(m, undefined).color);
    expect(drawn('gone').texture).toBeNull();
  });
});
