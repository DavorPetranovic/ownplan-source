/**
 * Example St A26: image references on storey plans. The plan canvas draws the
 * model's image references under every plan (References2D); a plan drawing on
 * a sheet now prints them too, under its linework, in the SVG and the PDF
 * (the DXF writes no images, exportParity NOT_NEEDED).
 */
import { describe, expect, it } from 'vitest';
import { createWall, emptyModel, encodeBinary, makeId, sheetToSvg, sheetsToPdf, type Id, type SceneModel } from '@core/index';

/** A JPEG header carrying only what the emitter reads: SOI, a baseline frame (w x h, 3 components), EOI. */
const fakeJpeg = (w: number, h: number): Uint8Array =>
  new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0, 0xff, 0xd9]);

const build = (kind: 'plan' | 'elevation' = 'plan'): { m: SceneModel; sheetId: Id } => {
  const m = emptyModel();
  createWall(m, [[0, 0], [6000, 0]], 'W', { thickness: 200 });
  m.references.aerial = {
    id: 'aerial',
    name: 'Aerial',
    kind: 'image',
    image: { mime: 'image/jpeg', data: encodeBinary(fakeJpeg(40, 20)), width: 40, height: 20 },
    placement: { x: 0, y: -1000, rotation: 0, scale: 100 },
    opacity: 0.5,
  } as SceneModel['references'][string];
  const viewId = makeId('view');
  m.views[viewId] = { id: viewId, name: 'Plan', kind, levelId: 'level-0', scale: 100 };
  const sheetId = makeId('sheet');
  m.sheets[sheetId] = { id: sheetId, name: 'S', size: 'A1', viewports: { vp: { id: 'vp', viewId, sheetRect: { x: 20, y: 60, w: 700, h: 500 } } } };
  return { m, sheetId };
};

describe('A26: image references print on plan drawings', () => {
  it('the SVG draws the image under the plan linework', () => {
    const { m, sheetId } = build();
    const svg = sheetToSvg(m, sheetId);
    expect((svg.match(/<image /g) ?? []).length).toBe(1);
    expect(svg.indexOf('<image ')).toBeLessThan(svg.indexOf('stroke-width="0.25"'));
  });

  it('the PDF places the image XObject with its opacity', () => {
    const { m, sheetId } = build();
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId]));
    expect(pdf).toContain('/Im0 Do');
    expect(pdf).toContain('/CA 0.5');
  });

  it('an elevation drawing does not print it', () => {
    const { m, sheetId } = build('elevation');
    expect(sheetToSvg(m, sheetId)).not.toContain('<image ');
  });
});
