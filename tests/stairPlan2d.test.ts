/**
 * The pure rules the two plan renderers of a stair share: which style stroke
 * each part of the plan cut's flight takes, and how a stroke is dashed.
 */
import { describe, expect, it } from 'vitest';
import {
  createStair,
  defaultStairStyle,
  emptyModel,
  isElementOnStorey,
  modelDashPattern,
  resolveStair,
  resolveStairStroke,
  stairSideLines,
  stairStoreyRole,
  DEFAULT_STAIR_STYLE_ID,
  LEVEL_0_ID,
  type StairStyle,
} from '../src/core/index';
import { type Vec2 } from '../src/core/geometry/vec2';
import { dashedStairSegments, stairCutOnStorey, stairCutParts, stairPlanRole, stairSymbolShown } from '../src/render/scene2d/stairPlan2d';

const styleWith = (edit: (st: StairStyle) => void): StairStyle => {
  const st = defaultStairStyle();
  edit(st);
  return st;
};

describe('stairCutParts', () => {
  it('with a break, the default style gives the lower side, the far side and the break line', () => {
    const sides = stairSideLines(defaultStairStyle(), 'home');
    const parts = stairCutParts(sides, true, false);
    expect(parts.below).toEqual({ penId: 'pen-medium' });
    expect(parts.over).toEqual({ penId: 'pen-fine', lineTypeId: 'line-dashed' });
    expect(parts.brk).toEqual({ penId: 'pen-medium' });
  });

  it('a hidden side is not drawn', () => {
    const lowerOff = stairSideLines(styleWith((st) => (st.home.lower.visible = false)), 'home');
    expect(stairCutParts(lowerOff, true, false)).toEqual({
      below: null,
      over: { penId: 'pen-fine', lineTypeId: 'line-dashed' },
      brk: { penId: 'pen-medium' },
    });
    const upperOff = stairSideLines(styleWith((st) => (st.home.upper.visible = false)), 'home');
    expect(stairCutParts(upperOff, true, false).over).toBeNull();
    expect(stairCutParts(upperOff, true, false).below).toEqual({ penId: 'pen-medium' });
  });

  it('the break switched off draws the whole flight with one stroke and no break line', () => {
    const sides = stairSideLines(
      styleWith((st) => {
        st.home.breakLine = false;
        st.home.whole = { penId: 'pen-heavy' };
      }),
      'home',
    );
    expect(sides.split).toBe(false);
    expect(stairCutParts(sides, false, false)).toEqual({ below: { penId: 'pen-heavy' }, over: null, brk: null });
  });

  it('a cut that misses the flight draws it whole, even with a side hidden', () => {
    const sides = stairSideLines(styleWith((st) => (st.home.lower.visible = false)), 'home');
    expect(stairCutParts(sides, false, false)).toEqual({ below: { penId: 'pen-medium' }, over: null, brk: null });
  });

  it('a flight above the cut takes the whole-flight stroke on both sets', () => {
    const sides = stairSideLines(defaultStairStyle(), 'home');
    expect(stairCutParts(sides, false, true)).toEqual({
      below: { penId: 'pen-medium' },
      over: { penId: 'pen-medium' },
      brk: null,
    });
  });
});

describe('dashedStairSegments', () => {
  const segs: [Vec2, Vec2][] = [
    [[0, 0], [1000, 0]],
    [[0, 100], [0, 600]],
  ];
  const total = (list: [Vec2, Vec2][]): number =>
    list.reduce((sum, [a, b]) => sum + Math.hypot(b[0] - a[0], b[1] - a[1]), 0);

  it('a solid pattern returns the input as it is', () => {
    expect(dashedStairSegments(segs, [])).toBe(segs);
    expect(dashedStairSegments(segs, [150])).toBe(segs);
  });

  it('1.5 / 1 paper mm at 1:100 dashes each segment from its own start', () => {
    const m = emptyModel();
    const look = resolveStairStroke(m, { penId: 'pen-fine', lineTypeId: 'line-dashed' });
    const pattern = modelDashPattern(look.lineType, 100);
    expect(pattern).toEqual([150, 100]);

    const dashed = dashedStairSegments(segs, pattern);
    // 1000 mm: four full dashes (0, 250, 500, 750); 500 mm: two (0, 250).
    expect(dashed).toHaveLength(6);
    expect(total(dashed)).toBeCloseTo(6 * 150, 6);
    expect(dashed[0]).toEqual([[0, 0], [150, 0]]);
    expect(dashed[4]).toEqual([[0, 100], [0, 250]]);
  });

  it('the last dash is clipped to the end of its segment', () => {
    const dashed = dashedStairSegments([[[0, 0], [300, 0]]], [150, 100]);
    expect(dashed).toEqual([
      [[0, 0], [150, 0]],
      [[250, 0], [300, 0]],
    ]);
  });
});

describe('stairPlanRole', () => {
  /** Storeys at 0 / 3000 / 6000 and a stair on the ground one. */
  const site = (showAbove: boolean) => {
    const m = emptyModel();
    m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 3_000 };
    m.levels['level-2'] = { id: 'level-2', name: 'Level 2', elevation: 6_000 };
    m.stairStyles[DEFAULT_STAIR_STYLE_ID].showAbove = showAbove;
    const id = createStair(m, { position: [0, 0], levelId: LEVEL_0_ID });
    return { m, stair: m.stairs![id] };
  };

  it('on the open model: the storey role, null where the stair is not shown', () => {
    const { m, stair } = site(true);
    expect(stairPlanRole(m, stair, LEVEL_0_ID, true)).toBe('home');
    expect(stairPlanRole(m, stair, 'level-1', true)).toBe('above');
    expect(stairPlanRole(m, stair, 'level-2', true)).toBeNull();
    expect(stairPlanRole(site(false).m, stair, 'level-1', true)).toBeNull();
    // A plan with no storey draws every stair at home.
    expect(stairPlanRole(m, stair, null, true)).toBe('home');
  });

  it('behind an open group a stair shown on the storey above keeps that role, as the plan cut reads it', () => {
    const { m, stair } = site(true);
    // The plan cut leaves a stair in role 'above' to the symbol, whatever is open: the symbol must draw it so.
    expect(stairPlanRole(m, stair, 'level-1', false)).toBe(stairStoreyRole(m, stair, 'level-1'));
    expect(stairPlanRole(m, stair, 'level-1', false)).toBe('above');
    expect(stairPlanRole(m, stair, LEVEL_0_ID, false)).toBe('home');
    // With the plan cut on, the symbol of an 'above' stair draws its body; a 'home' one would be left to the cut.
    const resolved = resolveStair(m, stair);
    expect(stairSymbolShown(true, false, resolved, stairPlanRole(m, stair, 'level-1', false)!)).toBe(true);
    // A stair of another storey stays a dimmed backdrop there, as walls do.
    expect(stairPlanRole(m, stair, 'level-2', false)).toBe('home');
    expect(stairPlanRole(site(false).m, stair, 'level-1', false)).toBe('home');
  });
});

describe('stairCutOnStorey', () => {
  it('a stair that names a storey is a flight of the plan cut where its role is home', () => {
    const m = emptyModel();
    m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 3_000 };
    m.levels['level-2'] = { id: 'level-2', name: 'Level 2', elevation: 6_000 };
    const id = createStair(m, { position: [0, 0], levelId: 'level-2' });
    const stair = m.stairs![id];
    const shownOn = (level: string) => isElementOnStorey(m, id, level);
    // On its own storey both readings agree.
    expect(stairCutOnStorey(m, stair, 'level-2', shownOn('level-2'))).toBe(true);
    expect(stairCutOnStorey(m, stair, 'level-1', shownOn('level-1'))).toBe(false);
    // Its storey gone: the generic rule finds it on no storey; the stair stands on the ground level.
    delete m.levels['level-2'];
    expect(shownOn(LEVEL_0_ID)).toBe(false);
    expect(stairCutOnStorey(m, stair, LEVEL_0_ID, shownOn(LEVEL_0_ID))).toBe(true);
    expect(stairCutOnStorey(m, stair, 'level-1', shownOn('level-1'))).toBe(false);
    // A stair with no storey keeps the generic answer.
    const loose = { ...stair };
    delete loose.levelId;
    expect(stairCutOnStorey(m, loose, 'level-1', false)).toBe(false);
    expect(stairCutOnStorey(m, loose, LEVEL_0_ID, true)).toBe(true);
  });
});
