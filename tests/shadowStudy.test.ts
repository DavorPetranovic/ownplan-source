/**
 * Shadow study (gap G21): the sun from the project's site and true north,
 * ground shadows of every solid as the union of projected triangles (never a
 * convex hull), the council set's labels, the v100 save fields, and print
 * parity of a shadow diagram in the SVG and the PDF.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createPolygonProfile,
  makeId,
  groundShadows,
  shadowsAt,
  shadowCasters,
  sunAt,
  sunPlanDirection,
  shadowHourLabel,
  shadowTimeLabel,
  councilShadowTimes,
  projectSite,
  projectTrueNorth,
  setSiteLocation,
  setSiteTrueNorth,
  shadowPlanPrint,
  planContentBounds,
  serializeModel,
  deserializeModel,
  encodeMesh,
  insertRoofDemo,
  sheetToSvg,
  sheetsToPdf,
  SCHEMA_VERSION,
  DEFAULT_SITE_LOCATION,
  SHADOW_BASE_FILL,
  SHADOW_BASE_INK,
  SHADOW_ADDED_FILL,
  SHADOW_HATCH_WEIGHT,
  type SceneModel,
  type Id,
  type MultiPoly,
  type ShadowStudyTime,
} from '../src/core/index';
import { pointInRegion } from '../src/core/geometry/clipPolygon';

const NOON_21_JUNE: ShadowStudyTime = { date: { year: 2026, month: 6, day: 21 }, hour: 12 };

const addSolid = (m: SceneModel, ring: [number, number][], extra: Partial<SceneModel['extrusions'][Id]> = {}): Id => {
  const pid = createPolygonProfile(m, ring, 'P');
  const id = makeId('extrusion');
  m.extrusions[id] = { id, name: 'S', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 3000, ...extra };
  return id;
};

const pts = (mp: MultiPoly) => mp.flatMap((r) => r.outer);
const dot = (a: [number, number], b: [number, number]) => a[0] * b[0] + a[1] * b[1];

const ringArea = (r: [number, number][]) => {
  let a = 0;
  for (let i = 0; i < r.length; i++) {
    const p = r[i];
    const q = r[(i + 1) % r.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
};
const regionArea = (mp: MultiPoly) => mp.reduce((s, r) => s + Math.abs(ringArea(r.outer)) - r.holes.reduce((h, x) => h + Math.abs(ringArea(x)), 0), 0);

/** Centroid of a region set (area weighted, outers only: these test shadows have no holes). */
const centroid = (mp: MultiPoly): [number, number] => {
  let ax = 0;
  let ay = 0;
  let aa = 0;
  for (const r of mp) {
    const o = r.outer;
    for (let i = 0; i < o.length; i++) {
      const p = o[i];
      const q = o[(i + 1) % o.length];
      const c = p[0] * q[1] - q[0] * p[1];
      ax += (p[0] + q[0]) * c;
      ay += (p[1] + q[1]) * c;
      aa += c;
    }
  }
  return [ax / (3 * aa), ay / (3 * aa)];
};

describe('sun position for the site (G21)', () => {
  it('a new project sits in Sydney with plan north as true north', () => {
    const m = emptyModel();
    expect(projectSite(m)).toEqual(DEFAULT_SITE_LOCATION);
    expect(projectTrueNorth(m)).toBe(0);
  });

  it('noon on 21 June in Sydney: the sun is low in the north', () => {
    const sun = sunAt(emptyModel(), NOON_21_JUNE);
    // 90 - (33.87 + 23.44) = 32.7 degrees at solar noon; 12:00 AEST is close to it.
    expect(sun.altitude).toBeGreaterThan(31);
    expect(sun.altitude).toBeLessThan(33.5);
    expect(Math.min(sun.azimuth, 360 - sun.azimuth)).toBeLessThan(10);
  });
});

describe('ground shadows (G21)', () => {
  it('a 3 m box at noon on 21 June in Sydney casts a shadow of height / tan(altitude)', () => {
    const m = emptyModel();
    addSolid(m, [[0, 0], [4000, 0], [4000, 4000], [0, 4000]]);
    const sun = sunAt(m, NOON_21_JUNE);
    const { base, added } = shadowsAt(m, NOON_21_JUNE);
    expect(added).toEqual([]);
    const away = sunPlanDirection(sun).map((v) => -v) as [number, number];
    const footprintReach = Math.max(...([[0, 0], [4000, 0], [4000, 4000], [0, 4000]] as [number, number][]).map((p) => dot(p, away)));
    const reach = Math.max(...pts(base).map((p) => dot(p, away)));
    const expected = 3000 / Math.tan((sun.altitude * Math.PI) / 180);
    expect(expected).toBeGreaterThan(4500); // about 4.7 m: the winter sun is low
    expect(reach - footprintReach).toBeCloseTo(expected, 0);
    // The shadow falls south (plan -Y) of the building.
    expect(Math.min(...pts(base).map((p) => p[1]))).toBeLessThan(-4000);
  });

  it('true north rotates the shadow with it', () => {
    const plain = emptyModel();
    addSolid(plain, [[-2000, -2000], [2000, -2000], [2000, 2000], [-2000, 2000]]);
    const turned = structuredClone(plain);
    expect(setSiteTrueNorth(turned, 90)).toBe(true);
    const sun = { altitude: 40, azimuth: 30 };
    const a = centroid(groundShadows(plain, sun).base);
    const b = centroid(groundShadows(turned, sun).base);
    // True north 90 degrees clockwise of plan up turns everything 90 degrees clockwise: (x, y) -> (y, -x).
    expect(b[0]).toBeCloseTo(a[1], 0);
    expect(b[1]).toBeCloseTo(-a[0], 0);
    expect(Math.hypot(a[0], a[1])).toBeGreaterThan(500);
  });

  it("an L-shaped building's shadow is the L's true outline, not a convex hull", () => {
    const m = emptyModel();
    addSolid(m, [[0, 0], [8000, 0], [8000, 2000], [2000, 2000], [2000, 8000], [0, 8000]]);
    const { base } = groundShadows(m, { altitude: 70, azimuth: 0 });
    expect(base.length).toBeGreaterThan(0);
    // The notch of the L stays in sun.
    const inShadow = (p: [number, number]) => base.some((r) => pointInRegion(p, { outer: r.outer, holes: r.holes }));
    expect(inShadow([6000, 6000])).toBe(false);
    expect(inShadow([1000, 1000])).toBe(true);
    // Area: the L (28 m2) plus its short shadow, far under the hull of the outline.
    const area = regionArea(base);
    expect(area).toBeGreaterThan(28e6);
    expect(area).toBeLessThan(40e6);
  });

  it('a raised solid casts a detached shadow, and the sun below the horizon casts none', () => {
    const m = emptyModel();
    addSolid(m, [[0, 0], [1000, 0], [1000, 1000], [0, 1000]], { baseOffset: 3000, height: 500 });
    const { base } = groundShadows(m, { altitude: 45, azimuth: 0 });
    // Its underside (3 m up) lands 3 m south; its top 3.5 m south.
    const ys = pts(base).map((p) => p[1]);
    expect(Math.max(...ys)).toBeCloseTo(-2000, 0);
    expect(Math.min(...ys)).toBeCloseTo(-3500, 0);
    expect(groundShadows(m, { altitude: 0.2, azimuth: 0 }).base).toEqual([]);
  });

  it('walls and imported models cast too', () => {
    const m = emptyModel();
    m.walls['w1'] = { id: 'w1', name: 'W', baseline: [[0, 0], [6000, 0]], justification: 'center', thickness: 200, height: 2700 };
    const box = {
      positions: new Float32Array([0, 0, 0, 1000, 0, 0, 1000, 1000, 0, 0, 1000, 0, 0, 0, 2000, 1000, 0, 2000, 1000, 1000, 2000, 0, 1000, 2000]),
      indices: new Uint32Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7]),
    };
    m.importedModelDefs['d1'] = { id: 'd1', fileName: 'box.stl', format: 'stl', parts: [{ mesh: encodeMesh(box) }], rev: 'r1' };
    m.importedModels['im1'] = { id: 'im1', name: 'Box', defId: 'd1', position: [20000, 0], rotation: 0 };
    const ids = shadowCasters(m).map((c) => c.id);
    expect(ids).toContain('w1');
    expect(ids).toContain('im1');
    const { base } = groundShadows(m, { altitude: 45, azimuth: 0 });
    // Two separate shadows: the wall's and the imported box's (2 m tall, 2 m south).
    expect(base.length).toBe(2);
    const boxShadow = base.find((r) => r.outer.some((p) => p[0] > 19000))!;
    expect(Math.min(...boxShadow.outer.map((p) => p[1]))).toBeCloseTo(-2000, 0);
  });

  it('a walled house under a hip roof casts one solid shadow, in good time', { retry: 3 }, () => {
    const m = emptyModel();
    const { roofId } = insertRoofDemo(m);
    const casters = shadowCasters(m);
    expect(casters.some((c) => c.id.startsWith(roofId))).toBe(true);
    const t0 = performance.now();
    const withRoof = groundShadows(m, { altitude: 30, azimuth: 0 }).base;
    expect(performance.now() - t0).toBeLessThan(5000);
    const noRoof = structuredClone(m);
    delete noRoof.roofs![roofId];
    const wallsOnly = groundShadows(noRoof, { altitude: 30, azimuth: 0 }).base;
    // The roof closes the walls' outline into one solid shadow. Its eaves sit
    // 2.2 m up, so on the sunny side they cast inside the walls' shadow.
    expect(withRoof.length).toBe(1);
    expect(regionArea(withRoof)).toBeGreaterThan(regionArea(wallsOnly) * 1.1);
    const north = (mp: MultiPoly) => Math.max(...pts(mp).map((p) => p[1]));
    expect(north(withRoof)).toBeCloseTo(north(wallsOnly), 0);
  });

  it('proposed work casts the added shadow beyond the existing shadow', () => {
    const m = emptyModel();
    addSolid(m, [[0, 0], [4000, 0], [4000, 4000], [0, 4000]]);
    addSolid(m, [[10000, 0], [14000, 0], [14000, 4000], [10000, 4000]], { renovation: 'proposed' });
    const { base, added } = groundShadows(m, { altitude: 45, azimuth: 0 });
    expect(base.length).toBe(1);
    expect(added.length).toBe(1);
    expect(Math.min(...added[0].outer.map((p) => p[0]))).toBeGreaterThan(9000);
  });
});

describe('council set and labels (G21)', () => {
  it('labels the council hours as a council reads them', () => {
    expect(shadowHourLabel(9)).toBe('9 am');
    expect(shadowHourLabel(12)).toBe('12 noon');
    expect(shadowHourLabel(15)).toBe('3 pm');
    expect(shadowHourLabel(15.5)).toBe('3:30 pm');
    expect(councilShadowTimes(2026).map(shadowTimeLabel)).toEqual(['21 June 9 am', '21 June 12 noon', '21 June 3 pm']);
  });
});

describe('v100 save fields (G21)', () => {
  it('site, true north and a shadow view survive a save and load', () => {
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(120);
    const m = emptyModel();
    expect(setSiteLocation(m, { lat: -37.81, lon: 144.96 })).toBe(true);
    setSiteTrueNorth(m, 12.5);
    m.views['v1'] = { id: 'v1', name: 'Shadows', kind: 'plan', levelId: 'level-0', scale: 200, shadowStudy: NOON_21_JUNE };
    const back = deserializeModel(serializeModel(m));
    expect(projectSite(back)).toEqual({ lat: -37.81, lon: 144.96, tzOffset: 10 });
    expect(projectTrueNorth(back)).toBe(12.5);
    expect(back.views['v1'].shadowStudy).toEqual(NOON_21_JUNE);
  });

  it('the load drops an unreadable site and a shadow time off a non-plan view', () => {
    const m = emptyModel();
    const raw = JSON.parse(serializeModel(m));
    raw.docSettings.site = { lat: 'north', lon: 0, tzOffset: 0 };
    raw.views['v3'] = { id: 'v3', name: '3D', kind: '3d', scale: 100, shadowStudy: NOON_21_JUNE };
    raw.views['v4'] = { id: 'v4', name: 'P', kind: 'plan', scale: 100, shadowStudy: { date: { year: 2026, month: 13, day: 1 }, hour: 9 } };
    const back = deserializeModel(JSON.stringify(raw));
    expect(back.docSettings.site).toBeUndefined();
    expect(back.views['v3'].shadowStudy).toBeUndefined();
    expect(back.views['v4'].shadowStudy).toBeUndefined();
  });
});

describe('shadow diagram print parity (G21)', () => {
  const model = () => {
    const m = emptyModel();
    addSolid(m, [[0, 0], [4000, 0], [4000, 4000], [0, 4000]]);
    addSolid(m, [[8000, 0], [10000, 0], [10000, 2000], [8000, 2000]], { renovation: 'proposed' });
    m.views['v1'] = { id: 'v1', name: 'Shadows 21 June 12 noon', kind: 'plan', levelId: 'level-0', scale: 100, shadowStudy: NOON_21_JUNE };
    m.sheets['s1'] = {
      id: 's1',
      name: 'Shadows',
      size: 'A1',
      viewports: { vp1: { id: 'vp1', viewId: 'v1', sheetRect: { x: 20, y: 60, w: 700, h: 500 } } },
    };
    return m;
  };
  const rgb = (hex: string, op: 'rg' | 'RG'): string => {
    const n = parseInt(hex.slice(1), 16);
    return `${(((n >> 16) & 255) / 255).toFixed(3)} ${(((n >> 8) & 255) / 255).toFixed(3)} ${((n & 255) / 255).toFixed(3)} ${op}`;
  };
  const count = (s: string, needle: string) => s.split(needle).length - 1;

  it('the core layer holds one fill per shadow region and a hatch per class', () => {
    const m = model();
    const layer = shadowPlanPrint(m, m.views['v1'], 100);
    expect(layer.fills.filter((f) => f.color === SHADOW_BASE_FILL).length).toBe(1);
    expect(layer.fills.filter((f) => f.color === SHADOW_ADDED_FILL).length).toBe(1);
    expect(layer.strokes.length).toBe(2);
    expect(layer.strokes.every((s) => s.weight === SHADOW_HATCH_WEIGHT && s.segments.length > 0)).toBe(true);
    // A plain plan draws no shadows.
    expect(shadowPlanPrint(m, { ...m.views['v1'], shadowStudy: undefined }, 100).fills).toEqual([]);
  });

  it('the drawing frame holds the whole shadow', () => {
    const m = model();
    const withShadow = planContentBounds(m, 'level-0', m.views['v1'])!;
    const plain = planContentBounds(m, 'level-0', { ...m.views['v1'], shadowStudy: undefined })!;
    expect(withShadow.min[1]).toBeLessThan(plain.min[1] - 4000);
  });

  it('SVG and PDF print the same shadow fills and hatch', () => {
    const m = model();
    const svg = sheetToSvg(m, 's1');
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, ['s1']));
    expect(count(svg, `fill="${SHADOW_BASE_FILL}"`)).toBe(1);
    expect(count(svg, `fill="${SHADOW_ADDED_FILL}"`)).toBe(1);
    expect(count(pdf, rgb(SHADOW_BASE_FILL, 'rg'))).toBeGreaterThanOrEqual(1);
    expect(count(pdf, rgb(SHADOW_ADDED_FILL, 'rg'))).toBeGreaterThanOrEqual(1);
    expect(svg).toContain(`stroke="${SHADOW_BASE_INK}" stroke-width="${SHADOW_HATCH_WEIGHT}"`);
    expect(pdf).toContain(rgb(SHADOW_BASE_INK, 'RG'));
  });
});
