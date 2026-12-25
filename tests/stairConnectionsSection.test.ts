/**
 * Stair connections in a saved section: a stair whose foot is set down and
 * whose top runs into the slab is cut like any other solid, so the section
 * shows the concrete below the home level and past the arrival edge. The plan
 * symbol, the metrics and the break line do not know the connections.
 */
import { describe, expect, it } from 'vitest';
import {
  createStair,
  emptyModel,
  loopArea,
  resolveStair,
  type SceneModel,
  type SectionLine,
} from '../src/core/index';
import { type Vec2 } from '../src/core/geometry/vec2';
import { buildSectionScene } from '../src/core/view/sectionScene';

const POSITION: Vec2 = [10_000, 5_000];
const RISE = 3_040;
const RUN = 4_000; // 16 goings of 250

const modelWithStair = (params: Record<string, unknown> = {}): { m: SceneModel; id: string } => {
  const m = emptyModel();
  m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: RISE };
  const id = createStair(m, { position: POSITION, rotation: 0, risers: 17, width: 900, going: 250 })!;
  Object.assign(m.stairs![id].params, params);
  return { m, id };
};

/** Along the stair's centre line, looking across it: h = x - 9000, v = z. */
const LINE: SectionLine = { id: 's1', name: 'S-01', a: [9_000, 5_000], b: [16_000, 5_000], side: 1, viewId: 'v1' };
const H0 = POSITION[0] - LINE.a[0];

const cutsOf = (m: SceneModel, id: string) => buildSectionScene(m, LINE).cuts.filter((c) => c.solidId.split('#')[0] === id);
const box = (pts: Vec2[]) => ({
  hMin: Math.min(...pts.map((p) => p[0])),
  hMax: Math.max(...pts.map((p) => p[0])),
  vMin: Math.min(...pts.map((p) => p[1])),
  vMax: Math.max(...pts.map((p) => p[1])),
});

describe('a section through a stair with connections', () => {
  it('the concrete is one closed region, below the home level at the foot and into the slab at the top', () => {
    const { m, id } = modelWithStair({ bottomType: 'recess', bottomDrop: 50, topType: 'slab', topLength: 400, topThickness: 200 });
    const cuts = cutsOf(m, id);
    expect(cuts.map((c) => c.solidId)).toEqual([`${id}#0`, `${id}#1`, `${id}#2`]);
    for (const c of cuts) {
      expect(c.chains).toEqual([]);
      for (const r of c.regions) expect(r.holes).toEqual([]);
    }
    // Concrete: one region. Treads: one per step. Risers: one per step and one behind the top riser.
    expect(cuts.map((c) => c.regions.length)).toEqual([1, 16, 17]);

    const concrete = box(cuts[0].regions[0].outer);
    // The front face stands 20 behind the riser face (the riser plate), from the set-down level up.
    expect(concrete.hMin).toBeCloseTo(H0 + 20, 2);
    expect(concrete.vMin).toBeCloseTo(-50, 2);
    // The slab piece ends 400 past the arrival edge, its top on the arrival level.
    expect(concrete.hMax).toBeCloseTo(H0 + RUN + 400, 2);
    expect(concrete.vMax).toBeCloseTo(RISE, 2);
    // Its end face is 200 high: two corners at the far end, 200 apart.
    const end = cuts[0].regions[0].outer.filter((p) => Math.abs(p[0] - concrete.hMax) < 0.01).map((p) => p[1]);
    expect(Math.min(...end)).toBeCloseTo(RISE - 200, 2);
    expect(Math.max(...end)).toBeCloseTo(RISE, 2);

    // The plates stand on the finished floors as before: nothing of them below the home level.
    for (const c of cuts.slice(1)) for (const r of c.regions) expect(box(r.outer).vMin).toBeGreaterThanOrEqual(-0.01);
    // The top tread runs back to the concrete face of the top riser, 20 past the arrival edge.
    expect(Math.max(...cuts[1].regions.map((r) => box(r.outer).hMax))).toBeCloseTo(H0 + RUN + 20, 2);
  });

  it('the default connections cut as before: on the home level, to the arrival edge', () => {
    const plain = modelWithStair();
    const cuts = cutsOf(plain.m, plain.id);
    expect(cuts.map((c) => c.regions.length)).toEqual([1, 16, 16]);
    const concrete = box(cuts[0].regions[0].outer);
    expect(concrete.vMin).toBeCloseTo(0, 2);
    expect(concrete.hMax).toBeCloseTo(H0 + RUN, 2);

    // The connected stair has more concrete in the cut, and the plain part of it is the same.
    const { m, id } = modelWithStair({ bottomType: 'recess', topType: 'slab' });
    const more = cutsOf(m, id);
    expect(Math.abs(loopArea(more[0].regions[0].outer))).toBeGreaterThan(Math.abs(loopArea(cuts[0].regions[0].outer)) + 400 * 100);
  });

  it('the plan symbol, the metrics and the break line are those of the default stair', () => {
    const plain = modelWithStair();
    const base = resolveStair(plain.m, plain.m.stairs![plain.id]);
    for (const params of [
      { bottomType: 'recess' },
      { topType: 'slab' },
      { bottomType: 'recess', bottomDrop: 150, topType: 'slab', topLength: 900, topThickness: 300, topDrop: 60 },
    ]) {
      const { m, id } = modelWithStair(params);
      const r = resolveStair(m, m.stairs![id]);
      expect(r.plan).toEqual(base.plan);
      expect(r.metrics).toEqual(base.metrics);
      for (const cutZ of [600, 1_100, 2_900]) expect(r.planBreak(cutZ)).toEqual(base.planBreak(cutZ));
      // Nothing is drawn at a limit here.
      expect(r.diagnostics).toEqual([]);
    }
  });
});
