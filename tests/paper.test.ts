/**
 * P4-T2/T7 — the unit/scale transform chain. A 1:100 line of 5000mm must be
 * 50mm on paper at any zoom (zoom is a camera concern, not a model→paper one),
 * and pen weights are paper-mm regardless of scale.
 */
import { describe, it, expect } from 'vitest';
import {
  modelMmToPaperMm,
  paperMmToModelMm,
  paperMmToPx,
  modelMmToPx,
  placeModelPointOnPaper,
  PX_PER_MM_96DPI,
} from '../src/core/index';

describe('paper scale chain (P4-T2)', () => {
  it('a 5000mm line is 50mm on paper at 1:100', () => {
    expect(modelMmToPaperMm(5000, 100)).toBe(50);
  });

  it('the same line is 25mm at 1:200', () => {
    expect(modelMmToPaperMm(5000, 200)).toBe(25);
  });

  it('paper↔model is an exact inverse', () => {
    expect(paperMmToModelMm(modelMmToPaperMm(1234, 50), 50)).toBeCloseTo(1234);
  });

  it('paper-mm → px scales by the density', () => {
    expect(paperMmToPx(25.4)).toBeCloseTo(96); // 1 inch = 96px at 96dpi
    expect(paperMmToPx(10, 2)).toBe(20);
  });

  it('model-mm → px composes scale then density', () => {
    // 5000mm @ 1:100 = 50mm paper → 50 * px/mm.
    expect(modelMmToPx(5000, 100)).toBeCloseTo(50 * PX_PER_MM_96DPI);
  });

  it('placeModelPointOnPaper offsets into the viewport rect at scale', () => {
    const rect = { x: 10, y: 20, w: 100, h: 80 };
    // A point 5000mm right + 2000mm up from the model origin, at 1:100, lands
    // 50mm + 20mm from the viewport's bottom-left.
    const p = placeModelPointOnPaper([5000, 2000], [0, 0], 100, rect);
    expect(p).toEqual([60, 40]);
  });
});
