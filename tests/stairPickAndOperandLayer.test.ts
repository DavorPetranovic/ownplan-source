/**
 * Dev Notes 2026-11-13:
 *  - "No highlight of stair and not listed on hover tab": a stair is a hover-pick
 *    candidate inside its plan footprint (kind 'stair'), on its own storey only.
 *  - "Elements included in solid operations do not respect layer state in 3d":
 *    `isOperandLayerHidden` is what BooleanSolids3D asks before drawing a target
 *    or a cutter ghost.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createStair,
  createSolidOp,
  createWall,
  createStructuralMember,
  stairRunLength,
  pickCandidatesAt,
  isOperandLayerHidden,
  defaultStairStyle,
  DEFAULT_STAIR_STYLE_ID,
  LEVEL_0_ID,
} from '../src/core/index';
import { addBlock, rect } from './terrainSolid.helpers';

describe('stair hover-pick candidate', () => {
  const withStair = () => {
    const m = emptyModel();
    const id = createStair(m, { position: [1000, 2000], width: 1000, levelId: LEVEL_0_ID });
    const run = stairRunLength(m.stairs![id]);
    return { m, id, run };
  };
  const stairsAt = (m: ReturnType<typeof emptyModel>, p: [number, number], level: string | null = LEVEL_0_ID) =>
    pickCandidatesAt(m, p, 40, null, null, level).filter((c) => c.candidate.kind === 'stair');

  it('is offered inside the footprint, with the stair id', () => {
    const { m, id, run } = withStair();
    const hits = stairsAt(m, [1000 + run / 2, 2000]);
    expect(hits).toHaveLength(1);
    expect(hits[0].candidate).toEqual({ kind: 'stair', id });
  });

  it('is not offered outside the footprint', () => {
    const { m, run } = withStair();
    expect(stairsAt(m, [1000 + run / 2, 2000 + 600])).toHaveLength(0); // past the half width
    expect(stairsAt(m, [1000 + run + 200, 2000])).toHaveLength(0); // past the top of the flight
  });

  it('follows the rotation of the stair', () => {
    const m = emptyModel();
    const id = createStair(m, { position: [0, 0], rotation: Math.PI / 2, width: 1000, levelId: LEVEL_0_ID });
    const run = stairRunLength(m.stairs![id]);
    expect(stairsAt(m, [0, run / 2])).toHaveLength(1); // the flight now runs along +Y
    expect(stairsAt(m, [800, run / 2])).toHaveLength(0); // 800 across a 1000 wide flight
  });

  it('is offered on its own storey only', () => {
    const { m, run } = withStair();
    expect(stairsAt(m, [1000 + run / 2, 2000], 'some-other-level')).toHaveLength(0);
  });

  it('is offered on its arrival storey only while its style shows it there, never two storeys up', () => {
    const { m, id, run } = withStair();
    m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 3000 };
    m.levels['level-2'] = { id: 'level-2', name: 'Level 2', elevation: 6000 };
    const at: [number, number] = [1000 + run / 2, 2000];
    expect(stairsAt(m, at, 'level-1')).toHaveLength(0); // "Storey above" is off by default

    m.stairStyles[DEFAULT_STAIR_STYLE_ID].showAbove = true;
    const hits = stairsAt(m, at, 'level-1');
    expect(hits).toHaveLength(1);
    expect(hits[0].candidate).toEqual({ kind: 'stair', id });
    // The footprint is the whole flight on both storeys.
    expect(stairsAt(m, [1000 + 100, 2000], 'level-1')).toHaveLength(1);
    expect(stairsAt(m, [1000 + run + 200, 2000], 'level-1')).toHaveLength(0);
    expect(stairsAt(m, at, 'level-2')).toHaveLength(0);
    expect(stairsAt(m, at, LEVEL_0_ID)).toHaveLength(1);

    // The stair's own style decides.
    m.stairStyles['st-home'] = { ...defaultStairStyle(), id: 'st-home', name: 'Home only' };
    m.stairs![id].styleId = 'st-home';
    expect(stairsAt(m, at, 'level-1')).toHaveLength(0);
  });

  it('a stair with no storey is offered on every plan, and with no active storey', () => {
    const m = emptyModel();
    const id = createStair(m, { position: [1000, 2000], width: 1000 });
    const run = stairRunLength(m.stairs![id]);
    expect(stairsAt(m, [1000 + run / 2, 2000], 'some-other-level')).toHaveLength(1);
    const { m: m2, run: run2 } = withStair();
    expect(stairsAt(m2, [1000 + run2 / 2, 2000], null)).toHaveLength(1);
  });

  it('ranks with walls, so a wall under the cursor is in the same Tab list', () => {
    const { m, run } = withStair();
    createWall(m, [[1000, 2000], [1000 + run, 2000]], 'W', { thickness: 200 });
    const kinds = pickCandidatesAt(m, [1000 + run / 2, 2000], 40, null, null, LEVEL_0_ID).map((c) => c.candidate.kind);
    expect(kinds).toContain('stair');
    const slab = addBlock(m, rect(8000, 8000, -1000, -1000), 200);
    const ranked = pickCandidatesAt(m, [1000 + run / 2, 2000 + 300], 40, null, null, LEVEL_0_ID).map((c) => c.candidate);
    expect(ranked.some((c) => c.kind === 'face' && c.id === slab)).toBe(true);
    expect(ranked[0].kind).toBe('stair'); // the resting pick over the slab beneath it
    expect(kinds).toContain('wall');
  });
});

describe('isOperandLayerHidden', () => {
  const cut = () => {
    const m = emptyModel();
    const target = addBlock(m, rect(4000, 2000), 3000);
    const cutter = addBlock(m, rect(1000, 1000, 1500, 500), 5000, -1000);
    createSolidOp(m, 'subtract', target, [cutter]);
    return { m, target, cutter };
  };

  it('is false while no layer is hidden, and for an operand with no layer', () => {
    const { m, target, cutter } = cut();
    expect(isOperandLayerHidden(m, target, {})).toBe(false);
    expect(isOperandLayerHidden(m, cutter, { 'layer-a': true })).toBe(false);
  });

  it('hides a beam or column operand by its own layer', () => {
    const { m, target } = cut();
    const column = createStructuralMember(m, { kind: 'column', position: [2000, 1000], layerId: 'layer-s' });
    createSolidOp(m, 'subtract', target, [column]);
    expect(isOperandLayerHidden(m, column, {})).toBe(false);
    expect(isOperandLayerHidden(m, column, { 'layer-s': true })).toBe(true);
  });

  it('hides a target and a cutter by their own layer, independently', () => {
    const { m, target, cutter } = cut();
    m.extrusions[target].layerId = 'layer-a';
    m.extrusions[cutter].layerId = 'layer-b';
    expect(isOperandLayerHidden(m, target, { 'layer-a': true })).toBe(true);
    expect(isOperandLayerHidden(m, cutter, { 'layer-a': true })).toBe(false);
    expect(isOperandLayerHidden(m, cutter, { 'layer-b': true })).toBe(true);
    expect(isOperandLayerHidden(m, target, { 'layer-a': false })).toBe(false);
  });

  it('hides a wall operand by its layer', () => {
    const m = emptyModel();
    const wall = createWall(m, [[0, 0], [4000, 0]], 'W', { thickness: 200 });
    m.walls[wall].layerId = 'layer-w';
    expect(isOperandLayerHidden(m, wall, { 'layer-w': true })).toBe(true);
    expect(isOperandLayerHidden(m, wall, {})).toBe(false);
  });
});
