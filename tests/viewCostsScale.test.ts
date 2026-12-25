/**
 * Stage 17, view costs at 10x (build log, continuation 3):
 * - the site surfaces are painted in runs of one class (`paintRuns`); oracle: `siteSurfaceAreasSequential`,
 *   the per-piece loop, on medium, large and a three-site campus (and along
 *   tests/stage15.test.ts's 140 seeded edits);
 * - stairwellRings reads one stair cutter list per sealed stairs and levels
 *   table; oracle: the per-call loop it replaced, for every extrusion at its
 *   resolved height, before and after a stair edit.
 */
import './ui/indexedDBStub';
import { describe, expect, it } from 'vitest';
import { resolveHeight } from '@core/mesh/height';
import { stairwellRings } from '@core/slabs';
import { clearSurfaceMemo, siteSurfaceAreas, siteSurfaceAreasSequential } from '@core/schedule/surfaces';
import { sealModel } from '@core/deps/depsIndex';
import { replicateModel } from '@core/stress/replicate';
import { generateStressProject } from '@state/stress/catalog';
import { useStore } from '@state/store';
import type { SceneModel } from '@core/index';

const medium = generateStressProject('medium', 1);
const large = generateStressProject('large', 1);
const campus = replicateModel(medium, 3);

describe('site surfaces painted by runs (stage 17)', () => {
  for (const [name, m] of [
    ['medium', medium],
    ['large', large],
    ['campus of 3 medium', campus],
  ] as const) {
    it(`${name}: equal to the full painting loop`, () => {
      clearSurfaceMemo();
      const full = siteSurfaceAreasSequential(m);
      expect(full.siteM2).toBeGreaterThan(0);
      const culled = siteSurfaceAreas(m);
      expect(culled.siteM2).toBe(full.siteM2);
      for (const k of Object.keys(full.byClassM2) as (keyof typeof full.byClassM2)[]) expect(culled.byClassM2[k], k).toBeCloseTo(full.byClassM2[k], 6);
      expect(culled.openM2).toBeCloseTo(full.openM2, 6);
      expect(culled.landscapedM2).toBeCloseTo(full.landscapedM2, 6);
      expect(culled.imperviousM2).toBeCloseTo(full.imperviousM2, 6);
      expect(culled.deepSoilM2).toBeCloseTo(full.deepSoilM2, 6);
    });
  }
});

/** stairwellRings as it was before stage 17's cutter list (the stairs read per call). */
const oldRings = (m: SceneModel, exId: string, height: number) => {
  const ex = m.extrusions[exId];
  // Same rings by construction of the cutter: compare against the unsealed path, which builds the list per call.
  const copy: SceneModel = { ...m, stairs: { ...(m.stairs ?? {}) }, levels: { ...m.levels } };
  return stairwellRings(copy, ex, height);
};

describe('stairwellRings with one cutter list per sealed table (stage 17)', () => {
  it('every extrusion of medium and the campus gets the rings the per-call path gives, before and after a stair edit', () => {
    for (const src of [medium, campus]) {
      useStore.getState().loadSaveObject(src);
      let m = useStore.getState().model;
      sealModel(m);
      const stairIds = Object.keys(m.stairs ?? {});
      expect(stairIds.length).toBeGreaterThan(0);
      let withRings = 0;
      const check = () => {
        for (const ex of Object.values(m.extrusions)) {
          const h = resolveHeight(m, ex);
          const got = stairwellRings(m, ex, h);
          expect(got).toEqual(oldRings(m, ex.id, h));
          if (got.length) withRings++;
        }
      };
      check();
      // Every stair cuts slabs: the rings change and the list must follow the new table.
      for (const id of stairIds) useStore.getState().updateStair(id, { cutsSlabs: true });
      m = useStore.getState().model;
      check();
      expect(withRings).toBeGreaterThan(0);
    }
  });
});

describe('edgeIdsOnLevel kept per sealed tables (stage 17)', () => {
  it('equals the fresh computation on every storey along 60 seeded edits, and is reused between edits', async () => {
    const { fuzzEdits, model2d } = await import('./helpers/fuzz2d');
    const { edgeIdsOnLevel, edgeIdsOnLevelFull, serializeModel } = await import('@core/index');
    const s = useStore.getState;
    s().loadJson(serializeModel(model2d()));
    let seed = 29;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const edits = fuzzEdits(rnd);
    let steps = 0;
    let reused = 0;
    for (let i = 0; i < 60; i++) {
      const [, run] = edits[Math.floor(rnd() * edits.length)];
      if (!run()) continue;
      steps++;
      const m = s().model;
      for (const level of Object.keys(m.levels)) {
        const got = edgeIdsOnLevel(m, level);
        expect([...got].sort()).toEqual([...edgeIdsOnLevelFull(m, level)].sort());
        if (edgeIdsOnLevel(m, level) === got) reused++;
      }
    }
    expect(steps).toBeGreaterThan(30);
    expect(reused).toBeGreaterThan(steps); // a published model's answer is kept
  });
});
