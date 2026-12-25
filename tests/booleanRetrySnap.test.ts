/**
 * The one retry after a failed terrain combine (v76 review fix): the snap grid
 * must actually move vertices at survey coordinates (a 1e-3 mm grid is below
 * the Float32 spacing past about 16 m), the whole chain is snapped on the same
 * grid (terrain closures and solids alike), and a retry that would resend the
 * same input is skipped.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  emptyModel,
  createSolidOp,
  booleanStatus,
  booleanCombineCount,
  clearBooleanCache,
  retrySnapGrid,
  snapBooleanMesh,
  type MeshData,
} from '@core/index';
import { meshBoolean3D, MESH_BOOLEAN_3D_PORT, type MeshBoolean3D, type MeshCombineInput } from '../src/core/blocks/mesh-boolean-3d';
import { squareTerrain, addBlock, rect } from './terrainSolid.helpers';

/** An engine that always fails and records what it was given. */
const calls: MeshCombineInput[] = [];
const failing: MeshBoolean3D = {
  port: MESH_BOOLEAN_3D_PORT,
  id: 'custom:always-fail@1',
  licence: 'MIT',
  loading: 'bundled',
  layer: 'core',
  caps: { welds: true, requiresManifoldInput: true, manifoldOutput: true, provenance: false, deterministic: true, float64Internal: false },
  combine(input) {
    calls.push(input);
    return { ok: false, reason: 'engine-error', detail: 'test' };
  },
};

beforeEach(() => {
  meshBoolean3D.install(failing);
  clearBooleanCache();
  calls.length = 0;
});

const isGridMultiple = (m: MeshData, g: number): boolean => m.positions.every((v) => Number.isInteger(v / g));

describe('retry snap grid', () => {
  it('is 1e-3 mm or coarser, and exact in Float32 at survey coordinates', () => {
    expect(retrySnapGrid(100)).toBeGreaterThanOrEqual(1e-3);
    for (const x of [5000.0004, 16000.0004, 50000.0004, 300000.0004, 9e6 + 0.37]) {
      const g = retrySnapGrid(Math.abs(x));
      const f = Math.fround(x);
      const snapped = Math.fround(Math.round(f / g) * g);
      // The stored value is on the grid: the snap survives Float32.
      expect(Number.isInteger(snapped / g)).toBe(true);
    }
    // Past 16 m a 1e-3 grid would be a no-op; this one moves the vertex.
    const m: MeshData = { positions: Float32Array.of(300000.0004, 300000.0004 + 0.01, 0.123), indices: new Uint32Array() };
    expect(snapBooleanMesh(m, retrySnapGrid(300001)).moved).toBe(true);
  });

  it('reports no move when the mesh is already on the grid', () => {
    const m: MeshData = { positions: Float32Array.of(300000, 0, 1024), indices: new Uint32Array() };
    expect(snapBooleanMesh(m, retrySnapGrid(300000)).moved).toBe(false);
  });
});

describe('retry after a failed terrain combine', () => {
  it('snaps every mesh of the chain on one grid at a far-off site', () => {
    const m = emptyModel();
    const O = 300000.37; // a survey origin 300 m out
    m.terrains['t'] = squareTerrain('t', 20000, (x, y) => 0.013 * (x - O) + 0.007 * (y - O) + 0.0003, {}, [O, O]);
    const box = addBlock(m, rect(4000, 4000, O + 8000.11, O + 8000.23), 3000, -2000);
    createSolidOp(m, 'subtract', 't', [box]);
    const before = booleanCombineCount();
    expect(booleanStatus(m, 't')).toMatchObject({ state: 'failed', reason: 'engine-error' });
    expect(booleanCombineCount() - before).toBe(2);
    const retry = calls[1];
    const g = retrySnapGrid(O + 20000);
    expect(isGridMultiple(retry.target, g)).toBe(true);
    for (const e of retry.ops) expect(isGridMultiple(e.mesh, g)).toBe(true);
    // The retry differs from the first attempt.
    expect(retry.target.positions).not.toEqual(calls[0].target.positions);
  });

  it('skips the retry when the snap would change nothing', () => {
    const m = emptyModel();
    m.terrains['t'] = squareTerrain('t', 8192, () => 0);
    const box = addBlock(m, rect(1024, 1024, 2048, 2048), 2048, -1024);
    createSolidOp(m, 'subtract', 't', [box]);
    const before = booleanCombineCount();
    expect(booleanStatus(m, 't')).toMatchObject({ state: 'failed', reason: 'engine-error' });
    expect(booleanCombineCount() - before).toBe(1);
  });
});
