// @vitest-environment jsdom
/**
 * Terrain solid ops (v76), authoring: the two-click draft in `commitPick` accepts
 * a terrain as target or operator, prefers a non-terrain operand when a terrain
 * sits under the cursor, keeps the draft armed on a pick of the target (opening
 * no palette), and a refused op sets a notice instead of failing silently.
 */
import './ui/indexedDBStub';
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { createWall, type Id, type SceneModel } from '@core/index';
import type { PickCandidate } from '../src/core/pick';
import { addBlock, rect, squareTerrain } from './terrainSolid.helpers';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const s = () => useStore.getState();

/** Seed the store with a 10 m terrain, a wall over it and a block extrusion. */
const seed = (): { terrain: Id; wall: Id; block: Id } => {
  const m: SceneModel = structuredClone(s().model);
  m.terrains['g'] = squareTerrain('g', 10000);
  const wall = createWall(m, [[1000, 5000], [9000, 5000]], 'Wall');
  const block = addBlock(m, rect(2000, 2000, 3000, 2000), 3000, -2000);
  useStore.setState({ model: m });
  return { terrain: 'g', wall, block };
};

/** Simulate the hover machine resolving `candidates` (index 0 active), then click. */
const pick = (...candidates: PickCandidate[]) => {
  useStore.setState({ hover: { candidates, index: 0, screen: [0, 0], listVisible: false } });
  s().commitPick(false, 10, 10);
};

describe('solid-op draft with terrains (commitPick)', () => {
  it('a draft with a terrain target completes on a wall pick under the terrain', () => {
    const { terrain, wall } = seed();
    s().beginSolidOp('subtract', terrain, 'up');
    // The terrain (the target) comes first under the cursor; the wall wins.
    pick({ kind: 'terrain', id: terrain }, { kind: 'wall', id: wall });
    expect(s().solidOpDraft).toBeNull();
    const ops = Object.values(s().model.solidOps);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ operation: 'subtract', extrude: 'up', targetId: terrain, operatorIds: [wall] });
  });

  it('a draft with an extrusion target completes on an open-site terrain pick', () => {
    const { terrain, block } = seed();
    s().beginSolidOp('intersect', block);
    pick({ kind: 'terrain', id: terrain });
    expect(s().solidOpDraft).toBeNull();
    const ops = Object.values(s().model.solidOps);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ operation: 'intersect', targetId: block, operatorIds: [terrain] });
  });

  it('prefers a non-terrain operand over a terrain under the cursor', () => {
    const { terrain, wall, block } = seed();
    s().beginSolidOp('subtract', block);
    pick({ kind: 'terrain', id: terrain }, { kind: 'wall', id: wall });
    expect(Object.values(s().model.solidOps)[0]).toMatchObject({ targetId: block, operatorIds: [wall] });
  });

  it('a pick of the target keeps the draft and opens no palette', () => {
    const { block } = seed();
    s().beginSolidOp('subtract', block);
    pick({ kind: 'face', id: block });
    expect(s().solidOpDraft).toMatchObject({ targetId: block });
    expect(s().palette).toBeNull();
    expect(Object.keys(s().model.solidOps)).toHaveLength(0);
  });

  it('a pick of a non-terrain target keeps the draft even with another solid under it', () => {
    const { wall, block } = seed();
    s().beginSolidOp('subtract', block);
    pick({ kind: 'face', id: block }, { kind: 'wall', id: wall });
    expect(s().solidOpDraft).toMatchObject({ targetId: block });
    expect(Object.keys(s().model.solidOps)).toHaveLength(0);
    expect(s().notice).toMatch(/other than the target/i);
  });

  it('a terrain chosen with Tab is taken over a solid under the cursor', () => {
    const { terrain, wall, block } = seed();
    s().beginSolidOp('subtract', block, 'up');
    useStore.setState({
      hover: { candidates: [{ kind: 'wall', id: wall }, { kind: 'terrain', id: terrain }], index: 1, screen: [0, 0], listVisible: false },
    });
    s().commitPick(false, 10, 10);
    expect(s().solidOpDraft).toBeNull();
    expect(Object.values(s().model.solidOps)[0]).toMatchObject({ targetId: block, operatorIds: [terrain] });
  });

  it('a pick on an outline resolves to the solid under it', () => {
    const { terrain, wall, block } = seed();
    s().beginSolidOp('subtract', block);
    pick({ kind: 'edge', id: 'some-edge' }, { kind: 'terrain', id: terrain }, { kind: 'wall', id: wall });
    expect(s().solidOpDraft).toBeNull();
    expect(Object.values(s().model.solidOps)[0]).toMatchObject({ targetId: block, operatorIds: [wall] });
  });

  it('a pick on the target outline keeps the draft', () => {
    const { block } = seed();
    s().beginSolidOp('subtract', block);
    pick({ kind: 'edge', id: 'some-edge' }, { kind: 'face', id: block });
    expect(s().solidOpDraft).toMatchObject({ targetId: block });
    expect(Object.keys(s().model.solidOps)).toHaveLength(0);
  });

  it('a non-operand pick keeps the draft and sets a notice', () => {
    const { block } = seed();
    s().beginSolidOp('subtract', block);
    pick({ kind: 'vertex', point: [0, 0] });
    expect(s().solidOpDraft).toMatchObject({ targetId: block });
    expect(s().palette).toBeNull();
    expect(s().notice).toMatch(/solid or terrain/i);
  });

  it('a rejection (union with a terrain operator) sets a notice and keeps the draft', () => {
    const { terrain, block } = seed();
    s().beginSolidOp('union', block);
    pick({ kind: 'terrain', id: terrain });
    expect(Object.keys(s().model.solidOps)).toHaveLength(0);
    expect(s().notice).toMatch(/terrain/i);
    expect(s().solidOpDraft).toMatchObject({ targetId: block });
  });

  it('addSolidOp sets a notice when refused', () => {
    const { terrain, wall } = seed();
    expect(s().addSolidOp('union', wall, [terrain])).toBeNull();
    expect(s().notice).toMatch(/Union/);
  });
});
