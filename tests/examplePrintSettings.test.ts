/**
 * Example St print conventions held as stored settings (v110): the dimension
 * number format and text gap, the page border, a storey's "show in
 * sections", the datum label format and the height plane per view. Every
 * setting is optional and its absence prints today's drawing; each one
 * reaches the SVG, the PDF and the DXF alike.
 */
import './ui/indexedDBStub';
import { beforeEach, describe, it, expect } from 'vitest';
import { useStore } from '@state/store';
import {
  emptyModel,
  createPolygonProfile,
  formatLength,
  annotationPrintSet,
  sheetToSvg,
  sheetsToPdf,
  sheetToDxf,
  buildSectionDrawingContent,
  serializeModel,
  deserializeModel,
  SCHEMA_VERSION,
  DEFAULT_DIM_STYLE_ID,
  LEVEL_0_ID,
  type SceneModel,
  type Id,
  type Annotation,
} from '../src/core/index';
import type { Vec2 } from '../src/core/geometry/vec2';

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const SHEET = 'sheet-p';
const VIEW = 'view-p';

const solid = (m: SceneModel, id: Id, ring: Vec2[], height = 1000): void => {
  m.extrusions[id] = { id, name: id, type: 'extrudeRegion', outerProfileId: createPolygonProfile(m, ring, id), holeProfileIds: [], height, levelId: LEVEL_0_ID };
};

/** A plan sheet with one 9,264 mm dimension. */
const planModel = (): SceneModel => {
  const m = emptyModel();
  solid(m, 'frame', rect(0, 0, 20000, 20000), 50);
  m.views[VIEW] = { id: VIEW, name: 'V', kind: 'plan', levelId: LEVEL_0_ID, scale: 50 };
  m.sheets[SHEET] = { id: SHEET, name: 'Sheet', size: 'A1', viewports: { vp: { id: 'vp', viewId: VIEW, sheetRect: { x: 20, y: 60, w: 700, h: 500 } } } };
  m.annotations.d = { id: 'd', kind: 'dimension', dimType: 'aligned', a: { point: [3000, 3000] }, b: { point: [12264, 3000] }, offset: 500 } as Annotation;
  return m;
};

/** A section sheet through a tall block on a site with a height limit. */
const sectionModel = (): SceneModel => {
  const m = emptyModel();
  solid(m, 'tower', rect(-1000, 4500, 20500, 5500), 12000);
  m.terrains.site = {
    id: 'site',
    name: 'Site',
    boundary: rect(500, 500, 19500, 19500).map(([x, y]): [number, number, number] => [x, y, 0]),
    points: {},
    contours: {},
    regions: {},
    envelope: { maxHeight: 9500 },
  };
  m.sectionLines['line-p'] = { id: 'line-p', name: 'S', a: [-2000, 5000], b: [21000, 5000], side: 1, viewId: VIEW };
  m.views[VIEW] = { id: VIEW, name: 'V', kind: 'section', sectionLineId: 'line-p', scale: 100 };
  m.levels[LEVEL_0_ID].name = 'GROUND FLOOR';
  m.levels.ff = { id: 'ff', name: 'FIRST FLOOR', elevation: 3000 };
  m.docSettings = { ...m.docSettings, datumOffset: 10000 };
  m.sheets[SHEET] = { id: SHEET, name: 'Sheet', size: 'A1', viewports: { vp: { id: 'vp', viewId: VIEW, sheetRect: { x: 20, y: 60, w: 700, h: 500 } } } };
  return m;
};

const svgOf = (m: SceneModel): string => sheetToSvg(m, SHEET);
const pdfOf = (m: SceneModel): string => new TextDecoder('latin1').decode(sheetsToPdf(m, [SHEET]));
const dxfOf = (m: SceneModel): string => sheetToDxf(m, SHEET);
const all = (m: SceneModel): string[] => [svgOf(m), pdfOf(m), dxfOf(m)];

describe('A1: dimension number format', () => {
  it('formats millimetres with a thousands separator', () => {
    expect(formatLength(9264)).toBe('9.26 m');
    expect(formatLength(9264, 'm')).toBe('9.26 m');
    expect(formatLength(9264, 'mm')).toBe('9,264');
    expect(formatLength(5926.4, 'mm')).toBe('5,926');
    expect(formatLength(950, 'mm')).toBe('950');
    expect(formatLength(1234567, 'mm')).toBe('1,234,567');
    expect(formatLength(-1200, 'mm')).toBe('-1,200');
  });

  it('prints the style format in SVG, PDF and DXF; the default prints as today', () => {
    const m = planModel();
    for (const out of all(m)) expect(out).toContain('9.26 m');
    m.dimStyles[DEFAULT_DIM_STYLE_ID].numberFormat = 'mm';
    for (const out of all(m)) {
      expect(out).toContain('9,264');
      expect(out).not.toContain('9.26 m');
    }
  });
});

describe('A17: dimension text gap', () => {
  const textLift = (m: SceneModel): number => {
    const set = annotationPrintSet(m, m.views[VIEW], LEVEL_0_ID);
    const t = set.texts.find((x) => /9/.test(x.text))!;
    // The dimension line runs along y = 3000 + 500 (offset to the left of a→b = +y).
    return Math.abs(t.at[1] - 3500);
  };
  it('lifts the number by the style gap (paper mm); absent = 0.8 of the text height', () => {
    const m = planModel();
    expect(textLift(m)).toBeCloseTo(2.5 * 0.8 * 50, 6);
    m.dimStyles[DEFAULT_DIM_STYLE_ID].textGap = 0.3;
    expect(textLift(m)).toBeCloseTo(0.3 * 50, 6);
  });
});

describe('A15: page border', () => {
  it('prints the 0.4 mm page edge unless the sheet turns it off', () => {
    const m = planModel();
    const svgEdge = /<rect x="0" y="0" width="841" height="594" fill="#ffffff" stroke=/;
    const pdfEdge = /0 0 \S+ \S+ re S/;
    expect(svgOf(m)).toMatch(svgEdge);
    expect(pdfOf(m)).toMatch(pdfEdge);
    const dxfOn = dxfOf(m);
    m.sheets[SHEET].pageBorder = false;
    expect(svgOf(m)).not.toMatch(svgEdge);
    expect(svgOf(m)).toContain('<rect x="0" y="0" width="841" height="594" fill="#ffffff"/>');
    expect(pdfOf(m)).not.toMatch(pdfEdge);
    const dxfOff = dxfOf(m);
    // One closed frame polyline fewer.
    const frames = (s: string) => s.split('\nLWPOLYLINE\n').length;
    expect(frames(dxfOff)).toBe(frames(dxfOn) - 1);
  });
});

describe('B1: a storey hidden in sections', () => {
  it('drops its datum from the section content and from every print', () => {
    const m = sectionModel();
    m.levels.ahd = { id: 'ahd', name: 'AHD', elevation: 1500 };
    const content = () => buildSectionDrawingContent(m, m.sectionLines['line-p'])!;
    expect(content().levels.map((l) => l.name)).toContain('AHD');
    for (const out of all(m)) expect(out).toContain('AHD');
    m.levels.ahd.showInSections = false;
    expect(content().levels.map((l) => l.name)).not.toContain('AHD');
    for (const out of all(m)) {
      expect(out).not.toContain('AHD');
      expect(out).toContain('FIRST FLOOR');
    }
  });

  it('leaves an elevation ground line and frame as if the hidden lowest storey did not exist', () => {
    const elevationOf = (withAhd: boolean) => {
      const m = emptyModel();
      solid(m, 'box', rect(0, 0, 10000, 5000), 6000);
      if (withAhd) m.levels.ahd = { id: 'ahd', name: 'AHD', elevation: -23000, showInSections: false };
      m.sectionLines.el = { id: 'el', name: 'E', a: [-1000, -2000], b: [11000, -2000], side: 1, marker: 'elevation', viewId: 'view-e' };
      m.views['view-e'] = { id: 'view-e', name: 'E', kind: 'section', sectionLineId: 'el', scale: 100 };
      return buildSectionDrawingContent(m, m.sectionLines.el)!;
    };
    const without = elevationOf(false);
    const hidden = elevationOf(true);
    expect(hidden.levels).toEqual(without.levels);
    expect(hidden.ground).toEqual(without.ground);
    expect(hidden.ground!.segments[0][0][1]).toBe(0);
    expect(hidden.bounds).toEqual(without.bounds);
  });
});

describe('B3: datum label format', () => {
  it('prints "FIRST FLOOR RL 13.000" by default and "RL 13,000 / FIRST FLOOR" when set', () => {
    const m = sectionModel();
    for (const out of all(m)) expect(out).toContain('FIRST FLOOR RL 13.000');
    m.docSettings = { ...m.docSettings, datumLabel: 'rl-name' };
    for (const out of all(m)) {
      expect(out).toContain('RL 13,000 / FIRST FLOOR');
      expect(out).not.toContain('FIRST FLOOR RL');
    }
  });
});

describe('B4: height plane per view', () => {
  it('prints red and dashed by default, in the view pen and line type when set, and not at all when off', () => {
    const m = sectionModel();
    for (const out of all(m)) expect(out).toContain('HEIGHT PLANE 9.5 m');
    const content = () => buildSectionDrawingContent(m, m.sectionLines['line-p'])!;
    const plane = () => content().envelope!.lines.find((l) => l.color !== '#4d7c0f')!;
    expect(plane().color).toBe('#b91c1c');
    expect(plane().dash).toEqual([4, 1.5]);

    m.pens.blue = { id: 'blue', name: 'Blue', color: '#1d4ed8', weight: 0.25 };
    m.lineTypes.solidish = { id: 'solidish', name: 'Solid', segments: [], scale: 'paper', round: 0 };
    const dxfRed = dxfOf(m);
    m.views[VIEW].heightPlane = { penId: 'blue' };
    expect(plane()).toMatchObject({ color: '#1d4ed8', weight: 0.25, dash: [4, 1.5] });
    expect(svgOf(m)).toContain('#1d4ed8');
    expect(pdfOf(m)).toContain('0.114 0.306 0.847 RG');
    expect(dxfOf(m)).not.toBe(dxfRed);
    m.views[VIEW].heightPlane = { penId: 'blue', lineTypeId: 'solidish' };
    expect(plane().dash).toBeNull();

    m.views[VIEW].heightPlane = { show: false };
    expect(content().envelope).toBeUndefined();
    for (const out of all(m)) expect(out).not.toContain('HEIGHT PLANE');
  });
});

describe('v110 load', () => {
  it('bumps the schema and keeps a v104 file printing as before', () => {
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(120);
    const raw = JSON.parse(serializeModel(sectionModel()));
    raw.version = 104;
    const back = deserializeModel(JSON.stringify(raw));
    expect(back.version).toBe(SCHEMA_VERSION);
    // Nothing is written into an old file: every v110 setting stays absent, so it prints the defaults above.
    expect(JSON.stringify(back)).not.toMatch(/numberFormat|textGap|pageBorder|showInSections|datumLabel|heightPlane/);
    raw.version = 105;
    expect(all(back)).toEqual(all(deserializeModel(JSON.stringify(raw))));
  });

  it('drops values that do not read and keeps those that do', () => {
    const m = sectionModel();
    const raw = JSON.parse(serializeModel(m));
    raw.dimStyles[DEFAULT_DIM_STYLE_ID].numberFormat = 'feet';
    raw.dimStyles[DEFAULT_DIM_STYLE_ID].textGap = -1;
    raw.levels.ff.showInSections = 'no';
    raw.levels[LEVEL_0_ID].showInSections = false;
    raw.sheets[SHEET].pageBorder = 0;
    raw.docSettings.datumLabel = 'sideways';
    raw.views[VIEW].heightPlane = { show: 'nope', penId: 'gone', lineTypeId: 'gone' };
    const back = deserializeModel(JSON.stringify(raw));
    expect(back.dimStyles[DEFAULT_DIM_STYLE_ID].numberFormat).toBeUndefined();
    expect(back.dimStyles[DEFAULT_DIM_STYLE_ID].textGap).toBeUndefined();
    expect(back.levels.ff.showInSections).toBeUndefined();
    expect(back.levels[LEVEL_0_ID].showInSections).toBe(false);
    expect(back.sheets[SHEET].pageBorder).toBeUndefined();
    expect(back.docSettings?.datumLabel).toBeUndefined();
    expect(back.views[VIEW].heightPlane).toBeUndefined();

    raw.dimStyles[DEFAULT_DIM_STYLE_ID].numberFormat = 'mm';
    raw.dimStyles[DEFAULT_DIM_STYLE_ID].textGap = 0.3;
    raw.sheets[SHEET].pageBorder = false;
    raw.docSettings.datumLabel = 'rl-name';
    raw.pens = { ...raw.pens, blue: { id: 'blue', name: 'Blue', color: '#1d4ed8', weight: 0.25 } };
    raw.views[VIEW].heightPlane = { show: false, penId: 'blue' };
    raw.views.plan = { id: 'plan', name: 'P', kind: 'plan', levelId: LEVEL_0_ID, scale: 100, heightPlane: { show: false } };
    const ok = deserializeModel(JSON.stringify(raw));
    expect(ok.dimStyles[DEFAULT_DIM_STYLE_ID]).toMatchObject({ numberFormat: 'mm', textGap: 0.3 });
    expect(ok.sheets[SHEET].pageBorder).toBe(false);
    expect(ok.docSettings?.datumLabel).toBe('rl-name');
    expect(ok.views[VIEW].heightPlane).toEqual({ show: false, penId: 'blue' });
    expect(ok.views.plan.heightPlane).toBeUndefined();
  });
});

describe('store: the v110 settings edit as one undo step each', () => {
  const s = () => useStore.getState();
  beforeEach(() => {
    s().loadJson(serializeModel(sectionModel()));
  });

  it('turns the page border off and on', () => {
    s().setSheetPageBorder(SHEET, false);
    expect(s().model.sheets[SHEET].pageBorder).toBe(false);
    s().undo();
    expect(s().model.sheets[SHEET].pageBorder).toBeUndefined();
    s().setSheetPageBorder(SHEET, false);
    s().setSheetPageBorder(SHEET, true);
    expect(s().model.sheets[SHEET].pageBorder).toBeUndefined();
  });

  it('sets the datum label format', () => {
    s().setDatumLabel('rl-name');
    expect(s().model.docSettings.datumLabel).toBe('rl-name');
    s().setDatumLabel('name-rl');
    expect(s().model.docSettings.datumLabel).toBeUndefined();
  });

  it('hides a storey in sections', () => {
    s().setLevelViewRange('ff', { showInSections: false });
    expect(s().model.levels.ff.showInSections).toBe(false);
    s().setLevelViewRange('ff', { showInSections: true });
    expect(s().model.levels.ff.showInSections).toBeUndefined();
  });

  it('keeps a hidden storey hidden through a Levels window Apply and a storey height edit', () => {
    s().setLevelViewRange('ff', { showInSections: false });
    const draft = Object.values(s().model.levels).map((l) => ({ ...l, ...(l.id === LEVEL_0_ID ? { name: 'LEVEL 0' } : {}) }));
    delete (draft.find((l) => l.id === 'ff') as { showInSections?: boolean }).showInSections; // a stale draft copy
    s().applyLevels(draft);
    expect(s().model.levels[LEVEL_0_ID].name).toBe('LEVEL 0');
    expect(s().model.levels.ff.showInSections).toBe(false);
    s().setLevelHeight(LEVEL_0_ID, 3000);
    expect(s().model.levels.ff.elevation).toBe(3000);
    expect(s().model.levels.ff.showInSections).toBe(false);
  });
});
