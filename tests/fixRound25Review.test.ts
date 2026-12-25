/**
 * Round 25 review follow-ups.
 *
 * 1. A palette clamped inside the viewport near its right or bottom edge never
 *    covers the point it opened from, so the second press of a double-click
 *    still reaches the backdrop (round 21 forwarding) or the canvas.
 * 2. A 2D drawing sizes its printed text at its own scale: the frame of a
 *    1:200 drawing holds a centred note that a 1:100 measure would cut off.
 */
import './ui/indexedDBStub';
import { describe, expect, it } from 'vitest';

import { emptyModel, makeId, itemContentBounds, itemNaturalPaperSize, type SceneModel, type TextAnno } from '../src/core/index';
import { placePalette, PALETTE_OFFSET } from '../src/ui/ContextPalette';
import { DOUBLE_CLICK_SLOP_PX } from '../src/ui/palette/paletteDoubleClick';

const covers = (p: { x: number; y: number }, size: { w: number; h: number }, pt: { x: number; y: number }) =>
  pt.x + DOUBLE_CLICK_SLOP_PX > p.x + PALETTE_OFFSET &&
  pt.x - DOUBLE_CLICK_SLOP_PX < p.x + PALETTE_OFFSET + size.w &&
  pt.y + DOUBLE_CLICK_SLOP_PX > p.y + PALETTE_OFFSET &&
  pt.y - DOUBLE_CLICK_SLOP_PX < p.y + PALETTE_OFFSET + size.h;

describe('1. a clamped palette leaves its anchor point clear', () => {
  const vp = { w: 1280, h: 820 };
  const size = { w: 200, h: 150 };
  for (const anchor of [
    { x: 1270, y: 400 },
    { x: 600, y: 812 },
    { x: 1275, y: 815 },
  ])
    it(`anchor at ${anchor.x},${anchor.y}`, () => {
      const p = placePalette(anchor, size, vp, []);
      expect(covers(p, size, anchor)).toBe(false);
      expect(p.x + PALETTE_OFFSET).toBeGreaterThanOrEqual(0);
      expect(p.y + PALETTE_OFFSET).toBeGreaterThanOrEqual(0);
      expect(p.x + PALETTE_OFFSET + size.w).toBeLessThanOrEqual(vp.w);
      expect(p.y + PALETTE_OFFSET + size.h).toBeLessThanOrEqual(vp.h);
    });
});

describe('2. a 2D drawing measures its text at its own scale', () => {
  it('a paper-sized note grows the bounds more at 1:200 than at 1:100', () => {
    const m: SceneModel = emptyModel();
    const t: TextAnno = { id: makeId('anno'), kind: 'text', position: [0, 0], text: 'A long site note', levelId: 'level-0', space: 'paper' };
    m.annotations[t.id] = t;
    const src = { name: 'D', model: m, underlays: [] };
    const at100 = itemContentBounds(src, 100)!;
    const at200 = itemContentBounds(src, 200)!;
    expect(at200.min[0]).toBeLessThan(at100.min[0]);
    // The natural frame at 1:200 holds the 1:200 extent.
    const page = { width: 841, height: 594 };
    const w200 = itemNaturalPaperSize(src, 200, page).w;
    expect(w200 * 200).toBeGreaterThanOrEqual(at200.max[0] - at200.min[0]);
  });
});
