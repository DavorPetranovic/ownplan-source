// @vitest-environment jsdom
/**
 * Stress test projects (PLAT-STRESS): the seeded generator and the medium
 * project (core/stress/generate.ts + state/stress/catalog.ts).
 *
 * - medium builds and meets its targets (a two-storey house: walls, slabs, a
 *   hipped roof, ~40 catalog openings, a stair, rooms on both storeys, ~60
 *   catalog objects, terrain, 4 sheets, the schedules);
 * - it survives a save and a load through the store's loadJson unchanged;
 * - ids are seeded, so the same seed serialises to the same bytes;
 * - every drawing lies on its paper, the site stands on its terrain (terrace,
 *   fences, retaining wall, trees), no furniture stands in a doorway, and a
 *   plain parameter drives the walls (the measuring driver's variable edit);
 * - a different seed changes the plan.
 *
 * The same placement checks run on the large project with STRESS_LARGE=1
 * (about a minute to generate).
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterAll, describe, expect, it } from 'vitest';
import { hostedOpenings } from './helpers/hostedOpening';
import { useStore } from '@state/store';
import {
  applyTransform,
  groupEdgeIds,
  planPlacementOrigin,
  ringsPaperBounds,
  sampleTerrainElevation,
  serializeModel,
  viewportBoundaryPaperRings,
  type SceneModel,
} from '@core/index';
import { rectOffPaper } from '@core/layout/drawings';
import { LEVEL_0_ID, PAPER_SIZES_MM } from '@core/types';
import { stressCensus } from '@core/stress/generate';
import { generateStressProject } from '@state/stress/catalog';

const INITIAL_STATE = useStore.getState();
afterAll(() => useStore.setState(INITIAL_STATE, true));

const medium = generateStressProject('medium', 1);
const json = serializeModel(medium);
const census = stressCensus(medium);

/** Wall baselines of a model, in a stable order (the plan without ids). */
const plan = (m: SceneModel): string =>
  JSON.stringify(
    Object.values(m.walls)
      .map((w) => w.baseline)
      .sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)),
  );

/** Every drawing's frame (a cropped plan's crop as placed on paper) lies on its sheet's paper. */
const expectDrawingsOnPaper = (m: SceneModel): void => {
  for (const sheet of Object.values(m.sheets)) {
    const page = PAPER_SIZES_MM[sheet.size ?? 'A3'];
    for (const vp of Object.values(sheet.viewports)) {
      const view = m.views[vp.viewId];
      let frame = vp.sheetRect;
      if (vp.clip) {
        const origin = planPlacementOrigin(m, view);
        expect(origin).not.toBeNull();
        const b = ringsPaperBounds(viewportBoundaryPaperRings(m, view, vp, origin!)!);
        frame = { x: b.min[0], y: b.min[1], w: b.max[0] - b.min[0], h: b.max[1] - b.min[1] };
      }
      expect(rectOffPaper(frame, page), `${sheet.number} drawing ${vp.number} at ${JSON.stringify(frame)}`).toBe(false);
    }
  }
};

/** The house's terrace is at the ground floor, the site slopes, and trees and site walls stand on the ground. */
const expectSiteOnTerrain = (m: SceneModel, minPlants: number): void => {
  const terrain = Object.values(m.terrains)[0];
  const ground = (x: number, y: number): number => {
    const z = sampleTerrainElevation(terrain, [x, y]);
    expect(z, `ground at ${x}, ${y}`).not.toBeNull();
    return z!;
  };
  expect(Math.abs(ground(-2000, -2000))).toBeLessThan(1);
  const xs = terrain.boundary.map((p) => p[0]);
  const ys = terrain.boundary.map((p) => p[1]);
  expect(ground(Math.min(...xs) + 1000, Math.min(...ys) + 100)).toBeLessThan(-100);
  expect(ground(Math.min(...xs) + 1000, Math.max(...ys) - 100)).toBeGreaterThan(700);
  // Trees and shrubs (on the ground floor, z = 0) stand on the ground.
  const plants = Object.values(m.groups).filter((g) => /landscape/.test(g.source?.spaceId ?? ''));
  expect(plants.length).toBeGreaterThanOrEqual(minPlants);
  for (const g of plants) expect(Math.abs(ground(g.transform.position[0], g.transform.position[1])), g.id).toBeLessThan(1);
  // A fence panel stands on the ground at its lower end and is 1800 over its upper end;
  // the retaining wall's foot is below the terrace and its top level with the ground it holds.
  const site = Object.values(m.walls).filter((w) => w.siteKind);
  expect(site.some((w) => w.siteKind === 'retaining')).toBe(true);
  for (const w of site) {
    const [a, b] = [w.baseline[0], w.baseline[w.baseline.length - 1]];
    const lo = Math.min(ground(a[0], a[1]), ground(b[0], b[1]));
    const hi = Math.max(ground(a[0], a[1]), ground(b[0], b[1]));
    const base = w.baseOffset ?? 0;
    const top = base + (w.height ?? 0);
    if (w.siteKind === 'fence') {
      expect(Math.abs(base - lo), `${w.name} base`).toBeLessThan(1);
      expect(Math.abs(top - (hi + 1800)), `${w.name} top`).toBeLessThan(1);
    } else {
      expect(base).toBeLessThan(lo);
      const behind = ground((a[0] + b[0]) / 2, a[1] + 500);
      expect(Math.abs(top - behind)).toBeLessThan(100);
    }
  }
};

/** No placed object stands in front of a door (either side, within a leaf's reach of 1 m) across its width. */
const expectDoorwaysClear = (m: SceneModel): void => {
  const boxes = Object.values(m.groups).map((g) => {
    const pts = groupEdgeIds(m, g.id).flatMap((id) => [m.edges[id].start, m.edges[id].end].map((p) => applyTransform(g.transform, p)));
    return {
      g,
      level: g.levelId ?? LEVEL_0_ID,
      ok: pts.length > 0,
      x0: Math.min(...pts.map((p) => p[0])),
      x1: Math.max(...pts.map((p) => p[0])),
      y0: Math.min(...pts.map((p) => p[1])),
      y1: Math.max(...pts.map((p) => p[1])),
    };
  });
  expect(boxes.filter((b) => b.ok).length).toBe(boxes.length);
  for (const o of hostedOpenings(m)) {
    if (o.kind !== 'door') continue;
    const wall = m.walls[o.wallId];
    const [a, b] = [wall.baseline[0], wall.baseline[wall.baseline.length - 1]];
    if (a[1] !== b[1]) continue;
    const dir = Math.sign(b[0] - a[0]);
    const x0 = Math.min(a[0] + dir * o.distance, a[0] + dir * (o.distance + o.width));
    const x1 = Math.max(a[0] + dir * o.distance, a[0] + dir * (o.distance + o.width));
    const level = wall.levelId ?? LEVEL_0_ID;
    const reach = Math.min(o.width, 1000);
    for (const bx of boxes) {
      if (bx.level !== level) continue;
      const inFront = bx.y1 > a[1] - reach && bx.y0 < a[1] + reach && bx.x1 > x0 && bx.x0 < x1;
      expect(inFront, `${bx.g.name} (${bx.g.id}) in front of door ${o.id} on ${wall.name}`).toBe(false);
    }
  }
};

describe('stress project: medium', () => {
  it('meets the medium targets', () => {
    expect(census.levels).toBe(2);
    expect(census.walls).toBeGreaterThanOrEqual(20);
    expect(census.openings).toBeGreaterThanOrEqual(36);
    expect(census.openings).toBeLessThanOrEqual(44);
    expect(census.doors).toBeGreaterThan(0);
    expect(census.windows).toBeGreaterThan(0);
    // Every opening draws from a catalog type.
    expect(Object.values(medium.openings ?? {}).every((o) => o.typeId && medium.openingTypes?.[o.typeId])).toBe(true);
    expect(census.slabs).toBeGreaterThanOrEqual(2);
    expect(census.roofs).toBe(1);
    expect(census.stairs).toBe(1);
    expect(census.objects).toBeGreaterThanOrEqual(50);
    expect(census.objects).toBeLessThanOrEqual(75);
    expect(census.terrains).toBe(1);
    expect(census.sheets).toBe(4);
    expect(census.viewports).toBeGreaterThanOrEqual(4);
    expect(census.schedules).toBeGreaterThanOrEqual(8);
    expect(census.elementsWithParts).toBeGreaterThanOrEqual(350);
    // Hipped: no gable edge.
    const roof = Object.values(medium.roofs ?? {})[0];
    expect(roof.edges?.some((e) => e.gable) ?? false).toBe(false);
    // Rooms on both storeys.
    const roomLevels = new Set(Object.values(medium.rooms ?? {}).map((r) => r.levelId));
    expect(roomLevels.size).toBe(2);
    expect(census.rooms).toBeGreaterThanOrEqual(12);
  });

  it('survives a save and the store load path with the same census', () => {
    useStore.getState().loadJson(json);
    const loaded = useStore.getState().model;
    expect(stressCensus(loaded)).toEqual(census);
  });

  it('builds the same bytes from the same seed (seeded ids, no exceptions)', () => {
    expect(serializeModel(generateStressProject('medium', 1))).toBe(json);
  });

  it('keeps every drawing on its paper', () => expectDrawingsOnPaper(medium));

  it('stands the site on its terrain', () => expectSiteOnTerrain(medium, 25));

  it('keeps furniture out of the doorways', () => expectDoorwaysClear(medium));

  it('carries a plain parameter that drives the building walls', () => {
    const plain = Object.values(medium.parameters).filter((p) => !p.expr);
    expect(plain.length).toBeGreaterThanOrEqual(1);
    expect(Object.values(medium.walls).filter((w) => w.heightParameterId === plain[0].id).length).toBeGreaterThanOrEqual(20);
  });

  it('changes the layout with the seed', () => {
    const other = generateStressProject('medium', 2);
    expect(plan(other)).not.toBe(plan(medium));
    expect(serializeModel(other)).not.toBe(json);
  });
});

describe.skipIf(!process.env.STRESS_LARGE)('stress project: large (STRESS_LARGE=1)', () => {
  it('places its drawings, site and furniture as medium does', { timeout: 600_000 }, () => {
    const large = generateStressProject('large', 1);
    expect(stressCensus(large).sheets).toBe(40);
    expectDrawingsOnPaper(large);
    expectSiteOnTerrain(large, 50);
    expectDoorwaysClear(large);
  });
});
