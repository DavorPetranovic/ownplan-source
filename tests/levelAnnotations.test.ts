/**
 * Levels on drawings (v94, gap G16): spot levels read the surface under them
 * (the terrain TIN, a slab top, a roof) on their storey and update live; the
 * project datum (AHD offset) shifts every RL label, storey datums included;
 * the angular dimension measures the angle at its vertex; level markers and
 * level dimensions follow storeys; all of them print the same text in the
 * SVG and the PDF emitters; save and load keep them and drop malformed ones.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  makeId,
  createPolygonProfile,
  addFourElevations,
  serializeModel,
  deserializeModel,
  sampleTerrainElevation,
  spotLevelHeight,
  spotLevelText,
  formatRL,
  angleDimDegrees,
  formatAngle,
  levelPrimitives,
  levelMarkerHeight,
  levelDimHeights,
  levelAnnotationFromClicks,
  levelDimPointsBetween,
  annotationPrintSet,
  sectionAnnotationPrintSet,
  sheetToSvg,
  sheetsToPdf,
  insertLevelsDemo,
  resolveRoof,
  roofPlanSymbol,
  LEVELS_DEMO_DATUM,
  levelsDemoSiteZ,
  SCHEMA_VERSION,
  LEVEL_0_ID,
  pdfWinAnsi,
  type SceneModel,
  type Id,
  type View,
  type AngleDimAnno,
  type LevelMarkerAnno,
  type LevelDimAnno,
  type SpotLevelAnno,
} from '../src/core/index';
import { precomputeSectionBeyond } from '../src/render/projection/sectionExport';
import { RL } from '../src/ui/navigator/navModel';

type Vec2 = [number, number];
let n = 0;
const ids = { makeId: (p: string) => `${p}-${++n}` };

/** A site sloping 1 in 10 up to the east: z = x / 10 over 0..20 m. */
const slopingSite = (m: SceneModel): Id => {
  m.terrains['site'] = {
    id: 'site',
    name: 'Site',
    boundary: [
      [0, 0, 0],
      [20000, 0, 2000],
      [20000, 20000, 2000],
      [0, 20000, 0],
    ],
    points: { p1: { id: 'p1', position: [10000, 10000, 1000] } },
    contours: {},
    regions: {},
  };
  return 'site';
};

/** A box extrusion on `levelId`, `baseOffset` up from it; returns its id. */
const box = (m: SceneModel, ring: Vec2[], height: number, levelId: Id = LEVEL_0_ID, baseOffset = 0): Id => {
  const profileId = createPolygonProfile(m, ring, 'P');
  const id = makeId('extrusion');
  m.extrusions[id] = { id, name: 'Slab', type: 'extrudeRegion', outerProfileId: profileId, holeProfileIds: [], height, levelId, ...(baseOffset ? { baseOffset } : {}) };
  return id;
};

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

/** A walled 6 x 4 m room from the origin, 200 thick, 2700 high. */
const room = (m: SceneModel): void => {
  const pts = rect(0, 0, 6000, 4000);
  pts.forEach((p, i) => {
    m.walls[`wall-${i}`] = { id: `wall-${i}`, name: 'W', baseline: [p, pts[(i + 1) % 4]], justification: 'center', thickness: 200, height: 2700 };
  });
};

const sheetWith = (m: SceneModel, viewId: Id): Id => {
  const sheetId = makeId('sheet');
  m.sheets[sheetId] = { id: sheetId, name: 'A-301', size: 'A1', viewports: { vp1: { id: 'vp1', viewId, sheetRect: { x: 20, y: 60, w: 500, h: 350 } } } };
  return sheetId;
};

const planView = (m: SceneModel): View => {
  const existing = Object.values(m.views).find((v) => v.kind === 'plan' && v.levelId === LEVEL_0_ID);
  if (existing) return existing;
  const v: View = { id: 'plan-0', name: 'Ground', kind: 'plan', levelId: LEVEL_0_ID, scale: 100 };
  m.views[v.id] = v;
  return v;
};

const pdfText = (m: SceneModel, sheetId: Id, beyond?: ReturnType<typeof precomputeSectionBeyond>): string =>
  new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId], undefined, beyond));

describe('spot levels', () => {
  it('on a sloping terrain read the TIN height, and follow the terrain when it changes', () => {
    const m = emptyModel();
    slopingSite(m);
    for (const p of [[3000, 5000], [12500, 8000], [17000, 15000]] as Vec2[]) {
      const h = spotLevelHeight(m, p, LEVEL_0_ID);
      expect(h?.source).toBe('terrain');
      expect(h!.z).toBeCloseTo(sampleTerrainElevation(m.terrains['site'], p)!, 6);
      expect(h!.z).toBeCloseTo(p[0] / 10, 3); // the plane z = x / 10
    }
    const a: SpotLevelAnno = { id: 's1', kind: 'spotLevel', position: [12500, 8000], levelId: LEVEL_0_ID };
    expect(spotLevelText(m, a)).toBe('RL 1.250');
    // Live: raise the centre spot point and the label re-reads the surface.
    const m2 = structuredClone(m);
    m2.terrains['site'].points['p1'].position = [10000, 10000, 3000];
    expect(spotLevelText(m2, a)).not.toBe('RL 1.250');
    expect(spotLevelText(m2, { ...a, position: [10000, 10000] })).toBe('RL 3.000');
  });

  it('read a slab top over the terrain, and leave out what belongs to the storey above', () => {
    const m = emptyModel();
    slopingSite(m);
    m.levels['l1'] = { id: 'l1', name: 'Level 1', elevation: 3000 };
    // A ground slab 0..200 and the level 1 floor slab 2800..3000 over the same spot.
    box(m, rect(200, 2000, 1800, 8000), 200);
    box(m, rect(200, 2000, 1800, 8000), 200, 'l1', -200);
    const p: Vec2 = [1000, 5000]; // the site is at z 100 here, under the slab top
    const g = spotLevelHeight(m, p, LEVEL_0_ID)!;
    expect(g.source).toBe('solid');
    expect(g.z).toBeCloseTo(200, 6); // the ground slab top, never the soffit or top of the slab above
    expect(spotLevelHeight(m, p, 'l1')!.z).toBeCloseTo(3000, 6);
    // Off the slab the terrain is what lies under the point.
    expect(spotLevelHeight(m, [12000, 5000], LEVEL_0_ID)).toEqual({ z: expect.closeTo(1200, 3), source: 'terrain' });
    // Nothing under the point.
    expect(spotLevelHeight(emptyModel(), p, LEVEL_0_ID)).toBeNull();
    expect(spotLevelText(emptyModel(), { id: 'x', kind: 'spotLevel', position: p })).toBe('RL ?');
  });

  it('read the roof on a roof plan and what lies under the roof on the floor plan', () => {
    const m = emptyModel();
    const { annotationIds } = insertLevelsDemo(m);
    const inHouse = annotationIds.map((id) => m.annotations[id]).find((a): a is SpotLevelAnno => a.kind === 'spotLevel' && a.position[0] === 3000)!;
    const roof = spotLevelHeight(m, inHouse.position, LEVEL_0_ID, { roofPlan: true })!;
    expect(roof.source).toBe('solid');
    expect(roof.z).toBeGreaterThan(2700); // above the wall plate, on the roof
    // The floor plan reads under its cut plane: the ground inside the house, never the roof.
    const floor = spotLevelHeight(m, inHouse.position, LEVEL_0_ID)!;
    expect(floor.z).toBeLessThan(1200);
    expect(floor.z).toBeCloseTo(levelsDemoSiteZ(3000), 3);
    const west = annotationIds.map((id) => m.annotations[id]).find((a): a is SpotLevelAnno => a.kind === 'spotLevel' && a.position[0] === -3000)!;
    expect(spotLevelHeight(m, west.position, LEVEL_0_ID)!.z).toBeCloseTo(levelsDemoSiteZ(-3000), 3);
  });

  it('on a single-storey or top-storey floor plan read the floor, never the ceiling or roof over it (review of PR #82)', () => {
    const m = emptyModel();
    box(m, rect(0, 0, 6000, 4000), 200); // the slab, 0..200
    box(m, rect(0, 0, 6000, 4000), 100, LEVEL_0_ID, 2700); // a ceiling, 2700..2800
    const p: Vec2 = [3000, 2000];
    expect(spotLevelHeight(m, p, LEVEL_0_ID)).toEqual({ z: expect.closeTo(200, 6), source: 'solid' });
    expect(spotLevelHeight(m, p, LEVEL_0_ID, { roofPlan: true })!.z).toBeCloseTo(2800, 6);
    // The plan's own cut height moves the reading plane: cut at 3000 sees the ceiling top.
    expect(spotLevelHeight(m, p, LEVEL_0_ID, { viewCutHeight: 3000 })!.z).toBeCloseTo(2800, 6);
    // A plan region cutting higher reads the ceiling inside its outline only.
    m.planRegions = { r1: { id: 'r1', levelId: LEVEL_0_ID, outline: rect(2000, 1000, 4000, 3000), cutHeight: 3000 } };
    expect(spotLevelHeight(m, p, LEVEL_0_ID)!.z).toBeCloseTo(2800, 6);
    expect(spotLevelHeight(m, [500, 500], LEVEL_0_ID)!.z).toBeCloseTo(200, 6);
    delete m.planRegions;
    // The top storey of a two-storey house reads its own floor, never the roof over it.
    // (A new model object: the surface cache is keyed per model, as every commit makes one.)
    const two = structuredClone(m);
    two.levels['l1'] = { id: 'l1', name: 'Level 1', elevation: 3000 };
    box(two, rect(0, 0, 6000, 4000), 200, 'l1'); // the level 1 floor, 3000..3200
    box(two, rect(0, 0, 6000, 4000), 300, 'l1', 2700); // the roof slab, 5700..6000
    expect(spotLevelHeight(two, p, 'l1')!.z).toBeCloseTo(3200, 6);
    expect(spotLevelHeight(two, p, 'l1', { roofPlan: true })!.z).toBeCloseTo(6000, 6);
    // Both emitters print what the plan reads: the floor on the floor plan, the roof on a roof plan.
    printsFloorAndRoof(two, p);
  });
});

/** Spot level `p` on l1 prints RL 3.200 on the floor plan and RL 6.000 on a roof plan, in both emitters. */
const printsFloorAndRoof = (m: SceneModel, p: Vec2): void => {
  m.annotations['sp'] = { id: 'sp', kind: 'spotLevel', position: p, levelId: 'l1' };
  const floorPlan: View = { id: 'f1', name: 'Level 1', kind: 'plan', levelId: 'l1', scale: 100 };
  const roofPlan: View = { id: 'rp', name: 'Roof Plan', kind: 'plan', levelId: 'l1', scale: 100, roofPlan: true };
  const rls = (v: View) => annotationPrintSet(m, v, 'l1').texts.map((t) => t.text).filter((t) => t.startsWith('RL'));
  expect(rls(floorPlan)).toEqual(['RL 3.200']);
  expect(rls(roofPlan)).toEqual(['RL 6.000']);
  for (const v of [floorPlan, roofPlan]) m.views[v.id] = v;
  const sheetId = makeId('sheet');
  m.sheets[sheetId] = {
    id: sheetId,
    name: 'A-101',
    size: 'A1',
    viewports: {
      a: { id: 'a', viewId: 'f1', sheetRect: { x: 20, y: 60, w: 300, h: 300 } },
      b: { id: 'b', viewId: 'rp', sheetRect: { x: 400, y: 60, w: 300, h: 300 } },
    },
  };
  const svg = sheetToSvg(m, sheetId);
  const pdf = pdfText(m, sheetId);
  for (const t of ['RL 3.200', 'RL 6.000']) {
    expect(svg).toContain(t);
    expect(pdf).toContain(t);
  }
};

describe('plan print and the renovation filter (review of PR #82)', () => {
  it('a spot level the plan filter hides prints in neither emitter; an override recolours it', () => {
    const m = emptyModel();
    box(m, rect(0, 0, 6000, 4000), 200);
    m.annotations['sp'] = { id: 'sp', kind: 'spotLevel', position: [3000, 2000], levelId: LEVEL_0_ID, renovation: 'demolition' };
    m.renovationFilters['hide-demo'] = { id: 'hide-demo', name: 'Hide demolition', perStatus: { existing: 'show', demolition: 'hide', proposed: 'show' } };
    m.renovationFilters['red-demo'] = { id: 'red-demo', name: 'Red demolition', perStatus: { existing: 'show', demolition: 'override', proposed: 'show' } };
    m.renovationStyles = { ...m.renovationStyles, demolition: { ...m.renovationStyles.demolition, color: '#d00000' } };
    const plan: View = { id: 'p0', name: 'Ground', kind: 'plan', levelId: LEVEL_0_ID, scale: 100 };
    const rl = (v: View) => annotationPrintSet(m, v, LEVEL_0_ID).texts.filter((t) => t.text === 'RL 0.200');
    expect(rl(plan)).toHaveLength(1);
    expect(rl({ ...plan, renovationFilterId: 'hide-demo' })).toHaveLength(0);
    const red = annotationPrintSet(m, { ...plan, renovationFilterId: 'red-demo' }, LEVEL_0_ID);
    expect(red.texts.find((t) => t.text === 'RL 0.200')?.color).toBe('#d00000');
    expect(red.lines.length).toBeGreaterThan(0);
    expect(red.lines.every((l) => l.color === '#d00000')).toBe(true);
    // Both emitters leave the hidden spot level out.
    m.views['p0'] = { ...plan, renovationFilterId: 'hide-demo' };
    const sheetId = sheetWith(m, 'p0');
    expect(sheetToSvg(m, sheetId)).not.toContain('RL 0.200');
    expect(pdfText(m, sheetId)).not.toContain('RL 0.200');
    m.views['p0'] = plan;
    expect(sheetToSvg(m, sheetId)).toContain('RL 0.200');
    expect(pdfText(m, sheetId)).toContain('RL 0.200');
  });
});

describe('the project datum', () => {
  it('shifts every RL label: storeys, markers, spot levels and level dimensions, on screen and in print', () => {
    const m = emptyModel();
    room(m);
    slopingSite(m);
    m.levels['l1'] = { id: 'l1', name: 'Level 1', elevation: 3000 };
    const [north] = addFourElevations(m, ids);
    const viewId = m.sectionLines[north].viewId;
    const marker: LevelMarkerAnno = { id: 'mk', kind: 'levelMarker', hostViewId: viewId, position: [-1000, 3000], levelId: 'l1' };
    const dim: LevelDimAnno = { id: 'ld', kind: 'levelDim', hostViewId: viewId, h: 7000, points: [{ v: 0, levelId: LEVEL_0_ID }, { v: 2700 }] };
    const spot: SpotLevelAnno = { id: 'sp', kind: 'spotLevel', position: [10000, 5000], levelId: LEVEL_0_ID };
    m.annotations[marker.id] = marker;
    m.annotations[dim.id] = dim;
    m.annotations[spot.id] = spot;

    const labels = (mm: SceneModel): string[] =>
      [
        ...sectionAnnotationPrintSet(mm, mm.views[viewId]).texts.map((t) => t.text),
        ...annotationPrintSet(mm, planView(mm), LEVEL_0_ID).texts.map((t) => t.text),
      ].filter((t) => t.startsWith('RL'));
    expect(labels(m).sort()).toEqual(['RL 0.000', 'RL 1.000', 'RL 2.700', 'RL 3.000'].sort());
    expect(formatRL(m, 3000)).toBe('RL 3.000');
    expect(RL(3000)).toBe('RL 3.000');

    m.docSettings = { ...m.docSettings, datumOffset: 23500 };
    expect(labels(m).sort()).toEqual(['RL 23.500', 'RL 24.500', 'RL 26.200', 'RL 26.500'].sort());
    expect(formatRL(m, 3000)).toBe('RL 26.500');
    expect(RL(3000, 23500)).toBe('RL 26.500');

    // The storey datum labels of the printed elevation carry the datum too, in both emitters.
    const sheetId = sheetWith(m, viewId);
    const beyond = precomputeSectionBeyond(m, [sheetId]);
    const svg = sheetToSvg(m, sheetId, undefined, beyond);
    const pdf = pdfText(m, sheetId, beyond);
    for (const t of ['Level 1 RL 26.500', 'RL 23.500']) {
      expect(svg).toContain(t);
      expect(pdf).toContain(t);
    }
    expect(svg).not.toContain('Level 1 RL 3.000');
    expect(pdf).not.toContain('Level 1 RL 3.000');
  });

  it('shifts the ridge and eave RLs of a roof plan', () => {
    const m = emptyModel();
    const { roofId } = insertLevelsDemo(m);
    const r = m.roofs![roofId];
    const res = resolveRoof(m, r);
    if (res.status !== 'solved') throw new Error('demo roof unsolved');
    const texts = roofPlanSymbol(m, r, 100, { rl: true }).rlTexts.map((t) => t.text);
    expect(texts).toEqual([formatRL(m, res.ridgeZ), formatRL(m, res.eaveZ)].map((t, i) => `${i ? 'EAVE' : 'RIDGE'} ${t}`));
    expect(texts[1]).toBe(`EAVE RL ${((res.eaveZ + LEVELS_DEMO_DATUM) / 1000).toFixed(3)}`);
  });

  it('round-trips, and a value that is not a number reads as none', () => {
    const m = emptyModel();
    m.docSettings = { ...m.docSettings, datumOffset: 12345 };
    expect(deserializeModel(serializeModel(m)).docSettings.datumOffset).toBe(12345);
    const raw = JSON.parse(serializeModel(m));
    raw.docSettings.datumOffset = 'high';
    const back = deserializeModel(JSON.stringify(raw));
    expect(back.docSettings.datumOffset).toBeUndefined();
    expect(formatRL(back, 1000)).toBe('RL 1.000');
  });
});

describe('the angular dimension', () => {
  it('measures 30 degrees on a 30 degree corner, whichever way the arms turn', () => {
    const v: Vec2 = [1000, 500];
    const a: Vec2 = [v[0] + 2000, v[1]];
    const b: Vec2 = [v[0] + 2000 * Math.cos(Math.PI / 6), v[1] + 2000 * Math.sin(Math.PI / 6)];
    expect(angleDimDegrees({ vertex: v, a, b })).toBeCloseTo(30, 9);
    expect(angleDimDegrees({ vertex: v, a: b, b: a })).toBeCloseTo(30, 9);
    expect(formatAngle(angleDimDegrees({ vertex: v, a, b }))).toBe('30°');
    expect(formatAngle(22.54)).toBe('22.5°');
    // An obtuse corner reads the inside angle.
    expect(angleDimDegrees({ vertex: [0, 0], a: [1, 0], b: [-1, 1] })).toBeCloseTo(135, 9);
  });

  it('prints its value in the SVG and the PDF, with the arc between the two arms', () => {
    const m = emptyModel();
    room(m);
    const [north] = addFourElevations(m, ids);
    const viewId = m.sectionLines[north].viewId;
    const ang: AngleDimAnno = {
      id: 'ang',
      kind: 'angleDim',
      hostViewId: viewId,
      vertex: [500, 2700],
      a: [2500, 2700],
      b: [500 + 2000 * Math.cos(Math.PI / 6), 2700 + 2000 * Math.sin(Math.PI / 6)],
    };
    m.annotations[ang.id] = ang;
    const prim = levelPrimitives(m, ang, 50);
    expect(prim.texts.map((t) => t.text)).toEqual(['30°']);
    // Every arc point sits at the arc radius (0.6 x the 2000 arm) from the vertex.
    const arcEnds = prim.lines.slice(0, -4).flatMap((l) => [l.a, l.b]);
    for (const p of arcEnds) expect(Math.hypot(p[0] - 500, p[1] - 2700)).toBeCloseTo(1200, 6);
    const sheetId = sheetWith(m, viewId);
    const beyond = precomputeSectionBeyond(m, [sheetId]);
    expect(sheetToSvg(m, sheetId, undefined, beyond)).toContain('>30°</text>');
    expect(pdfText(m, sheetId, beyond)).toContain(`(${pdfWinAnsi('30°')}) Tj`);
  });
});

describe('level markers and level dimensions', () => {
  it('follow the storey they were placed on', () => {
    const m = emptyModel();
    m.levels['l1'] = { id: 'l1', name: 'Level 1', elevation: 3000 };
    m.levels['l2'] = { id: 'l2', name: 'Level 2', elevation: 6000 };
    const onDatum = levelAnnotationFromClicks(m, 'levelMarker', 'a', [[100, 3000.4]], { hostViewId: 'v' }) as LevelMarkerAnno;
    expect(onDatum.levelId).toBe('l1');
    const free = levelAnnotationFromClicks(m, 'levelMarker', 'b', [[100, 4200]], { hostViewId: 'v' }) as LevelMarkerAnno;
    expect(free.levelId).toBeUndefined();
    expect(levelAnnotationFromClicks(m, 'levelMarker', 'c', [[100, 0]], {})).toBeNull(); // no host view
    const m2 = structuredClone(m);
    m2.levels['l1'].elevation = 3300;
    expect(levelMarkerHeight(m2, onDatum)).toBe(3300);
    expect(levelMarkerHeight(m2, free)).toBe(4200);
    // A level dimension from 0 to 7000 picks up both storeys between, top-down clicks too.
    const ld = levelAnnotationFromClicks(m, 'levelDim', 'd', [[800, 7000], [900, 0]], { hostViewId: 'v' }) as LevelDimAnno;
    expect(ld.h).toBe(800);
    expect(ld.points).toEqual([{ v: 0, levelId: LEVEL_0_ID }, { v: 3000, levelId: 'l1' }, { v: 6000, levelId: 'l2' }, { v: 7000 }]);
    expect(levelDimHeights(m2, ld).map((p) => p.v)).toEqual([0, 3300, 6000, 7000]);
    expect(levelDimPointsBetween(m, 3000, 3000.5)).toHaveLength(2);
    expect(levelAnnotationFromClicks(m, 'levelDim', 'e', [[0, 10], [0, 10.5]], { hostViewId: 'v' })).toBeNull();
    // A degenerate angle makes nothing.
    expect(levelAnnotationFromClicks(m, 'angleDim', 'f', [[0, 0], [1, 0], [2, 0]], { hostViewId: 'v' })).toBeNull();
  });
});

describe('print parity and persistence', () => {
  it('every level annotation prints the same labels in the SVG and the PDF, spot levels on the plan only', () => {
    const m = emptyModel();
    const { southViewId, eastViewId } = insertLevelsDemo(m);
    expect(m.docSettings.datumOffset).toBe(LEVELS_DEMO_DATUM);
    for (const viewId of [southViewId!, eastViewId!]) {
      const set = sectionAnnotationPrintSet(m, m.views[viewId]);
      expect(set.texts.length).toBeGreaterThan(0);
      const sheetId = sheetWith(m, viewId);
      const beyond = precomputeSectionBeyond(m, [sheetId]);
      const svg = sheetToSvg(m, sheetId, undefined, beyond);
      const pdf = pdfText(m, sheetId, beyond);
      for (const t of set.texts) {
        expect(svg).toContain(`>${t.text}</text>`);
        expect(pdf).toContain(`(${pdfWinAnsi(t.text)}) Tj`);
      }
      // Fills (the marker heads) reach both emitters too.
      expect(set.fills.length).toBe(viewId === southViewId ? 2 : 0);
    }
    const south = sectionAnnotationPrintSet(m, m.views[southViewId!]).texts.map((t) => t.text);
    expect(south).toEqual(expect.arrayContaining(['RL 23.500', 'RL 26.200', 'Level 0']));
    expect(sectionAnnotationPrintSet(m, m.views[eastViewId!]).texts.map((t) => t.text)).toEqual(['25°']);
    // The plan prints the three spot levels; the hosted kinds stay off it.
    const plan = planView(m);
    const planTexts = annotationPrintSet(m, plan, LEVEL_0_ID).texts.map((t) => t.text).filter((t) => t.startsWith('RL'));
    expect(planTexts).toHaveLength(3);
    const planSheet = sheetWith(m, plan.id);
    const svg = sheetToSvg(m, planSheet);
    const pdf = pdfText(m, planSheet);
    for (const t of planTexts) {
      expect(svg).toContain(`>${t}</text>`);
      expect(pdf).toContain(`(${t}) Tj`);
    }
    // A spot level on another storey prints on neither plan nor section here.
    m.levels['l1'] = { id: 'l1', name: 'Level 1', elevation: 3000 };
    m.annotations['other'] = { id: 'other', kind: 'spotLevel', position: [100, 100], levelId: 'l1' };
    expect(annotationPrintSet(m, plan, LEVEL_0_ID).texts.filter((t) => t.text.startsWith('RL'))).toHaveLength(3);
  });

  it('save and load keep every kind and drop the malformed ones', () => {
    const m = emptyModel();
    const { annotationIds, southViewId } = insertLevelsDemo(m);
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(120);
    const back = deserializeModel(serializeModel(m));
    for (const id of annotationIds) expect(back.annotations[id]).toEqual(m.annotations[id]);
    const raw = JSON.parse(serializeModel(m));
    raw.annotations['bad1'] = { id: 'bad1', kind: 'levelMarker', position: [0, 0] }; // no host view
    raw.annotations['bad2'] = { id: 'bad2', kind: 'levelDim', hostViewId: southViewId, h: 0, points: [{ v: 0 }] }; // one point
    raw.annotations['bad3'] = { id: 'bad3', kind: 'angleDim', hostViewId: southViewId, vertex: [0, 0], a: [1, 0] };
    raw.annotations['ok1'] = { id: 'ok1', kind: 'spotLevel', position: [5, 5], levelId: 'gone' };
    const loaded = deserializeModel(JSON.stringify(raw));
    expect(loaded.annotations['bad1']).toBeUndefined();
    expect(loaded.annotations['bad2']).toBeUndefined();
    expect(loaded.annotations['bad3']).toBeUndefined();
    expect(loaded.annotations['ok1']).toEqual({ id: 'ok1', kind: 'spotLevel', position: [5, 5] });
  });
});
