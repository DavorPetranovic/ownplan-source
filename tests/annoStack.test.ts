/**
 * Display order of annotation elements (v106, Dev Note 78e75d34): the core
 * stack (core/view/annoStack.ts). Default order is the plan's order before
 * v106; Bring to Front / Send to Back move a selection as a block across the
 * building model; Forward / Backward step past the next overlapping element;
 * renumbering writes only the values that change; slots keep non-overlapping
 * elements together.
 */
import { describe, expect, it } from 'vitest';
import {
  annoStack,
  annoStackOn,
  applyStackOrder,
  createFilledRegion,
  createOpenPathProfile,
  emptyModel,
  makeId,
  reorderStack,
  stackPosOf,
  stackSlots,
  LEVEL_0_ID,
  type DimensionAnno,
  type Id,
  type SceneModel,
  type StackItem,
  type StackRef,
  type TextAnno,
} from '@core/index';

const square = (x: number, y: number, s = 1_000): [number, number][] => [
  [x, y],
  [x + s, y],
  [x + s, y + s],
  [x, y + s],
];

/** A plan with one of each kind, all overlapping round (0..2000, 0..2000). */
const plan = () => {
  const m = emptyModel();
  const filledLine = createOpenPathProfile(m, square(0, 0, 2_000), 'Hatched', LEVEL_0_ID, undefined, true);
  m.profiles[filledLine].fillId = 'fill-solid';
  const region = createFilledRegion(m, square(500, 500), 'Paving');
  const line = createOpenPathProfile(m, [[0, 1_000], [2_000, 1_000]], 'Line', LEVEL_0_ID);
  const dim = makeId('dim');
  m.annotations[dim] = { id: dim, kind: 'dimension', dimType: 'aligned', a: { point: [0, 0] }, b: { point: [2_000, 0] }, offset: 300 } as DimensionAnno;
  const text = makeId('text');
  m.annotations[text] = { id: text, kind: 'text', position: [1_000, 1_000], text: 'NOTE', levelId: LEVEL_0_ID } as TextAnno;
  return { m, filledLine, region, line, dim, text };
};

const order = (m: SceneModel): string[] => [...stackPosOf(m).entries()].sort((a, b) => a[1] - b[1]).map(([k]) => k);
const apply = (m: SceneModel, refs: StackRef[], op: Parameters<typeof reorderStack>[2]) => {
  const keys = reorderStack(m, refs, op, { levelId: LEVEL_0_ID });
  applyStackOrder(m, keys);
  return keys;
};

describe('default order', () => {
  it('is the plan order before v106: filled polyline, filled region, the model, lines, dimensions, text', () => {
    const { m, filledLine, region, line, dim, text } = plan();
    expect(order(m)).toEqual([`polyline:${filledLine}`, `region:${region}`, `polyline:${line}`, `dimension:${dim}`, `text:${text}`]);
    const pos = stackPosOf(m);
    expect(pos.get(`region:${region}`)).toBe(-1);
    expect(pos.get(`polyline:${filledLine}`)).toBe(-2);
    expect(pos.get(`polyline:${line}`)).toBe(1);
    expect(annoStackOn(m)).toBe(false);
  });

  it('leaves out construction lines, group members and section annotations', () => {
    const { m, line, text } = plan();
    m.profiles[line].construction = true;
    (m.annotations[text] as TextAnno).hostViewId = 'section-1';
    const keys = order(m);
    expect(keys).not.toContain(`polyline:${line}`);
    expect(keys).not.toContain(`text:${text}`);
  });
});

describe('Bring to Front / Send to Back', () => {
  it('Front puts the element over everything, walls included; the plan then has an order', () => {
    const { m, filledLine, region, text } = plan();
    apply(m, [{ kind: 'region', id: region }], 'front');
    expect(annoStackOn(m)).toBe(true);
    expect(order(m).at(-1)).toBe(`region:${region}`);
    expect(m.filledRegions[region].drawOrder).toBeGreaterThan(0);
    // The rest is numbered round the model: -1 behind, 1.. over.
    expect(m.profiles[filledLine].drawOrder).toBe(-1);
    expect((m.annotations[text] as TextAnno).drawOrder).toBe(3);
  });

  it('Back puts a note behind the walls', () => {
    const { m, text } = plan();
    apply(m, [{ kind: 'text', id: text }], 'back');
    expect(order(m)[0]).toBe(`text:${text}`);
    expect((m.annotations[text] as TextAnno).drawOrder).toBeLessThan(0);
  });

  it('moves a multi-selection as a block, keeping its order', () => {
    const { m, filledLine, line, text, dim } = plan();
    apply(m, [{ kind: 'text', id: text }, { kind: 'polyline', id: filledLine }], 'front');
    expect(order(m).slice(-2)).toEqual([`polyline:${filledLine}`, `text:${text}`]);
    apply(m, [{ kind: 'text', id: text }, { kind: 'dimension', id: dim }, { kind: 'polyline', id: line }], 'back');
    expect(order(m).slice(0, 3)).toEqual([`polyline:${line}`, `dimension:${dim}`, `text:${text}`]);
  });

  it('writes only the values that change, in one set', () => {
    const { m, text, dim } = plan();
    const first = apply(m, [{ kind: 'text', id: text }], 'front');
    expect(Object.keys(first)).toHaveLength(5); // every element gets its number once
    expect(apply(m, [{ kind: 'text', id: text }], 'front')).toEqual({});
    const swap = apply(m, [{ kind: 'dimension', id: dim }], 'front');
    expect(swap).toEqual({ [`dimension:${dim}`]: 3, [`text:${text}`]: 2 });
  });
});

describe('Forward / Backward', () => {
  it('steps past the next overlapping element only, and counts the model as one step', () => {
    const m = emptyModel();
    const a = createFilledRegion(m, square(0, 0), 'A');
    const far = createFilledRegion(m, square(50_000, 0), 'Far');
    const b = createFilledRegion(m, square(500, 500), 'B');
    // A, Far, B all behind the model, A at the bottom; Far does not overlap A.
    apply(m, [{ kind: 'region', id: a }], 'forward');
    expect(order(m)).toEqual([`region:${far}`, `region:${b}`, `region:${a}`]);
    // One more step crosses the model plane: now in front of the walls.
    apply(m, [{ kind: 'region', id: a }], 'forward');
    expect(m.filledRegions[a].drawOrder).toBe(1);
    apply(m, [{ kind: 'region', id: a }], 'backward');
    expect(m.filledRegions[a].drawOrder).toBe(-1);
    apply(m, [{ kind: 'region', id: a }], 'backward');
    expect(order(m)).toEqual([`region:${far}`, `region:${a}`, `region:${b}`]);
  });

  it('a block steps together and keeps its order', () => {
    const m = emptyModel();
    const ids: Id[] = ['a', 'b', 'c', 'd'].map((n, i) => createFilledRegion(m, square(i * 100, 0), n));
    apply(m, [{ kind: 'region', id: ids[0] }, { kind: 'region', id: ids[1] }], 'forward');
    expect(order(m)).toEqual([`region:${ids[2]}`, `region:${ids[0]}`, `region:${ids[1]}`, `region:${ids[3]}`]);
  });
});

describe('a storey stack', () => {
  it('lists the storey back to front with tiers and area flags', () => {
    const { m, region, line, text } = plan();
    m.profiles[line].levelId = 'level-1';
    const items = annoStack(m, LEVEL_0_ID, null, {}, 100);
    const keys = items.map((i) => `${i.ref.kind}:${i.ref.id}`);
    expect(keys).not.toContain(`polyline:${line}`);
    expect(items.find((i) => i.ref.id === region)).toMatchObject({ tier: -1, area: true });
    expect(items.find((i) => i.ref.id === text)).toMatchObject({ tier: 1, area: false });
  });

  it('slots: apart share 0, an area chain climbs, line over line does not', () => {
    const item = (id: string, area: boolean, bbox: [number, number, number, number], tier: -1 | 1 = 1): StackItem => ({
      ref: { kind: 'region', id },
      key: 0,
      tier,
      area,
      bbox,
      slot: 0,
    });
    const items = stackSlots([
      item('fillA', true, [0, 0, 10, 10]),
      item('apart', true, [100, 100, 110, 110]),
      item('lineOver', false, [5, 5, 20, 20]),
      item('lineOverLine', false, [15, 15, 30, 30]),
      item('fillOver', true, [0, 0, 30, 30]),
      item('behind', true, [0, 0, 10, 10], -1),
    ]);
    expect(Object.fromEntries(items.map((i) => [i.ref.id, i.slot]))).toEqual({
      fillA: 0,
      apart: 0,
      lineOver: 1,
      lineOverLine: 0,
      fillOver: 2,
      behind: 0,
    });
  });
});
