/**
 * The pure plan symbol of a stair (core/stairs/planSymbol.ts): which strokes a
 * style draws on a storey, with which pen and line type ids, where the body is
 * split at the break, and the arrow (walking line, head, start mark).
 *
 * The sample is the default stair, 900 wide, going 250, 17 risers, on a 3000
 * storey: run 4000, riser 176.47, so a cut at 1200 breaks at x = 1450.
 */
import { describe, expect, it } from 'vitest';
import {
  createStair,
  defaultStairStyle,
  emptyModel,
  resolveStair,
  splitSegmentsByRing,
  stairBreakSegments,
  stairPlanSymbol,
  LEVEL_0_ID,
  type ResolvedStair,
  type SceneModel,
  type Stair,
  type StairArrowHead,
  type StairStyle,
  type StairSymbol,
  type StairSymbolOptions,
  type StairSymbolRole,
  type StairSymbolStroke,
} from '../src/core/index';
import type { Vec2 } from '../src/core/geometry/vec2';
import { pointInPolygon } from '../src/core/geometry/pointInPolygon';

type Seg = [Vec2, Vec2];

const sample = (over: Partial<Parameters<typeof createStair>[1]> = {}): { m: SceneModel; stair: Stair; resolved: ResolvedStair } => {
  const m = emptyModel();
  m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 3_000 };
  const id = createStair(m, { position: [0, 0], levelId: LEVEL_0_ID, ...over });
  return { m, stair: m.stairs![id], resolved: resolveStair(m, m.stairs![id]) };
};

const HOME: StairSymbolOptions = { storey: 'home', cutZ: 1_200, planScale: 100 };
const ABOVE: StairSymbolOptions = { storey: 'above', cutZ: 1_200, planScale: 100 };

/** The default style with an edit applied. */
const styled = (edit: (st: StairStyle) => void = () => {}): StairStyle => {
  const st = defaultStairStyle();
  edit(st);
  return st;
};

const roles = (sym: StairSymbol): StairSymbolRole[] => sym.strokes.map((s) => s.role);
const stroke = (sym: StairSymbol, role: StairSymbolRole): StairSymbolStroke => {
  const found = sym.strokes.filter((s) => s.role === role);
  expect(found, `one '${role}' stroke`).toHaveLength(1);
  return found[0];
};
const len = ([a, b]: Seg): number => Math.hypot(b[0] - a[0], b[1] - a[1]);
const total = (segs: Seg[]): number => segs.reduce((sum, s) => sum + len(s), 0);
const mid = ([a, b]: Seg): Vec2 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const near = (got: Vec2, want: Vec2, label = ''): void => {
  expect(got[0], `${label} x`).toBeCloseTo(want[0], 6);
  expect(got[1], `${label} y`).toBeCloseTo(want[1], 6);
};
const nearSeg = (got: Seg, want: Seg, label = ''): void => {
  near(got[0], want[0], `${label} start`);
  near(got[1], want[1], `${label} end`);
};

/** Outline perimeter plus the fifteen tread lines of the sample. */
const BODY_LENGTH = 2 * (4_000 + 900) + 15 * 900;

describe('stair plan symbol: the default style on the home storey', () => {
  it('draws lower, upper, break, walk and head, in that order, with the style ids', () => {
    const { resolved } = sample();
    const sym = stairPlanSymbol(resolved, defaultStairStyle(), HOME);
    expect(roles(sym)).toEqual(['lower', 'upper', 'break', 'walk', 'head']);
    expect(stroke(sym, 'lower').line).toEqual({ penId: 'pen-medium' });
    expect(stroke(sym, 'upper').line).toEqual({ penId: 'pen-fine', lineTypeId: 'line-dashed' });
    expect(stroke(sym, 'break').line).toEqual({ penId: 'pen-medium' });
    expect(stroke(sym, 'walk').line).toEqual({ penId: 'pen-fine' });
    expect(stroke(sym, 'head').line).toEqual({ penId: 'pen-fine' });
    expect(sym.fills).toEqual([]);
  });

  it('the break stroke is the plan break of the stair at that height', () => {
    const { resolved } = sample();
    const brk = resolved.planBreak(1_200)!;
    const sym = stairPlanSymbol(resolved, defaultStairStyle(), HOME);
    expect(stroke(sym, 'break').segments).toEqual([brk.line]);
    nearSeg(stroke(sym, 'break').segments[0], [[1_225, -450], [1_675, 450]], 'break');
  });

  it('a break near the top of a short flight ends at the outline, not past it', () => {
    // A split level: 7 risers over 1250, cut at 1200. The break centre is at x = 1430 on a 1500 run.
    const m = emptyModel();
    m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 1_250 };
    const id = createStair(m, { position: [0, 0], levelId: LEVEL_0_ID, risers: 7 });
    const resolved = resolveStair(m, m.stairs![id]);
    const brk = resolved.planBreak(1_200)!;
    // The builder's diagonal runs 155 mm past the arrival edge.
    nearSeg(brk.line, [[1_205, -450], [1_655, 450]], 'builder line');
    const sym = stairPlanSymbol(resolved, defaultStairStyle(), HOME);
    const drawn = stroke(sym, 'break').segments;
    expect(drawn).toHaveLength(1);
    // Same start, same slope, cut off at x = 1500.
    nearSeg(drawn[0], [[1_205, -450], [1_500, 140]], 'drawn');
    expect(drawn[0][0]).toEqual(brk.line[0]);
    expect(stairBreakSegments(resolved.plan, brk)).toEqual(drawn);
    for (const s of sym.strokes) {
      for (const [a, b] of s.segments) for (const p of [a, b]) expect(p[0], s.role).toBeLessThanOrEqual(1_500 + 1e-9);
    }
  });

  it('a break near the foot starts at the outline; one inside the flight is the builder line itself', () => {
    const { resolved } = sample();
    // Cut at 190 mm: the centre is 19 mm past the bottom riser, the diagonal would start at x = -206.
    const low = resolved.planBreak(190)!;
    expect(low.line[0][0]).toBeLessThan(-200);
    const drawn = stairBreakSegments(resolved.plan, low);
    expect(drawn).toHaveLength(1);
    expect(drawn[0][0][0]).toBeCloseTo(0, 9);
    expect(drawn[0][1]).toEqual(low.line[1]);
    // The usual case comes back with the same coordinates, as a copy.
    const brk = resolved.planBreak(1_200)!;
    const whole = stairBreakSegments(resolved.plan, brk);
    expect(whole).toEqual([brk.line]);
    expect(whole[0]).not.toBe(brk.line);
    // Turned and offset too (the ends lie on the outline's long sides).
    const turned = sample({ position: [12_345.6, -7_890.1], rotation: 0.7 });
    const tb = turned.resolved.planBreak(1_200)!;
    expect(stairBreakSegments(turned.resolved.plan, tb)).toEqual([tb.line]);
    // A plan with no outline keeps the line.
    expect(stairBreakSegments({ outlines: [] }, brk)).toEqual([brk.line]);
  });

  it('lower and upper are the whole body, split at the break and nowhere else', () => {
    const { resolved } = sample();
    const brk = resolved.planBreak(1_200)!;
    const sym = stairPlanSymbol(resolved, defaultStairStyle(), HOME);
    const lower = stroke(sym, 'lower').segments;
    const upper = stroke(sym, 'upper').segments;
    expect(total(lower) + total(upper)).toBeCloseTo(BODY_LENGTH, 6);
    for (const seg of lower) expect(pointInPolygon(mid(seg), brk.lower), `lower ${JSON.stringify(seg)}`).toBe(true);
    for (const seg of upper) expect(pointInPolygon(mid(seg), brk.lower), `upper ${JSON.stringify(seg)}`).toBe(false);
    // The diagonal runs from x = 1225 to 1675: it cuts the two long sides and
    // the tread lines at 1250 and 1500 once each. Nothing else is cut.
    expect(lower.length + upper.length).toBe(4 + 15 + 4);
    // Uncut and 900 long: the foot edge, the top edge and thirteen tread lines.
    const uncut = [...lower, ...upper].filter((seg) => Math.abs(len(seg) - 900) < 1e-6);
    expect(uncut).toHaveLength(2 + 13);
    // Foot side: the foot edge and the treads at 250 .. 1000; far side: the top edge and 1750 .. 3750.
    expect(lower.filter((seg) => Math.abs(len(seg) - 900) < 1e-6)).toHaveLength(1 + 4);
    expect(upper.filter((seg) => Math.abs(len(seg) - 900) < 1e-6)).toHaveLength(1 + 9);
  });

  it('the walking line runs the whole flight, across the break, with the open head at the top', () => {
    const { resolved } = sample();
    const sym = stairPlanSymbol(resolved, defaultStairStyle(), HOME);
    const walk = stroke(sym, 'walk').segments;
    expect(walk).toHaveLength(1);
    nearSeg(walk[0], [[100, 0], [3_900, 0]], 'walk');
    const head = stroke(sym, 'head').segments;
    expect(head).toHaveLength(2);
    // 3 mm on paper at 1:100 = 300 long, 180 to each side: today's chevron.
    nearSeg(head[0], [[3_900, 0], [3_600, 180]], 'head left');
    nearSeg(head[1], [[3_900, 0], [3_600, -180]], 'head right');
    nearSeg(head[0], resolved.plan.arrow[1], 'head left = v77 chevron');
    nearSeg(head[1], resolved.plan.arrow[2], 'head right = v77 chevron');
  });

  it('follows the stair where it is placed and turned', () => {
    const { resolved } = sample({ position: [8_000.25, 11_000.125], rotation: 1 });
    const brk = resolved.planBreak(1_200)!;
    const sym = stairPlanSymbol(resolved, defaultStairStyle(), HOME);
    expect(roles(sym)).toEqual(['lower', 'upper', 'break', 'walk', 'head']);
    expect(stroke(sym, 'break').segments).toEqual([brk.line]);
    expect(total(stroke(sym, 'lower').segments) + total(stroke(sym, 'upper').segments)).toBeCloseTo(BODY_LENGTH, 5);
    for (const seg of stroke(sym, 'lower').segments) expect(pointInPolygon(mid(seg), brk.lower)).toBe(true);
    nearSeg(stroke(sym, 'walk').segments[0], [resolved.plan.walk![0], resolved.plan.walk![1]], 'walk');
    const head = stroke(sym, 'head').segments;
    nearSeg(head[0], resolved.plan.arrow[1], 'head left');
    nearSeg(head[1], resolved.plan.arrow[2], 'head right');
  });

  it('reads the plan and the style without changing them, and shares no point with the plan', () => {
    const { resolved } = sample();
    const style = defaultStairStyle();
    const planBefore = structuredClone(resolved.plan);
    const sym = stairPlanSymbol(resolved, style, HOME);
    const whole = stairPlanSymbol(resolved, styled((st) => (st.home.breakLine = false)), HOME);
    for (const sy of [sym, whole]) {
      for (const st of sy.strokes) for (const seg of st.segments) for (const p of seg) p[0] += 1_000_000;
    }
    expect(resolved.plan).toEqual(planBefore);
    expect(style).toEqual(defaultStairStyle());
  });
});

describe('stair plan symbol: break off, hidden sides, a cut that misses', () => {
  it('break line off: one whole stroke and no break', () => {
    const { resolved } = sample();
    const sym = stairPlanSymbol(resolved, styled((st) => (st.home.breakLine = false)), HOME);
    expect(roles(sym)).toEqual(['whole', 'walk', 'head']);
    expect(stroke(sym, 'whole').line).toEqual({ penId: 'pen-medium' });
    expect(stroke(sym, 'whole').segments).toHaveLength(4 + 15);
    expect(total(stroke(sym, 'whole').segments)).toBeCloseTo(BODY_LENGTH, 6);
    nearSeg(stroke(sym, 'walk').segments[0], [[100, 0], [3_900, 0]], 'walk');
  });

  it('the whole stroke takes its own pen and line type, not those of the parts', () => {
    const { resolved } = sample();
    const sym = stairPlanSymbol(
      resolved,
      styled((st) => {
        st.home.breakLine = false;
        st.home.whole = { penId: 'pen-heavy', lineTypeId: 'line-center' };
      }),
      HOME,
    );
    expect(stroke(sym, 'whole').line).toEqual({ penId: 'pen-heavy', lineTypeId: 'line-center' });
  });

  it('a hidden upper side draws nothing past the break and moves the head to the break', () => {
    const { resolved } = sample();
    const sym = stairPlanSymbol(resolved, styled((st) => (st.home.upper.visible = false)), HOME);
    expect(roles(sym)).toEqual(['lower', 'break', 'walk', 'head']);
    const walk = stroke(sym, 'walk').segments;
    expect(walk).toHaveLength(1);
    nearSeg(walk[0], [[100, 0], [1_450, 0]], 'walk');
    const head = stroke(sym, 'head').segments;
    nearSeg(head[0], [[1_450, 0], [1_150, 180]], 'head left');
    nearSeg(head[1], [[1_450, 0], [1_150, -180]], 'head right');
  });

  it('a hidden lower side starts the walking line at the break', () => {
    const { resolved } = sample();
    const sym = stairPlanSymbol(resolved, styled((st) => (st.home.lower.visible = false)), HOME);
    expect(roles(sym)).toEqual(['upper', 'break', 'walk', 'head']);
    nearSeg(stroke(sym, 'walk').segments[0], [[1_450, 0], [3_900, 0]], 'walk');
    nearSeg(stroke(sym, 'head').segments[0], [[3_900, 0], [3_600, 180]], 'head left');
  });

  it('both sides hidden: the break line alone, no arrow', () => {
    const { resolved } = sample();
    const sym = stairPlanSymbol(
      resolved,
      styled((st) => {
        st.home.lower.visible = false;
        st.home.upper.visible = false;
        st.arrow.head = 'filled';
        st.arrow.start = 'circle';
      }),
      HOME,
    );
    expect(roles(sym)).toEqual(['break']);
    expect(sym.fills).toEqual([]);
  });

  it('a hidden side counts only while the break is on', () => {
    const { resolved } = sample();
    const sym = stairPlanSymbol(
      resolved,
      styled((st) => {
        st.home.breakLine = false;
        st.home.lower.visible = false;
        st.home.upper.visible = false;
      }),
      HOME,
    );
    expect(roles(sym)).toEqual(['whole', 'walk', 'head']);
  });

  it('a cut that misses the flight draws the whole stair, no break', () => {
    const { resolved } = sample();
    const style = styled((st) => {
      st.home.lower.visible = false; // would hide the foot side if there were a break
      st.home.whole = { penId: 'pen-heavy' };
    });
    for (const cutZ of [-1, 0, 3_000, 4_200]) {
      const sym = stairPlanSymbol(resolved, style, { ...HOME, cutZ });
      expect(roles(sym), `cut ${cutZ}`).toEqual(['whole', 'walk', 'head']);
      expect(stroke(sym, 'whole').line).toEqual({ penId: 'pen-heavy' });
      expect(total(stroke(sym, 'whole').segments)).toBeCloseTo(BODY_LENGTH, 6);
      nearSeg(stroke(sym, 'walk').segments[0], [[100, 0], [3_900, 0]], 'walk');
    }
  });

  it('a placeholder stair draws whole, with its own arrow strokes and no head', () => {
    const { m, stair } = sample();
    stair.builder = 'spiral-of-a-newer-build';
    const resolved = resolveStair(m, stair);
    expect(resolved.source).toBe('placeholder');
    expect(resolved.plan.walk).toBeUndefined();
    const sym = stairPlanSymbol(resolved, defaultStairStyle(), HOME);
    expect(roles(sym)).toEqual(['whole', 'walk']);
    expect(stroke(sym, 'whole').segments).toHaveLength(4);
    expect(stroke(sym, 'walk').segments).toEqual(resolved.plan.arrow);
    expect(sym.fills).toEqual([]);
  });
});

describe('stair plan symbol: the storey above', () => {
  it('defaults: the far side in the medium pen, the foot side hidden, the arrow from the break up', () => {
    const { resolved } = sample();
    const brk = resolved.planBreak(1_200)!;
    const sym = stairPlanSymbol(resolved, defaultStairStyle(), ABOVE);
    expect(roles(sym)).toEqual(['upper', 'break', 'walk', 'head']);
    expect(stroke(sym, 'upper').line).toEqual({ penId: 'pen-medium' });
    expect(stroke(sym, 'break').segments).toEqual([brk.line]);
    for (const seg of stroke(sym, 'upper').segments) expect(pointInPolygon(mid(seg), brk.lower)).toBe(false);
    nearSeg(stroke(sym, 'walk').segments[0], [[1_450, 0], [3_900, 0]], 'walk');
    nearSeg(stroke(sym, 'head').segments[0], [[3_900, 0], [3_600, 180]], 'head left');
  });

  it('"Below break" on draws the foot side fine and dashed', () => {
    const { resolved } = sample();
    const sym = stairPlanSymbol(resolved, styled((st) => (st.above.lower.visible = true)), ABOVE);
    expect(roles(sym)).toEqual(['lower', 'upper', 'break', 'walk', 'head']);
    expect(stroke(sym, 'lower').line).toEqual({ penId: 'pen-fine', lineTypeId: 'line-dashed' });
    expect(total(stroke(sym, 'lower').segments) + total(stroke(sym, 'upper').segments)).toBeCloseTo(BODY_LENGTH, 6);
    nearSeg(stroke(sym, 'walk').segments[0], [[100, 0], [3_900, 0]], 'walk');
  });

  it('break line off draws the whole flight in the whole stroke of that storey', () => {
    const { resolved } = sample();
    const sym = stairPlanSymbol(
      resolved,
      styled((st) => {
        st.above.breakLine = false;
        st.above.whole = { penId: 'pen-heavy' };
      }),
      ABOVE,
    );
    expect(roles(sym)).toEqual(['whole', 'walk', 'head']);
    expect(stroke(sym, 'whole').line).toEqual({ penId: 'pen-heavy' });
  });

  it('the two storeys read their own blocks', () => {
    const { resolved } = sample();
    const style = styled((st) => {
      st.home.breakLine = false;
      st.breakStroke = { penId: 'pen-heavy', lineTypeId: 'line-center' };
    });
    expect(roles(stairPlanSymbol(resolved, style, HOME))).toEqual(['whole', 'walk', 'head']);
    const above = stairPlanSymbol(resolved, style, ABOVE);
    expect(roles(above)).toEqual(['upper', 'break', 'walk', 'head']);
    // One break stroke for both storeys.
    expect(stroke(above, 'break').line).toEqual({ penId: 'pen-heavy', lineTypeId: 'line-center' });
  });
});

describe('stair plan symbol: the arrow', () => {
  const withHead = (head: StairArrowHead): StairSymbol =>
    stairPlanSymbol(sample().resolved, styled((st) => (st.arrow.head = head)), HOME);

  it('head kinds: none, open (two strokes), closed (three), filled (one fill)', () => {
    const none = withHead('none');
    expect(roles(none)).toEqual(['lower', 'upper', 'break', 'walk']);
    expect(none.fills).toEqual([]);

    const open = withHead('open');
    expect(stroke(open, 'head').segments).toHaveLength(2);
    expect(open.fills).toEqual([]);

    const closed = withHead('closed');
    const c = stroke(closed, 'head').segments;
    expect(c).toHaveLength(3);
    nearSeg(c[2], [[3_600, 180], [3_600, -180]], 'head base');
    expect(closed.fills).toEqual([]);

    const filled = withHead('filled');
    expect(roles(filled)).toEqual(['lower', 'upper', 'break', 'walk']);
    expect(filled.fills).toHaveLength(1);
    expect(filled.fills[0].role).toBe('head');
    expect(filled.fills[0].line).toEqual({ penId: 'pen-fine' });
    expect(filled.fills[0].ring).toHaveLength(3);
    near(filled.fills[0].ring[0], [3_900, 0], 'tip');
    near(filled.fills[0].ring[1], [3_600, 180], 'left');
    near(filled.fills[0].ring[2], [3_600, -180], 'right');
  });

  it('the shaft takes the arrow line type; the head is always solid', () => {
    const { resolved } = sample();
    const sym = stairPlanSymbol(
      resolved,
      styled((st) => {
        st.arrow.penId = 'pen-heavy';
        st.arrow.lineTypeId = 'line-dashed';
        st.arrow.start = 'tick';
      }),
      HOME,
    );
    expect(stroke(sym, 'walk').line).toEqual({ penId: 'pen-heavy', lineTypeId: 'line-dashed' });
    expect(stroke(sym, 'head').line).toEqual({ penId: 'pen-heavy' });
    const filled = stairPlanSymbol(
      resolved,
      styled((st) => {
        st.arrow.lineTypeId = 'line-dashed';
        st.arrow.head = 'filled';
        delete st.arrow.penId;
      }),
      HOME,
    );
    expect(filled.fills[0].line).toEqual({});
    expect(stroke(filled, 'walk').line).toEqual({ lineTypeId: 'line-dashed' });
  });

  it('the head size is paper mm: it scales with the plan scale', () => {
    const { resolved } = sample();
    const headLength = (planScale: number, headSize = 3): number => {
      const sym = stairPlanSymbol(resolved, styled((st) => (st.arrow.headSize = headSize)), { ...HOME, planScale });
      const [tip, wing] = stroke(sym, 'head').segments[0];
      return tip[0] - wing[0];
    };
    expect(headLength(100)).toBeCloseTo(300, 6);
    expect(headLength(50)).toBeCloseTo(150, 6);
    expect(headLength(20)).toBeCloseTo(60, 6);
    expect(headLength(100, 1)).toBeCloseTo(100, 6);
    expect(headLength(50, 6)).toBeCloseTo(300, 6);
  });

  it('the head is held to 0.4 of the flight width and half the visible walking line', () => {
    const { resolved } = sample();
    const big = stairPlanSymbol(resolved, styled((st) => (st.arrow.headSize = 10)), HOME);
    const [tip, wing] = stroke(big, 'head').segments[0];
    expect(tip[0] - wing[0]).toBeCloseTo(0.4 * 900, 6);
    expect(wing[1]).toBeCloseTo(0.6 * 0.4 * 900, 6);

    // Cut at 400: the break is at x = 316.67, the visible run 216.67 long.
    const short = stairPlanSymbol(resolved, styled((st) => (st.home.upper.visible = false)), { ...HOME, cutZ: 400 });
    const xc = (400 / (3_000 / 17) - 1) * 250;
    const run = stroke(short, 'walk').segments;
    nearSeg(run[0], [[100, 0], [xc, 0]], 'short walk');
    const [t2, w2] = stroke(short, 'head').segments[0];
    expect(t2[0] - w2[0]).toBeCloseTo(0.5 * (xc - 100), 6);
  });

  it('a head under 1 mm long is not drawn; the walking line stays', () => {
    const { resolved } = sample();
    const sym = stairPlanSymbol(resolved, styled((st) => (st.arrow.start = 'circle')), { ...HOME, planScale: 0.1 });
    expect(roles(sym)).toEqual(['lower', 'upper', 'break', 'walk']);
    nearSeg(stroke(sym, 'walk').segments[0], [[100, 0], [3_900, 0]], 'walk');
  });

  it('start circle: sixteen sides about the foot of the walking line, the shaft starting at its edge', () => {
    const { resolved } = sample();
    const sym = stairPlanSymbol(resolved, styled((st) => (st.arrow.start = 'circle')), HOME);
    const head = stroke(sym, 'head').segments;
    expect(head).toHaveLength(2 + 16);
    const circle = head.slice(2);
    // Diameter 0.6 of the head length: radius 90.
    for (const [a, b] of circle) {
      expect(Math.hypot(a[0] - 100, a[1])).toBeCloseTo(90, 6);
      expect(Math.hypot(b[0] - 100, b[1])).toBeCloseTo(90, 6);
    }
    circle.forEach((seg, i) => near(seg[1], circle[(i + 1) % 16][0], `circle closes at ${i}`));
    nearSeg(stroke(sym, 'walk').segments[0], [[190, 0], [3_900, 0]], 'shaft');
  });

  it('start tick: one stroke across the foot of the walking line, as long as the head', () => {
    const { resolved } = sample();
    const sym = stairPlanSymbol(resolved, styled((st) => (st.arrow.start = 'tick')), HOME);
    const head = stroke(sym, 'head').segments;
    expect(head).toHaveLength(2 + 1);
    const tick = head[2];
    expect(len(tick)).toBeCloseTo(300, 6);
    near(mid(tick), [100, 0], 'tick centre');
    expect(tick[0][0]).toBeCloseTo(100, 6);
    expect(tick[1][0]).toBeCloseTo(100, 6);
    nearSeg(stroke(sym, 'walk').segments[0], [[100, 0], [3_900, 0]], 'shaft');
  });

  it('a start mark with no head still goes out as the head stroke', () => {
    const { resolved } = sample();
    const sym = stairPlanSymbol(
      resolved,
      styled((st) => {
        st.arrow.head = 'none';
        st.arrow.start = 'tick';
      }),
      HOME,
    );
    expect(stroke(sym, 'head').segments).toHaveLength(1);
    const filled = stairPlanSymbol(
      resolved,
      styled((st) => {
        st.arrow.head = 'filled';
        st.arrow.start = 'circle';
      }),
      HOME,
    );
    expect(stroke(filled, 'head').segments).toHaveLength(16);
    expect(filled.fills).toHaveLength(1);
  });

  it('no start mark on a run that begins at the break', () => {
    const { resolved } = sample();
    for (const start of ['circle', 'tick'] as const) {
      const sym = stairPlanSymbol(
        resolved,
        styled((st) => {
          st.home.lower.visible = false;
          st.arrow.start = start;
        }),
        HOME,
      );
      expect(stroke(sym, 'head').segments, start).toHaveLength(2);
      nearSeg(stroke(sym, 'walk').segments[0], [[1_450, 0], [3_900, 0]], 'walk');
      // On the storey above the default hides the foot side: the same.
      const above = stairPlanSymbol(resolved, styled((st) => (st.arrow.start = start)), ABOVE);
      expect(stroke(above, 'head').segments, `${start} above`).toHaveLength(2);
    }
  });

  it('a start mark stays when only the upper side is hidden', () => {
    const { resolved } = sample();
    const sym = stairPlanSymbol(
      resolved,
      styled((st) => {
        st.home.upper.visible = false;
        st.arrow.start = 'tick';
      }),
      HOME,
    );
    expect(stroke(sym, 'head').segments).toHaveLength(3);
  });

  it('a builder with no walking line: its arrow strokes as they are, no head, no start mark', () => {
    const { resolved } = sample();
    const { walk: _walk, ...plan } = resolved.plan;
    const bare = { plan, planBreak: resolved.planBreak };
    const sym = stairPlanSymbol(
      bare,
      styled((st) => {
        st.arrow.head = 'filled';
        st.arrow.start = 'circle';
        st.arrow.lineTypeId = 'line-dashed';
        st.home.upper.visible = false;
      }),
      HOME,
    );
    expect(roles(sym)).toEqual(['lower', 'break', 'walk']);
    expect(stroke(sym, 'walk').segments).toEqual(resolved.plan.arrow);
    expect(stroke(sym, 'walk').line).toEqual({ penId: 'pen-fine', lineTypeId: 'line-dashed' });
    expect(sym.fills).toEqual([]);
  });

  it('body off leaves the walking line and the head, still cut at the break', () => {
    const { resolved } = sample();
    const sym = stairPlanSymbol(resolved, defaultStairStyle(), { ...HOME, body: false });
    expect(roles(sym)).toEqual(['walk', 'head']);
    nearSeg(stroke(sym, 'walk').segments[0], [[100, 0], [3_900, 0]], 'walk');

    const cut = stairPlanSymbol(resolved, styled((st) => (st.home.upper.visible = false)), { ...HOME, body: false });
    expect(roles(cut)).toEqual(['walk', 'head']);
    nearSeg(stroke(cut, 'walk').segments[0], [[100, 0], [1_450, 0]], 'walk to the break');

    const filled = stairPlanSymbol(resolved, styled((st) => (st.arrow.head = 'filled')), { ...HOME, body: false });
    expect(roles(filled)).toEqual(['walk']);
    expect(filled.fills).toHaveLength(1);
    // `body: true` is the default.
    expect(stairPlanSymbol(resolved, defaultStairStyle(), { ...HOME, body: true })).toEqual(stairPlanSymbol(resolved, defaultStairStyle(), HOME));
  });

  it('arrow off: no walking line, no head, no fill', () => {
    const { resolved } = sample();
    const sym = stairPlanSymbol(
      resolved,
      styled((st) => {
        st.arrow.visible = false;
        st.arrow.head = 'filled';
        st.arrow.start = 'circle';
      }),
      HOME,
    );
    expect(roles(sym)).toEqual(['lower', 'upper', 'break']);
    expect(sym.fills).toEqual([]);
    expect(stairPlanSymbol(resolved, styled((st) => (st.arrow.visible = false)), { ...HOME, body: false })).toEqual({ strokes: [], fills: [] });
  });

  it('a flight with no width draws whole, with no head, and nothing that is not a number', () => {
    const { resolved } = sample({ width: 0 });
    const sym = stairPlanSymbol(
      resolved,
      styled((st) => {
        st.arrow.head = 'filled';
        st.arrow.start = 'circle';
      }),
      HOME,
    );
    expect(roles(sym)).toEqual(['whole', 'walk']);
    expect(sym.fills).toEqual([]);
    for (const st of sym.strokes) for (const seg of st.segments) for (const p of seg) expect(Number.isFinite(p[0]) && Number.isFinite(p[1])).toBe(true);
  });
});

describe('splitSegmentsByRing', () => {
  const SQUARE: Vec2[] = [[0, 0], [10, 0], [10, 10], [0, 10]];

  it('cuts a segment where it crosses the ring and sorts the pieces by their midpoint', () => {
    const { inside, outside } = splitSegmentsByRing([[[-5, 5], [15, 5]]], SQUARE);
    expect(inside).toEqual([[[0, 5], [10, 5]]]);
    expect(outside).toEqual([[[-5, 5], [0, 5]], [[10, 5], [15, 5]]]);
  });

  it('keeps an uncut segment whole, with its exact coordinates', () => {
    const a: Vec2 = [1.1, 2.2];
    const b: Vec2 = [3.3, 4.4000000000000004];
    const far: Seg = [[20.5, 0.1 + 0.2], [30, 1 / 3]];
    const { inside, outside } = splitSegmentsByRing([[a, b], far], SQUARE);
    expect(inside).toEqual([[a, b]]);
    expect(outside).toEqual([far]);
    // Copies: the caller's points are not handed back.
    expect(inside[0][0]).not.toBe(a);
    expect(outside[0]).not.toBe(far);
  });

  it('a cut keeps the outer ends exact and conserves length', () => {
    const seg: Seg = [[-3.25, 1.5], [7.75, 9.125]];
    const { inside, outside } = splitSegmentsByRing([seg], SQUARE);
    expect(inside).toHaveLength(1);
    expect(outside).toHaveLength(1);
    expect(outside[0][0]).toEqual(seg[0]);
    expect(inside[0][1]).toEqual(seg[1]);
    expect(inside[0][0]).toEqual(outside[0][1]);
    expect(total(inside) + total(outside)).toBeCloseTo(len(seg), 9);
  });

  it('keeps the order of the segments and their direction', () => {
    const segs: Seg[] = [[[15, 5], [-5, 5]], [[5, -5], [5, 15]]];
    const { inside, outside } = splitSegmentsByRing(segs, SQUARE);
    expect(inside).toEqual([[[10, 5], [0, 5]], [[5, 0], [5, 10]]]);
    expect(outside).toEqual([[[15, 5], [10, 5]], [[0, 5], [-5, 5]], [[5, -5], [5, 0]], [[5, 10], [5, 15]]]);
  });

  it('works in doubles: a coordinate a float32 cannot hold survives', () => {
    const x = 8_000.123456789;
    expect(Math.fround(x)).not.toBe(x);
    const { outside } = splitSegmentsByRing([[[x, 20], [x + 1, 20]]], SQUARE);
    expect(outside[0][0][0]).toBe(x);
  });

  it('a ring of fewer than three points has no inside; no segments, no pieces', () => {
    const segs: Seg[] = [[[1, 1], [2, 2]]];
    expect(splitSegmentsByRing(segs, [[0, 0], [10, 10]])).toEqual({ inside: [], outside: segs });
    expect(splitSegmentsByRing(segs, [])).toEqual({ inside: [], outside: segs });
    expect(splitSegmentsByRing([], SQUARE)).toEqual({ inside: [], outside: [] });
  });
});
