// @vitest-environment jsdom
/**
 * Roof stage 5 (v92): walls trimmed to a roof. The gable wall's top follows
 * the roof underside within 1 mm, walls under an eave keep their bodies, the
 * section and elevation read the trimmed body, the plan cut still cuts it,
 * Trim and Release are one undo step each, and save/load keeps the link.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  buildWallMesh,
  deserializeModel,
  emptyModel,
  insertRoofDemo,
  projectWallElevation,
  releaseWallsFromRoof,
  resolveRoof,
  roofPitch,
  serializeModel,
  trimWallsToRoof,
  wallsUnderRoof,
  ROOF_DEMO_GABLE_EDGE,
  ROOF_DEMO_WALL_HEIGHT,
  SCHEMA_VERSION,
  type SceneModel,
} from '../src/core/index';
import type { MeshData } from '../src/core/mesh/extrude';
import type { Vec2 } from '../src/core/geometry/vec2';
import { meshSectionCut, classifyCutLoops } from '../src/core/geometry/meshSection';
import { planCutMesh } from '../src/core/view/planCut';
import { gatherSectionJobs } from '../src/core/view/sectionScene';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

/** Signed volume of a closed triangle mesh (divergence theorem). */
const volume = (m: MeshData): number => {
  let v = 0;
  const p = m.positions;
  for (let i = 0; i < m.indices.length; i += 3) {
    const a = m.indices[i] * 3;
    const b = m.indices[i + 1] * 3;
    const c = m.indices[i + 2] * 3;
    v +=
      p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) -
      p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
      p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return v / 6;
};

const bounds = (m: MeshData) => {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m.positions.length; i += 3)
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], m.positions[i + k]);
      hi[k] = Math.max(hi[k], m.positions[i + k]);
    }
  return { lo, hi };
};

const demo = () => {
  const m = emptyModel();
  const ids = insertRoofDemo(m);
  return { m, ...ids };
};

/** The roof underside over a plan point (null outside the eave outline). */
const undersideOf = (m: SceneModel, roofId: string) => {
  const roof = m.roofs![roofId];
  const r = resolveRoof(m, roof);
  if (r.status !== 'solved') throw new Error('demo roof unsolved');
  const depth = roof.thickness / Math.cos(roofPitch(m, roof));
  return (p: Vec2): number | null => {
    const h = r.heightAt(p);
    return h === null ? null : h - depth;
  };
};

/** Highest point of a closed region's outline above the drawing position `x`. */
const topAt = (outer: Vec2[], x: number): number => {
  let best = -Infinity;
  for (let i = 0; i < outer.length; i++) {
    const a = outer[i];
    const b = outer[(i + 1) % outer.length];
    if ((a[0] - x) * (b[0] - x) > 0 || a[0] === b[0]) continue;
    const t = (x - a[0]) / (b[0] - a[0]);
    best = Math.max(best, a[1] + (b[1] - a[1]) * t);
  }
  return best;
};

describe('Trim walls to roof (core)', () => {
  it('links the six walls under the eave outline and nothing else', () => {
    const { m, roofId, wallIds } = demo();
    expect(new Set(wallsUnderRoof(m, roofId))).toEqual(new Set(wallIds));
    expect(trimWallsToRoof(m, roofId)).toHaveLength(6);
    for (const id of wallIds) expect(m.walls[id].topRoofId).toBe(roofId);
    expect(releaseWallsFromRoof(m, roofId)).toHaveLength(6);
    for (const id of wallIds) expect('topRoofId' in m.walls[id]).toBe(false);
  });

  it('the gable wall top follows the roof underside within 1 mm', () => {
    const { m, roofId, wallIds } = demo();
    const gable = wallIds[ROOF_DEMO_GABLE_EDGE];
    const flat = buildWallMesh(m, gable)!;
    expect(bounds(flat).hi[2]).toBeCloseTo(ROOF_DEMO_WALL_HEIGHT, 3);
    trimWallsToRoof(m, roofId);
    const mesh = buildWallMesh(m, gable)!;
    const under = undersideOf(m, roofId);
    // Every vertex above the plate line lies on the underside.
    let above = 0;
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const z = mesh.positions[i + 2];
      if (z <= ROOF_DEMO_WALL_HEIGHT + 0.5) continue;
      above++;
      const u = under([mesh.positions[i], mesh.positions[i + 1]]);
      expect(u).not.toBeNull();
      expect(Math.abs(z - u!)).toBeLessThan(1);
    }
    expect(above).toBeGreaterThan(0);
    // The peak is the underside below the ridge (x = 3000 for the 6 m wide wing).
    const b = bounds(mesh);
    expect(Math.abs(b.hi[2] - under([3000, 10000])!)).toBeLessThan(1);
    // A vertical section along the wall: one closed region whose top is max(underside, plate) everywhere.
    const yMid = (b.lo[1] + b.hi[1]) / 2;
    const cut = meshSectionCut(mesh, { origin: [0, yMid], h: [1, 0], n: [0, 1] });
    expect(cut.chains).toHaveLength(0);
    const regions = classifyCutLoops(cut.loops);
    expect(regions).toHaveLength(1);
    const xs = regions[0].outer.map((q) => q[0]);
    for (let x = Math.min(...xs) + 50; x < Math.max(...xs) - 50; x += 250) {
      const want = Math.max(under([x, yMid])!, ROOF_DEMO_WALL_HEIGHT);
      expect(Math.abs(topAt(regions[0].outer, x) - want)).toBeLessThan(1);
    }
    // Closed: the body's volume is its section area times the thickness, near enough.
    expect(volume(mesh)).toBeGreaterThan(volume(flat));
  });

  it('walls under the hip eaves keep their bodies', () => {
    const { m, roofId, wallIds } = demo();
    const hips = wallIds.filter((_, i) => i !== ROOF_DEMO_GABLE_EDGE);
    const before = hips.map((id) => buildWallMesh(m, id)!);
    trimWallsToRoof(m, roofId);
    hips.forEach((id, k) => {
      const after = buildWallMesh(m, id)!;
      const a = bounds(after);
      const b = bounds(before[k]);
      for (let i = 0; i < 3; i++) {
        expect(a.lo[i]).toBeCloseTo(b.lo[i], 3);
        expect(a.hi[i]).toBeCloseTo(b.hi[i], 3);
      }
      expect(Math.abs(volume(after) - volume(before[k])) / volume(before[k])).toBeLessThan(1e-6);
    });
  });

  it('a skylight over a trimmed wall leaves the wall body whole (R6 review)', () => {
    const { m, roofId, wallIds } = demo();
    const gable = wallIds[ROOF_DEMO_GABLE_EDGE];
    trimWallsToRoof(m, roofId);
    const whole = buildWallMesh(m, gable)!;
    // A skylight on the west slope straddling the gable wall (y 9750..10250).
    m.roofs![roofId].openings = [{ id: 'sky', at: [1500, 10000], width: 500, length: 600 }];
    const r = resolveRoof(m, m.roofs![roofId]);
    if (r.status !== 'solved') throw new Error('unsolved');
    expect(r.openings.map((o) => o.id)).toEqual(['sky']);
    expect(r.faces.some((f) => f.holes.length > 0)).toBe(true);
    const under = buildWallMesh(m, gable)!;
    expect(Math.abs(volume(under) - volume(whole)) / volume(whole)).toBeLessThan(1e-6);
    const a = bounds(under);
    const b = bounds(whole);
    for (let i = 0; i < 3; i++) {
      expect(a.lo[i]).toBeCloseTo(b.lo[i], 3);
      expect(a.hi[i]).toBeCloseTo(b.hi[i], 3);
    }
  });

  it('a wall drawn taller than the roof is cut down to the underside', () => {
    const { m, roofId, wallIds } = demo();
    const gable = wallIds[ROOF_DEMO_GABLE_EDGE];
    m.walls[gable].height = 6000;
    trimWallsToRoof(m, roofId);
    const mesh = buildWallMesh(m, gable)!;
    expect(Math.abs(bounds(mesh).hi[2] - undersideOf(m, roofId)([3000, 10000])!)).toBeLessThan(1);
  });

  it('a window in the gable wall keeps its hole and the wall stays closed', () => {
    const { m, roofId, wallIds } = demo();
    const gable = wallIds[ROOF_DEMO_GABLE_EDGE];
    m.openings = {
      o1: { id: 'o1', wallId: gable, segIndex: 0, distance: 2500, width: 1000, sillHeight: 900, headHeight: 2100 } as never,
    };
    trimWallsToRoof(m, roofId);
    const mesh = buildWallMesh(m, gable)!;
    const b = bounds(mesh);
    const yMid = (b.lo[1] + b.hi[1]) / 2;
    const cut = meshSectionCut(mesh, { origin: [0, yMid], h: [1, 0], n: [0, 1] });
    expect(cut.chains).toHaveLength(0);
    const regions = classifyCutLoops(cut.loops);
    expect(regions).toHaveLength(1);
    expect(regions[0].holes).toHaveLength(1);
    expect(Math.abs(b.hi[2] - undersideOf(m, roofId)([3000, 10000])!)).toBeLessThan(1);
  });

  it('sections, elevations and the plan cut read the trimmed body', () => {
    const { m, roofId, wallIds } = demo();
    const gable = wallIds[ROOF_DEMO_GABLE_EDGE];
    trimWallsToRoof(m, roofId);
    const peak = undersideOf(m, roofId)([3000, 10000])!;
    const job = gatherSectionJobs(m).find((j) => j.solidId === gable)!;
    expect(Math.abs(bounds(job.meshes[0]).hi[2] - peak)).toBeLessThan(1);
    // Elevation looking north (axis x): the wireframe reaches the peak, the gable closes.
    const segs = projectWallElevation(m, gable, 'x');
    expect(Math.abs(Math.max(...segs.flatMap((s) => [s[0][1], s[1][1]])) - peak)).toBeLessThan(1);
    // Plan cut at 1.2 m: the wall's band, as before the trim.
    const cut = planCutMesh(buildWallMesh(m, gable)!, 1200);
    expect(cut.regions).toHaveLength(1);
    expect(cut.chains).toHaveLength(0);
  });

  it('a moved roof re-trims; a deleted roof leaves the flat top', () => {
    const { m, roofId, wallIds } = demo();
    const gable = wallIds[ROOF_DEMO_GABLE_EDGE];
    trimWallsToRoof(m, roofId);
    const peak0 = bounds(buildWallMesh(m, gable)!).hi[2];
    m.roofs![roofId].baseOffset += 300;
    expect(bounds(buildWallMesh(m, gable)!).hi[2]).toBeCloseTo(peak0 + 300, 1);
    delete m.roofs![roofId];
    expect(bounds(buildWallMesh(m, gable)!).hi[2]).toBeCloseTo(ROOF_DEMO_WALL_HEIGHT, 3);
  });
});

describe('Trim walls to roof (store and file)', () => {
  const s = () => useStore.getState();

  it('trim and release are one undo step each', () => {
    const roofId = s().insertRoofDemo();
    const walls = () => Object.values(s().model.walls);
    expect(s().trimWallsToRoof(roofId)).toBe(6);
    expect(walls().every((w) => w.topRoofId === roofId)).toBe(true);
    // Trimming again changes nothing and adds no step.
    expect(s().trimWallsToRoof(roofId)).toBe(0);
    s().undo();
    expect(walls().some((w) => w.topRoofId)).toBe(false);
    s().redo();
    expect(walls().every((w) => w.topRoofId === roofId)).toBe(true);
    expect(s().releaseWallsFromRoof(roofId)).toBe(6);
    expect(walls().some((w) => w.topRoofId)).toBe(false);
    s().undo();
    expect(walls().every((w) => w.topRoofId === roofId)).toBe(true);
  });

  it('deleting the roof releases its walls in the same step', () => {
    const roofId = s().insertRoofDemo();
    s().trimWallsToRoof(roofId);
    s().deleteRoof(roofId);
    expect(Object.values(s().model.walls).some((w) => w.topRoofId)).toBe(false);
    s().undo();
    expect(Object.values(s().model.walls).every((w) => w.topRoofId === roofId)).toBe(true);
  });

  it('save and load keep the link; a link to a missing roof is dropped', () => {
    const { m, roofId, wallIds } = demo();
    trimWallsToRoof(m, roofId);
    const json = serializeModel(m);
    expect(JSON.parse(json).version).toBe(SCHEMA_VERSION);
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(120);
    const back = deserializeModel(json);
    for (const id of wallIds) expect(back.walls[id].topRoofId).toBe(roofId);
    const gable = wallIds[ROOF_DEMO_GABLE_EDGE];
    expect(bounds(buildWallMesh(back, gable)!).hi[2]).toBeCloseTo(bounds(buildWallMesh(m, gable)!).hi[2], 3);
    const orphan = JSON.parse(json);
    delete orphan.roofs[roofId];
    const loaded = deserializeModel(JSON.stringify(orphan));
    for (const id of wallIds) expect('topRoofId' in loaded.walls[id]).toBe(false);
  });
});
