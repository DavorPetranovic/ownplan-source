/**
 * P9-T6 — DA deliverables: GFA schedule (updates when a wall moves), solar
 * position (noon-elevation identity + equinox declination ≈ 0), and shadow
 * projection of a known box.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createPolygonProfile,
  makeId,
  totalGfaM2,
  gfaScheduleRows,
  siteCoveragePct,
  solarPosition,
  solarNoonHour,
  groundShadows,
  type SceneModel,
  type Id,
} from '../src/core/index';

const solid = (m: SceneModel, ring: [number, number][], levelId?: Id): Id => {
  const pid = createPolygonProfile(m, ring, 'P');
  const id = makeId('extrusion');
  m.extrusions[id] = { id, name: 'S', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 3000, levelId };
  return id;
};

describe('area / GFA schedule (P9-T1)', () => {
  it('total GFA updates when a wall moves', () => {
    const m = emptyModel();
    const ex = solid(m, [[0, 0], [4000, 0], [4000, 3000], [0, 3000]]);
    expect(totalGfaM2(m)).toBeCloseTo(12); // 4×3 m
    // Widen to 6m.
    for (const eid of m.profiles[m.extrusions[ex].outerProfileId].edgeIds) {
      const e = m.edges[eid];
      if (e.start[0] === 4000) e.start[0] = 6000;
      if (e.end[0] === 4000) e.end[0] = 6000;
    }
    expect(totalGfaM2(m)).toBeCloseTo(18);
  });

  it('GFA rows split per level + site coverage from a terrain', () => {
    const m = emptyModel();
    m.levels['L1'] = { id: 'L1', name: 'Level 1', elevation: 3000 };
    solid(m, [[0, 0], [4000, 0], [4000, 3000], [0, 3000]]); // ground
    solid(m, [[0, 0], [2000, 0], [2000, 3000], [0, 3000]], 'L1'); // upper
    const rows = gfaScheduleRows(m);
    expect(rows.find((r) => r.label === 'Level 0')?.areaM2).toBeCloseTo(12);
    expect(rows.find((r) => r.label === 'Level 1')?.areaM2).toBeCloseTo(6);
    // 200m² site → coverage = 12/200 = 6%.
    m.terrains['t'] = { id: 't', name: 'Site', boundary: [[0, 0, 0], [20000, 0, 0], [20000, 10000, 0], [0, 10000, 0]], points: {}, contours: {}, regions: {} };
    expect(siteCoveragePct(m)).toBeCloseTo(6);
  });
});

describe('solar position (P9-T3)', () => {
  it('at solar noon, altitude = 90 − |lat − declination|', () => {
    const loc = { lat: -33.8688, lon: 151.2093, tzOffset: 10, date: { year: 2026, month: 6, day: 21 } };
    const noon = solarNoonHour(loc);
    const p = solarPosition({ ...loc, hour: noon });
    expect(p.altitude).toBeCloseTo(90 - Math.abs(loc.lat - p.declination), 1);
  });

  it('the March equinox has declination ≈ 0', () => {
    const p = solarPosition({ lat: 0, lon: 0, tzOffset: 0, date: { year: 2026, month: 3, day: 20 }, hour: 12 });
    expect(Math.abs(p.declination)).toBeLessThan(0.7);
  });

  it('the equator at equinox noon is nearly overhead', () => {
    const loc = { lat: 0, lon: 0, tzOffset: 0, date: { year: 2026, month: 3, day: 20 } };
    const p = solarPosition({ ...loc, hour: solarNoonHour(loc) });
    expect(p.altitude).toBeGreaterThan(89);
  });
});

describe('shadow projection (P9-T4)', () => {
  it('projects a box south by its height at a 45° north sun', () => {
    const m = emptyModel();
    solid(m, [[0, 0], [4000, 0], [4000, 4000], [0, 4000]]);
    // Sun north (azimuth 0), 45° altitude → tan=1 → top projects south by height=3000.
    const { base } = groundShadows(m, { altitude: 45, azimuth: 0 });
    const minY = Math.min(...base.flatMap((r) => r.outer.map((p) => p[1])));
    expect(minY).toBeCloseTo(-3000, 0);
  });

  it('no shadow when the sun is below the horizon', () => {
    const m = emptyModel();
    solid(m, [[0, 0], [4000, 0], [4000, 4000], [0, 4000]]);
    const s = groundShadows(m, { altitude: -5, azimuth: 0 });
    expect(s.base).toEqual([]);
    expect(s.added).toEqual([]);
  });
});
