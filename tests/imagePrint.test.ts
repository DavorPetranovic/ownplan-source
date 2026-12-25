/**
 * Image references print (gap G30): a 2D drawing's image reference draws in
 * the SVG as an <image> under its placement transform and crop, and in the
 * PDF as an image XObject mapped onto the same paper parallelogram, with its
 * crop as the clip and its opacity as an ExtGState. JPEG and opaque PNG embed
 * as they are; a PNG with alpha is prepared into colour plus a soft mask.
 */
import { describe, expect, it } from 'vitest';
import { deflateSync, inflateSync } from 'node:zlib';
import {
  emptyModel,
  encodeBinary,
  imagePaperFrame,
  pdfImageDataSync,
  preparePdfImage,
  sheetToSvg,
  sheetsToPdf,
  resolveDrawing,
  type EmbeddedImage,
  type ImageUnderlayPrint,
  type ItemDrawings,
  type SceneModel,
} from '@core/index';
import { imagePrintFor } from '@state/itemDrawings';

/** A JPEG header carrying only what the emitter reads: SOI, a baseline frame (w x h, 3 components), EOI. */
const fakeJpeg = (w: number, h: number): Uint8Array =>
  new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0, 0xff, 0xd9]);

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

/** A real 8-bit PNG of `channels` (3 RGB, 4 RGBA), each row run through a different filter. */
const makePng = (w: number, h: number, channels: 3 | 4, px: (x: number, y: number) => number[]): { png: Uint8Array; pixels: Uint8Array } => {
  const stride = w * channels;
  const pixels = new Uint8Array(w * h * channels);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) pixels.set(px(x, y), (y * w + x) * channels);
  const raw: number[] = [];
  for (let y = 0; y < h; y++) {
    const type = y % 5; // None, Sub, Up, Average, Paeth
    raw.push(type);
    for (let i = 0; i < stride; i++) {
      const v = pixels[y * stride + i];
      const a = i >= channels ? pixels[y * stride + i - channels] : 0;
      const b = y > 0 ? pixels[(y - 1) * stride + i] : 0;
      const c = i >= channels && y > 0 ? pixels[(y - 1) * stride + i - channels] : 0;
      let pred = 0;
      if (type === 1) pred = a;
      else if (type === 2) pred = b;
      else if (type === 3) pred = (a + b) >> 1;
      else if (type === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      raw.push((v - pred) & 255);
    }
  }
  const ihdr = new Uint8Array([0, 0, 0, w, 0, 0, 0, h, 8, channels === 4 ? 6 : 2, 0, 0, 0]);
  const png = new Uint8Array([
    137, 80, 78, 71, 13, 10, 26, 10,
    ...chunk('IHDR', ihdr),
    ...chunk('IDAT', new Uint8Array(deflateSync(new Uint8Array(raw)))),
    ...chunk('IEND', new Uint8Array()),
  ]);
  return { png, pixels };
};

const embed = (mime: string, bytes: Uint8Array, w: number, h: number): EmbeddedImage => ({ mime, data: encodeBinary(bytes), width: w, height: h });

/** A host model with one sheet holding the 2D drawing `item` on its own (no line-up). */
const fixture = (img: ImageUnderlayPrint): { host: SceneModel; items: ItemDrawings } => {
  const host = emptyModel();
  host.sheets.s1 = {
    id: 's1',
    name: 'Survey',
    size: 'A3',
    number: 'A-001',
    viewports: { d1: { id: 'd1', viewId: '', itemId: 'item', number: '1', scale: 100, sheetRect: { x: 30, y: 40, w: 200, h: 150 } } },
  };
  host.sheetOrder = ['s1'];
  const items: ItemDrawings = { item: { name: 'Aerial', model: emptyModel(), underlays: [], images: [img] } };
  return { host, items };
};

const jpegPrint = (): ImageUnderlayPrint => ({
  id: 'img1',
  image: embed('image/jpeg', fakeJpeg(40, 20), 40, 20),
  placement: { x: 1000, y: 500, scale: 100, rotation: 30 },
  clip: {
    outer: [
      [2, 2],
      [38, 2],
      [38, 18],
      [2, 18],
    ],
    holes: [
      [
        [10, 8],
        [14, 8],
        [14, 12],
        [10, 12],
      ],
    ],
  },
  opacity: 0.5,
});

const latin1 = (b: Uint8Array): string => Array.from(b, (c) => String.fromCharCode(c)).join('');

describe('image references in the SVG', () => {
  it('draw as an <image> under the placement transform, clipped to the crop, at the reference opacity', () => {
    const img = jpegPrint();
    const { host, items } = fixture(img);
    const svg = sheetToSvg(host, 's1', undefined, undefined, { items });
    const tag = /<image xmlns:xlink="http:\/\/www\.w3\.org\/1999\/xlink" href="data:image\/jpeg;base64,([^"]+)" xlink:href="data:image\/jpeg;base64,([^"]+)" width="40" height="20" preserveAspectRatio="none" transform="matrix\(([^)]+)\)"\/>/.exec(svg);
    expect(tag).not.toBeNull();
    expect(tag![1]).toBe(img.image.data);
    // SVG 1.1 readers take only xlink:href: the image declares the namespace and carries both
    // (declared on the image, so a sheet without images serializes as before).
    expect(tag![2]).toBe(img.image.data);
    // The matrix sends the image's pixel corners to the placed corners on the page (y down).
    const [a, b, c, d, e, f] = tag![3].split(' ').map(Number);
    const map = (px: number, py: number) => [a * px + c * py + e, b * px + d * py + f];
    const drawing = resolveDrawing(host, host.sheets.s1, host.sheets.s1.viewports.d1, items)!;
    const fr = imagePaperFrame(img, drawing.origin!, 100, host.sheets.s1.viewports.d1.sheetRect);
    const pageH = 297;
    const bottomLeft = map(0, 20);
    expect(bottomLeft[0]).toBeCloseTo(fr.o[0], 3);
    expect(bottomLeft[1]).toBeCloseTo(pageH - fr.o[1], 3);
    const bottomRight = map(40, 20);
    expect(bottomRight[0]).toBeCloseTo(fr.o[0] + fr.ex[0], 3);
    expect(bottomRight[1]).toBeCloseTo(pageH - (fr.o[1] + fr.ex[1]), 3);
    const topLeft = map(0, 0);
    expect(topLeft[1]).toBeCloseTo(pageH - (fr.o[1] + fr.ey[1]), 3);
    // Crop: outer and hole as one even-odd clip path, and the opacity on the group.
    expect(svg).toMatch(/<clipPath id="clip-d1-img1"><path d="M[^"]+ZM[^"]+Z" clip-rule="evenodd"\/><\/clipPath>/);
    expect(svg).toContain('<g clip-path="url(#clip-d1-img1)" opacity="0.5"><image');
    // Under the drawing's own linework: inside the drawing clip, first.
    expect(svg.indexOf('<g clip-path="url(#clip-d1)">') + '<g clip-path="url(#clip-d1)">'.length).toBe(svg.indexOf('<clipPath id="clip-d1-img1">'));
  });

  it('size an image-only 2D drawing from the picture', () => {
    const img = { ...jpegPrint(), clip: undefined, placement: { x: 0, y: 0, scale: 100, rotation: 0 } };
    const { host, items } = fixture(img);
    const d = resolveDrawing(host, host.sheets.s1, host.sheets.s1.viewports.d1, items)!;
    expect(d.origin).toEqual([0, 0]);
  });
});

describe('image references in the PDF', () => {
  it('draw as an image XObject on the same paper frame, clipped and at the reference opacity', () => {
    const img = jpegPrint();
    const { host, items } = fixture(img);
    const pdf = latin1(sheetsToPdf(host, ['s1'], undefined, undefined, { items }));
    expect(pdf).toMatch(/\/Subtype \/Image \/Width 40 \/Height 20 \/ColorSpace \/DeviceRGB \/BitsPerComponent 8 \/Filter \/DCTDecode \/Length 23 >>/);
    expect(pdf).toMatch(/\/Resources << \/Font << \/F1 3 0 R >> \/XObject << \/Im0 \d+ 0 R >> \/ExtGState << \/GS0 << \/Type \/ExtGState \/ca 0.5 \/CA 0.5 >> >> >>/);
    // The cm maps the unit square onto the placed picture (points).
    const drawing = resolveDrawing(host, host.sheets.s1, host.sheets.s1.viewports.d1, items)!;
    const fr = imagePaperFrame(img, drawing.origin!, 100, host.sheets.s1.viewports.d1.sheetRect);
    const pt = (mm: number) => (mm * 72) / 25.4;
    const cm = [fr.ex[0], fr.ex[1], fr.ey[0], fr.ey[1], fr.o[0], fr.o[1]].map((n) => pt(n).toFixed(2)).join(' ');
    expect(pdf).toContain(`/GS0 gs\n${cm} cm\n/Im0 Do\nQ`);
    // Clip: two rings (outer + hole), even-odd.
    const ops = pdf.slice(0, pdf.indexOf('/GS0 gs'));
    const clip = ops.slice(ops.lastIndexOf('q\n'));
    expect(clip.split('\nh\n').length - 1).toBe(2);
    expect(clip).toContain('W* n');
    // The xref points at the image object.
    const num = Number(/\/Im0 (\d+) 0 R/.exec(pdf)![1]);
    const xref = pdf.slice(pdf.lastIndexOf('\nxref\n') + 1);
    const offset = Number(xref.split('\n')[2 + num].slice(0, 10));
    expect(pdf.slice(offset, offset + `${num} 0 obj`.length)).toBe(`${num} 0 obj`);
  });

  it('embeds an opaque PNG through the PNG predictor without decoding it', () => {
    const { png } = makePng(5, 4, 3, (x, y) => [x * 40, y * 60, 128]);
    const data = pdfImageDataSync(embed('image/png', png, 5, 4))!;
    expect(data.colorSpace).toBe('DeviceRGB');
    expect(data.filter).toContain('/Predictor 15 /Colors 3 /BitsPerComponent 8 /Columns 5');
    expect(data.alpha).toBeUndefined();
  });

  it('prepares a PNG with alpha into colour and a soft mask, and the PDF carries the mask', async () => {
    const { png, pixels } = makePng(6, 7, 4, (x, y) => [x * 30, y * 20, (x + y) * 10, 255 - x * 40]);
    const image = embed('image/png', png, 6, 7);
    expect(pdfImageDataSync(image)).toBeNull();
    const data = (await preparePdfImage(image))!;
    expect(data).not.toBeNull();
    const toBytes = (s: string) => new Uint8Array(Array.from(s, (ch) => ch.charCodeAt(0)));
    const rgb = new Uint8Array(inflateSync(toBytes(data.data)));
    const alpha = new Uint8Array(inflateSync(toBytes(data.alpha!)));
    expect(rgb.length).toBe(6 * 7 * 3);
    for (let i = 0; i < 6 * 7; i++) {
      expect([rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]]).toEqual([pixels[i * 4], pixels[i * 4 + 1], pixels[i * 4 + 2]]);
      expect(alpha[i]).toBe(pixels[i * 4 + 3]);
    }
    const img: ImageUnderlayPrint = { id: 'p', image, placement: { x: 0, y: 0, scale: 100, rotation: 0 }, opacity: 1, pdf: data };
    const { host, items } = fixture(img);
    const pdf = latin1(sheetsToPdf(host, ['s1'], undefined, undefined, { items }));
    expect(pdf).toMatch(/\/Width 6 \/Height 7 \/ColorSpace \/DeviceRGB \/BitsPerComponent 8 \/Filter \/FlateDecode \/SMask \d+ 0 R/);
    expect(pdf).toMatch(/\/Width 6 \/Height 7 \/ColorSpace \/DeviceGray \/BitsPerComponent 8 \/Filter \/FlateDecode \/Length/);
    // Opacity 1 needs no graphics state.
    expect(pdf).not.toContain('/ExtGState');
  });
});

describe('image references feed the sheet renderers', () => {
  it('an image reference becomes a print record with its placement, crop and opacity; other kinds do not', () => {
    const image = embed('image/jpeg', fakeJpeg(4, 2), 4, 2);
    const ref = {
      id: 'r1',
      name: 'aerial.jpg',
      kind: 'image' as const,
      image,
      placement: { x: 5, y: 6, scale: 2, rotation: 0 },
      clip: { outer: [[0, 0], [4, 0], [4, 2]] as [number, number][], holes: [] },
    };
    const p = imagePrintFor(ref)!;
    expect(p).toMatchObject({ id: 'r1', image, placement: ref.placement, clip: ref.clip, opacity: 0.9 });
    expect(imagePrintFor(ref)).toBe(p); // cached per record
    expect(imagePrintFor({ id: 'r2', name: 'plan.pdf', kind: 'pdf' })).toBeNull();
  });
});
