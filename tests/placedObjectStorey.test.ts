/**
 * A placed object (group) stands on its own storey in every view. The members
 * of a shared definition are drawn on one storey; an instance on another is
 * raised by the difference. 3D, sections, elevations, the plan cut, shadows,
 * spot levels and the IFC file read the same height.
 */
import { describe, expect, it } from 'vitest';
import {
  buildExtrusionMesh,
  buildSectionScene,
  copyInstanceToLevel,
  createGroup,
  createPolygonProfile,
  emptyModel,
  gatherSectionJobs,
  makeId,
  revolvePlacements,
  revolveSectionMeshes,
  solidPlacements,
  type Id,
  type MeshData,
  type SceneModel,
  type SectionLine,
} from '../src/core/index';
import { cachedSectionMeshes } from '../src/core/view/sectionScene';
import { planCutJobs } from '../src/core/view/planCutJobs';
import { shadowCasters } from '../src/core/solar/shadow';
import { spotLevelHeight } from '../src/core/annotation/levels';
import { exportIfc } from '../src/core/export/ifc';

const FLOOR = 3000;

/** A cabinet with a lathe knob on top, placed on the ground storey and again on the storey above. */
const scene = (): { m: SceneModel; ground: Id; upper: Id; box: Id; knob: Id } => {
  const m = emptyModel();
  m.levels.L1 = { ...Object.values(m.levels)[0], id: 'L1', name: 'Level 1', elevation: FLOOR };
  const box = makeId('extrusion');
  const outline = createPolygonProfile(m, [[0, 0], [1000, 0], [1000, 600], [0, 600]], 'P');
  m.extrusions[box] = { id: box, name: 'Cabinet', type: 'extrudeRegion', outerProfileId: outline, holeProfileIds: [], height: 900 };
  // Read from the axis at (500, 300): radius across, height up it.
  const half = createPolygonProfile(m, [[500, 1200], [550, 1200], [550, 1300], [500, 1300]], 'K');
  const knob = makeId('revolve');
  m.revolves[knob] = {
    id: knob, name: 'Knob', sections: [{ profileId: half }], axisOrigin: [500, 300], axisDir: [0, 1], sweepAngle: 2 * Math.PI, upright: true,
  } as SceneModel['revolves'][string];
  const ground = createGroup(m, [box, knob], 'Cabinet');
  const upper = copyInstanceToLevel(m, ground, 'L1');
  m.groups[upper].transform = { position: [5000, 0], rotation: 0.3 };
  return { m, ground, upper, box, knob };
};

const zRange = (meshes: readonly MeshData[], dz = 0): [number, number] => {
  let lo = Infinity;
  let hi = -Infinity;
  for (const { positions: p } of meshes)
    for (let i = 2; i < p.length; i += 3) {
      lo = Math.min(lo, p[i] + dz);
      hi = Math.max(hi, p[i] + dz);
    }
  return [Math.round(lo), Math.round(hi)];
};

const jobRange = (jobs: { solidId: string; meshes: MeshData[] }[], gid: Id): [number, number] =>
  zRange(jobs.filter((j) => j.solidId.startsWith(`${gid}/`)).flatMap((j) => j.meshes));

/** The heights the 3D view draws an instance at. */
const range3d = (m: SceneModel, gid: Id): [number, number] => {
  const parts = [
    ...solidPlacements(m).filter((p) => p.groupId === gid).map((p) => zRange([buildExtrusionMesh(m, m.extrusions[p.extrusionId])!], p.position[2])),
    ...revolvePlacements(m).filter((p) => p.groupId === gid).map((p) => zRange(revolveSectionMeshes(m, m.revolves[p.revolveId]).map((s) => s.mesh), p.position[2])),
  ];
  return [Math.min(...parts.map((r) => r[0])), Math.max(...parts.map((r) => r[1]))];
};

const sectionLine = (elevation: boolean): SectionLine => ({
  id: 'sl',
  name: 'S',
  a: [-1000, elevation ? -2000 : 300],
  b: [9000, elevation ? -2000 : 300],
  side: 1,
  viewId: 'v',
  ...(elevation ? { marker: 'elevation' } : {}),
});

describe('a placed object on an upper storey', () => {
  it('has its bodies at the height 3D draws them, built and cached', () => {
    const { m, ground, upper } = scene();
    expect(range3d(m, ground)).toEqual([0, 1000]);
    expect(range3d(m, upper)).toEqual([FLOOR, FLOOR + 1000]);
    for (const meshes of [undefined, cachedSectionMeshes])
      for (const gid of [ground, upper]) expect(jobRange(gatherSectionJobs(m, {}, { meshes }), gid)).toEqual(range3d(m, gid));
  });

  it('follows its storey when that moves, with the bodies cached', () => {
    const { m, upper } = scene();
    expect(jobRange(gatherSectionJobs(m, {}, { meshes: cachedSectionMeshes }), upper)).toEqual([FLOOR, FLOOR + 1000]);
    m.levels.L1 = { ...m.levels.L1, elevation: FLOOR + 500 };
    expect(jobRange(gatherSectionJobs(m, {}, { meshes: cachedSectionMeshes }), upper)).toEqual([FLOOR + 500, FLOOR + 1500]);
  });

  it('carries the copies of an arrayed member up too', () => {
    const { m, upper, box } = scene();
    m.memberArrays = { [box]: { memberId: box, axis: 'z', spacing: 1000, count: 2 } };
    const own = solidPlacements(m).filter((p) => p.groupId === upper).map((p) => Math.round(p.position[2]));
    expect(own).toEqual([FLOOR, FLOOR + 1000]);
    const jobs = gatherSectionJobs(m).filter((j) => j.solidId.startsWith(`${upper}/${box}`));
    expect(jobs.map((j) => zRange(j.meshes)[0])).toEqual(own);
  });

  it('is cut and seen at its storey in sections and elevations', () => {
    const { m, upper } = scene();
    const cut = buildSectionScene(m, sectionLine(false));
    const vs = cut.cuts.filter((c) => c.solidId.startsWith(`${upper}/`)).flatMap((c) => c.regions.flatMap((r) => r.outer.map((p) => p[1])));
    expect(Math.min(...vs)).toBeCloseTo(FLOOR, 3);
    const seen = buildSectionScene(m, sectionLine(true));
    const body = seen.bodies.filter((b) => b.solidId.startsWith(`${upper}/`)).flatMap((b) => Array.from(b.body.positions).filter((_, i) => i % 3 === 1));
    expect(Math.min(...body)).toBeCloseTo(FLOOR, 3);
  });

  it('casts its shadow, gives its spot level and is cut in plan from there', () => {
    const { m, upper } = scene();
    const want = range3d(m, upper);
    expect(zRange(shadowCasters(m).filter((c) => c.id.startsWith(`${upper}/`)).flatMap((c) => c.meshes))).toEqual(want);
    expect(zRange(planCutJobs(m, {}, 'L1').filter((j) => j.selectId === upper).flatMap((j) => j.meshes))).toEqual(want);
    expect(spotLevelHeight(m, [5100, 100], 'L1')?.z).toBeCloseTo(FLOOR + 900, 3);
  });

  it('keeps its own heights in the IFC file, under its storey', () => {
    const { m, knob } = scene();
    delete m.revolves[knob];
    const lists = [...exportIfc(m).matchAll(/IFCCARTESIANPOINTLIST3D\((.*)\);/g)].map((x) => x[1]);
    // Each instance is written relative to its storey: 0 to the cabinet's height.
    expect(lists).toHaveLength(2);
    for (const l of lists) {
      const z = [...l.matchAll(/\(([^()]+)\)/g)].map((t) => Math.round(Number(t[1].split(',')[2])));
      expect([Math.min(...z), Math.max(...z)]).toEqual([0, 900]);
    }
  });
});
