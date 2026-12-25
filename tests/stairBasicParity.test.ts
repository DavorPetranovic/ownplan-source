/**
 * Builder 'basic' draws the plan symbology, the metrics and the plan-cut break
 * EXACTLY as the v77 straight stair did (the grid's stairs have nosing 0, the
 * default). The oracle is a frozen verbatim copy of the v77 producers
 * (tests/helpers/legacyStairV77.ts); every comparison is `toEqual` on plain
 * doubles, which separates +0 from -0, so this pins bit identity over a grid of
 * placements, sizes and storey set-ups.
 *
 * The body is new in v79 (concrete, tread and riser parts): its own tests are
 * in tests/stairBasicParts.test.ts. What stays from v77 is WHERE a flight has a
 * body at all, checked here against the oracle.
 */
import { describe, expect, it } from 'vitest';
import {
  createStair,
  emptyModel,
  resolveStair,
  resolveStairIn,
  stairPlanBreak,
  stairPlanGeometry,
  stairRiseMm,
  stairRunLength,
  stairSite,
  LEVEL_0_ID,
  type SceneModel,
  type Stair,
} from '../src/core/index';
import type { Vec2 } from '../src/core/geometry/vec2';
import {
  legacyBuildStairMesh,
  legacyStairPlanBreak,
  legacyStairPlanGeometry,
  legacyStairRiseMm,
  legacyStairRunLength,
  type LegacyStairV77,
} from './helpers/legacyStairV77';

const ROTATIONS = [0, Math.PI / 2, Math.PI, 1, -2.3, 1e-9];
const POSITIONS: Vec2[] = [
  [0, 0],
  [10_000, 5_000],
  [8_000.25, 11_000.125],
  [-1_234.5, -77],
];
const WIDTHS = [900, 1_000.5, 0];
const GOINGS = [250, 262.5];
const RISERS = [1, 2, 3, 17, 18];

interface Storeys {
  name: string;
  /** Edits the levels of a fresh model. */
  levels: (m: SceneModel) => void;
  /** The stair's home level (absent = no `levelId` on the record). */
  levelId?: string;
}

const STOREYS: Storeys[] = [
  {
    name: 'storey above, no levelId',
    levels: (m) => {
      m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 3_040 };
    },
  },
  { name: 'no storey above, no levelId', levels: () => {} },
  {
    name: 'home on an upper storey (levelId present), fractional elevations',
    levels: (m) => {
      m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 3_040.5 };
      m.levels['level-2'] = { id: 'level-2', name: 'Level 2', elevation: 6_100.75 };
    },
    levelId: 'level-1',
  },
  {
    name: 'top storey (levelId present, none above)',
    levels: (m) => {
      m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 2_700 };
    },
    levelId: 'level-1',
  },
  {
    name: 'levelId names a missing level (falls back to level 0)',
    levels: (m) => {
      m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 3_000 };
    },
    levelId: 'ghost',
  },
  {
    name: 'no home level at all',
    levels: (m) => {
      delete m.levels[LEVEL_0_ID];
    },
  },
  {
    name: 'home below zero, storey above',
    levels: (m) => {
      m.levels[LEVEL_0_ID].elevation = -1_250.5;
      m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 1_800 };
    },
  },
];

/** A v78 'basic' stair in a fresh model, plus the same stair as the flat v77 record. */
const build = (st: Storeys, flat: Omit<LegacyStairV77, 'levelId'>): { m: SceneModel; stair: Stair; legacy: LegacyStairV77 } => {
  const m = emptyModel();
  st.levels(m);
  const id = createStair(m, { ...flat, ...(st.levelId ? { levelId: st.levelId } : {}) });
  const legacy: LegacyStairV77 = { ...flat, ...(st.levelId ? { levelId: st.levelId } : {}) };
  return { m, stair: m.stairs![id], legacy };
};

/** Every combination of the grid; `fn` gets a label for failure messages. */
const eachCase = (fn: (label: string, st: Storeys, flat: Omit<LegacyStairV77, 'levelId'>) => void): number => {
  let n = 0;
  for (const st of STOREYS)
    for (const rotation of ROTATIONS)
      for (const position of POSITIONS)
        for (const width of WIDTHS)
          for (const going of GOINGS)
            for (const risers of RISERS) {
              const flat = { position, rotation, width, going, risers };
              fn(`${st.name} | ${JSON.stringify(flat)}`, st, flat);
              n++;
            }
  return n;
};

describe("stair builder 'basic': plan, metrics and break of the v77 straight stair, bit for bit", () => {
  it('premise: toEqual separates +0 from -0 and catches a one-ulp difference', () => {
    expect(() => expect([0]).toEqual([-0])).toThrow();
    expect(() => expect([[1, 0.1 + 0.2]]).toEqual([[1, 0.3]])).toThrow();
  });

  it('the grid covers the legacy record it was built from', () => {
    const { stair } = build(STOREYS[0], { position: [1, 2], rotation: 0.5, width: 900, going: 250, risers: 17 });
    expect(stair).toMatchObject({ builder: 'basic', params: { width: 900, going: 250, risers: 17 }, position: [1, 2], rotation: 0.5 });
    expect(stair).not.toHaveProperty('width');
  });

  it('plan symbology: outline, treads, arrow and footprint', () => {
    const n = eachCase((label, st, flat) => {
      const { m, stair, legacy } = build(st, flat);
      const want = legacyStairPlanGeometry(legacy);
      const got = resolveStair(m, stair);
      expect(got.source, label).toBe('seed');
      expect(got.plan.outlines, label).toHaveLength(1);
      expect(got.plan.outlines[0], label).toEqual(want.outline);
      expect(got.plan.treads, label).toEqual(want.treads);
      expect(got.plan.arrow, label).toEqual(want.arrow);
      expect(got.plan.footprint, label).toHaveLength(1);
      expect(got.plan.footprint[0], label).toEqual(want.outline);
      expect(got.metrics.runLength, label).toBe(legacyStairRunLength(legacy));
    });
    expect(n).toBe(STOREYS.length * ROTATIONS.length * POSITIONS.length * WIDTHS.length * GOINGS.length * RISERS.length);
  });

  it('the walking line is the two ends of the arrow shaft; the arrow itself is unchanged', () => {
    eachCase((label, st, flat) => {
      const { m, stair, legacy } = build(st, flat);
      const plan = resolveStair(m, stair).plan;
      expect(plan.arrow, label).toEqual(legacyStairPlanGeometry(legacy).arrow);
      expect(plan.arrow, label).toHaveLength(3); // shaft + the two head strokes, as in v77
      expect(plan.walk, label).toEqual([plan.arrow[0][0], plan.arrow[0][1]]);
      // Its own points: nothing shared with the arrow strokes.
      expect(plan.walk![0], label).not.toBe(plan.arrow[0][0]);
      expect(plan.walk![1], label).not.toBe(plan.arrow[0][1]);
    });
  });

  it('a flight has a body exactly where v77 had one (the degenerate rule)', () => {
    let bodies = 0;
    let empties = 0;
    eachCase((label, st, flat) => {
      const { m, stair, legacy } = build(st, flat);
      const resolved = resolveStair(m, stair);
      const meshes = resolved.meshes();
      if (legacyBuildStairMesh(m, legacy) === null) {
        expect(meshes, label).toEqual([]);
        expect(resolved.parts(), label).toEqual([]);
        empties++;
      } else {
        expect(resolved.parts().map((p) => p.part), label).toEqual(['concrete', 'tread', 'riser']);
        for (const mesh of meshes) {
          expect(mesh.positions, label).toBeInstanceOf(Float32Array);
          expect(mesh.indices, label).toBeInstanceOf(Uint32Array);
        }
        bodies++;
      }
    });
    expect(bodies).toBeGreaterThan(0);
    expect(empties).toBeGreaterThan(0); // risers 1 and width 0 have no body, as in v77
  });

  it('rise and riser metrics', () => {
    eachCase((label, st, flat) => {
      const { m, stair, legacy } = build(st, flat);
      const want = legacyStairRiseMm(m, legacy);
      const got = resolveStair(m, stair).metrics;
      expect(got.rise, label).toBe(want);
      expect(got.risers, label).toBe(flat.risers);
      expect(got.riserHeight, label).toBe(want / flat.risers);
      expect(got.baseZ, label).toBe((m.levels[legacy.levelId ?? LEVEL_0_ID] ?? m.levels[LEVEL_0_ID])?.elevation ?? 0);
    });
  });

  it('plan-cut break over a sweep of cut heights, the null cases included', () => {
    let hits = 0;
    let misses = 0;
    eachCase((label, st, flat) => {
      const { m, stair, legacy } = build(st, flat);
      const resolved = resolveStair(m, stair);
      const baseZ = resolved.metrics.baseZ;
      const rise = legacyStairRiseMm(m, legacy);
      const cuts = [
        baseZ - 1,
        baseZ,
        baseZ + 1e-6,
        baseZ + 1,
        baseZ + 175,
        baseZ + 1_200,
        baseZ + rise / 3,
        baseZ + rise - 1e-6,
        baseZ + rise,
        baseZ + rise + 100,
        1_200,
        0,
      ];
      for (const cutZ of cuts) {
        const want = legacyStairPlanBreak(m, legacy, cutZ);
        const got = resolved.planBreak(cutZ);
        expect(got, `${label} | cutZ ${cutZ}`).toEqual(want);
        if (want) hits++;
        else misses++;
      }
    });
    expect(hits).toBeGreaterThan(0);
    expect(misses).toBeGreaterThan(0);
  });

  it('the kept wrappers agree with the resolver (and so with the oracle)', () => {
    eachCase((label, st, flat) => {
      const { m, stair, legacy } = build(st, flat);
      const resolved = resolveStair(m, stair);
      // Plan wrappers read no levels: same plan as the model-aware resolver.
      expect(stairPlanGeometry(stair), label).toEqual({
        outline: resolved.plan.outlines[0],
        treads: resolved.plan.treads,
        arrow: resolved.plan.arrow,
      });
      expect(stairPlanGeometry(stair), label).toEqual(legacyStairPlanGeometry(legacy));
      expect(stairRunLength(stair), label).toBe(legacyStairRunLength(legacy));
      expect(stairRiseMm(m, stair), label).toBe(legacyStairRiseMm(m, legacy));
      expect(stairPlanBreak(m, stair, 1_200), label).toEqual(legacyStairPlanBreak(m, legacy, 1_200));
      // resolveStair = resolveStairIn over the model's site.
      expect(resolveStairIn(stairSite(m, stair), stair).plan, label).toEqual(resolved.plan);
    });
  });

  it('parts() and meshes() build once and keep the result; a new resolve reads the record again', () => {
    const { m, stair } = build(STOREYS[0], { position: [10_000, 5_000], rotation: 0, width: 900, going: 250, risers: 17 });
    const resolved = resolveStair(m, stair);
    expect(resolved.parts()).toBe(resolved.parts());
    expect(resolved.meshes()).toBe(resolved.meshes());
    expect(resolved.meshes()).toEqual(resolved.parts().map((p) => p.mesh));
    resolved.meshes().forEach((mesh, i) => expect(mesh).toBe(resolved.parts()[i].mesh));
    const maxOf = (meshes: { positions: Float32Array }[], axis: number): number => {
      let max = -Infinity;
      for (const mesh of meshes) for (let i = axis; i < mesh.positions.length; i += 3) max = Math.max(max, mesh.positions[i]);
      return max;
    };
    expect(maxOf(resolved.meshes(), 0)).toBeCloseTo(10_000 + 16 * 250, 6); // the run lies along +X
    stair.rotation = Math.PI / 2; // in-place edit: no cache across calls
    const turned = resolveStair(m, stair);
    expect(turned.meshes()).not.toBe(resolved.meshes());
    expect(maxOf(turned.meshes(), 1)).toBeCloseTo(5_000 + 16 * 250, 6); // and along +Y after the turn
    expect(maxOf(resolved.meshes(), 1)).toBeCloseTo(5_000 + 450, 6); // the first result is its own
  });
});
