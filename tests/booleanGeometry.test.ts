/**
 * B2 — real CSG geometry through manifold-3d. vitest runs in Node, where
 * manifold-3d loads its WASM from disk, so we can exercise the *actual* boolean
 * pipeline (weld → Manifold.ofMesh → subtract/union/intersect → getMesh) and
 * assert the derived body by enclosed volume — not just types. This is the part
 * the browser can't unit-test, so it's worth pinning here.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import Module from 'manifold-3d';
import {
  emptyModel,
  createPolygonProfile,
  createSolidOp,
  setBooleanEngine,
  booleanMeshes,
  booleanStatus,
  terrainCapZ,
  type SceneModel,
  type MeshData,
  type Id,
} from '@core/index';
import { zRange } from '../src/core/boolean/sweep';
import { squareTerrain, addBlock as addTerrainBlock, signedVolume } from './terrainSolid.helpers';

type Pt = [number, number];

let idn = 0;
/** Add a rectangular block extrusion (CCW footprint, +Z height) and return its id. */
const addBlock = (m: SceneModel, footprint: Pt[], height: number, name: string): Id => {
  const pid = createPolygonProfile(m, footprint, name);
  const id = `ex_${idn++}`;
  m.extrusions[id] = {
    id,
    name,
    type: 'extrudeRegion',
    outerProfileId: pid,
    holeProfileIds: [],
    height,
  };
  return id;
};

const rect = (w: number, d: number, x = 0, y = 0): Pt[] => [
  [x, y],
  [x + w, y],
  [x + w, y + d],
  [x, y + d],
];

/** Enclosed volume of a closed indexed triangle mesh (divergence theorem). */
const meshVolume = (md: MeshData): number => {
  const p = md.positions;
  const idx = md.indices;
  let v = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3;
    const b = idx[i + 1] * 3;
    const c = idx[i + 2] * 3;
    v +=
      p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) -
      p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
      p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return Math.abs(v) / 6;
};

describe('boolean geometry (manifold-3d CSG, B2)', () => {
  beforeAll(async () => {
    const wasm = await Module();
    wasm.setup();
    setBooleanEngine(wasm);
  });

  it('subtract carves a through-hole out of the target block', () => {
    const m = emptyModel();
    const target = addBlock(m, rect(4000, 2000), 3000, 'Block'); // 24e9
    const cutter = addBlock(m, rect(1000, 1000, 1000, 500), 3000, 'Cutter'); // through column 3e9
    createSolidOp(m, 'subtract', target, [cutter]);

    const cuts = booleanMeshes(m);
    expect(cuts[target]).toBeTruthy();
    const vol = meshVolume(cuts[target]);
    expect(vol).toBeGreaterThan(0);
    expect(vol).toBeCloseTo(4000 * 2000 * 3000 - 1000 * 1000 * 3000, -8); // ~21e9
  });

  it('union merges two overlapping blocks (overlap not double-counted)', () => {
    const m = emptyModel();
    const a = addBlock(m, rect(2000, 2000), 1000, 'A'); // 0..2000
    const b = addBlock(m, rect(2000, 2000, 1000, 0), 1000, 'B'); // 1000..3000
    createSolidOp(m, 'union', a, [b]);

    const cuts = booleanMeshes(m);
    expect(cuts[a]).toBeTruthy();
    expect(meshVolume(cuts[a])).toBeCloseTo(3000 * 2000 * 1000, -8); // 6e9
  });

  it('intersect keeps only the overlapping volume', () => {
    const m = emptyModel();
    const a = addBlock(m, rect(2000, 2000), 1000, 'A');
    const b = addBlock(m, rect(2000, 2000, 1000, 0), 1000, 'B');
    createSolidOp(m, 'intersect', a, [b]);

    const cuts = booleanMeshes(m);
    expect(cuts[a]).toBeTruthy();
    expect(meshVolume(cuts[a])).toBeCloseTo(1000 * 2000 * 1000, -8); // 2e9
  });

  it('baseOffset lifts the operands, so the cut body shifts in Z too', () => {
    const m = emptyModel();
    const target = addBlock(m, rect(4000, 2000), 3000, 'Block');
    const cutter = addBlock(m, rect(1000, 1000, 1000, 500), 3000, 'Cutter');
    // Lift both by 1000mm — the boolean reads each operand's base Z via baseZOf*,
    // so they still intersect and the result sits a metre up.
    m.extrusions[target].baseOffset = 1000;
    m.extrusions[cutter].baseOffset = 1000;
    createSolidOp(m, 'subtract', target, [cutter]);

    const cut = booleanMeshes(m)[target];
    expect(cut).toBeTruthy();
    let minZ = Infinity;
    for (let i = 2; i < cut.positions.length; i += 3) minZ = Math.min(minZ, cut.positions[i]);
    expect(minZ).toBeCloseTo(1000, 3); // lowest face lifted by the offset
  });

  it('returns nothing for a target with no ops (renderer falls back to plain body)', () => {
    const m = emptyModel();
    addBlock(m, rect(1000, 1000), 1000, 'Lonely');
    expect(booleanMeshes(m)).toEqual({});
  });
});

describe('terrain as a boolean operand (v76, manifold-3d)', () => {
  beforeAll(async () => {
    const wasm = await Module();
    wasm.setup();
    setBooleanEngine(wasm);
  });

  // A flat 20 x 20 m site at z = 0: the soil volume is area x (0 - capZ), with
  // capZ = the chain's lowest point - 100 mm.
  const AREA = 20000 * 20000;
  const site = (): SceneModel => {
    const m = emptyModel();
    m.terrains['t'] = squareTerrain('t', 20000);
    return m;
  };

  it('terrain target minus a 4 x 4 x 3 m box leaves the pit', () => {
    const m = site();
    const box = addTerrainBlock(m, rect(4000, 4000, 8000, 8000), 3000, -2000); // z -2000..1000
    createSolidOp(m, 'subtract', 't', [box]);
    const cut = booleanMeshes(m)['t'];
    expect(cut).toBeTruthy();
    expect(terrainCapZ(m, 't')).toBe(-2100);
    const soil = AREA * 2100;
    expect(signedVolume(cut) / (soil - 4000 * 4000 * 2000)).toBeCloseTo(1, 5);
    expect(booleanStatus(m, 't')).toEqual({ state: 'ok' });
  });

  it('Subtract up also removes the ground above a buried box', () => {
    const m = site();
    const box = addTerrainBlock(m, rect(4000, 4000, 8000, 8000), 1000, -3000); // z -3000..-2000
    createSolidOp(m, 'subtract', 't', [box], { extrude: 'up' });
    const cut = booleanMeshes(m)['t'];
    const soil = AREA * 3100;
    expect(signedVolume(cut) / (soil - 4000 * 4000 * 3000)).toBeCloseTo(1, 5);
  });

  it('an operator reaching 5 m below the ground never breaks the base', () => {
    const m = site();
    const box = addTerrainBlock(m, rect(4000, 4000, 8000, 8000), 6000, -5000); // z -5000..1000
    createSolidOp(m, 'subtract', 't', [box]);
    const cut = booleanMeshes(m)['t'];
    expect(cut).toBeTruthy();
    expect(zRange(cut).min).toBeCloseTo(-5100, 3);
    expect(signedVolume(cut) / (AREA * 5100 - 4000 * 4000 * 5000)).toBeCloseTo(1, 5);
  });

  it('union of a mound adds its volume above the ground', () => {
    const m = site();
    const mound = addTerrainBlock(m, rect(4000, 4000, 8000, 8000), 2500, -500); // z -500..2000
    createSolidOp(m, 'union', 't', [mound]);
    const cut = booleanMeshes(m)['t'];
    expect(signedVolume(cut) / (AREA * 600 + 4000 * 4000 * 2000)).toBeCloseTo(1, 5);
  });
});
