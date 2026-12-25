/**
 * What a drawing set prints: lines beyond a section stop at the ground it cuts, notes at 1:1 state no scale,
 * the plain title strip of a new sheet stands inside the margin with the sheet's revision and date, and a cut takes the
 * heavy pen at 1:50 and larger.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DIM_STYLE_ID,
  DEFAULT_MASTER_MARGIN,
  PAPER_SIZES_MM,
  assembleSectionDrawing,
  buildSectionScene,
  createOpening,
  createPolygonProfile,
  createWall,
  drawingTitleLine,
  emptyModel,
  sectionSegmentsShown,
  sheetToSvg,
  type SceneModel,
  type SectionLine,
} from '@core/index';
import { aboveGround, regionAboveGround, sectionEarth } from '../src/core/view/underGround';
import { setItemDrawingScale } from '../src/core/doc/ops';
import { scheduleDrawingPrintSet } from '../src/core/export/annoPrint';
import { cutLineWeight } from '../src/core/export/planPrint';
import { plainTitleStripLines, titleStripRect } from '../src/core/layout/drawings';
import { projectScheduleData, scheduleDrawingRect } from '../src/core/schedule/project';
import type { Vec2 } from '../src/core/geometry/vec2';
import { useStore } from '@state/store';

const slope: Vec2[] = [[0, 0], [10000, 1000]];
const post = (h: number, from = -5000, to = 3000): [Vec2, Vec2] => [[h, from], [h, to]];
const ring = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

describe('lines beyond a section stop at its ground line', () => {
  const earth = sectionEarth([{ chains: [slope], earth: true }]);

  it('a post is drawn from the ground up, wherever it stands on the slope', () => {
    for (const h of [10, 2500, 9990]) {
      const [s, ...rest] = aboveGround([post(h)], earth);
      expect(rest).toEqual([]);
      expect(Math.min(s[0][1], s[1][1])).toBeCloseTo(h / 10, 6);
      expect(Math.max(s[0][1], s[1][1])).toBe(3000);
    }
  });

  it('keeps lines over the ground and beside the terrain whole, and drops those under it', () => {
    const over: [Vec2, Vec2] = [[0, 1200], [10000, 1200]];
    const beside = post(12000);
    expect(aboveGround([over, beside, post(5000, -4000, 400)], earth)).toEqual([over, beside]);
  });

  it('a line through a rise comes out on both sides', () => {
    const hill = sectionEarth([{ chains: [[[0, 0], [5000, 1000], [10000, 0]]], earth: true }]);
    const out = aboveGround([[[0, 500], [10000, 500]]], hill);
    expect(out.map((s) => s.map((p) => Math.round(p[0])))).toEqual([[0, 2500], [7500, 10000]]);
  });

  it('a basement the plane goes through stays open', () => {
    const cellar = sectionEarth([{ chains: [slope], earth: true, groundClip: [{ outer: ring(2000, -3000, 4000, 9000), holes: [] }] }]);
    expect(aboveGround([post(3000)], cellar)[0].map((p) => p[1]).sort((a, b) => a - b)).toEqual([-3000, 3000].map((v) => expect.closeTo(v, 3)));
    expect(Math.min(...aboveGround([post(5000)], cellar)[0].map((p) => p[1]))).toBeCloseTo(500, 3);
  });

  it('only a terrain with ground fill hides anything', () => {
    expect(sectionEarth([{ chains: [slope] }])).toBeNull();
    expect(sectionEarth([{ chains: [slope], earth: true, open: true }])).toBeNull();
    const lines = [post(3000)];
    expect(aboveGround(lines, null)).toBe(lines);
  });

  it('glass is tinted over the ground only', () => {
    const pane = regionAboveGround([{ outer: ring(1000, -500, 2000, 2000), holes: [] }], earth);
    expect(Math.min(...pane.flatMap((p) => p.outer.map((q) => q[1])))).toBeCloseTo(100, 3);
  });

  const site = (): SceneModel => {
    const m = emptyModel();
    m.terrains.t1 = { id: 't1', name: 'Ground', boundary: [[0, 0, 0], [10000, 0, 1000], [10000, 10000, 1000], [0, 10000, 0]], points: {}, contours: {}, regions: {} };
    return m;
  };
  it('a section that hides them cuts them, one without the setting and an elevation do not', () => {
    const m = site();
    const section = { id: 'sl', name: 'S', a: [-1000, 5000], b: [11000, 5000], side: 1, viewId: 'v', belowGround: 'hidden' } as unknown as SectionLine;
    const scene = buildSectionScene(m, section);
    const h = (scene.bounds!.hMin + scene.bounds!.hMax) / 2;
    const beyond = new Float32Array([h, -5000, h, 3000]);
    const drawn = assembleSectionDrawing(scene, m, beyond)!.beyond;
    expect(drawn).toEqual(sectionSegmentsShown([[[h, -5000], [h, 3000]]], scene));
    expect(Math.min(...drawn.flat().map((p) => p[1]))).toBeCloseTo(500, 0);
    const saved = buildSectionScene(m, { ...section, belowGround: undefined });
    expect(assembleSectionDrawing(saved, m, beyond)!.beyond.flat().map((p) => p[1])).toEqual([-5000, 3000]);
    const elevation = { ...section, belowGround: undefined, a: [-1000, -2000], b: [11000, -2000], marker: 'elevation' } as unknown as SectionLine;
    const front = buildSectionScene(m, elevation);
    expect(assembleSectionDrawing(front, m, beyond)!.beyond.flat().map((p) => p[1])).toEqual([-5000, 3000]);
  });
});

describe('titles and the plain title strip', () => {
  const sheet = (): SceneModel => {
    const m = emptyModel();
    m.sheets.s1 = { id: 's1', name: 'Notes', number: 'A001', size: 'A1', viewports: {}, titleStrip: 'margin', titleBlock: { project: 'Example House', revision: 'A', date: '14.12.2026' } };
    m.sheetOrder = ['s1'];
    return m;
  };

  it('a page of writing at 1:1 states no scale; a full-size detail does, with dimensions or without', () => {
    const m = sheet();
    const vp = { id: 'vp', viewId: '', itemId: 'notes', number: '1', title: 'Notes', scale: 1, sheetRect: { x: 20, y: 60, w: 400, h: 300 } };
    m.sheets.s1.viewports.vp = vp;
    const page = { name: 'Notes', model: emptyModel(), underlays: [] };
    const boxProfileId = createPolygonProfile(page.model, ring(0, 0, 100, 10), 'Box of the note');
    page.model.annotations.n = { id: 'n', kind: 'text', text: 'A note', boxProfileId } as never;
    const line = (p = vp) => drawingTitleLine(m, m.sheets.s1, p, { notes: page }, ' - ', 'A1');
    expect(line()).toBe('1 - Notes');
    expect(line({ ...vp, scale: 5 })).toBe('1 - Notes - 1:5 @ A1');
    const full = '1 - Notes - 1:1 @ A1';
    page.model.annotations.d = { id: 'd', kind: 'dimension' } as never;
    expect(line()).toBe(full);
    delete page.model.annotations.d;
    expect(line()).toBe('1 - Notes');
    createPolygonProfile(page.model, ring(0, 20, 60, 55), 'Door stop');
    expect(line()).toBe(full);
  });

  it("the strip prints the sheet's own revision and date, and an issue's before them", () => {
    const m = sheet();
    const last = (issue?: { revision?: string; revisionDate?: string }) => plainTitleStripLines(m, m.sheets.s1, issue).at(-1)!.text;
    expect(last()).toBe('Rev A   14.12.2026');
    expect(last({ revision: 'C', revisionDate: '2027-01-05' })).toBe('Rev C   2027-01-05');
    expect(last({ revision: 'C' })).toBe('Rev C   14.12.2026');
  });

  it('the strip says who drew the sheet and from what on a line of its own, inside its height', () => {
    const m = sheet();
    const tb = m.sheets.s1.titleBlock!;
    const before = plainTitleStripLines(m, m.sheets.s1);
    Object.assign(tb, { address: '1 Example Road', source: 'survey of 2009' });
    const lines = plainTitleStripLines(m, m.sheets.s1);
    expect(lines.map((l) => l.text).slice(-2)).toEqual(['Rev A   14.12.2026', 'Source: survey of 2009']);
    expect(Math.max(...lines.map((l) => l.y))).toBeLessThan(30 - 1);
    tb.drawnBy = 'A. Person';
    expect(plainTitleStripLines(m, m.sheets.s1).at(-1)!.text).toBe('Drawn by A. Person   Source: survey of 2009');
    m.sheets.s1.titleBlock = { project: 'Example House', revision: 'A', date: '14.12.2026' };
    expect(plainTitleStripLines(m, m.sheets.s1)).toEqual(before);
  });

  it('a sheet made before keeps its strip: in the corner, 36 mm high, a line each and the revision of an issue only', () => {
    const m = sheet();
    const s = m.sheets.s1;
    delete s.titleStrip;
    expect(titleStripRect(PAPER_SIZES_MM.A1, s)).toEqual({ x: 841 - 180, y: 0, w: 180, h: 36 });
    expect(plainTitleStripLines(m, s)).toEqual([
      { text: 'A001  Notes', y: 8, size: 6, heading: true },
      { text: 'Example House', y: 15, size: 4.5, heading: false },
      { text: '14.12.2026', y: 21, size: 4.5, heading: false },
    ]);
    expect(plainTitleStripLines(m, s, { revision: 'C', revisionDate: '2027-01-05' }).map((l) => l.text).slice(2)).toEqual(['Rev C', '14.12.2026']);
    Object.assign(s.titleBlock!, { address: '1 Example Road', source: 'survey of 2009' });
    const lines = plainTitleStripLines(m, s, { revision: 'C' });
    expect(lines).toHaveLength(6);
    expect(Math.max(...lines.map((l) => l.y))).toBeLessThan(36 - 1);
  });

  it('a new sheet has its strip inside the margin', () => {
    const s = () => useStore.getState();
    const id = s().addSheet('A3');
    expect(s().model.sheets[id].titleStrip).toBe('margin');
  });

  it('the strip stands inside the printable margin on every paper size', () => {
    for (const page of Object.values(PAPER_SIZES_MM)) {
      const r = titleStripRect(page, { titleStrip: 'margin' });
      expect(r.x).toBeGreaterThanOrEqual(DEFAULT_MASTER_MARGIN);
      expect(r.x + r.w).toBe(page.width - DEFAULT_MASTER_MARGIN);
      expect(r.y).toBe(DEFAULT_MASTER_MARGIN);
    }
    const { width, height } = PAPER_SIZES_MM.A1;
    expect(sheetToSvg(sheet(), 's1')).toContain(`<rect x="${width - 190}" y="${height - 40}" width="180" height="30"`);
  });

  it('a cut takes the heavy pen at 1:50 and larger', () => {
    expect([20, 50, 100, 200].map(cutLineWeight)).toEqual([0.5, 0.5, 0.35, 0.35]);
  });
});

describe('schedules on a sheet', () => {
  const planted = (): SceneModel => {
    const m = emptyModel();
    for (const [id, height] of [['a', 17500], ['b', 900]] as const)
      (m.plants ??= {})[id] = { id, speciesId: 'acer-nigrum', form: 'tree', position: [0, 0], height, spread: 1200 } as never;
    (m.schedules ??= {}).trees = {
      id: 'trees',
      name: 'Trees',
      definition: { sources: ['plant'], conditions: [], match: 'all', columns: ['height', 'spread'] },
    };
    m.sheets.s = { id: 's', name: 'Schedules', number: 'A601', size: 'A1', viewports: {} };
    m.sheets.s.viewports.vp = { id: 'vp', viewId: '', scheduleId: 'trees', number: '1', sheetRect: { x: 30, y: 100, w: 50, h: 300 } };
    return m;
  };

  it('writes lengths of a thousand and more as the dimensions of the project do', () => {
    const m = planted();
    const heights = (): string[] => projectScheduleData(m, m.schedules!.trees).rows.map((r) => r[0]).sort();
    expect(heights()).toEqual(['17500', '900']);
    m.dimStyles = { [DEFAULT_DIM_STYLE_ID]: { ...Object.values(emptyModel().dimStyles ?? {})[0], id: DEFAULT_DIM_STYLE_ID, numberFormat: 'mm' } as never };
    expect(heights()).toEqual(['17,500', '900']);
    m.schedules!.trees.definition!.groupBy = 'height';
    expect(heights().filter((h) => h.includes(': '))).toEqual(['Height: 17,500', 'Height: 900']);
  });

  it("a drawing's scale sizes the table from its top left corner, text and spacing alike", () => {
    const m = planted();
    const vp = m.sheets.s.viewports.vp;
    const [r, set] = [scheduleDrawingRect(m, vp), scheduleDrawingPrintSet(m, vp)!];
    expect(setItemDrawingScale(m, 's', 'vp', 0.5)).toBe(true);
    const [r2, set2] = [scheduleDrawingRect(m, m.sheets.s.viewports.vp), scheduleDrawingPrintSet(m, m.sheets.s.viewports.vp)!];
    expect([r2.w, r2.h]).toEqual([r.w * 2, r.h * 2]);
    expect([r2.x, r2.y + r2.h]).toEqual([r.x, r.y + r.h]);
    const top = r.y + r.h;
    set.texts.forEach((t, i) => {
      const u = set2.texts[i];
      expect(u.height).toBeCloseTo(2 * t.height, 6);
      expect(u.at[0] - r.x).toBeCloseTo(2 * (t.at[0] - r.x), 6);
      expect(top - u.at[1]).toBeCloseTo(2 * (top - t.at[1]), 6);
    });
  });
});

describe('line order and dashes', () => {
  it('a cut outline prints after the lines beyond it', () => {
    const m = emptyModel();
    const ringOf = (y0: number, y1: number): string => createPolygonProfile(m, ring(0, y0, 1000, y1), 'P');
    for (const [id, y0, y1] of [['cut', 0, 1000], ['back', 3000, 4000]] as const)
      m.extrusions[id] = { id, name: id, type: 'extrudeRegion', outerProfileId: ringOf(y0, y1), holeProfileIds: [], height: id === 'cut' ? 1000 : 2000 };
    m.sectionLines.sl = { id: 'sl', name: 'S', a: [-500, 500], b: [1500, 500], side: 1, viewId: 'v' } as SectionLine;
    m.views.v = { id: 'v', name: 'S', kind: 'section', scale: 50, sectionLineId: 'sl' };
    m.sheets.s = { id: 's', name: 'A', size: 'A3', viewports: { vp: { id: 'vp', viewId: 'v', sheetRect: { x: 20, y: 60, w: 300, h: 200 } } } };
    const scene = buildSectionScene(m, m.sectionLines.sl);
    const svg = sheetToSvg(m, 's', {}, { v: new Float32Array([0, 0, 0, 2000]) });
    expect(scene.cuts).toHaveLength(1);
    const cut = svg.indexOf('stroke-width="0.5"');
    const beyond = svg.indexOf('stroke-width="0.18"');
    expect(beyond).toBeGreaterThan(0);
    expect(cut).toBeGreaterThan(beyond);
  });

  it('a door swing prints as one dashed run, however many points its arc has', () => {
    const m = emptyModel();
    const wallId = createWall(m, [[0, 0], [4000, 0]], 'W');
    createOpening(m, { wallId, segIndex: 0, distance: 1000, width: 920, kind: 'door' });
    m.views.p = { id: 'p', name: 'Plan', kind: 'plan', scale: 50 } as never;
    m.sheets.s = { id: 's', name: 'A', size: 'A3', viewports: { vp: { id: 'vp', viewId: 'p', sheetRect: { x: 20, y: 60, w: 300, h: 200 } } } };
    const swing = /stroke-dasharray="2\.2 1\.4"><path d="([^"]+)"/.exec(sheetToSvg(m, 's'))![1];
    expect(swing.match(/M/g)).toHaveLength(1);
    expect(swing.match(/L/g)!.length).toBeGreaterThan(4);
  });
});
