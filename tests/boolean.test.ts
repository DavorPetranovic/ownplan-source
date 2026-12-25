/**
 * B0 — Boolean operations (associative Solid Element Operations) data spine.
 *
 * Covers the pure model layer (`createSolidOp` validation, role queries,
 * `pruneSolidOps`), the persistence migration/round-trip (schema v18 → v19), and
 * the `solidOps` store slice in isolation (the same `(set,get,commit)` harness the
 * other slice tests use). No geometry yet — that lands with the CSG engine (B2).
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createWall,
  createStructuralMember,
  createSolidOp,
  solidOpWouldCycle,
  pruneSolidOps,
  isOperator,
  isBooleanTarget,
  isSolidOperand,
  solidOpsForTarget,
  solidOpRejectReason,
  serializeModel,
  deserializeModel,
  SCHEMA_VERSION,
  type SceneModel,
  type Id,
} from '@core/index';
import { createSolidOpsSlice } from '@state/slices/solidOps';
import { createTerrainSlice } from '@state/slices/terrain';
import { squareTerrain } from './terrainSolid.helpers';

/** A model with two walls (a target + a cutter), returned with their ids. */
const twoWalls = (): { model: SceneModel; target: Id; cutter: Id } => {
  const model = emptyModel();
  const target = createWall(model, [[0, 0], [4000, 0]], 'Block');
  const cutter = createWall(model, [[1000, -200], [1000, 200]], 'Cutter');
  return { model, target, cutter };
};

// Minimal slice harness (mirrors tests/slices.test.ts): a mutable state, a merging
// `set`, a live `get`, and a `commit` that applies the transform to a model clone.
const harness = (model: SceneModel = emptyModel()) => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let state: any = { model, history: { past: [], future: [] } };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const set = (patch: any) =>
    (state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) });
  const get = () => state;
  const commit = (fn: (m: SceneModel) => SceneModel) => {
    state.model = fn(structuredClone(state.model));
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const install = (...slices: any[]) => {
    for (const slice of slices) Object.assign(state, slice(set, get, commit));
  };
  return { get, install, state: () => state };
};

describe('SolidOp model layer (B0)', () => {
  it('createSolidOp relates a target to operators and records the operation', () => {
    const { model, target, cutter } = twoWalls();
    const id = createSolidOp(model, 'subtract', target, [cutter]);
    expect(id).not.toBeNull();
    const op = model.solidOps[id as Id];
    expect(op.operation).toBe('subtract');
    expect(op.targetId).toBe(target);
    expect(op.operatorIds).toEqual([cutter]);
  });

  it('derives operand roles from membership (operator vs target)', () => {
    const { model, target, cutter } = twoWalls();
    createSolidOp(model, 'subtract', target, [cutter]);
    expect(isOperator(model, cutter)).toBe(true);
    expect(isOperator(model, target)).toBe(false);
    expect(isBooleanTarget(model, target)).toBe(true);
    expect(isBooleanTarget(model, cutter)).toBe(false);
    expect(solidOpsForTarget(model, target)).toHaveLength(1);
  });

  it('rejects a missing target, a self-operator, and an unknown operator', () => {
    const { model, target, cutter } = twoWalls();
    expect(createSolidOp(model, 'subtract', 'nope', [cutter])).toBeNull();
    expect(createSolidOp(model, 'subtract', target, [target])).toBeNull(); // self only
    expect(createSolidOp(model, 'subtract', target, ['ghost'])).toBeNull();
    expect(Object.keys(model.solidOps)).toHaveLength(0);
  });

  it('de-duplicates operators and drops the target if listed among them', () => {
    const { model, target, cutter } = twoWalls();
    const id = createSolidOp(model, 'subtract', target, [cutter, cutter, target]);
    expect(model.solidOps[id as Id].operatorIds).toEqual([cutter]);
  });

  it('refuses an op that would cycle (operator → target → operator)', () => {
    const { model, target, cutter } = twoWalls();
    createSolidOp(model, 'subtract', target, [cutter]); // cutter → target
    expect(solidOpWouldCycle(model, cutter, [target])).toBe(true);
    expect(createSolidOp(model, 'subtract', cutter, [target])).toBeNull();
    expect(Object.keys(model.solidOps)).toHaveLength(1);
  });

  it('allows chained ops that stay acyclic (a → b, b → c)', () => {
    const model = emptyModel();
    const a = createWall(model, [[0, 0], [1, 0]], 'A');
    const b = createWall(model, [[0, 1], [1, 1]], 'B');
    const c = createWall(model, [[0, 2], [1, 2]], 'C');
    expect(createSolidOp(model, 'subtract', b, [a])).not.toBeNull(); // a → b
    expect(createSolidOp(model, 'subtract', c, [b])).not.toBeNull(); // b → c
    expect(Object.keys(model.solidOps)).toHaveLength(2);
  });

  it('pruneSolidOps drops an op whose target was deleted', () => {
    const { model, target, cutter } = twoWalls();
    createSolidOp(model, 'subtract', target, [cutter]);
    delete model.walls[target];
    pruneSolidOps(model);
    expect(Object.keys(model.solidOps)).toHaveLength(0);
  });

  it('pruneSolidOps removes a deleted operator, dropping the op when none remain', () => {
    const { model, target, cutter } = twoWalls();
    const extra = createWall(model, [[2000, -200], [2000, 200]], 'Cutter2');
    createSolidOp(model, 'subtract', target, [cutter, extra]);
    delete model.walls[cutter];
    pruneSolidOps(model);
    expect(solidOpsForTarget(model, target)[0].operatorIds).toEqual([extra]);
    delete model.walls[extra];
    pruneSolidOps(model);
    expect(Object.keys(model.solidOps)).toHaveLength(0);
  });

  it('isSolidOperand recognises both extrusions and walls (not arbitrary ids)', () => {
    const { model, target } = twoWalls();
    expect(isSolidOperand(model, target)).toBe(true);
    expect(isSolidOperand(model, 'whatever')).toBe(false);
  });

  it('isSolidOperand recognises a column and a beam; an unknown id with no member table is false', () => {
    const model = emptyModel();
    const column = createStructuralMember(model, { kind: 'column', position: [0, 0] });
    const beam = createStructuralMember(model, { kind: 'beam', start: [0, 0], end: [3000, 0] });
    expect(isSolidOperand(model, column)).toBe(true);
    expect(isSolidOperand(model, beam)).toBe(true);
    const bare = emptyModel();
    delete bare.structuralMembers;
    expect(() => isSolidOperand(bare, 'ghost')).not.toThrow();
    expect(isSolidOperand(bare, 'ghost')).toBe(false);
  });

  it('a column takes a solid op as target and as operator', () => {
    const { model, target: wall } = twoWalls();
    const column = createStructuralMember(model, { kind: 'column', position: [1000, 0] });
    // Column target, wall operator.
    const a = createSolidOp(model, 'subtract', column, [wall]);
    expect(a).not.toBeNull();
    expect(isBooleanTarget(model, column)).toBe(true);
    // Another wall target, column operator (a column punching through).
    const other = createWall(model, [[0, 2000], [4000, 2000]], 'Other');
    const b = createSolidOp(model, 'subtract', other, [column]);
    expect(b).not.toBeNull();
    expect(isOperator(model, column)).toBe(true);
    expect(solidOpRejectReason(model, { operation: 'subtract', targetId: other, operatorIds: [column] })).toBeNull();
  });

  it('pruneSolidOps keeps ops on a live member and drops or strips them once it is deleted', () => {
    const { model, target: wall, cutter } = twoWalls();
    const column = createStructuralMember(model, { kind: 'column', position: [1000, 0] });
    const beam = createStructuralMember(model, { kind: 'beam', start: [0, 0], end: [3000, 0] });
    const asTarget = createSolidOp(model, 'subtract', beam, [cutter]) as Id;
    const asOperator = createSolidOp(model, 'subtract', wall, [column, cutter]) as Id;
    pruneSolidOps(model);
    expect(model.solidOps[asTarget]).toBeDefined();
    expect(model.solidOps[asOperator].operatorIds).toEqual([column, cutter]);
    delete model.structuralMembers![beam];
    delete model.structuralMembers![column];
    pruneSolidOps(model);
    expect(model.solidOps[asTarget]).toBeUndefined();
    expect(model.solidOps[asOperator].operatorIds).toEqual([cutter]);
  });
});

describe('SolidOp persistence (B0)', () => {
  it('a fresh model carries solidOps at the current schema version', () => {
    const model = emptyModel();
    expect(model.solidOps).toEqual({});
    expect(model.version).toBe(SCHEMA_VERSION);
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(120);
  });

  it('migrates a v18 file (no solidOps) to an empty map', () => {
    const { model } = twoWalls();
    const raw = JSON.parse(serializeModel(model)) as Record<string, unknown>;
    delete raw.solidOps;
    raw.version = 18;
    const loaded = deserializeModel(JSON.stringify(raw));
    expect(loaded.solidOps).toEqual({});
  });

  it('round-trips a solid op through serialize/deserialize', () => {
    const { model, target, cutter } = twoWalls();
    const id = createSolidOp(model, 'subtract', target, [cutter]) as Id;
    const loaded = deserializeModel(serializeModel(model));
    expect(loaded.solidOps[id]).toEqual({
      id,
      operation: 'subtract',
      targetId: target,
      operatorIds: [cutter],
    });
  });
});

describe('solidOps slice (B0)', () => {
  it('addSolidOp creates an op, selects it, and returns its id', () => {
    const { model, target, cutter } = twoWalls();
    const h = harness(model);
    h.install(createSolidOpsSlice);
    const id = h.get().addSolidOp('subtract', target, [cutter]);
    expect(id).not.toBeNull();
    expect(h.state().model.solidOps[id].targetId).toBe(target);
    expect(h.state().selectedSolidOpId).toBe(id);
  });

  it('addSolidOp returns null and leaves selection untouched on an invalid relate', () => {
    const { model, target } = twoWalls();
    const h = harness(model);
    h.install(createSolidOpsSlice);
    const id = h.get().addSolidOp('subtract', target, [target]); // self-op
    expect(id).toBeNull();
    expect(Object.keys(h.state().model.solidOps)).toHaveLength(0);
    expect(h.state().selectedSolidOpId).toBeUndefined();
  });

  it('changeSolidOpOperation switches the operation in place', () => {
    const { model, target, cutter } = twoWalls();
    const h = harness(model);
    h.install(createSolidOpsSlice);
    const id = h.get().addSolidOp('subtract', target, [cutter]);
    h.get().changeSolidOpOperation(id, 'union');
    expect(h.state().model.solidOps[id].operation).toBe('union');
  });

  it('removeSolidOp deletes the op and clears its selection', () => {
    const { model, target, cutter } = twoWalls();
    const h = harness(model);
    h.install(createSolidOpsSlice);
    const id = h.get().addSolidOp('subtract', target, [cutter]);
    h.get().removeSolidOp(id);
    expect(h.state().model.solidOps[id]).toBeUndefined();
    expect(h.state().selectedSolidOpId).toBeNull();
  });
});

describe('terrain operands (v76)', () => {
  /** A model with a terrain, a wall and an extrusion-free second wall. */
  const site = () => {
    const { model, target, cutter } = twoWalls();
    model.terrains['g'] = squareTerrain('g', 10000);
    return { model, wall: target, other: cutter, terrain: 'g' };
  };

  it('isSolidOperand and createSolidOp accept a terrain target and a terrain operator', () => {
    const { model, wall, terrain } = site();
    expect(isSolidOperand(model, terrain)).toBe(true);
    expect(createSolidOp(model, 'subtract', terrain, [wall])).not.toBeNull();
    expect(createSolidOp(model, 'intersect', wall, [terrain])).toBeNull(); // cycle: wall already cuts the terrain
    const { model: m2, wall: w2, terrain: t2 } = site();
    expect(createSolidOp(m2, 'intersect', w2, [t2])).not.toBeNull();
  });

  it('a terrain target accepts union; union with a terrain operator is refused with a reason', () => {
    const { model, wall, terrain } = site();
    expect(createSolidOp(model, 'union', terrain, [wall])).not.toBeNull();
    const { model: m2, wall: w2, terrain: t2 } = site();
    expect(solidOpRejectReason(m2, { operation: 'union', targetId: w2, operatorIds: [t2] })).toMatch(/terrain/i);
    expect(createSolidOp(m2, 'union', w2, [t2])).toBeNull();
    expect(solidOpRejectReason(m2, { operation: 'subtract', targetId: w2, operatorIds: [t2] })).toBeNull();
  });

  it('the cycle check covers terrain ids', () => {
    const { model, wall, other, terrain } = site();
    createSolidOp(model, 'subtract', wall, [terrain]); // terrain -> wall
    createSolidOp(model, 'subtract', other, [wall]); // wall -> other
    expect(solidOpWouldCycle(model, terrain, [other])).toBe(true);
    expect(createSolidOp(model, 'subtract', terrain, [other])).toBeNull();
  });

  it('pruneSolidOps keeps terrain ops', () => {
    const { model, wall, terrain } = site();
    const a = createSolidOp(model, 'subtract', terrain, [wall]) as Id;
    pruneSolidOps(model);
    expect(model.solidOps[a]).toBeDefined();
  });

  it('deleteTerrain prunes the ops it was in', () => {
    const { model, wall, other, terrain } = site();
    const asTarget = createSolidOp(model, 'subtract', terrain, [wall]) as Id;
    const asOperator = createSolidOp(model, 'intersect', other, [terrain]) as Id;
    const h = harness(model);
    h.install(createTerrainSlice);
    h.get().deleteTerrain(terrain);
    expect(h.state().model.solidOps[asTarget]).toBeUndefined();
    expect(h.state().model.solidOps[asOperator]).toBeUndefined();
  });

  it('changeSolidOpOperation refuses union when an operator is a terrain', () => {
    const { model, wall, terrain } = site();
    const h = harness(model);
    h.install(createSolidOpsSlice);
    const id = h.get().addSolidOp('subtract', wall, [terrain]);
    h.get().changeSolidOpOperation(id, 'union');
    expect(h.state().model.solidOps[id].operation).toBe('subtract');
    h.get().changeSolidOpOperation(id, 'intersect');
    expect(h.state().model.solidOps[id].operation).toBe('intersect');
  });
});
