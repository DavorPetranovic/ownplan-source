/**
 * Stage 17 guard: the storey wall union is built per cluster of walls whose
 * boxes touch (core/wall/enclosure.ts), where it used to fold every wall of
 * the storey into one accumulator (quadratic in the storey's walls: 570 ms a
 * wall move on the 10x campus). Oracle: the old sequential fold.
 * - Every room of medium, of large and of a three-site campus resolves to
 *   exactly the boundary it resolves to with the sequential union.
 * - The clustered union covers the same area as the sequential one, storey
 *   by storey and phase by phase.
 * - Across models, moving one wall of the campus rebuilds one cluster of its
 *   storey and reuses the others; the result equals a fresh build.
 */
import { describe, expect, it } from 'vitest';
import { computeRoomBoundary, LEVEL_0_ID, type SceneModel } from '@core/index';
import { signedPolygonArea } from '@core/geometry/polygon';
import { sameValue } from '@core/sameValue';
import { sealModel } from '@core/deps/depsIndex';
import { buildStoreyUnion, buildStoreyUnionSequential, clearUnionCache, storeyWallUnion, unionStats, type RoomWallPhase } from '@core/wall/enclosure';
import { replicateModel } from '@core/stress/replicate';
import { clearStoreyCaches, componentStats, computeResolvedBandsFull, resolveWallBands } from '@core/wall/junctions';
import { generateStressProject } from '@state/stress/catalog';
import type { MultiPoly } from '@core/geometry/polyTypes';

const area = (u: MultiPoly | null): number =>
  (u ?? []).reduce((a, p) => a + Math.abs(signedPolygonArea(p.outer)) - p.holes.reduce((h, r) => h + Math.abs(signedPolygonArea(r)), 0), 0);

const medium = generateStressProject('medium', 1);
const large = generateStressProject('large', 1);
const campus = replicateModel(medium, 3);

describe('storey wall union by clusters (stage 17)', () => {
  for (const [name, m] of [
    ['medium', medium],
    ['large', large],
    ['campus of 3 medium', campus],
  ] as const) {
    it(`${name}: rooms resolve as with the sequential union; same area per storey`, () => {
      const seq = new Map<string, MultiPoly | null>();
      const unionOf = (mm: SceneModel, levelId: string, phase: RoomWallPhase) => {
        const k = `${levelId}|${phase}`;
        if (!seq.has(k)) seq.set(k, buildStoreyUnionSequential(mm, levelId, phase));
        return seq.get(k)!;
      };
      const rooms = Object.values(m.rooms ?? {});
      expect(rooms.length).toBeGreaterThan(0);
      const bad = rooms.filter((r) => !sameValue(computeRoomBoundary(m, r, unionOf), computeRoomBoundary(m, r, buildStoreyUnion))).map((r) => r.id);
      expect(bad).toEqual([]);
      for (const levelId of [LEVEL_0_ID, ...Object.keys(m.levels)]) {
        for (const phase of ['before', 'after'] as const) {
          const a = area(buildStoreyUnionSequential(m, levelId, phase));
          const b = area(buildStoreyUnion(m, levelId, phase));
          expect(Math.abs(a - b), `${levelId} ${phase}`).toBeLessThan(1e-6 * Math.max(1, a));
        }
      }
    });
  }

  it('a wall move on the campus rebuilds one cluster and reuses the rest', () => {
    clearUnionCache();
    const m0 = structuredClone(campus) as SceneModel;
    sealModel(m0);
    storeyWallUnion(m0, LEVEL_0_ID);
    expect(unionStats.clustersBuilt).toBeGreaterThanOrEqual(3);
    const built0 = unionStats.clustersBuilt;
    const reused0 = unionStats.clustersReused;
    const wallId = Object.keys(m0.walls).find((id) => id.endsWith('_c1') && (m0.walls[id].levelId ?? LEVEL_0_ID) === LEVEL_0_ID && !m0.walls[id].siteKind)!;
    // One wall moved 120 mm; every other record keeps its identity (as a commit leaves them).
    const w = m0.walls[wallId];
    const m1s: SceneModel = { ...m0, walls: { ...m0.walls, [wallId]: { ...w, baseline: w.baseline.map((p) => [p[0], p[1] + 120] as [number, number]) } } };
    sealModel(m1s);
    const u = storeyWallUnion(m1s, LEVEL_0_ID);
    expect(unionStats.clustersBuilt - built0).toBe(1);
    expect(unionStats.clustersReused - reused0).toBeGreaterThanOrEqual(2);
    expect(sameValue(u, buildStoreyUnion(m1s, LEVEL_0_ID))).toBe(true);
  });
});

describe('wall bands by junction component (stage 17)', () => {
  const rng = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (const [name, m0, steps] of [
    ['large', large, 12],
    ['campus of 3 medium', campus, 24],
  ] as const) {
    it(`${name}: equal to the storey-wide resolve, in order, over ${steps} wall edits`, () => {
      clearStoreyCaches();
      const rnd = rng(7);
      let m = structuredClone(m0) as SceneModel;
      sealModel(m);
      const ids = Object.keys(m.walls);
      for (let step = 0; step <= steps; step++) {
        const got = resolveWallBands(m);
        const want = computeResolvedBandsFull(m);
        expect([...got.keys()], `step ${step} order`).toEqual([...want.keys()]);
        const bad = [...want].filter(([id, b]) => !sameValue(got.get(id), b)).map(([id]) => id);
        expect(bad, `step ${step}`).toEqual([]);
        // Next: move, thicken or re-justify one wall (other records keep their identity).
        const id = ids[Math.floor(rnd() * ids.length)];
        const w = m.walls[id];
        const r = rnd();
        const nw =
          r < 0.6
            ? { ...w, baseline: w.baseline.map((p) => [p[0] + Math.round((rnd() - 0.5) * 600), p[1] + Math.round((rnd() - 0.5) * 600)] as [number, number]) }
            : r < 0.85
              ? { ...w, thickness: (w.thickness ?? 200) + 50 }
              : { ...w, justification: w.justification === 'left' ? 'right' : 'left' } as typeof w;
        m = { ...m, walls: { ...m.walls, [id]: nw } };
        sealModel(m);
      }
      // On the campus a wall edit re-resolves its own site's component; the other sites' are reused.
      if (name !== 'large') expect(componentStats.reused).toBeGreaterThan(componentStats.resolved);
    }, 120_000);
  }
});
