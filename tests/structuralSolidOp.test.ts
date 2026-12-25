// @vitest-environment jsdom
/**
 * Beams and columns in the solid-op draft (`commitPick`): a member is an operand
 * like a wall or an extrusion, so it completes a draft as the operator (a column
 * punching a slab), takes a face or wall pick as the target, keeps the draft on a
 * pick of itself, beats a terrain under it, and a member click while armed never
 * opens the structural palette.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { createStructuralMember, createWall, LEVEL_0_ID, type Id, type SceneModel } from '@core/index';
import type { PickCandidate } from '../src/core/pick';
import { addBlock, rect, squareTerrain } from './terrainSolid.helpers';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const s = () => useStore.getState();

const seed = (): { terrain: Id; wall: Id; slab: Id; column: Id; beam: Id } => {
  const m: SceneModel = structuredClone(s().model);
  m.terrains['g'] = squareTerrain('g', 10000);
  const wall = createWall(m, [[1000, 5000], [9000, 5000]], 'Wall');
  const slab = addBlock(m, rect(2000, 2000, 3000, 2000), 200, 0);
  const column = createStructuralMember(m, { kind: 'column', position: [3000, 3000], levelId: LEVEL_0_ID });
  const beam = createStructuralMember(m, { kind: 'beam', start: [0, 5000], end: [4000, 5000], levelId: LEVEL_0_ID });
  useStore.setState({ model: m });
  return { terrain: 'g', wall, slab, column, beam };
};

const pick = (...candidates: PickCandidate[]) => {
  useStore.setState({ hover: { candidates, index: 0, screen: [0, 0], listVisible: false } });
  s().commitPick(false, 10, 10);
};

describe('solid-op draft with beams and columns (commitPick)', () => {
  it('a slab target completes on a column pick', () => {
    const { slab, column } = seed();
    s().beginSolidOp('subtract', slab);
    pick({ kind: 'structural', id: column });
    expect(s().solidOpDraft).toBeNull();
    const ops = Object.values(s().model.solidOps);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ operation: 'subtract', targetId: slab, operatorIds: [column] });
  });

  it('a column target completes on a face pick, a beam target on a wall pick', () => {
    const { slab, wall, column, beam } = seed();
    s().beginSolidOp('subtract', column);
    pick({ kind: 'face', id: slab });
    s().beginSolidOp('union', beam);
    pick({ kind: 'wall', id: wall });
    expect(s().solidOpDraft).toBeNull();
    const ops = Object.values(s().model.solidOps);
    expect(ops).toHaveLength(2);
    expect(ops.find((o) => o.targetId === column)).toMatchObject({ operation: 'subtract', operatorIds: [slab] });
    expect(ops.find((o) => o.targetId === beam)).toMatchObject({ operation: 'union', operatorIds: [wall] });
  });

  it('a pick of the target member keeps the draft and opens no palette', () => {
    const { column } = seed();
    s().beginSolidOp('subtract', column);
    pick({ kind: 'structural', id: column });
    expect(s().solidOpDraft).toMatchObject({ targetId: column });
    expect(s().palette).toBeNull();
    expect(Object.keys(s().model.solidOps)).toHaveLength(0);
    expect(s().notice).toMatch(/other than the target/i);
  });

  it('a member beats a terrain under it', () => {
    const { terrain, slab, column } = seed();
    s().beginSolidOp('subtract', slab);
    pick({ kind: 'terrain', id: terrain }, { kind: 'structural', id: column });
    expect(Object.values(s().model.solidOps)[0]).toMatchObject({ targetId: slab, operatorIds: [column] });
  });

  it('a member click while armed does not open the structural palette', () => {
    const { wall, beam } = seed();
    s().beginSolidOp('subtract', wall);
    pick({ kind: 'structural', id: beam });
    expect(s().palette).toBeNull();
    expect(s().selectedStructuralId ?? null).toBeNull();
    expect(Object.values(s().model.solidOps)[0]).toMatchObject({ targetId: wall, operatorIds: [beam] });
  });

  it('without a draft a member click opens its palette (unchanged)', () => {
    const { beam } = seed();
    pick({ kind: 'structural', id: beam });
    expect(s().palette?.target).toEqual({ kind: 'structural', id: beam });
  });
});
