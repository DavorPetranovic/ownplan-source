// @vitest-environment jsdom
/**
 * Gap G26 (v88): site surface classes, the landscaped / deep soil / impervious
 * schedule, roof catchment and cut and fill. Areas are hand-computed on
 * rectangles; the volumes on a planar terrain z = x / 10.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { useStore } from '@state/store';
import {
  createRoof,
  cutFillMm3,
  cutFillRows,
  daScheduleRows,
  deserializeModel,
  emptyModel,
  footprintM2,
  insertSurfacesDemo,
  landscapedAreaM2,
  makeId,
  roofCatchment,
  serializeModel,
  sheetsToPdf,
  sheetToSvg,
  siteCoveragePct,
  siteScheduleTable,
  siteSurfaceAreas,
  type Id,
  type SceneModel,
  type TerrainRegion,
} from '@core/index';
import type { Vec2 } from '../src/core/geometry/vec2';
import { annotationPrintSet } from '../src/core/export/annoPrint';
import { SiteScheduleTable } from '../src/render/scene2d/SiteScheduleTable';
import { authorRegion, authorSiteTerrain, rect } from '../scripts/repro/kit';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const addRegion = (m: SceneModel, terrainId: Id, outline: Vec2[], extra: Partial<TerrainRegion> = {}): Id => {
  const id = makeId('region');
  m.terrains[terrainId].regions[id] = { id, name: extra.name ?? 'R', outline, materialId: 'mat', ...extra };
  return id;
};

/**
 * Site 20 x 30 m = 600 m². Building 10 x 10 (100). Regions in order: deep soil
 * (0,15)-(10,25) 100, paving (0,20)-(10,25) 50, driveway (8,0)-(12,30) 120.
 * Pool slab (12,0)-(16,4) 16. All lengths in m.
 */
const siteModel = () => {
  const m = emptyModel();
  const t = authorSiteTerrain(m, rect(0, 0, 20_000, 30_000));
  authorRegion(m, rect(0, 0, 10_000, 10_000), 'House');
  const pool = authorRegion(m, rect(12_000, 0, 4_000, 4_000), 'Pool', { height: 1500 });
  m.extrusions[pool].surfaceClass = 'pool';
  addRegion(m, t, rect(0, 15_000, 10_000, 10_000), { name: 'Deep soil', surfaceClass: 'deepSoil' });
  addRegion(m, t, rect(0, 20_000, 10_000, 5_000), { name: 'Paving', surfaceClass: 'impervious' });
  addRegion(m, t, rect(8_000, 0, 4_000, 30_000), { name: 'Driveway', surfaceClass: 'driveway' });
  return { m, t, pool };
};

describe('site surface areas', () => {
  it('splits the site into classes and counts each overlap once', () => {
    const { m } = siteModel();
    const s = siteSurfaceAreas(m);
    expect(s.siteM2).toBeCloseTo(600, 6);
    // Slabs paint first: building 100, pool 16.
    expect(s.byClassM2.building).toBeCloseTo(100, 6);
    expect(s.byClassM2.pool).toBeCloseTo(16, 6);
    // The last region paints over the earlier ones: driveway 120 less 20 under the house.
    expect(s.byClassM2.driveway).toBeCloseTo(100, 6);
    // Paving 50 less the 2 x 5 the driveway covers.
    expect(s.byClassM2.impervious).toBeCloseTo(40, 6);
    // Deep soil 100 less paving (50) and the driveway strip (2 x 10), sharing 10: 100 - 60.
    expect(s.byClassM2.deepSoil).toBeCloseTo(40, 6);
    // Open site: 600 - (100 + 16 + 100 + 40 + 40) = 304, landscaped.
    expect(s.openM2).toBeCloseTo(304, 6);
    expect(s.landscapedM2).toBeCloseTo(344, 6);
    expect(landscapedAreaM2(m)).toBeCloseTo(344, 6);
    expect(s.deepSoilM2).toBeCloseTo(40, 6);
    // Impervious: building + driveway + paving; the pool is not counted.
    expect(s.imperviousM2).toBeCloseTo(240, 6);
  });

  it('adds the totals and their share of the site to the area schedule', () => {
    const { m } = siteModel();
    const row = (label: string) => daScheduleRows(m).find((r) => r.label === label)?.areaM2;
    expect(row('Landscaped')).toBeCloseTo(344, 6);
    expect(row('Landscaped %')).toBeCloseTo((344 / 600) * 100, 6);
    expect(row('Deep soil')).toBeCloseTo(40, 6);
    expect(row('Deep soil %')).toBeCloseTo((40 / 600) * 100, 6);
    expect(row('Impervious')).toBeCloseTo(240, 6);
    expect(row('Impervious %')).toBeCloseTo(40, 6);
  });

  it('keeps a pool or driveway slab out of the building footprint', () => {
    const { m, pool } = siteModel();
    expect(footprintM2(m)).toBeCloseTo(100, 6);
    delete m.extrusions[pool].surfaceClass;
    expect(footprintM2(m)).toBeCloseTo(116, 6);
  });

  it('clips surfaces to the site boundary', () => {
    const m = emptyModel();
    const t = authorSiteTerrain(m, rect(0, 0, 10_000, 10_000));
    addRegion(m, t, rect(5_000, 5_000, 10_000, 10_000), { surfaceClass: 'impervious' });
    const s = siteSurfaceAreas(m);
    expect(s.imperviousM2).toBeCloseTo(25, 6);
    expect(s.landscapedM2).toBeCloseTo(75, 6);
  });

  it('round-trips the classes and the finished level, and drops unknown values', () => {
    const { m, t, pool } = siteModel();
    const rid = Object.keys(m.terrains[t].regions)[0];
    m.terrains[t].regions[rid].finishedLevel = 1250;
    const back = deserializeModel(serializeModel(m));
    expect(back.extrusions[pool].surfaceClass).toBe('pool');
    expect(back.terrains[t].regions[rid]).toMatchObject({ surfaceClass: 'deepSoil', finishedLevel: 1250 });
    const raw = JSON.parse(serializeModel(m));
    raw.extrusions[pool].surfaceClass = 'lava';
    raw.terrains[t].regions[rid].surfaceClass = 'lava';
    const cleaned = deserializeModel(JSON.stringify(raw));
    expect(cleaned.extrusions[pool].surfaceClass).toBeUndefined();
    expect(cleaned.terrains[t].regions[rid].surfaceClass).toBeUndefined();
  });

  it('reads site coverage from the same split, so the classes add up to 100 %', () => {
    // Review: two overlapping ground solids and a roof-plan solid on a 10 x 10 m site.
    const m = emptyModel();
    authorSiteTerrain(m, rect(0, 0, 10_000, 10_000));
    authorRegion(m, rect(0, 0, 4_000, 4_000), 'A');
    authorRegion(m, rect(2_000, 0, 4_000, 4_000), 'B'); // overlaps A by 8 m²
    const roof = authorRegion(m, rect(8_000, 8_000, 2_000, 2_000), 'C', { height: 200 });
    m.extrusions[roof].roofPlan = true;
    const row = (label: string) => daScheduleRows(m).find((r) => r.label === label)?.areaM2 ?? NaN;
    expect(siteCoveragePct(m)).toBeCloseTo(24, 6);
    expect(row('Site coverage %')).toBeCloseTo(24, 6);
    expect(row('Landscaped %')).toBeCloseTo(76, 6);
    const s = siteSurfaceAreas(m);
    const total = Object.values(s.byClassM2).reduce((a, b) => a + b, 0);
    expect(total).toBeCloseTo(s.siteM2, 6);
  });

  it('leaves classed solids on upper storeys out of the site surfaces', () => {
    const m = emptyModel();
    authorSiteTerrain(m, rect(0, 0, 20_000, 30_000));
    m.levels['L1'] = { id: 'L1', name: 'Level 1', elevation: 3000 };
    const balcony = authorRegion(m, rect(0, 0, 10_000, 10_000), 'Balcony', { height: 200, levelId: 'L1' });
    m.extrusions[balcony].surfaceClass = 'impervious';
    const s = siteSurfaceAreas(m);
    expect(s.imperviousM2).toBeCloseTo(0, 6);
    expect(s.landscapedM2).toBeCloseTo(600, 6);
    expect(cutFillRows(m)).toEqual([]);
  });

  it('leaves a demolished terrain and its regions out of the site', () => {
    const m = emptyModel();
    authorSiteTerrain(m, rect(0, 0, 10_000, 10_000));
    const old = authorSiteTerrain(m, rect(20_000, 0, 20_000, 20_000), 'Old');
    m.terrains[old].renovation = 'demolition';
    addRegion(m, old, rect(20_000, 0, 5_000, 5_000), { surfaceClass: 'impervious', finishedLevel: -500 });
    const s = siteSurfaceAreas(m);
    expect(s.siteM2).toBeCloseTo(100, 6);
    expect(s.imperviousM2).toBeCloseTo(0, 6);
    expect(cutFillRows(m)).toEqual([]);
  });
});

describe('roof catchment', () => {
  it('lists the eave outline of each roof and a roof-plan solid, with the union as the total', () => {
    const m = emptyModel();
    // 10 x 8 hip roof with 500 overhang all round: eave outline 11 x 9 = 99 m².
    createRoof(m, { name: 'Main roof', footprint: rect(0, 0, 10_000, 8_000), pitch: (25 * Math.PI) / 180, overhang: 500, thickness: 250, baseOffset: 2700 });
    // A flat roof solid 4 x 5 = 20 m², overlapping the eave by 0.5 x 5.
    const flat = authorRegion(m, rect(10_000, 0, 4_000, 5_000), 'Carport roof', { height: 200 });
    m.extrusions[flat].roofPlan = true;
    const c = roofCatchment(m);
    expect(c.rows.map((r) => r.name)).toEqual(['Main roof', 'Carport roof']);
    expect(c.rows[0].areaM2).toBeCloseTo(99, 3);
    expect(c.rows[1].areaM2).toBeCloseTo(20, 6);
    expect(c.totalM2).toBeCloseTo(99 + 20 - 2.5, 3);
  });
});

/** Planar terrain z = x / 10 over (0,0)-(10,4) m. */
const slopeModel = () => {
  const m = emptyModel();
  const t = authorSiteTerrain(m, rect(0, 0, 10_000, 4_000));
  m.terrains[t].boundary = m.terrains[t].boundary.map(([x, y]) => [x, y, x / 10]);
  return { m, t };
};

describe('cut and fill', () => {
  it('integrates a flat pad against a planar terrain exactly', () => {
    const { m, t } = slopeModel();
    // Pad x 2..6 m at RL 300 mm: ground 200..600. Cut over x 3..6, fill over x 2..3.
    // cut = 4 m * integral_3000^6000 (x/10 - 300) dx = 4 * 0.45 = 1.8 m³; fill = 4 * 0.05 = 0.2 m³.
    addRegion(m, t, rect(2_000, 0, 4_000, 4_000), { name: 'Terrace', finishedLevel: 300 });
    const rows = cutFillRows(m);
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe('Terrace');
    expect(rows[0].areaM2).toBeCloseTo(16, 6);
    expect(rows[0].cutM3).toBeCloseTo(1.8, 6);
    expect(rows[0].fillM3).toBeCloseTo(0.2, 6);
    expect(rows[0].netM3).toBeCloseTo(1.6, 6);
  });

  it('takes a classed slab as a pad at its base level', () => {
    const { m } = slopeModel();
    // Same pad at RL 400 (base offset 400 on level 0): balanced, 0.8 m³ each way.
    const slab = authorRegion(m, rect(2_000, 0, 4_000, 4_000), 'Garage slab', { height: 150 });
    m.extrusions[slab].surfaceClass = 'driveway';
    m.extrusions[slab].baseOffset = 400;
    // An unclassed solid is not a pad.
    authorRegion(m, rect(6_000, 0, 1_000, 1_000), 'Shed');
    const rows = cutFillRows(m);
    expect(rows.map((r) => r.name)).toEqual(['Garage slab']);
    expect(rows[0].levelMm).toBe(400);
    expect(rows[0].cutM3).toBeCloseTo(0.8, 6);
    expect(rows[0].fillM3).toBeCloseTo(0.8, 6);
    expect(rows[0].netM3).toBeCloseTo(0, 6);
  });

  it('leaves demolished regions out and counts the earth under overlapping pads once', () => {
    // Flat terrain at RL 0, 10 x 10 m.
    const m = emptyModel();
    const t = authorSiteTerrain(m, rect(0, 0, 10_000, 10_000));
    addRegion(m, t, rect(6_000, 6_000, 4_000, 4_000), { name: 'Demo', finishedLevel: -500, renovation: 'demolition' });
    // Slab at -1000 over (0,0)-(4,4); region pad at -1000 over (2,0)-(6,4), half under the slab.
    const slab = authorRegion(m, rect(0, 0, 4_000, 4_000), 'Slab', { height: 200 });
    m.extrusions[slab].surfaceClass = 'impervious';
    m.extrusions[slab].baseOffset = -1000;
    addRegion(m, t, rect(2_000, 0, 4_000, 4_000), { name: 'Pad', finishedLevel: -1000 });
    const rows = cutFillRows(m);
    expect(rows.map((r) => r.name)).toEqual(['Slab', 'Pad']);
    expect(rows[0].areaM2).toBeCloseTo(16, 6);
    expect(rows[0].cutM3).toBeCloseTo(16, 6);
    // The pad counts only the 2 x 4 m the slab does not cover.
    expect(rows[1].areaM2).toBeCloseTo(8, 6);
    expect(rows[1].cutM3).toBeCloseTo(8, 6);
    // Earth moved: the 24 m² union, 1 m deep.
    expect(rows.reduce((a, r) => a + r.cutM3, 0)).toBeCloseTo(24, 6);
    // A pad wholly under a slab has no row.
    addRegion(m, t, rect(0, 0, 4_000, 4_000), { name: 'Hidden', finishedLevel: -1000 });
    expect(cutFillRows(m).map((r) => r.name)).toEqual(['Slab', 'Pad']);
  });

  it('subtracts holes and ignores the pad outside the terrain', () => {
    const tri: [number, number, number][][] = [
      [
        [0, 0, 1000],
        [10_000, 0, 1000],
        [10_000, 10_000, 1000],
      ],
      [
        [0, 0, 1000],
        [10_000, 10_000, 1000],
        [0, 10_000, 1000],
      ],
    ];
    const tris = tri.map((t) => t as unknown as [[number, number, number], [number, number, number], [number, number, number]]);
    // Pad (5,5)-(15,15) m with a 1 x 1 m hole inside the terrain; ground 1 m above RL 0.
    const pad = [{ outer: rect(5_000, 5_000, 10_000, 10_000), holes: [rect(6_000, 6_000, 1_000, 1_000)] }];
    const v = cutFillMm3(tris, pad, 0);
    expect(v.area / 1e6).toBeCloseTo(24, 6);
    expect(v.cut / 1e9).toBeCloseTo(24, 6);
    expect(v.fill).toBe(0);
  });
});

describe('site schedules on sheets', () => {
  const placed = () => {
    const { m, t } = slopeModel();
    addRegion(m, t, rect(2_000, 0, 4_000, 4_000), { name: 'Terrace', finishedLevel: 300 });
    createRoof(m, { name: 'Main roof', footprint: rect(0, 0, 10_000, 8_000), pitch: (25 * Math.PI) / 180, overhang: 500, thickness: 250, baseOffset: 2700 });
    m.annotations.s1 = { id: 's1', kind: 'schedule', position: [2_000, 3_000], table: 'cutFill' };
    m.annotations.s2 = { id: 's2', kind: 'schedule', position: [2_000, 1_000], table: 'roofCatchment' };
    m.views.p = { id: 'p', name: 'Site', kind: 'plan', levelId: 'level-0', scale: 100 };
    m.sheets.sh = { id: 'sh', name: 'A-001', size: 'A1', viewports: { vp: { id: 'vp', viewId: 'p', sheetRect: { x: 20, y: 60, w: 500, h: 350 } } } };
    return m;
  };

  it('builds the cells once in core', () => {
    const m = placed();
    expect(siteScheduleTable(m, 'cutFill').rows).toEqual([['Terrace', '0.30', '1.8', '0.2', '1.6']]);
    expect(siteScheduleTable(m, 'roofCatchment').rows).toEqual([['Main roof', '99.0']]);
  });

  it('prints the same cells as primitives, in SVG and in PDF', () => {
    const m = placed();
    const set = annotationPrintSet(m, m.views.p, 'level-0');
    const texts = set.texts.map((t) => t.text);
    for (const s of ['Cut and fill', 'Roof catchment', 'Terrace', 'Cut m3', 'Plan m2', '1.8', '99.0']) expect(texts).toContain(s);
    const svg = sheetToSvg(m, 'sh');
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, ['sh']));
    for (const s of ['Cut and fill', 'Terrace', 'Cut m3', 'Roof catchment', '99.0']) {
      expect(svg).toContain(`>${s}</text>`);
      expect(pdf).toContain(`(${s}) Tj`);
    }
  });

  it('draws the same cells on the canvas', () => {
    const m = placed();
    render(<SiteScheduleTable data={siteScheduleTable(m, 'cutFill')} />);
    expect(screen.getByText('Cut and fill')).toBeTruthy();
    expect(screen.getByText('Terrace')).toBeTruthy();
    expect(screen.getByText('Cut m³')).toBeTruthy();
    expect(screen.getByText('1.6')).toBeTruthy();
  });
});

describe('store setters and the demo', () => {
  it('sets and clears the classes and the finished level', () => {
    const { m, t } = siteModel();
    const rid = Object.keys(m.terrains[t].regions)[0];
    useStore.getState().loadJson(serializeModel(m));
    const s = () => useStore.getState();
    s().setTerrainRegionSurfaceClass(t, rid, 'permeable');
    expect(s().model.terrains[t].regions[rid].surfaceClass).toBe('permeable');
    s().setTerrainRegionSurfaceClass(t, rid, null);
    expect(s().model.terrains[t].regions[rid].surfaceClass).toBeUndefined();
    s().setTerrainRegionFinishedLevel(t, rid, 1200);
    expect(s().model.terrains[t].regions[rid].finishedLevel).toBe(1200);
    s().setTerrainRegionFinishedLevel(t, rid, null);
    expect(s().model.terrains[t].regions[rid].finishedLevel).toBeUndefined();
    const ex = Object.keys(s().model.extrusions)[0];
    s().setExtrusionSurfaceClass(ex, 'driveway');
    expect(s().model.extrusions[ex].surfaceClass).toBe('driveway');
    s().setExtrusionSurfaceClass(ex, null);
    expect(s().model.extrusions[ex].surfaceClass).toBeUndefined();
  });

  it('places the roof catchment and cut and fill tables', () => {
    const id = useStore.getState().addSchedule([0, 0], 'Cut and fill', 'cutFill');
    expect(useStore.getState().model.annotations[id]).toMatchObject({ kind: 'schedule', table: 'cutFill' });
  });

  it('the demo fills every schedule', () => {
    const m = emptyModel();
    insertSurfacesDemo(m);
    const s = siteSurfaceAreas(m);
    expect(s.byClassM2.driveway).toBeGreaterThan(0);
    expect(s.byClassM2.deepSoil).toBeGreaterThan(0);
    expect(s.byClassM2.building).toBeGreaterThan(0);
    expect(roofCatchment(m).rows).toHaveLength(1);
    expect(cutFillRows(m).map((r) => r.name).sort()).toEqual(['Driveway', 'Ground slab', 'Pool']);
  });
});
