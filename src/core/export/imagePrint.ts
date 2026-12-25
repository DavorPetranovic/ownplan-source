/**
 * Image references on paper (gap G30): the placement frame both emitters
 * share, the visible region (the crop, else the whole picture), and the PDF
 * image XObject payload.
 *
 * The SVG and the on-screen sheet draw the embedded file itself (`<image>`
 * under a transform). A PDF takes JPEG bytes as they are (DCTDecode) and an
 * opaque 8-bit PNG's compressed rows as they are (FlateDecode with the PNG
 * predictor). A PNG with alpha needs its rows inflated and split into colour
 * and a soft mask: `preparePdfImage` does that asynchronously (the platform's
 * DecompressionStream), and the export stores the result on the print record
 * before the synchronous emitter runs.
 */
import { DEFAULT_PLACEMENT, type EmbeddedImage, type Reference, type SceneModel } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { refWorldFromLocal } from '../geometry/placement';
import { decodeBinary } from '../mesh/imported';
import { placeModelPointOnPaper, type PaperRect } from '../paper/scale';
import type { ImageUnderlayPrint, PdfImageData } from '../layout/drawings';

/**
 * An image reference ready for paper (G30), kept per reference record so a
 * caller that prepares its PDF payload (`pdf`) and the emitter see the same
 * object until the reference changes. Null for a reference with no pixels.
 */
const printCache = new WeakMap<Reference, ImageUnderlayPrint>();
export const imageReferencePrint = (ref: Reference): ImageUnderlayPrint | null => {
  if (ref.kind !== 'image' || !ref.image) return null;
  const hit = printCache.get(ref);
  if (hit) return hit;
  const print: ImageUnderlayPrint = {
    id: ref.id,
    image: ref.image,
    placement: ref.placement ?? DEFAULT_PLACEMENT,
    ...(ref.clip ? { clip: ref.clip } : {}),
    opacity: ref.opacity ?? 0.9,
  };
  printCache.set(ref, print);
  return print;
};

/**
 * The image references a plan drawing of `m` prints under its linework: every
 * one with pixels, as the plan canvas draws them (References2D) on each storey.
 */
export const planImagePrints = (m: Pick<SceneModel, 'references'>): ImageUnderlayPrint[] =>
  Object.values(m.references ?? {}).flatMap((ref) => imageReferencePrint(ref) ?? []);

/** Model points of the picture's local corners: bottom-left, bottom-right, top-left. */
export const imageModelFrame = (u: ImageUnderlayPrint): { o: Vec2; x: Vec2; y: Vec2 } => ({
  o: refWorldFromLocal(u.placement, [0, 0]),
  x: refWorldFromLocal(u.placement, [u.image.width, 0]),
  y: refWorldFromLocal(u.placement, [0, u.image.height]),
});

/** The visible region in model coordinates: the crop (outer, then holes), else the picture's rectangle. */
export const imageVisibleRings = (u: ImageUnderlayPrint): Vec2[][] => {
  const { width: w, height: h } = u.image;
  const local: Vec2[][] =
    u.clip && u.clip.outer.length >= 3
      ? [u.clip.outer, ...u.clip.holes.filter((r) => r.length >= 3)]
      : [
          [
            [0, 0],
            [w, 0],
            [w, h],
            [0, h],
          ],
        ];
  return local.map((ring) => ring.map((p) => refWorldFromLocal(u.placement, p)));
};

/** The picture's frame on paper (mm, y up): bottom-left corner and its two edge vectors. */
export const imagePaperFrame = (
  u: ImageUnderlayPrint,
  origin: Vec2,
  scale: number,
  rect: PaperRect,
): { o: [number, number]; ex: [number, number]; ey: [number, number] } => {
  const f = imageModelFrame(u);
  const o = placeModelPointOnPaper(f.o, origin, scale, rect);
  const x = placeModelPointOnPaper(f.x, origin, scale, rect);
  const y = placeModelPointOnPaper(f.y, origin, scale, rect);
  return { o, ex: [x[0] - o[0], x[1] - o[1]], ey: [y[0] - o[0], y[1] - o[1]] };
};

/** Bytes as a binary string, one char per byte (the PDF assembler's stream form). */
export const binaryString = (bytes: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return s;
};

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

interface PngInfo {
  width: number;
  height: number;
  depth: number;
  colorType: number;
  interlace: number;
  idat: Uint8Array;
}

/** IHDR and the concatenated IDAT stream of a PNG, or null when it is not one. */
export const pngInfo = (b: Uint8Array): PngInfo | null => {
  if (b.length < 33 || PNG_SIGNATURE.some((v, i) => b[i] !== v)) return null;
  const u32 = (i: number) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
  let info: Omit<PngInfo, 'idat'> | null = null;
  const parts: Uint8Array[] = [];
  let at = 8;
  while (at + 8 <= b.length) {
    const len = u32(at);
    const type = String.fromCharCode(b[at + 4], b[at + 5], b[at + 6], b[at + 7]);
    const data = b.subarray(at + 8, at + 8 + len);
    if (type === 'IHDR') info = { width: u32(at + 8), height: u32(at + 12), depth: data[8], colorType: data[9], interlace: data[12] };
    else if (type === 'IDAT') parts.push(data);
    else if (type === 'IEND') break;
    at += 12 + len;
  }
  if (!info || parts.length === 0) return null;
  const idat = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    idat.set(p, o);
    o += p.length;
  }
  return { ...info, idat };
};

/** Size and component count of a JPEG (its first start-of-frame marker), or null. */
export const jpegInfo = (b: Uint8Array): { width: number; height: number; components: number } | null => {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  let at = 2;
  while (at + 4 <= b.length) {
    if (b[at] !== 0xff) return null;
    const marker = b[at + 1];
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      at += 2;
      continue;
    }
    const len = (b[at + 2] << 8) | b[at + 3];
    const sof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (sof && at + 9 < b.length)
      return { height: (b[at + 5] << 8) | b[at + 6], width: (b[at + 7] << 8) | b[at + 8], components: b[at + 9] };
    at += 2 + len;
  }
  return null;
};

const COLOR_SPACE: Record<number, PdfImageData['colorSpace']> = { 1: 'DeviceGray', 3: 'DeviceRGB', 4: 'DeviceCMYK' };

/**
 * The PDF payload of an embedded image that needs no decoding: JPEG as is,
 * an opaque non-interlaced 8-bit gray or RGB PNG through the PNG predictor.
 * Null for anything else (a PNG with alpha needs {@link preparePdfImage}).
 */
export const pdfImageDataSync = (img: EmbeddedImage): PdfImageData | null => {
  const bytes = decodeBinary(img.data);
  const jpg = jpegInfo(bytes);
  if (jpg) {
    const colorSpace = COLOR_SPACE[jpg.components];
    if (!colorSpace) return null;
    return { width: jpg.width, height: jpg.height, colorSpace, filter: '/Filter /DCTDecode', data: binaryString(bytes) };
  }
  const png = pngInfo(bytes);
  if (!png || png.depth !== 8 || png.interlace !== 0 || (png.colorType !== 0 && png.colorType !== 2)) return null;
  const colors = png.colorType === 0 ? 1 : 3;
  return {
    width: png.width,
    height: png.height,
    colorSpace: colors === 1 ? 'DeviceGray' : 'DeviceRGB',
    filter: `/Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors ${colors} /BitsPerComponent 8 /Columns ${png.width} >>`,
    data: binaryString(png.idat),
  };
};

type Codec = 'inflate' | 'deflate';

const runStream = async (bytes: Uint8Array, codec: Codec): Promise<Uint8Array | null> => {
  const g = globalThis as unknown as {
    DecompressionStream?: new (f: string) => TransformStream<Uint8Array, Uint8Array>;
    CompressionStream?: new (f: string) => TransformStream<Uint8Array, Uint8Array>;
  };
  const Ctor = codec === 'inflate' ? g.DecompressionStream : g.CompressionStream;
  if (!Ctor) return null;
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new Ctor('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
};

/** Undo the PNG row filters (8-bit samples, `bpp` bytes per pixel). */
export const unfilterPng = (raw: Uint8Array, width: number, height: number, bpp: number): Uint8Array | null => {
  const stride = width * bpp;
  if (raw.length < height * (stride + 1)) return null;
  const out = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const type = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const row = y * stride;
    const up = row - stride;
    for (let i = 0; i < stride; i++) {
      const x = raw[src + i];
      const a = i >= bpp ? out[row + i - bpp] : 0;
      const b = y > 0 ? out[up + i] : 0;
      const c = i >= bpp && y > 0 ? out[up + i - bpp] : 0;
      let v: number;
      if (type === 0) v = x;
      else if (type === 1) v = x + a;
      else if (type === 2) v = x + b;
      else if (type === 3) v = x + ((a + b) >> 1);
      else if (type === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      } else return null;
      out[row + i] = v & 0xff;
    }
  }
  return out;
};

/**
 * The PDF payload of any embedded image the platform can decode: the
 * synchronous forms, else an 8-bit gray+alpha or RGBA PNG inflated, split
 * into colour and a soft mask, and deflated again. Null when neither works
 * (no compression streams, or a PNG form not handled: palette, 16-bit, interlaced).
 */
export const preparePdfImage = async (img: EmbeddedImage): Promise<PdfImageData | null> => {
  const direct = pdfImageDataSync(img);
  if (direct) return direct;
  const png = pngInfo(decodeBinary(img.data));
  if (!png || png.depth !== 8 || png.interlace !== 0 || (png.colorType !== 4 && png.colorType !== 6)) return null;
  const raw = await runStream(png.idat, 'inflate');
  if (!raw) return null;
  const colors = png.colorType === 4 ? 1 : 3;
  const px = unfilterPng(raw, png.width, png.height, colors + 1);
  if (!px) return null;
  const n = png.width * png.height;
  const color = new Uint8Array(n * colors);
  const alpha = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < colors; k++) color[i * colors + k] = px[i * (colors + 1) + k];
    alpha[i] = px[i * (colors + 1) + colors];
  }
  const [cz, az] = await Promise.all([runStream(color, 'deflate'), runStream(alpha, 'deflate')]);
  if (!cz || !az) return null;
  return {
    width: png.width,
    height: png.height,
    colorSpace: colors === 1 ? 'DeviceGray' : 'DeviceRGB',
    filter: '/Filter /FlateDecode',
    data: binaryString(cz),
    alpha: binaryString(az),
  };
};
