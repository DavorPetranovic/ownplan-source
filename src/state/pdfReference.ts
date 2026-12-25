/**
 * A PDF page as an underlay (Dev Note 29b1670f). A page with line work stays
 * vector: its paths and text convert to the DXF prepared form (`pdfVector.ts`)
 * and the reference (kind 'pdf', with its `page`) draws, snaps and prints
 * through the DXF path, the PDF bytes kept out of band like a DXF's; its
 * pictures (images, shadings) render on their own as a layer under the line
 * work (`preparePdfPageWithPictures`, `pdfPictures.ts`). A page of
 * images only (a scan) is rendered with pdf.js and fed into the image
 * reference pipeline (`encodeDrawable`), as every PDF page was before v109.
 * pdf.js loads lazily (its own chunk and worker), so the main bundle does not
 * carry it.
 *
 * Size: a PDF page has a physical size (points, 1/72 inch). The page is placed
 * at true paper size, 1 model mm per paper mm: `placement.scale` (model mm per
 * pixel) is the page width in mm over the rendered pixel width. A 1:100 plan
 * then needs a scale of 100 times that to line up with the model.
 */
import { DEFAULT_PLACEMENT, type EmbeddedImage, type Reference } from '@core/index';
import { encodeDrawable } from './imageReference';
import type { PreparedDxf } from './dxf/prepareDxf';
import { renderPdfPictures, type PicturesPage, type PicturesRenderOptions } from './pdfPictures';
import { preparePdfPageParts, type PdfPageSource, type PreparePdfOptions } from './pdfVector';

/** Longest side of a rendered page, in pixels (the texture and save budget). */
export const PDF_MAX_DIM = 4096;
/** Finest rendering, in dots per inch (an A4 page reaches it under the pixel cap). */
export const PDF_MAX_DPI = 300;
/**
 * Longest side of the picture a vector page carries for a device without its
 * PDF (half the picture cap: a quarter of the pixels in the save).
 */
export const PDF_FALLBACK_MAX_DIM = 2048;
const MM_PER_PT = 25.4 / 72;

/** One page's size in points, with its 1-based number. */
export interface PdfPageInfo {
  page: number;
  widthPt: number;
  heightPt: number;
}

/** A canvas a page was drawn on (white background, so it encodes opaque). */
export interface RenderedPage {
  canvas: CanvasImageSource;
  width: number;
  height: number;
}

/** An opened PDF: its page sizes, a page renderer, and a release. */
export interface PdfDocument {
  pages: PdfPageInfo[];
  render: (page: number, scale: number) => Promise<RenderedPage | null>;
  /**
   * The page as vector line work (pdfVector.ts), or null when it should stay
   * raster (`force`: convert it anyway). Absent = raster only.
   */
  vector?: (page: number, opts?: { force?: boolean }) => Promise<PreparedDxf | null>;
  destroy: () => void;
}

/** Opens PDF bytes; swapped out in tests (pdf.js needs a browser canvas). */
export type PdfOpener = (bytes: Uint8Array) => Promise<PdfDocument>;

/** Paper size of a page in mm. */
export const pageSizeMm = (p: Pick<PdfPageInfo, 'widthPt' | 'heightPt'>): { w: number; h: number } => ({
  w: p.widthPt * MM_PER_PT,
  h: p.heightPt * MM_PER_PT,
});

/** The render scale (pixels per point) for a page: the DPI cap, or the pixel cap for large sheets. */
export const pdfRenderScale = (widthPt: number, heightPt: number, maxDim = PDF_MAX_DIM, maxDpi = PDF_MAX_DPI): number => {
  const longest = Math.max(widthPt, heightPt, 1);
  return Math.min(maxDim / longest, maxDpi / 72);
};

/** Model mm per image pixel that puts the page at true paper size. */
export const paperScaleOf = (widthPt: number, pixelWidth: number): number => (widthPt * MM_PER_PT) / Math.max(1, pixelWidth);

/** "A1", "A3", ... when the page is an ISO A size (either orientation, 2 mm slack), else "841 × 594 mm". */
export const pageSizeLabel = (p: Pick<PdfPageInfo, 'widthPt' | 'heightPt'>): string => {
  const { w, h } = pageSizeMm(p);
  const long = Math.max(w, h);
  const short = Math.min(w, h);
  const n = ISO_A.findIndex(([L, S]) => Math.abs(long - L) <= 2 && Math.abs(short - S) <= 2);
  return n >= 0 ? `A${n}` : `${Math.round(w)} × ${Math.round(h)} mm`;
};

/** ISO A0..A5, long side by short side, in mm. */
const ISO_A: readonly [number, number][] = [
  [1189, 841],
  [841, 594],
  [594, 420],
  [420, 297],
  [297, 210],
  [210, 148],
];

/** The reference name for a page: the file name, with the page when the file has several. */
export const pdfPageName = (fileName: string, page: number, pageCount: number): string =>
  pageCount > 1 ? `${fileName}, page ${page}` : fileName;

/** pdf.js, loaded on first use with its worker (both their own chunks). */
const loadPdfjs = async () => {
  const [pdfjs, worker] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]);
  if (!pdfjs.GlobalWorkerOptions.workerSrc) pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  return pdfjs;
};

/** The browser opener: pdf.js parses the bytes, pages render onto a fresh canvas. */
export const openPdfWithPdfjs: PdfOpener = async (bytes) => {
  const pdfjs = await loadPdfjs();
  // pdf.js may transfer the buffer to its worker: hand it a copy.
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const pages: PdfPageInfo[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const vp = page.getViewport({ scale: 1 });
    pages.push({ page: n, widthPt: vp.width, heightPt: vp.height });
  }
  return {
    pages,
    render: async (n, scale) => {
      const page = await doc.getPage(n);
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      await page.render({ canvas, viewport, background: '#ffffff' }).promise;
      return { canvas, width: canvas.width, height: canvas.height };
    },
    vector: async (n, opts) => {
      const layers = doc.getOptionalContentConfig();
      return preparePdfPageWithPictures(await doc.getPage(n), { ...opts, layers });
    },
    destroy: () => void doc.loadingTask.destroy(),
  };
};

/**
 * A page as vector line work with its pictures layer: the walk
 * (`preparePdfPageParts`), then, when the page paints pictures, the page
 * rendered with only them (`renderPdfPictures`, the DPI and pixel caps) on
 * `prepared.pictures`; they no longer count as skipped. A pictures render that
 * fails or renders nothing gives the page walked again with no picture hiding
 * anything (`occludeByPictures` false): the line work and fills whole, a
 * warning, no pictures.
 */
export const preparePdfPageWithPictures = async (
  page: PdfPageSource & PicturesPage,
  opts: PreparePdfOptions & Pick<PicturesRenderOptions, 'createCanvas' | 'encode'> = {},
): Promise<PreparedDxf | null> => {
  const { prepared, ops, picturesRect, pictureFills } = await preparePdfPageParts(page, opts);
  if (!prepared || !picturesRect) return prepared;
  let failure: unknown = null;
  try {
    const pictures = await renderPdfPictures(page, ops, picturesRect, {
      maxDim: PDF_MAX_DIM,
      maxDpi: PDF_MAX_DPI,
      ...(opts.layers ? { layers: Promise.resolve(opts.layers) } : {}),
      createCanvas: opts.createCanvas,
      encode: opts.encode,
      ...(pictureFills.length ? { keepFills: new Set(pictureFills) } : {}),
    });
    if (pictures) {
      prepared.pictures = pictures;
      delete prepared.skipped.image;
      delete prepared.skipped.shading;
      return prepared;
    }
    failure = 'nothing rendered';
  } catch (e) {
    failure = e;
  }
  // The walk cut the line work and fills under the pictures; without them those parts must come back.
  console.warn('The PDF page pictures could not be rendered; the page shows its line work only.', failure);
  return (await preparePdfPageParts(page, { ...opts, occludeByPictures: false })).prepared;
};

/** Encodes a rendered page; swapped out in tests. */

/** One page rendered and encoded as a picture (the DPI and pixel caps), with its size; null when it cannot render or encode. */
export const pdfPagePicture = async (
  doc: PdfDocument,
  page: number,
  encode: PageEncoder = encodePage,
  maxDim = PDF_MAX_DIM,
): Promise<{ info: PdfPageInfo; image: EmbeddedImage } | null> => {
  const info = doc.pages.find((p) => p.page === page);
  if (!info) return null;
  const rendered = await doc.render(page, pdfRenderScale(info.widthPt, info.heightPt, maxDim));
  if (!rendered) return null;
  const image = await encode(rendered);
  return image ? { info, image } : null;
};
export type PageEncoder = (page: RenderedPage) => Promise<EmbeddedImage | null>;
const encodePage: PageEncoder = (p) => encodeDrawable(p.canvas, p.width, p.height, PDF_MAX_DIM);

/**
 * One page of an opened PDF as a new image reference record (no id yet), at
 * true paper size about the space origin. Null when the page cannot render or
 * encode.
 */
export const pdfPageReference = async (
  doc: PdfDocument,
  page: number,
  file: { name: string; size?: number },
  encode: PageEncoder = encodePage,
): Promise<Omit<Reference, 'id'> | null> => {
  const pic = await pdfPagePicture(doc, page, encode);
  if (!pic) return null;
  const { info, image } = pic;
  return {
    name: pdfPageName(file.name, page, doc.pages.length),
    kind: 'image',
    fileName: file.name,
    mimeType: 'application/pdf',
    ...(file.size != null ? { size: file.size } : {}),
    addedAt: Date.now(),
    placement: { ...DEFAULT_PLACEMENT, scale: paperScaleOf(info.widthPt, image.width) },
    image,
  };
};

/** True for a reference made from a PDF page. */
export const isPdfPage = (r: Pick<Reference, 'mimeType' | 'fileName'>): boolean =>
  r.mimeType === 'application/pdf' || /\.pdf$/i.test(r.fileName ?? '');

/**
 * One page of a PDF as a new vector reference record (no id yet, v109): kind
 * 'pdf' with its page, at true paper size (the prepared drawing is in paper
 * mm, so the default placement). The bytes go out of band like a DXF's, under
 * `bytesKey`; `image` is the page as a picture for a device without them.
 */
export const pdfVectorReference = (
  page: number,
  pageCount: number,
  file: { name: string; size?: number },
  extra: Pick<Reference, 'pageSize' | 'bytesKey' | 'image'> = {},
): Omit<Reference, 'id'> => ({
  name: pdfPageName(file.name, page, pageCount),
  kind: 'pdf',
  page,
  ...extra,
  fileName: file.name,
  mimeType: 'application/pdf',
  ...(file.size != null ? { size: file.size } : {}),
  addedAt: Date.now(),
  placement: { ...DEFAULT_PLACEMENT },
});

/** Opened documents shared by the pages converting from one stored file at once (key: its bytes key). */
const sharedDocs = new Map<string, { doc: Promise<PdfDocument>; users: number }>();

/**
 * A stored PDF's page as vector line work, for the underlay cache after a
 * reload. The page converts even if it would now be placed as a picture (it
 * was placed as vector). Pages of one file loading together (`key`, the
 * bytes key) share one opened document. Throws when the file cannot be read
 * or has no such page.
 */
export const loadPdfVectorPage = async (
  bytes: ArrayBuffer,
  page: number,
  open: PdfOpener = openPdfWithPdfjs,
  key?: string,
): Promise<PreparedDxf> => {
  let slot = key ? sharedDocs.get(key) : undefined;
  if (!slot) {
    slot = { doc: open(new Uint8Array(bytes)), users: 0 };
    if (key) sharedDocs.set(key, slot);
  }
  slot.users++;
  try {
    const doc = await slot.doc;
    if (!doc.vector) throw new Error('This file cannot be drawn as lines.');
    if (doc.pages.length && !doc.pages.some((p) => p.page === page)) throw new Error(`The file has no page ${page}.`);
    const prepared = await doc.vector(page, { force: true });
    if (!prepared) throw new Error(`Page ${page} has no line work.`);
    return prepared;
  } finally {
    if (--slot.users === 0) {
      if (key && sharedDocs.get(key) === slot) sharedDocs.delete(key);
      slot.doc.then((d) => d.destroy()).catch(() => undefined);
    }
  }
};

/** The SHA-256 of file bytes as a reference bytes key ("sha256:<hex>"): one stored copy per file. */
export const contentBytesKey = async (bytes: ArrayBuffer): Promise<string> => {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return 'sha256:' + Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
};

/** True when stored reference bytes are a PDF (a "%PDF" header in the first 1 KB, as readers allow). */
export const isPdfBytes = (bytes: ArrayBuffer): boolean => {
  const b = new Uint8Array(bytes, 0, Math.min(1024, bytes.byteLength));
  for (let i = 0; i + 3 < b.length; i++) {
    if (b[i] === 0x25 && b[i + 1] === 0x50 && b[i + 2] === 0x44 && b[i + 3] === 0x46) return true;
  }
  return false;
};
