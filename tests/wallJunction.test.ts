/**
 * Automatic wall-junction cleanup (`resolveWallBands`): separate walls meeting at
 * L corners, T butts, X crossings and N-way stars are reshaped so their bands
 * abut (end-miter, priority clip) and covered or same-look seam spans are not
 * stroked. All derived from baseline coincidence, nothing persisted.
 */
import { describe, it, expect } from 'vitest';
import { emptyModel, createWall, resolveWallBands, resolvedWallRing } from '../src/core/index';

type Vec2 = [number, number];

const ringArea = (r: Vec2[]): number => {
  let a = 0;
  for (let i = 0; i < r.length; i++) a += r[i][0] * r[(i + 1) % r.length][1] - r[(i + 1) % r.length][0] * r[i][1];
  return a / 2;
};

const has = (ring: Vec2[], p: Vec2, eps = 1e-3): boolean =>
  ring.some((q) => Math.abs(q[0] - p[0]) < eps && Math.abs(q[1] - p[1]) < eps);

/** Total stroked length of a wall's visible outline (sum of its span lengths). */
const strokeLength = (model: ReturnType<typeof emptyModel>, id: string): number => {
  const strokes = resolveWallBands(model).get(id)?.strokes ?? [];
  return strokes.reduce((s, [a, b]) => s + Math.hypot(b[0] - a[0], b[1] - a[1]), 0);
};

describe('L corner (two wall ends meet)', () => {
  it('miters both walls to a shared inner + outer corner', () => {
    const m = emptyModel();
    // A: west→east ending at origin; B: origin→north. Both 200 centred. The turn
    // is east→north (a left turn), so the concave corner is NW (−100,100) and the
    // convex corner is SE (100,−100).
    const a = createWall(m, [[-1000, 0], [0, 0]], 'A', { thickness: 200 });
    const b = createWall(m, [[0, 0], [0, 1000]], 'B', { thickness: 200 });
    const ringA = resolvedWallRing(m, a);
    const ringB = resolvedWallRing(m, b);
    expect(has(ringA, [-100, 100])).toBe(true);
    expect(has(ringA, [100, -100])).toBe(true);
    expect(has(ringB, [-100, 100])).toBe(true);
    expect(has(ringB, [100, -100])).toBe(true);
  });
});

describe('T butt (one wall ends on another’s side)', () => {
  it('extends the stem to the through wall’s near face', () => {
    const m = emptyModel();
    // Through wall A along x at y=0; stem B comes up from below to the origin.
    const a = createWall(m, [[-1000, 0], [1000, 0]], 'A', { thickness: 200 }); // faces y=±100
    const b = createWall(m, [[0, -1000], [0, 0]], 'B', { thickness: 200 }); // faces x=±100
    const ringB = resolvedWallRing(m, b);
    // B's top cap now lands on A's near (south) face y=−100, not its raw cap at y=0.
    expect(has(ringB, [100, -100])).toBe(true);
    expect(has(ringB, [-100, -100])).toBe(true);
    expect(has(ringB, [100, 0])).toBe(false); // the raw cap is gone
    // The through wall A is not reshaped — still the full ±1000 × ±100 rectangle.
    const ringA = resolvedWallRing(m, a);
    expect(has(ringA, [1000, 100])).toBe(true);
    expect(has(ringA, [-1000, -100])).toBe(true);
  });

  it('same material and pen: the through wall face under the stem is a quiet seam (not drawn)', () => {
    const m = emptyModel();
    const a = createWall(m, [[-1000, 0], [1000, 0]], 'A', { thickness: 200 });
    createWall(m, [[0, -1000], [0, 0]], 'B', { thickness: 200 });
    // B stops at A's face; the 200 of A's south face B sits against is the seam.
    expect(strokeLength(m, a)).toBeCloseTo(2 * (2000 + 200) - 200, 1);
  });

  it('a different material keeps the seam: the through wall stays fully stroked', () => {
    const m = emptyModel();
    const a = createWall(m, [[-1000, 0], [1000, 0]], 'A', { thickness: 200 });
    const b = createWall(m, [[0, -1000], [0, 0]], 'B', { thickness: 200 });
    m.walls[b].materialId = 'mat-brick';
    expect(strokeLength(m, a)).toBeCloseTo(2 * (2000 + 200), 1);
  });
});

describe('X crossing (two walls cross mid-run): the weaker wall is cut', () => {
  it('the older wall of equal thickness stays whole, the younger is cut into two pieces', () => {
    const m = emptyModel();
    const a = createWall(m, [[-1000, 0], [1000, 0]], 'A', { thickness: 200 });
    const b = createWall(m, [[0, -1000], [0, 1000]], 'B', { thickness: 200 });
    const bands = resolveWallBands(m);
    expect(bands.get(a)?.polys).toHaveLength(1);
    expect(has(resolvedWallRing(m, a), [1000, 100])).toBe(true);
    expect(has(resolvedWallRing(m, a), [-1000, -100])).toBe(true);
    const pieces = bands.get(b)?.polys ?? [];
    expect(pieces).toHaveLength(2);
    // Each piece runs from A's face to B's own end: 900 x 200.
    for (const p of pieces) expect(Math.abs(ringArea(p.outer))).toBeCloseTo(900 * 200, 0);
    // Same material and pen: no line across the crossing in either wall.
    expect(strokeLength(m, a)).toBeCloseTo(2 * (2000 + 200) - 2 * 200, 1);
    expect(strokeLength(m, b)).toBeCloseTo(2 * (2 * 900 + 200), 1);
  });
});

describe('no false joins', () => {
  it('a lone wall is unchanged and fully stroked', () => {
    const m = emptyModel();
    const a = createWall(m, [[0, 0], [1000, 0]], 'A', { thickness: 200 });
    expect(strokeLength(m, a)).toBeCloseTo(2 * (1000 + 200)); // full rectangle perimeter
  });

  it('two far-apart walls do not affect each other', () => {
    const m = emptyModel();
    const a = createWall(m, [[0, 0], [1000, 0]], 'A', { thickness: 200 });
    createWall(m, [[0, 5000], [1000, 5000]], 'B', { thickness: 200 });
    expect(strokeLength(m, a)).toBeCloseTo(2 * (1000 + 200));
  });

  it('walls with coincident baselines on different storeys do not join', () => {
    const m = emptyModel();
    m.levels['L1'] = { id: 'L1', name: 'L1', elevation: 3000 };
    // An L shape, but the two arms live on different levels → no miter.
    const a = createWall(m, [[-1000, 0], [0, 0]], 'A', { thickness: 200, levelId: 'L1' });
    createWall(m, [[0, 0], [0, 1000]], 'B', { thickness: 200 }); // level-0
    // A keeps its plain butt cap (no NW/SE miter corners from B).
    expect(has(resolvedWallRing(m, a), [-100, 100])).toBe(false);
    expect(strokeLength(m, a)).toBeCloseTo(2 * (1000 + 200));
  });
});

describe('closed loop (baseline returns to its start)', () => {
  // A 4000 x 3000 rectangle drawn as one wall, 200 centred: outer face 4200 x 3200,
  // inner face 3800 x 2800, no diagonal across the closing corner.
  const loop = () => {
    const m = emptyModel();
    const id = createWall(m, [[0, 0], [4000, 0], [4000, 3000], [0, 3000], [0, 0]], 'Loop', { thickness: 200 });
    return { m, id };
  };

  it('strokes only the two faces: the seam is not drawn', () => {
    const { m, id } = loop();
    const outer = 2 * (4200 + 3200);
    const inner = 2 * (3800 + 2800);
    expect(strokeLength(m, id)).toBeCloseTo(outer + inner, 1);
    const strokes = resolveWallBands(m).get(id)?.strokes ?? [];
    // Every stroke is axis-aligned (a diagonal is the seam).
    for (const [a, b] of strokes) expect(Math.abs(a[0] - b[0]) < 1e-6 || Math.abs(a[1] - b[1]) < 1e-6).toBe(true);
  });

  it('exposes outer + hole loops for the 3D body', () => {
    const { m, id } = loop();
    const loops = resolveWallBands(m).get(id)?.loops;
    expect(loops?.outer).toHaveLength(4);
    expect(loops?.hole).toHaveLength(4);
    expect(has(loops!.outer, [-100, -100])).toBe(true);
    expect(has(loops!.hole, [100, 100])).toBe(true);
  });

  it('an open run has no loops', () => {
    const m = emptyModel();
    const id = createWall(m, [[0, 0], [4000, 0], [4000, 3000]], 'Open', { thickness: 200 });
    expect(resolveWallBands(m).get(id)?.loops).toBeUndefined();
  });
});
