/**
 * "NATURAL GROUND LINE" on a printed elevation stands whole inside its frame,
 * whatever part of the site the frame shows: at 1:20 to 1:200, cropped or not,
 * in the SVG, the PDF and the DXF.
 */
import { describe, expect, it } from 'vitest';
import { elevationGroundLine, emptyModel, NATURAL_GROUND_LABEL, sheetsToPdf, sheetToDxf, sheetToSvg, type SceneModel, type Viewport } from '../src/core/index';
import { GROUND_CAPTION_WIDTH, groundCaptionAt } from '../src/core/view/groundCaption';
import { textAdvance } from '../src/core/text/fonts';
import { insertEnvelopeDemo } from '../src/core/site/envelopeDemo';
import type { Vec2 } from '../src/core/geometry/vec2';

const MM = 72 / 25.4;
const RECT = { x: 40, y: 60, w: 120, h: 90 };

/** The east elevation of a lot of rising ground, in a frame on its middle that the ground runs out of on both sides. */
const sheet = (scale: number, legacy: boolean, patch: Partial<Viewport> = {}): SceneModel => {
  const m = emptyModel();
  insertEnvelopeDemo(m);
  const viewId = legacy ? 'flat' : 'east';
  const line = (m.sectionLines.east = { id: 'east', name: 'East', a: [16_000, -6000], b: [16_000, 18_000], side: 1, viewId: 'east', marker: 'elevation', groundAt: 4000, depth: 30_000 });
  m.views[viewId] = legacy ? { id: viewId, name: 'East', kind: 'elevation', elevationAxis: 'x', scale } : { id: viewId, name: 'East', kind: 'section', sectionLineId: 'east', scale };
  const ground = legacy ? elevationGroundLine(m, 'x', undefined) : [];
  const mid: Vec2 = legacy ? [(ground[0][0][0] + ground.at(-1)![1][0]) / 2, 0] : [Math.hypot(line.b[0] - line.a[0], line.b[1] - line.a[1]) / 2, 0];
  m.sheets.s = { id: 's', name: 'Elevations', size: 'A3', viewports: { vp: { id: 'vp', viewId, sheetRect: RECT, center: mid, ...patch } } };
  m.sheetOrder = ['s'];
  return m;
};

const svgEnd = (svg: string): number => Number(new RegExp(`<text x="([-0-9.]+)"[^>]*text-anchor="end"[^>]*>${NATURAL_GROUND_LABEL}<`).exec(svg)![1]);
const pdfStart = (pdf: string): number => Number(new RegExp(`([-0-9.]+) [-0-9.]+ Td [(]${NATURAL_GROUND_LABEL}[)] Tj`).exec(pdf)![1]) / MM;

describe('the label of the ground line', () => {
  it('is as wide as it prints', () => {
    expect(GROUND_CAPTION_WIDTH).toBeCloseTo(textAdvance('NATURAL GROUND LINE', {}, 3), 9);
    expect(GROUND_CAPTION_WIDTH).toBeGreaterThan(34);
  });

  for (const legacy of [false, true])
    for (const scale of [20, 50, 100])
      it(`stays inside the frame at 1:${scale}${legacy ? ' on an elevation without a marker' : ''}`, () => {
        const m = sheet(scale, legacy);
        const end = svgEnd(sheetToSvg(m, 's'));
        expect(end).toBeLessThanOrEqual(RECT.x + RECT.w - 1 + 1e-3);
        expect(end - GROUND_CAPTION_WIDTH).toBeGreaterThanOrEqual(RECT.x + 1 - 1e-3);
        // The PDF starts the same words in the same place.
        expect(pdfStart(new TextDecoder('latin1').decode(sheetsToPdf(m, ['s'])))).toBeCloseTo(end - GROUND_CAPTION_WIDTH, 1);
        expect(sheetToDxf(m, 's')).toContain(NATURAL_GROUND_LABEL);
      });

  it('moves in with the crop', () => {
    const m = sheet(50, false);
    const c = m.sheets.s.viewports.vp.center!;
    m.sheets.s.viewports.vp.clip = { outer: [[c[0] - 3000, -2000], [c[0] + 1500, -2000], [c[0] + 1500, 3000], [c[0] - 3000, 3000]], holes: [] };
    const end = svgEnd(sheetToSvg(m, 's'));
    // The crop's right edge: 30 mm right of the middle of the frame.
    expect(end).toBeCloseTo(RECT.x + RECT.w / 2 + 30 - 1, 2);
  });
});

describe('where it stands', () => {
  const slope: [Vec2, Vec2][] = [[[0, 0], [5000, 2000]], [[5000, 2000], [10_000, 0]]];
  it('is over the right end of a line the frame holds whole', () => {
    const at = groundCaptionAt(slope, 10, [-1000, -1000], { w: 1200, h: 300 })!;
    expect(at[0]).toBe(10_000);
    // Above the highest ground under the words, so the line does not run through them.
    expect(at[1]).toBeCloseTo((GROUND_CAPTION_WIDTH * 10 * 2000) / 5000 + 12, 6);
  });
  it('is nowhere when the frame shows no ground', () => {
    expect(groundCaptionAt(slope, 10, [20_000, 0], { w: 100, h: 100 })).toBeNull();
  });
});

describe('the caption and the notes of the drawing', () => {
  const flat: [Vec2, Vec2][] = [[[0, 0], [10000, 0]]];
  const frame = { w: 200, h: 100 };
  const width = GROUND_CAPTION_WIDTH * 50;
  const place = (obstacles: [Vec2, Vec2][]) => groundCaptionAt(flat, 50, [0, -1000], frame, obstacles)!;

  it('moves left until no leader line runs through it', () => {
    const trunk: [Vec2, Vec2] = [[9000, -50], [9000, 4000]];
    expect(place([])[0]).toBe(9950);
    const [end] = place([trunk]);
    expect(end).toBeLessThan(9000);
    expect(end).toBeGreaterThan(9000 - 200);
    // A line over it or beside it does not move it.
    expect(place([[[9000, 1000], [9000, 4000]], [[5000, -50], [5000, 4000]]])[0]).toBe(9950);
  });

  it('stays at the right end where lines stand too close for it', () => {
    const wood = Array.from({ length: 40 }, (_, i): [Vec2, Vec2] => [[i * 250, -50], [i * 250, 4000]]);
    expect(width).toBeGreaterThan(250);
    expect(place(wood)[0]).toBe(9950);
  });
});
