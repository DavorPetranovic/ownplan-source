/**
 * Sheets and print (gaps G19, G20, G31): section and elevation markers print
 * on plans with the sheet reference of the drawing they drive; scale bars and
 * north points are per-drawing marks every renderer draws from one core
 * source, the north point turned to the project's true north (v91); PDF page
 * text prints the WinAnsi code page (m², °, ±, Ø, –), and the outline nests
 * each sheet's drawings under it.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  sheetToSvg,
  sheetsToPdf,
  pdfPageOf,
  assemblePdf,
  serializeModel,
  deserializeModel,
  planContentBounds,
  planPlacementOrigin,
  SCHEMA_VERSION,

  type SceneModel,
  type TextAnno,
} from '../src/core/index';
import { pdfWinAnsi, unprintableChars, pdfTextString } from '../src/core/export/pdfText';
import { annotationPrintSet } from '../src/core/export/annoPrint';
import {
  drawingMarks,
  drawingShowsNorthPoint,
  drawingShowsScaleBar,
  northPointMarks,
  scaleBarLabel,
  scaleBarLength,
  scaleBarMarks,
} from '../src/core/layout/drawingMarks';
import { placedDrawingRef, viewRefLabel } from '../src/core/layout/drawingRefs';
import { normalizeTrueNorth, projectTrueNorth, trueNorthVector } from '../src/core/doc/trueNorth';
import { setDrawingMark, setTrueNorth } from '../src/core/doc/ops';
import { sectionMarkerGlyph, SECTION_MARKER_MM } from '../src/core/view/elevations';

type Vec2 = [number, number];

const room = (m: SceneModel, w = 6000, d = 4000): void => {
  const pts: Vec2[] = [
    [0, 0],
    [w, 0],
    [w, d],
    [0, d],
  ];
  pts.forEach((p, i) => {
    const id = `wall-${i}`;
    m.walls[id] = { id, name: 'W', baseline: [p, pts[(i + 1) % 4]], justification: 'center', thickness: 200, height: 2700 };
  });
};

/** A model with a walled room, a ground plan view on sheet A-101 and a section S-01 through it. */
const project = (): SceneModel => {
  const m = emptyModel();
  room(m);
  m.views.plan = { id: 'plan', name: 'Ground floor', kind: 'plan', levelId: 'level-0', scale: 100 };
  m.views.sec = { id: 'sec', name: 'Section S-01', kind: 'section', scale: 50, sectionLineId: 'sl1' };
  m.sectionLines.sl1 = { id: 'sl1', name: 'S-01', a: [-1000, 2000], b: [7000, 2000], side: 1, viewId: 'sec' };
  m.sheets.s1 = { id: 's1', name: 'Plans', size: 'A1', number: 'A-101', viewports: { p: { id: 'p', viewId: 'plan', number: '1', sheetRect: { x: 20, y: 60, w: 500, h: 350 } } } };
  m.sheetOrder = ['s1'];
  return m;
};

/** Place the section as drawing 2 on sheet A-201. */
const placeSection = (m: SceneModel): void => {
  m.sheets.s2 = {
    id: 's2',
    name: 'Sections',
    size: 'A1',
    number: 'A-201',
    viewports: {
      x: { id: 'x', viewId: 'plan', number: '1', sheetRect: { x: 20, y: 60, w: 200, h: 100 } },
      y: { id: 'y', viewId: 'sec', number: '2', sheetRect: { x: 300, y: 60, w: 400, h: 200 } },
    },
  };
  m.sheetOrder = ['s1', 's2'];
};

const pdfString = (bytes: Uint8Array): string => Buffer.from(bytes).toString('latin1');

describe('G31: PDF text prints the WinAnsi code page', () => {
  it('writes m², °, ±, Ø and the en dash as single WinAnsi bytes', () => {
    const out = pdfWinAnsi('m² 45° ±5 Ø90 1–2');
    expect([...out].every((c) => c.charCodeAt(0) < 256)).toBe(true);
    expect(out).toBe(`m² 45° ±5 Ø90 1\u00962`);
  });

  it('spells common marks outside the code page and drops the rest', () => {
    expect(pdfWinAnsi('a ≤ b ≥ c − d')).toBe('a <= b >= c - d');
    expect(pdfWinAnsi('Łódź')).toBe('ód');
    expect(unprintableChars('m² é ≤ Ł Ω Ω')).toEqual(['Ł', 'Ω']);
  });

  it('keeps ASCII text strings literal and writes others as UTF-16BE hex', () => {
    expect(pdfTextString('DA-101 Site plan')).toBe('(DA-101 Site plan)');
    expect(pdfTextString('a (b)')).toBe('(a \\(b\\))');
    expect(pdfTextString('Façade')).toBe('<FEFF0046006100E7006100640065>');
  });

  it('declares WinAnsiEncoding and prints a text note with ² and ° in its own bytes', () => {
    const m = project();
    m.annotations.t = { id: 't', kind: 'text', text: 'Deck 12 m² at 30°', position: [3000, 2000] } as TextAnno;
    const pdf = pdfString(sheetsToPdf(m, ['s1']));
    expect(pdf).toContain('/BaseFont /Helvetica /Encoding /WinAnsiEncoding');
    expect(pdf).toContain('(Deck 12 m² at 30°) Tj');
    // SVG keeps the Unicode text as it always has.
    expect(sheetToSvg(m, 's1')).toContain('>Deck 12 m² at 30°</text>');
  });

  it('keeps every xref offset on its object with high bytes in the file', () => {
    const m = project();
    m.annotations.t = { id: 't', kind: 'text', text: '±5 Ø90 – ok', position: [3000, 2000] } as TextAnno;
    const pdf = pdfString(sheetsToPdf(m, ['s1']));
    expect(pdf).toContain('(±5 Ø90 \u0096 ok) Tj');
    const xrefAt = pdf.lastIndexOf('\nxref\n') + 1;
    const count = Number(/^xref\n0 (\d+)\n/.exec(pdf.slice(xrefAt))![1]);
    const rows = pdf.slice(xrefAt).split('\n').slice(2, 2 + count);
    let used = 0;
    rows.forEach((r, n) => {
      if (!/ n $/.test(r)) return;
      used++;
      const off = Number(r.slice(0, 10));
      expect(pdf.slice(off, off + 20)).toMatch(new RegExp(`^${n} 0 obj\\n`));
    });
    expect(used).toBeGreaterThan(3);
    expect(Number(/startxref\n(\d+)/.exec(pdf)![1])).toBe(xrefAt);
  });

  it('nests each sheet’s drawings under its bookmark, each zooming to its frame', () => {
    const m = project();
    placeSection(m);
    const pdf = pdfString(sheetsToPdf(m, ['s1', 's2']));
    // Two sheets and three drawings, all open.
    expect(pdf).toMatch(/\/Type \/Outlines \/First \d+ 0 R \/Last \d+ 0 R \/Count 5 >>/);
    const sheetEntry = /(\d+) 0 obj\n<< \/Title \(A-201 Sections\) [^\n]*\/First (\d+) 0 R \/Last (\d+) 0 R \/Count 2 /.exec(pdf)!;
    expect(sheetEntry).not.toBeNull();
    expect(pdf).toMatch(new RegExp(`<< /Title \\(2 Section S-01\\) /Parent ${sheetEntry[1]} 0 R /Prev \\d+ 0 R /Dest \\[\\d+ 0 R /FitR 850\\.39 170\\.08 `));
    expect(pdf).toContain('/Title (1 Ground floor)');
  });

  it('orders a sheet’s drawing bookmarks by drawing number, whatever the insertion order (review fix)', () => {
    const m = project();
    placeSection(m);
    const vps = m.sheets.s2.viewports;
    // Drawing 10 inserted first, then 2: the outline reads 2, then 10.
    m.sheets.s2.viewports = { y: { ...vps.y, number: '10' }, x: { ...vps.x, number: '2' } };
    const page = pdfPageOf(m, m.sheets.s2);
    expect(page.drawings!.map((d) => d.title)).toEqual(['2 Ground floor', '10 Section S-01']);
    const pdf = pdfString(sheetsToPdf(m, ['s2']));
    expect(pdf.indexOf('/Title (2 Ground floor)')).toBeLessThan(pdf.indexOf('/Title (10 Section S-01)'));
  });

  it('prints DXF underlay text with dashes, quotes, euro and bullet once encoded (review fix)', () => {
    const m = emptyModel();
    const item = emptyModel();
    item.annotations.t = { id: 't', kind: 'text', text: 'anchor', position: [0, 0] } as TextAnno;
    const label = 'RL 23.01 – FFL “x” €5 •';
    const items = {
      d1: {
        name: 'Survey',
        model: item,
        underlays: [
          {
            lines: [{ color: '#000000', points: [[0, 0], [5000, 0]] as Vec2[] }],
            texts: [{ text: label, at: [1000, 1000] as Vec2, height: 250, rotation: 0, color: '#000000', anchorX: 'left' as const, anchorY: 'bottom' as const }],
          },
        ],
      },
    };
    m.sheets.s9 = { id: 's9', name: 'Survey', size: 'A3', number: 'A-001', viewports: { v: { id: 'v', viewId: '', itemId: 'd1', number: '1', scale: 100, sheetRect: { x: 20, y: 20, w: 200, h: 150 } } } };
    m.sheetOrder = ['s9'];
    const content = pdfPageOf(m, m.sheets.s9, undefined, undefined, { items }).content;
    expect(content).toContain(`(${pdfWinAnsi(label)}) Tj`);
    expect(content).toContain('(RL 23.01 \u0096 FFL \u0093x\u0094 \u00805 \u0095) Tj');
  });

  it('writes a non-ASCII bookmark as a UTF-16 string', () => {
    const bytes = assemblePdf([{ width: 100, height: 100, label: 'A', bookmark: 'Façade', drawings: [{ title: '1 Élévation', rect: { x: 0, y: 0, w: 10, h: 10 } }], content: '' }]);
    const pdf = pdfString(bytes);
    expect(pdf).toContain('/Title <FEFF0046006100E7006100640065>');
    expect(pdf).toContain('/Title <FEFF0031002000C9006C00E90076006100740069006F006E>');
  });
});

describe('G20: scale bar', () => {
  it('picks the longest 1-2-5 length that fits 50 mm of paper', () => {
    expect(scaleBarLength(100)).toBe(5000);
    expect(scaleBarLength(20)).toBe(1000);
    expect(scaleBarLength(50)).toBe(2000);
    expect(scaleBarLength(200)).toBe(10000);
    expect(scaleBarLength(500)).toBe(20000);
    expect(scaleBarLabel(5000)).toBe('5 m');
    expect(scaleBarLabel(2500)).toBe('2.5 m');
    expect(scaleBarLabel(500)).toBe('500 mm');
  });

  it('draws the bar to the drawing scale: 5 m at 1:100 is 50 mm of paper', () => {
    const bar = scaleBarMarks([10, 100], 100);
    const xs = bar.lines.flatMap((l) => [l.a[0], l.b[0]]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(50, 6);
    expect(bar.texts.map((t) => t.text)).toEqual(['0', '2.5 m', '5 m']);
    expect(bar.fills).toHaveLength(2);
    const half = scaleBarMarks([10, 100], 50);
    const hx = half.lines.flatMap((l) => [l.a[0], l.b[0]]);
    expect(Math.max(...hx) - Math.min(...hx)).toBeCloseTo(40, 6); // 2 m at 1:50
  });

  it('shows on plan drawings by default, not on sections, and each drawing can switch it', () => {
    const m = project();
    placeSection(m);
    const plan = m.sheets.s1.viewports.p;
    const sec = m.sheets.s2.viewports.y;
    expect(drawingShowsScaleBar(m, plan)).toBe(true);
    expect(drawingShowsNorthPoint(m, plan)).toBe(true);
    expect(drawingShowsScaleBar(m, sec)).toBe(false);
    expect(drawingShowsNorthPoint(m, sec)).toBe(false);
    // A section can take a scale bar; a north point stays a plan mark.
    expect(setDrawingMark(m, 's2', 'y', 'scaleBar', true)).toBe(true);
    expect(sec.scaleBar).toBe(true);
    expect(setDrawingMark(m, 's2', 'y', 'northPoint', true)).toBe(false);
    expect(sec.northPoint).toBeUndefined();
    // Switching a plan's bar off stores false; on again drops the field (the default).
    expect(setDrawingMark(m, 's1', 'p', 'scaleBar', false)).toBe(true);
    expect(plan.scaleBar).toBe(false);
    expect(setDrawingMark(m, 's1', 'p', 'scaleBar', false)).toBe(false);
    expect(setDrawingMark(m, 's1', 'p', 'scaleBar', true)).toBe(true);
    expect('scaleBar' in plan).toBe(false);
  });

  it('prints in SVG and PDF alike, and only where the switch says', () => {
    const m = project();
    const svg = sheetToSvg(m, 's1');
    const pdf = pdfString(sheetsToPdf(m, ['s1']));
    expect(svg).toContain('<g class="drawing-marks">');
    expect(svg).toContain('>5 m</text>');
    expect(pdf).toContain('(5 m) Tj');
    expect(pdf).toContain('(N) Tj');
    m.sheets.s1.viewports.p.scaleBar = false;
    m.sheets.s1.viewports.p.northPoint = false;
    expect(sheetToSvg(m, 's1')).not.toContain('drawing-marks');
    expect(pdfString(sheetsToPdf(m, ['s1']))).not.toContain('(5 m) Tj');
    expect(drawingMarks(m, m.sheets.s1, m.sheets.s1.viewports.p)).toEqual({ lines: [], fills: [], texts: [] });
  });

  it('draws the same primitives the SVG carries, at the frame’s top corners', () => {
    const m = project();
    const vp = m.sheets.s1.viewports.p;
    const marks = drawingMarks(m, m.sheets.s1, vp);
    const top = vp.sheetRect.y + vp.sheetRect.h;
    // Bar at the top-left, north point at the top-right, both inside the frame.
    const barText = marks.texts.find((t) => t.text === '5 m')!;
    expect(barText.at[0]).toBeLessThan(vp.sheetRect.x + 60);
    expect(barText.at[1]).toBeLessThan(top);
    const n = marks.texts.find((t) => t.text === 'N')!;
    expect(n.at[0]).toBeGreaterThan(vp.sheetRect.x + vp.sheetRect.w - 15);
    // Every text of the marks is in the SVG at its flipped position.
    const svg = sheetToSvg(m, 's1');
    const pageH = 594;
    for (const t of marks.texts) expect(svg).toContain(`<text x="${t.at[0].toFixed(3)}" y="${(pageH - t.at[1]).toFixed(3)}"`);
  });
});

describe('G20: true north (v91)', () => {
  it('turns the north point clockwise by the project angle', () => {
    const up = northPointMarks([0, 0], 0).fills[0].ring[0];
    expect(up[0]).toBeCloseTo(0, 9);
    expect(up[1]).toBeCloseTo(6, 9);
    const east = northPointMarks([0, 0], 90).fills[0].ring[0];
    expect(east[0]).toBeCloseTo(6, 9);
    expect(east[1]).toBeCloseTo(0, 9);
    // The sheet's north point reads the project angle: its tip swings from up to the right.
    const m = project();
    const arrowTip = (): Vec2 => drawingMarks(m, m.sheets.s1, m.sheets.s1.viewports.p).fills.at(-1)!.ring[0] as Vec2;
    const [x0, y0] = arrowTip();
    setTrueNorth(m, 90);
    expect(trueNorthVector(m)[0]).toBeCloseTo(1, 9);
    const [x1, y1] = arrowTip();
    expect(x1 - x0).toBeCloseTo(6, 6);
    expect(y1 - y0).toBeCloseTo(-6, 6);
    expect(sheetToSvg(m, 's1')).toContain(`<path d="M${x1.toFixed(3)} ${(594 - y1).toFixed(3)}L`);
  });

  it('folds the angle into (-180, 180] and clears 0', () => {
    expect(normalizeTrueNorth(370)).toBe(10);
    expect(normalizeTrueNorth(-190)).toBe(170);
    expect(normalizeTrueNorth(180)).toBe(180);
    expect(normalizeTrueNorth(Number.NaN)).toBeNull();
    const m = emptyModel();
    expect(setTrueNorth(m, 0)).toBe(false);
    expect(setTrueNorth(m, 372.5)).toBe(true);
    expect(m.docSettings.trueNorth).toBe(12.5);
    expect(projectTrueNorth(m)).toBe(12.5);
    expect(setTrueNorth(m, null)).toBe(true);
    expect('trueNorth' in m.docSettings).toBe(false);
  });

  it('saves at the current schema (true north since v91) and normalizes a stored angle on load', () => {
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(120);
    const m = project();
    setTrueNorth(m, 23);
    m.sheets.s1.viewports.p.scaleBar = false;
    const raw = JSON.parse(serializeModel(m));
    expect(raw.version).toBe(SCHEMA_VERSION);
    const back = deserializeModel(JSON.stringify(raw));
    expect(back.docSettings.trueNorth).toBe(23);
    expect(back.sheets.s1.viewports.p.scaleBar).toBe(false);
    raw.docSettings.trueNorth = 400;
    expect(deserializeModel(JSON.stringify(raw)).docSettings.trueNorth).toBe(40);
    raw.docSettings.trueNorth = 'east';
    expect('trueNorth' in deserializeModel(JSON.stringify(raw)).docSettings).toBe(false);
  });
});

describe('G19: section and elevation markers print with their sheet reference', () => {
  it('finds where a view is placed: first sheet in book order', () => {
    const m = project();
    expect(placedDrawingRef(m, 'sec')).toBeNull();
    placeSection(m);
    expect(placedDrawingRef(m, 'sec')).toEqual({ sheetId: 's2', viewportId: 'y', drawing: '2', sheet: 'A-201' });
    expect(viewRefLabel(m, 'sec')).toBe('2/A-201');
    expect(viewRefLabel(m, 'plan')).toBe('1/A-101');
  });

  it('builds a head at each end, beyond the line, pointing to the viewing side', () => {
    const g = sectionMarkerGlyph({ id: 's', name: 'S-01', a: [0, 0], b: [8000, 0], side: 1, viewId: 'v' }, 100)!;
    expect(g.heads).toHaveLength(2);
    const r = SECTION_MARKER_MM.radius * 100;
    expect(g.heads[0].center).toEqual([-r, 0]);
    expect(g.heads[1].center).toEqual([8000 + r, 0]);
    // side 1 looks along +y: the pointer tip is above, the name below.
    expect(g.heads[0].pointer[2][1]).toBeGreaterThan(0);
    expect(g.heads[0].label.at[1]).toBeLessThan(0);
    expect(g.heads[0].refAt[1]).toBeLessThan(g.heads[0].label.at[1]);
    expect(sectionMarkerGlyph({ id: 'e', name: 'E', a: [0, 0], b: [1, 0], side: 1, viewId: 'v', marker: 'elevation' }, 100)).toBeNull();
  });

  it('stacks name over reference beside the heads of a section looking east or west', () => {
    for (const side of [1, -1] as const) {
      const g = sectionMarkerGlyph({ id: 's', name: 'S-01', a: [0, 0], b: [0, 8000], side, viewId: 'v' }, 100)!;
      for (const h of g.heads) {
        const look = Math.sign(h.pointer[2][0] - h.center[0]);
        expect(h.label.at[0]).toBe(h.refAt[0]);
        expect(Math.sign(h.label.at[0] - h.center[0])).toBe(-look);
        expect(h.label.at[1] - h.refAt[1]).toBeCloseTo(300, 6);
      }
    }
  });

  it('prints the section marker on the plan in SVG and PDF, with "2/A-201" once the section is placed', () => {
    const m = project();
    const before = sheetToSvg(m, 's1');
    expect(before).toContain('>S-01</text>');
    expect(before).not.toContain('2/A-201');
    placeSection(m);
    const svg = sheetToSvg(m, 's1');
    const pdf = pdfString(sheetsToPdf(m, ['s1']));
    expect(svg.match(/>S-01<\/text>/g)).toHaveLength(2);
    expect(svg.match(/>2\/A-201<\/text>/g)).toHaveLength(2);
    expect(pdf.match(/\(S-01\) Tj/g)).toHaveLength(2);
    expect(pdf.match(/\(2\/A-201\) Tj/g)).toHaveLength(2);
  });

  it('prints an elevation marker’s reference behind its name', () => {
    const m = project();
    m.views.el = { id: 'el', name: 'North', kind: 'section', scale: 100, sectionLineId: 'e1' };
    m.sectionLines.e1 = { id: 'e1', name: 'North', a: [0, 6000], b: [6000, 6000], side: 1, viewId: 'el', marker: 'elevation' };
    m.sheets.s3 = { id: 's3', name: 'Elevations', size: 'A1', number: 'A-301', viewports: { e: { id: 'e', viewId: 'el', number: '4', sheetRect: { x: 20, y: 60, w: 400, h: 200 } } } };
    m.sheetOrder = ['s1', 's3'];
    const set = annotationPrintSet(m, m.views.plan, 'level-0');
    expect(set.texts.some((t) => t.text === '4/A-301')).toBe(true);
    expect(sheetToSvg(m, 's1')).toContain('>4/A-301</text>');
    expect(pdfString(sheetsToPdf(m, ['s1']))).toContain('(4/A-301) Tj');
  });

  it('placing a section on a sheet never moves the plans that show its marker', () => {
    const m = project();
    const b0 = planContentBounds(m, 'level-0', m.views.plan);
    // The page without its text objects (BT ... ET, on one line or several).
    const linework = (): string => pdfPageOf(m, m.sheets.s1).content.replace(/^BT[\s\S]*?ET$/gm, '').split('\n').filter(Boolean).join('\n');
    const page0 = linework();
    placeSection(m);
    expect(planContentBounds(m, 'level-0', m.views.plan)).toEqual(b0);
    // Only text is added to the plan sheet: the linework is where it was.
    expect(linework()).toBe(page0);
  });

  it('a plain section line leaves the plan placement origin and its linework where they were (review fix)', () => {
    // Before G19 plain sections never printed, so an existing save with a
    // section line through the building must keep its placement origin.
    const without = project();
    delete without.sectionLines.sl1;
    const withLine = project();
    expect(planPlacementOrigin(withLine, withLine.views.plan)).toEqual(planPlacementOrigin(without, without.views.plan));
    expect(planContentBounds(withLine, 'level-0', withLine.views.plan)).toEqual(planContentBounds(without, 'level-0', without.views.plan));
    // The walls print at the same paper coordinates with and without the marker.
    const wallPaths = (m: SceneModel): string[] => sheetToSvg(m, 's1').match(/<path[^>]*class="[^"]*wall[^"]*"[^>]*>/g) ?? [];
    const pdfMoves = (m: SceneModel): string[] => pdfPageOf(m, m.sheets.s1).content.match(/^[\d.-]+ [\d.-]+ m [\d.-]+ [\d.-]+ l S$/gm) ?? [];
    expect(wallPaths(withLine)).toEqual(wallPaths(without));
    const base = pdfMoves(without);
    expect(base.length).toBeGreaterThan(0);
    const withMoves = pdfMoves(withLine);
    for (const op of base) expect(withMoves).toContain(op);
    // The marker itself still prints.
    expect(sheetToSvg(withLine, 's1')).toContain('>S-01</text>');
    expect(annotationPrintSet(withLine, withLine.views.plan, 'level-0', { sectionMarkers: false }).texts.some((t) => t.text === 'S-01')).toBe(false);
  });

  it('hides the marker with its layer, on paper as on the canvas', () => {
    const m = project();
    m.sectionLines.sl1.layerId = 'L';
    m.views.plan.hiddenLayers = ['L'];
    const set = annotationPrintSet(m, m.views.plan, 'level-0');
    expect(set.texts.some((t) => t.text === 'S-01')).toBe(false);
  });
});


describe('the ?demo=sheets project', () => {
  it('loads and prints the markers with references, a scale bar, a turned north point and m² in both emitters', async () => {
    const { insertSheetPrintDemo } = await import('../src/core/layout/sheetPrintDemo');
    const m0 = emptyModel();
    const sheetId = insertSheetPrintDemo(m0);
    const m = deserializeModel(serializeModel(m0));
    expect(projectTrueNorth(m)).toBe(20);
    const svg = sheetToSvg(m, sheetId);
    const pdf = pdfString(sheetsToPdf(m, [sheetId, 'sheet-demo-sections']));
    for (const ref of ['2/A-201', '3/A-201']) {
      expect(svg).toContain(`>${ref}</text>`);
      expect(pdf).toContain(`(${ref}) Tj`);
    }
    expect(svg).toContain('>5 m</text>');
    expect(pdf).toContain('(5 m) Tj');
    expect(svg).toContain('m² ± 0.5');
    expect(pdf).toContain('m² ± 0.5');
    expect(pdf).toContain('/Title (2 Section S-01)');
  });
});
