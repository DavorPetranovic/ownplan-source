/**
 * Solid operations on beams and columns, core layer: a member is a boolean
 * operand like an extrusion or a wall, as the TARGET (its body is cut) and as
 * an OPERATOR (it cuts a slab). Real manifold-3d CSG (Node loads its WASM from
 * disk). The first describe runs before the engine is installed (pending: the
 * plain path), the second installs it.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import Module from 'manifold-3d';
import {
  emptyModel,
  createSolidOp,
  createStructuralMember,
  buildStructuralMesh,
  setBooleanEngine,
  booleanMesh,
  solidOperandMesh,
  planProjectionJobs,
  type SceneModel,
  type Id,
} from '../src/core/index';
import { addBlock, rect, signedVolume } from './terrainSolid.helpers';

/** A 300 x 300 rectangular profile, 3 m column at (2000, 1000) on an empty model. */
const withColumn = (): { m: SceneModel; column: Id; profile: Id } => {
  const m = emptyModel();
  const profile = 'sp-test';
  m.sectionProfiles[profile] = { id: profile, name: 'Test', shape: 'rectangle', dims: { b: 300, d: 300 } };
  const column = createStructuralMember(m, { kind: 'column', position: [2000, 1000], sectionProfileId: profile });
  return { m, column, profile };
};

const memberVolume = (m: SceneModel, id: Id): number => Math.abs(signedVolume(buildStructuralMesh(m, m.structuralMembers![id])!));

describe('member solid ops while the CSG engine is pending', () => {
  it('the operand mesh is the plain member body, and the cut body is null (plain path)', () => {
    const { m, column } = withColumn();
    const block = addBlock(m, rect(1000, 1000, 1500, 500), 1000, 1000);
    createSolidOp(m, 'subtract', column, [block]);
    expect(solidOperandMesh(m, column)).not.toBeNull();
    expect(Math.abs(signedVolume(solidOperandMesh(m, column)!))).toBeCloseTo(memberVolume(m, column), -3);
    expect(booleanMesh(m, column)).toBeNull();
  });
});

describe('member solid ops with the CSG engine', () => {
  beforeAll(async () => {
    const wasm = await Module();
    wasm.setup();
    setBooleanEngine(wasm);
  });

  it('a column subtracted by a block loses the overlap', () => {
    const { m, column } = withColumn();
    const plain = memberVolume(m, column);
    expect(plain).toBeGreaterThan(0);
    // A block around the column's middle third (z 1000..2000) cuts that span away.
    const block = addBlock(m, rect(1000, 1000, 1500, 500), 1000, 1000);
    createSolidOp(m, 'subtract', column, [block]);
    const cut = booleanMesh(m, column);
    expect(cut).not.toBeNull();
    const vol = Math.abs(signedVolume(cut!));
    expect(vol).toBeLessThan(plain);
    expect(vol).toBeCloseTo((plain * 2) / 3, -4);
  });

  it('editing the section profile changes the cut body (the cache follows the member)', () => {
    const { m, column, profile } = withColumn();
    const block = addBlock(m, rect(1000, 1000, 1500, 500), 1000, 1000);
    createSolidOp(m, 'subtract', column, [block]);
    const before = Math.abs(signedVolume(booleanMesh(m, column)!));
    m.sectionProfiles[profile] = { ...m.sectionProfiles[profile], dims: { b: 400, d: 400 } };
    const after = Math.abs(signedVolume(booleanMesh(m, column)!));
    expect(after).toBeGreaterThan(before);
    expect(after / before).toBeCloseTo((400 * 400) / (300 * 300), 2);
  });

  it('a block subtracted by a column loses the column prism inside it', () => {
    const { m, column } = withColumn();
    // A 4 x 2 m slab, 200 thick at z 1000..1200, that the column runs through.
    const slab = addBlock(m, rect(4000, 2000), 200, 1000);
    createSolidOp(m, 'subtract', slab, [column]);
    const cut = booleanMesh(m, slab);
    expect(cut).not.toBeNull();
    const vol = Math.abs(signedVolume(cut!));
    expect(vol).toBeCloseTo(4000 * 2000 * 200 - 300 * 300 * 200, -4);
  });

  it('a beam takes a cut like a column', () => {
    const m = emptyModel();
    const beam = createStructuralMember(m, { kind: 'beam', start: [0, 0], end: [4000, 0] });
    const plain = memberVolume(m, beam);
    const block = addBlock(m, rect(1000, 2000, 1500, -1000), 5000, -1000);
    createSolidOp(m, 'subtract', beam, [block]);
    const vol = Math.abs(signedVolume(booleanMesh(m, beam)!));
    expect(vol).toBeCloseTo((plain * 3) / 4, -4);
  });

  it('a sloped beam target projects its cut body on the plan; a sloped operator leaves the plan cut', () => {
    const m = emptyModel();
    const beam = createStructuralMember(m, { kind: 'beam', start: [0, 0], end: [4000, 0], startZ: 2400, endZ: 2900 });
    const block = addBlock(m, rect(1000, 2000, 1500, -1000), 5000, 0);
    createSolidOp(m, 'subtract', beam, [block]);
    for (const cutOn of [false, true]) {
      const job = planProjectionJobs(m, { levelId: null, reno: null, hidden: {}, cutOn }).top.find((j) => j.id === beam);
      expect(job).toBeDefined();
      expect(Math.abs(signedVolume(job!.meshes[0]))).toBeLessThan(memberVolume(m, beam) * 0.9);
    }

    const m2 = emptyModel();
    const cutter = createStructuralMember(m2, { kind: 'beam', start: [0, 0], end: [4000, 0], startZ: 2400, endZ: 2900 });
    const slab = addBlock(m2, rect(4000, 2000, 0, -1000), 5000, 0);
    createSolidOp(m2, 'subtract', slab, [cutter]);
    const ids = (cutOn: boolean) => planProjectionJobs(m2, { levelId: null, reno: null, hidden: {}, cutOn }).top.map((j) => j.id);
    expect(ids(false)).toContain(cutter);
    expect(ids(true)).not.toContain(cutter);
  });
});
