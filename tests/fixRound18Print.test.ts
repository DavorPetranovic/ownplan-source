/**
 * Fix round 18, print group:
 * 1. The plain title strip prints the sheet number, sheet name, project name
 *    and (in an issue) the revision, the same lines in SVG and PDF; PDF text
 *    sizes are paper-mm converted to points, so titles print at their mm size.
 * 2. Placement keeps a dropped or added frame, and the title lines under it,
 *    clear of the plain title strip on A4 and A1.
 */
import { describe, expect, it } from 'vitest';
import { emptyModel, sheetToSvg, sheetsToPdf, type SceneModel } from '../src/core/index';
import {
  DRAWING_TITLE_SIZE,
  PLACE_BOTTOM,
  TITLE_LINE_OFFSET,
  TITLE_LINE_STEP,
  CORNER_STRIP_H,
  TITLE_STRIP_TOP,
  TITLE_STRIP_W,
  dropRectAt,
  freeDrawingRect,
  plainTitleStripLines,
} from '../src/core/layout/drawings';

import { viewNaturalPaperSize } from '../src/core/layout/drawingFit';

const MM2PT = 72 / 25.4;
const pt = (mm: number) => (mm * MM2PT).toFixed(2);
const A4 = { width: 297, height: 210 };
const A1 = { width: 841, height: 594 };

/** A 40 x 40 m plan (too big for A4 at 1:200), one sheet DA1 with no template. */
const fixture = (size: 'A4' | 'A1' = 'A4'): SceneModel => {
  const m = emptyModel();
  const edge = (id: string, a: [number, number], b: [number, number]) => (m.edges[id] = { id, start: a, end: b });
  edge('e1', [0, 0], [40000, 0]);
  edge('e2', [40000, 0], [40000, 40000]);
  edge('e3', [40000, 40000], [0, 40000]);
  edge('e4', [0, 40000], [0, 0]);
  m.views.v1 = { id: 'v1', name: 'Ground floor', kind: 'plan', levelId: 'level-0', scale: 200 };
  m.sheets.s1 = { id: 's1', name: 'Site plan', number: 'DA1', size, viewports: {} };
  m.sheetOrder = ['s1'];
  const name = Object.values(m.projectInfo).find((e) => e.name === 'Project Name')!;
  name.value = 'Example Street';
  return m;
};

const pdfText = (m: SceneModel, opts = {}) => new TextDecoder('latin1').decode(sheetsToPdf(m, ['s1'], undefined, undefined, opts));

describe('1. plain title strip and PDF text sizes', () => {
  it('the strip lines hold number, name, project and the issue revision only when given', () => {
    const m = fixture();
    expect(plainTitleStripLines(m, m.sheets.s1).map((l) => l.text)).toEqual(['DA1  Site plan', 'Example Street']);
    expect(plainTitleStripLines(m, m.sheets.s1, { revision: 'B' }).map((l) => l.text)).toEqual(['DA1  Site plan', 'Example Street', 'Rev B']);
    // Every line baseline stays inside the 36 mm strip.
    for (const l of plainTitleStripLines(m, { ...m.sheets.s1, titleBlock: { address: '2 Example St', date: '2026-10-31' } }, { revision: 'B' }))
      expect(l.y + l.size * 0.25).toBeLessThanOrEqual(CORNER_STRIP_H);
  });

  it('SVG prints the strip with the sheet number and the revision of the issue', () => {
    const m = fixture();
    const svg = sheetToSvg(m, 's1', undefined, undefined, { issue: { revision: 'C' } });
    expect(svg).toContain(`width="${TITLE_STRIP_W}" height="${CORNER_STRIP_H}"`);
    expect(svg).toContain('font-size="6" fill="#1e293b">DA1  Site plan</text>');
    expect(svg).toContain('>Example Street</text>');
    expect(svg).toContain('>Rev C</text>');
    expect(sheetToSvg(m, 's1')).not.toContain('Rev ');
  });

  it('PDF prints the same strip lines, sizes converted from mm to points', () => {
    const m = fixture();
    const pdf = pdfText(m, { issueBySheet: { s1: { revision: 'C' } } });
    expect(pdf).toContain('(DA1  Site plan) Tj');
    expect(pdf).toContain('(Example Street) Tj');
    expect(pdf).toContain('(Rev C) Tj');
    expect(pdf).toContain(`/F1 ${pt(6)} Tf`);
    expect(pdf).toContain(`/F1 ${pt(4.5)} Tf`);
    // Heading baseline 8 mm under the strip top (y-up: 36 - 8 = 28 mm).
    expect(pdf).toContain(`${pt(A4.width - TITLE_STRIP_W + 4)} ${pt(CORNER_STRIP_H - 8)} Td (DA1  Site plan) Tj`);
    // No raw (unconverted) sizes are left.
    expect(pdf).not.toMatch(/\/F1 (3|3\.5|4|5|6) Tf/);
    expect(pdfText(m)).not.toContain('(Rev ');
  });

  it('a drawing title prints at its mm size and the same baseline in SVG and PDF', () => {
    const m = fixture('A1');
    m.sheets.s1.viewports.vp1 = { id: 'vp1', viewId: 'v1', number: '1', sheetRect: { x: 20, y: 100, w: 200, h: 200 } };
    const svg = sheetToSvg(m, 's1');
    expect(svg).toContain(`y="${A1.height - 100 + TITLE_LINE_OFFSET}" font-size="${DRAWING_TITLE_SIZE}" fill="#64748b">1 · Ground floor`);
    const pdf = pdfText(m);
    expect(pdf).toContain(`BT /F1 ${pt(DRAWING_TITLE_SIZE)} Tf 0.39 0.455 0.545 rg`);
    expect(pdf).toContain(`${pt(21)} ${pt(100 - TITLE_LINE_OFFSET)} Td (1 - Ground floor - 1:200 @ A1) Tj`);
    // 5 mm em prints a cap height near 3.6 mm (Helvetica caps 0.718 em).
    expect(DRAWING_TITLE_SIZE * 0.718).toBeGreaterThan(2.5);
    expect(DRAWING_TITLE_SIZE * 0.718).toBeLessThan(3.8);
  });
});

describe('2. placement keeps frames and title lines clear of the title strip', () => {
  /** The lowest point (y-up) of a frame's second stacked title line, descent included. */
  const lowestTitleInk = (r: { y: number }) => r.y - TITLE_LINE_OFFSET - TITLE_LINE_STEP - DRAWING_TITLE_SIZE * 0.25;

  for (const [label, page, size] of [
    ['A4', A4, 'A4'],
    ['A1', A1, 'A1'],
  ] as const) {
    it(`${label}: the natural size fits above the strip band and under the top margin`, () => {
      const m = fixture(size);
      m.views.v1.scale = label === 'A4' ? 200 : 50; // too tall for the page either way
      const nat = viewNaturalPaperSize(m, m.views.v1, page);
      expect(nat.h).toBeLessThanOrEqual(page.height - 10 - PLACE_BOTTOM + 1e-9);
    });

    it(`${label}: a drop near the bottom edge keeps the frame and its titles above the strip`, () => {
      const m = fixture(size);
      const nat = viewNaturalPaperSize(m, m.views.v1, page);
      for (const at of [
        [page.width - 20, 5],
        [20, 5],
        [page.width / 2, page.height / 2],
      ] as [number, number][]) {
        const r = dropRectAt(at, nat, page);
        expect(r.y).toBeGreaterThanOrEqual(PLACE_BOTTOM - 1e-9);
        expect(r.y + r.h).toBeLessThanOrEqual(page.height - 10 + 1e-9);
        expect(lowestTitleInk(r)).toBeGreaterThan(TITLE_STRIP_TOP);
      }
    });

    it(`${label}: Add (no drop point) never places a frame over the strip`, () => {
      const m = fixture(size);
      const nat = viewNaturalPaperSize(m, m.views.v1, page);
      const first = freeDrawingRect([], nat, page);
      expect(first.y).toBeGreaterThanOrEqual(PLACE_BOTTOM - 1e-9);
      const second = freeDrawingRect([first], { w: 60, h: 40 }, page);
      expect(second.y).toBeGreaterThanOrEqual(PLACE_BOTTOM - 1e-9);
      expect(lowestTitleInk(second)).toBeGreaterThan(TITLE_STRIP_TOP);
    });
  }

  it('A4 repro: the 1:200 plan no longer reaches into the strip (was 189 mm tall at y 11)', () => {
    const m = fixture('A4');
    const nat = viewNaturalPaperSize(m, m.views.v1, A4);
    const r = dropRectAt([10 + nat.w / 2, 11 + nat.h / 2], nat, A4);
    // SVG y-down: the frame bottom must sit above the strip top.
    expect(A4.height - r.y).toBeLessThan(A4.height - TITLE_STRIP_TOP);
    // The second stacked title clears the paper edge and the strip.
    expect(lowestTitleInk(r)).toBeGreaterThan(TITLE_STRIP_TOP);
  });
});
