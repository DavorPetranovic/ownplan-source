/**
 * A vector PDF page prints like the page itself: an explicit black (colour 0
 * on a `trueColor` page) prints black in lines, fills and labels, where a DXF
 * keeps its muted underlay ink; and the page's pictures print as an image of
 * the 2D drawing, placed with the page, under the line work (SVG, PDF with a
 * soft mask for a PNG with alpha). The sheet DXF writes no images, so it has
 * no pictures either.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { deflateSync } from 'node:zlib';
import {
  emptyModel,
  encodeBinary,
  sheetToSvg,
  sheetsToPdf,
  sheetToDxf,
  type EmbeddedImage,
  type ItemDrawings,
  type Reference,
  type SceneModel,
} from '@core/index';
import { underlayPrims } from '../src/core/export/dxfPrims';
import { dxfAci } from '../src/core/export/dxf';
import { buildItemDrawings, preparePdfImages, underlayPrintOf } from '@state/itemDrawings';
import { useDxfDrawings } from '@state/dxf/dxfDrawings';
import type { PreparedDxf, Vec2 } from '@state/dxf/prepareDxf';

afterEach(() => useDxfDrawings.setState({ entries: {} }));

const sq = (a: number, b: number): Vec2[] => [
  [a, a],
  [b, a],
  [b, b],
  [a, b],
];

/** A page (paper mm): a black square fill, a black line across it, a black label. */
const page = (extra: Partial<PreparedDxf> = {}): PreparedDxf =>
  ({
    polylines: [
      [
        [10, 50],
        [90, 50],
      ],
    ],
    polylineMeta: [{ layer: 'pdf', color: 0 }],
    fills: [{ polys: [{ outer: sq(0, 40), holes: [] }], color: 0, layer: 'pdf' }],
    textLabels: [{ text: 'N', x: 50, y: 60, height: 3, rotation: 0, color: 0, layer: 'pdf', anchorX: 'left', anchorY: 'bottom' }],
    layers: {},
    bounds: null,
    entityCount: 3,
    renderedCount: 3,
    skipped: {},
    ...extra,
  }) as unknown as PreparedDxf;

const ref = (over: Partial<Reference> = {}): Reference =>
  ({ id: 'r1', name: 'plan.pdf', kind: 'pdf', page: 1, placement: { x: 0, y: 0, scale: 100, rotation: 0 }, ...over }) as Reference;

/** A host sheet holding the 2D drawing `item` at 1:100. */
const host = (): SceneModel => {
  const h = emptyModel();
  h.sheets.s1 = {
    id: 's1',
    name: 'Plan',
    size: 'A3',
    number: 'A-001',
    viewports: { d1: { id: 'd1', viewId: '', itemId: 'item', number: '1', scale: 100, sheetRect: { x: 30, y: 40, w: 300, h: 200 } } },
  };
  h.sheetOrder = ['s1'];
  return h;
};

const itemsOf = (p: PreparedDxf, r: Reference = ref()): ItemDrawings => ({
  item: { name: 'Plan', model: emptyModel(), underlays: [underlayPrintOf(r, p)] },
});

const latin1 = (b: Uint8Array): string => Array.from(b, (c) => String.fromCharCode(c)).join('');

describe('true black on paper', () => {
  it('a trueColor page prints colour 0 as black in lines, fills and labels', () => {
    const u = underlayPrintOf(ref(), page({ trueColor: true }));
    expect(u.fills![0].color).toBe('#000000');
    expect(u.lines[0].color).toBe('#000000');
    expect(u.texts[0].color).toBe('#000000');
  });

  it('without trueColor (a DXF) colour 0 keeps the underlay ink', () => {
    const u = underlayPrintOf(ref(), page());
    expect(u.fills![0].color).toBe('#475569');
    expect(u.lines[0].color).toBe('#475569');
    expect(u.texts[0].color).toBe('#475569');
  });

  it('the SVG prints black strokes, fills and text', () => {
    const svg = sheetToSvg(host(), 's1', undefined, undefined, { items: itemsOf(page({ trueColor: true })) });
    expect(svg).toContain('fill="#000000" fill-rule="evenodd"');
    expect(svg).toMatch(/stroke="#000000"/);
    expect(svg).toMatch(/fill="#000000">N<\/text>/);
    expect(svg).not.toContain('#475569');
  });

  it('the PDF prints black strokes and fills', () => {
    const pdf = latin1(sheetsToPdf(host(), ['s1'], undefined, undefined, { items: itemsOf(page({ trueColor: true })) }));
    expect(pdf).toContain('0.000 0.000 0.000 rg');
    expect(pdf).toContain('0.000 0.000 0.000 RG');
    expect(pdf).not.toContain('0.278 0.333 0.412');
    const old = latin1(sheetsToPdf(host(), ['s1'], undefined, undefined, { items: itemsOf(page()) }));
    expect(old).toContain('0.278 0.333 0.412 rg');
  });

  it('the DXF writes black ink as colour 7', () => {
    const up = underlayPrims(underlayPrintOf(ref(), page({ trueColor: true })), 100);
    expect(up.strokes[0].color).toBe('#000000');
    expect(up.fills[0].aci).toBeUndefined();
    expect(dxfAci('#000000')).toBe(7);
    const dxf = sheetToDxf(host(), 's1', { items: itemsOf(page({ trueColor: true })) });
    const ents = dxf.slice(dxf.indexOf('ENTITIES'));
    const hatch = ents.slice(ents.indexOf('\nHATCH\n'), ents.indexOf('\n  0\n', ents.indexOf('\nHATCH\n') + 1));
    expect(hatch).toMatch(/\n 62\n7\n/);
  });
});

// --- A real RGBA PNG (filter 0 rows) ----------------------------------------
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (b: Uint8Array): number => {
  let c = 0xffffffff;
  for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type: string, data: Uint8Array): number[] => {
  const t = [...type].map((ch) => ch.charCodeAt(0));
  const len = data.length;
  const crc = crc32(new Uint8Array([...t, ...data]));
  return [len >>> 24, (len >> 16) & 255, (len >> 8) & 255, len & 255, ...t, ...data, crc >>> 24, (crc >> 16) & 255, (crc >> 8) & 255, crc & 255];
};
const rgbaPng = (w: number, h: number): EmbeddedImage => {
  const raw: number[] = [];
  for (let y = 0; y < h; y++) {
    raw.push(0);
    for (let x = 0; x < w; x++) raw.push(x * 20, y * 20, 100, x % 2 ? 0 : 255);
  }
  const ihdr = new Uint8Array([0, 0, 0, w, 0, 0, 0, h, 8, 6, 0, 0, 0]);
  const png = new Uint8Array([
    137, 80, 78, 71, 13, 10, 26, 10,
    ...chunk('IHDR', ihdr),
    ...chunk('IDAT', new Uint8Array(deflateSync(new Uint8Array(raw)))),
    ...chunk('IEND', new Uint8Array()),
  ]);
  return { mime: 'image/png', data: encodeBinary(png), width: w, height: h };
};

/** A store state with one parked 2D drawing `item` holding the reference `r`. */
const stateWith = (r: Reference) => ({
  activeSpaceId: 'host',
  spaceOrder: ['host', 'item'],
  spaces: { host: { id: 'host', name: 'Model' }, item: { id: 'item', name: 'Plan', kind: '2d' } },
  model: emptyModel(),
  inactiveSpaceData: { item: { model: { ...emptyModel(), references: { [r.id]: r } } } },
});

describe('a PDF page prints its pictures', () => {
  const image = rgbaPng(8, 4);
  // The pictures cover x 10..110, y 20..70 of the page: 100 mm over 8 px.
  const pictures = { image, rect: [10, 20, 110, 70] as [number, number, number, number] };

  const build = (r: Reference, p: PreparedDxf = page({ trueColor: true, pictures })): ItemDrawings => {
    useDxfDrawings.setState({ entries: { [r.id]: { status: 'ready', prepared: p } } });
    return buildItemDrawings(stateWith(r) as never, false);
  };

  it('adds an image to the drawing, placed at the rect with the page placement', () => {
    const r = ref({ placement: { x: 1000, y: 500, scale: 100, rotation: 90 } });
    const items = build(r);
    expect(items.item.underlays).toHaveLength(1);
    expect(items.item.images).toHaveLength(1);
    const pl = items.item.images![0].placement;
    // 100 mm of page over 8 px at 1:100: 1250 model mm per pixel.
    expect(pl.scale).toBeCloseTo(1250);
    expect(pl.rotation).toBe(90);
    // The rect's corner (10, 20) mm is (1000, 2000) model mm, turned 90 degrees.
    expect(pl.x).toBeCloseTo(1000 - 2000);
    expect(pl.y).toBeCloseTo(500 + 1000);
    expect(items.item.images![0].image).toBe(image);
  });

  it('no pictures, no image; a crop carries over in pixels', () => {
    expect(build(ref(), page({ trueColor: true })).item.images).toBeUndefined();
    const r = ref({ clip: { outer: sq(10, 60), holes: [] } });
    const clip = build(r).item.images![0].clip!;
    expect(clip.outer[0]).toEqual([0, 0]); // (10 - 10, 10 - 20) / 12.5 mm per px, cut to the picture at y = 0
    expect(clip.outer[2][0]).toBeCloseTo(4);
  });

  it('the SVG draws the picture before the page line work', () => {
    const items = build(ref());
    const svg = sheetToSvg(host(), 's1', undefined, undefined, { items });
    const img = svg.indexOf('<image');
    expect(img).toBeGreaterThan(0);
    expect(svg.indexOf('fill="#000000" fill-rule="evenodd"')).toBeGreaterThan(img);
    expect(svg.search(/stroke="#000000"/)).toBeGreaterThan(img);
  });

  it('the PDF draws the picture as an image XObject with a soft mask, before the line work', async () => {
    const items = build(ref());
    await preparePdfImages(items);
    expect(items.item.images![0].pdf?.alpha).toBeTruthy();
    const pdf = latin1(sheetsToPdf(host(), ['s1'], undefined, undefined, { items }));
    expect(pdf).toMatch(/\/Width 8 \/Height 4 \/ColorSpace \/DeviceRGB \/BitsPerComponent 8 \/Filter \/FlateDecode \/SMask \d+ 0 R/);
    const draw = pdf.indexOf('/Im0 Do');
    expect(draw).toBeGreaterThan(0);
    expect(pdf.indexOf('0.000 0.000 0.000 rg')).toBeGreaterThan(draw);
  });

  it('the sheet DXF writes no picture (it writes no images)', () => {
    const items = build(ref());
    const dxf = sheetToDxf(host(), 's1', { items });
    expect(dxf).not.toMatch(/\nIMAGE\n/);
    expect(dxf).toContain('\nHATCH\n');
  });
});
