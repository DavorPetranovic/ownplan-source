/**
 * A PDF page placed in a 2D drawing (Dev Note 29b1670f): the page renders at a
 * tracing resolution and goes through the image reference pipeline, so it is
 * an image underlay at true paper size that keeps its file name and page. A
 * PDF asks which page, as lines or a picture; cancelling places nothing. pdf.js
 * and the canvas encoder are browser-only, so they are swapped for fakes here.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useStore } from '@state/store';
import {
  SCHEMA_VERSION,
  deserializeModel,
  drawsAsVector,
  emptyModel,
  pdfFallbackImage,
  serializeModel,
  type EmbeddedImage,
  type Reference,
} from '@core/index';
import { underlayPlanBounds } from '@core/view/extents';
import { useDxfDrawings } from '@state/dxf/dxfDrawings';
import { getReferenceBytes } from '@state/dxf/referenceBytes';
import type { PreparedDxf } from '@state/dxf/prepareDxf';
import { buildItemDrawings, underlayPrintOf } from '@state/itemDrawings';
import { underlayStats } from '@render/perf/underlayStats';
import { underlayKindLabel } from '@ui/panels/ReferenceProperties';
import {
  PDF_FALLBACK_MAX_DIM,
  PDF_MAX_DIM,
  isPdfBytes,
  isPdfPage,
  pageSizeLabel,
  paperScaleOf,
  pdfPageName,
  pdfPageReference,
  pdfRenderScale,
  type PdfDocument,
} from '@state/pdfReference';
import { kindFromFile, placeReferenceFile, placeReferenceFiles, askPdfPage, usePdfPagePick } from '@state/referenceImport';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

// ISO sizes in points.
const A4 = { widthPt: 595.276, heightPt: 841.89 };
const A1L = { widthPt: 2383.94, heightPt: 1683.78 };

/** A fake opened PDF: pages of the given sizes; render reports the canvas size it was asked for. */
const fakeDoc = (sizes: { widthPt: number; heightPt: number }[]): PdfDocument & { rendered: { page: number; scale: number }[] } => {
  const rendered: { page: number; scale: number }[] = [];
  return {
    pages: sizes.map((p, i) => ({ page: i + 1, ...p })),
    rendered,
    render: async (page, scale) => {
      rendered.push({ page, scale });
      const p = sizes[page - 1];
      return { canvas: {} as CanvasImageSource, width: Math.floor(p.widthPt * scale), height: Math.floor(p.heightPt * scale) };
    },
    destroy: vi.fn(),
  };
};

/** The encoder keeps the rendered size, as encodeDrawable does under PDF_MAX_DIM. */
const fakeEncode = async (p: { width: number; height: number }): Promise<EmbeddedImage> => ({
  mime: 'image/jpeg',
  data: 'aGVsbG8=',
  width: p.width,
  height: p.height,
});

describe('PDF page sizing', () => {
  it('renders a small page at 300 dpi and a large sheet at the pixel cap', () => {
    expect(pdfRenderScale(A4.widthPt, A4.heightPt)).toBeCloseTo(300 / 72);
    const s1 = pdfRenderScale(A1L.widthPt, A1L.heightPt);
    expect(A1L.widthPt * s1).toBeCloseTo(PDF_MAX_DIM);
    expect(A1L.heightPt * s1).toBeLessThan(PDF_MAX_DIM);
  });

  it('places the page at true paper size: mm per pixel = page width in mm / pixels', () => {
    expect(paperScaleOf(A4.widthPt, 2480) * 2480).toBeCloseTo(210, 1);
  });

  it('names ISO A sizes in either orientation, other sizes in mm', () => {
    expect(pageSizeLabel(A4)).toBe('A4');
    expect(pageSizeLabel(A1L)).toBe('A1');
    expect(pageSizeLabel({ widthPt: 72 * 10, heightPt: 72 * 5 })).toBe('254 × 127 mm');
  });

  it('keeps the page in the name only when the file has several', () => {
    expect(pdfPageName('plan.pdf', 1, 1)).toBe('plan.pdf');
    expect(pdfPageName('plan.pdf', 2, 3)).toBe('plan.pdf, page 2');
  });
});

describe('a PDF page becomes an image reference', () => {
  it('renders the page and records an image underlay at paper size, with the file name', async () => {
    const doc = fakeDoc([A4, A1L]);
    const meta = await pdfPageReference(doc, 2, { name: 'site.pdf', size: 1234 }, fakeEncode);
    expect(meta).not.toBeNull();
    expect(doc.rendered).toEqual([{ page: 2, scale: pdfRenderScale(A1L.widthPt, A1L.heightPt) }]);
    expect(meta!.kind).toBe('image');
    expect(meta!.name).toBe('site.pdf, page 2');
    expect(meta!.fileName).toBe('site.pdf');
    expect(meta!.mimeType).toBe('application/pdf');
    expect(meta!.size).toBe(1234);
    expect(isPdfPage(meta!)).toBe(true);
    // The picture spans the A1 sheet's 841 mm width in model mm.
    expect(meta!.image!.width * meta!.placement!.scale).toBeCloseTo(841, 0);
    expect(meta!.placement).toMatchObject({ x: 0, y: 0, rotation: 0 });
  });

  it('returns null when the page cannot encode', async () => {
    expect(await pdfPageReference(fakeDoc([A4]), 1, { name: 'x.pdf' }, async () => null)).toBeNull();
    expect(await pdfPageReference(fakeDoc([A4]), 3, { name: 'x.pdf' }, fakeEncode)).toBeNull();
  });
});

describe('placing files into the open drawing', () => {
  const pdfFile = (name = 'plan.pdf') => new File([new Uint8Array([37, 80, 68, 70])], name, { type: 'application/pdf' });
  const setup = () => useStore.setState({ model: emptyModel() });

  it('classifies PDF, DXF, DWG and images', () => {
    expect(kindFromFile({ name: 'a.PDF', type: '' })).toBe('pdf');
    expect(kindFromFile({ name: 'a.dxf', type: '' })).toBe('dxf');
    expect(kindFromFile({ name: 'a.dwg', type: '' })).toBe('dwg');
    expect(kindFromFile({ name: 'a.png', type: 'image/png' })).toBe('image');
  });

  it('a one-page PDF asks too; as a picture it lands as one image reference in one undo step', async () => {
    setup();
    const pickPage = vi.fn(async () => ({ page: 1, as: 'picture' as const }));
    const doc = fakeDoc([A4]);
    const id = await placeReferenceFile(pdfFile(), { openPdf: async () => doc, pickPage, pdfEncode: fakeEncode });
    expect(pickPage).toHaveBeenCalledWith('plan.pdf', doc.pages);
    const ref = s().model.references[id!];
    expect(ref).toMatchObject({ name: 'plan.pdf', kind: 'image', fileName: 'plan.pdf' });
    expect(ref.image).toBeTruthy();
    s().undo();
    expect(s().model.references[id!]).toBeUndefined();
    expect(doc.destroy).toHaveBeenCalled();
  });

  it('a multi-page PDF asks for the page; the chosen page is placed and selected', async () => {
    setup();
    const doc = fakeDoc([A4, A4, A1L]);
    const pickPage = vi.fn(async () => ({ page: 3, as: 'picture' as const }));
    const ids = await placeReferenceFiles([pdfFile('set.pdf')], { openPdf: async () => doc, pickPage, pdfEncode: fakeEncode });
    expect(pickPage).toHaveBeenCalledWith('set.pdf', doc.pages);
    expect(ids).toHaveLength(1);
    expect(s().model.references[ids[0]].name).toBe('set.pdf, page 3');
    expect(s().selection).toEqual({ kind: 'reference', id: ids[0] });
  });

  it('cancelling the page choice places nothing', async () => {
    setup();
    const ids = await placeReferenceFiles([pdfFile()], { openPdf: async () => fakeDoc([A4, A4]), pickPage: async () => null, pdfEncode: fakeEncode });
    expect(ids).toEqual([]);
    expect(Object.keys(s().model.references)).toEqual([]);
  });

  it('an unreadable PDF places nothing and says so', async () => {
    setup();
    const id = await placeReferenceFile(pdfFile('bad.pdf'), {
      openPdf: async () => {
        throw new Error('Invalid PDF');
      },
    });
    expect(id).toBeNull();
    expect(Object.keys(s().model.references)).toEqual([]);
    expect(s().notice).toMatch(/bad\.pdf/);
  });

  it('a page that fails to render says so and the next picked file still goes in', async () => {
    setup();
    const broken = fakeDoc([A4]);
    broken.render = async () => {
      throw new Error('render failed');
    };
    let opened = 0;
    const ids = await placeReferenceFiles([pdfFile('broken.pdf'), pdfFile('good.pdf')], {
      openPdf: async () => (opened++ === 0 ? broken : fakeDoc([A4])),
      pickPage: async () => ({ page: 1, as: 'picture' }),
      pdfEncode: fakeEncode,
    });
    expect(ids).toHaveLength(1);
    expect(s().model.references[ids[0]].name).toBe('good.pdf');
    expect(broken.destroy).toHaveBeenCalled();
  });

  it('an image that fails to encode by throwing says so and places nothing', async () => {
    setup();
    const img = new File([new Uint8Array([1])], 'bad.jpg', { type: 'image/jpeg' });
    const id = await placeReferenceFile(img, {
      encodeImage: async () => {
        throw new Error('decode');
      },
    });
    expect(id).toBeNull();
    expect(s().notice).toMatch(/bad\.jpg/);
    expect(Object.keys(s().model.references)).toEqual([]);
  });

  it('an image goes through the same pipeline, at 1 mm per pixel', async () => {
    setup();
    const img = new File([new Uint8Array([1])], 'aerial.jpg', { type: 'image/jpeg' });
    const id = await placeReferenceFile(img, { encodeImage: async () => ({ mime: 'image/jpeg', data: 'eA==', width: 10, height: 5 }) });
    expect(s().model.references[id!]).toMatchObject({ kind: 'image', name: 'aerial.jpg', placement: { scale: 1 } });
  });

  it('the PDF dialog resolves the waiting request, closes, and offers the last choice next time', async () => {
    expect(usePdfPagePick.getState().as).toBe('lines'); // lines first
    const pending = askPdfPage('x.pdf', fakeDoc([A4, A4]).pages);
    const pick = usePdfPagePick.getState().pick!;
    expect(pick.fileName).toBe('x.pdf');
    pick.resolve({ page: 2, as: 'picture' });
    expect(await pending).toEqual({ page: 2, as: 'picture' });
    expect(usePdfPagePick.getState()).toMatchObject({ pick: null, as: 'picture' });
    // Cancelling keeps the last choice.
    const again = askPdfPage('y.pdf', fakeDoc([A4]).pages);
    usePdfPagePick.getState().pick!.resolve(null);
    expect(await again).toBeNull();
    expect(usePdfPagePick.getState().as).toBe('picture');
    usePdfPagePick.setState({ as: 'lines' });
  });
});

describe('a PDF page placed as lines (v109)', () => {
  const pdfFile = (name = 'plan.pdf') => new File([new Uint8Array([37, 80, 68, 70, 45, 49])], name, { type: 'application/pdf' });
  const setup = () => useStore.setState({ model: emptyModel() });
  const prepared: PreparedDxf = {
    polylines: [
      [
        [0, 0],
        [210, 0],
        [210, 297],
      ],
    ],
    polylineMeta: [{ layer: 'pdf #ff0000', color: 0xff0000 }],
    textLabels: [{ text: 'Plan', x: 20, y: 20, height: 3, rotation: 0, layer: 'pdf', color: null, anchorX: 'left', anchorY: 'bottom' }],
    layers: {},
    bounds: { min: [0, 0], max: [210, 297] },
    entityCount: 2,
    renderedCount: 2,
    skipped: {},
  };
  const vectorDoc = (sizes: { widthPt: number; heightPt: number }[]) => {
    const doc = fakeDoc(sizes);
    return Object.assign(doc, { vector: vi.fn(async () => prepared) });
  };

  it('places kind pdf with its page, bytes out of band once per file and the drawing cached, in one undo step', async () => {
    setup();
    const doc = vectorDoc([A4, A1L]);
    const id = await placeReferenceFile(pdfFile('set.pdf'), { openPdf: async () => doc, pickPage: async () => ({ page: 2, as: 'lines' }), pdfEncode: fakeEncode });
    const ref = s().model.references[id!];
    expect(ref).toMatchObject({ kind: 'pdf', page: 2, name: 'set.pdf, page 2', fileName: 'set.pdf', mimeType: 'application/pdf' });
    expect(ref.placement).toEqual({ x: 0, y: 0, scale: 1, rotation: 0 });
    expect(ref.pageSize![0]).toBeCloseTo(841, 0);
    expect(ref.pageSize![1]).toBeCloseTo(594, 0);
    expect(doc.vector).toHaveBeenCalledWith(2);
    expect(drawsAsVector(ref)).toBe(true);
    expect(useDxfDrawings.getState().entries[id!]).toEqual({ status: 'ready', prepared });
    // The bytes are stored under the file's content hash, so a second page of the same file shares them.
    expect(ref.bytesKey).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(isPdfBytes((await getReferenceBytes(ref.bytesKey!))!)).toBe(true);
    const id2 = await placeReferenceFile(pdfFile('set.pdf'), { openPdf: async () => vectorDoc([A4, A1L]), pickPage: async () => ({ page: 1, as: 'lines' }), pdfEncode: fakeEncode });
    expect(s().model.references[id2!].bytesKey).toBe(ref.bytesKey);
    // The page travels as a picture too, for a device without the bytes.
    expect(doc.rendered).toHaveLength(1);
    expect(ref.image?.width).toBe(PDF_FALLBACK_MAX_DIM);
    s().undo();
    s().undo();
    expect(s().model.references[id!]).toBeUndefined();
    expect(doc.destroy).toHaveBeenCalled();
  });

  it('where the bytes are missing, the page draws and prints as its picture at the same size and crop', () => {
    const image = { mime: 'image/jpeg', data: 'aGVsbG8=', width: 4096, height: 2898 };
    const ref: Reference = {
      id: 'r1',
      name: 'plan.pdf',
      kind: 'pdf',
      page: 1,
      pageSize: [841, 594],
      image,
      placement: { x: 1000, y: 0, scale: 100, rotation: 0 },
      clip: { outer: [[0, 0], [841, 0], [841, 297], [0, 297]], holes: [] },
    };
    const fb = pdfFallbackImage(ref)!;
    expect(fb.kind).toBe('image');
    expect(fb.placement!.scale * image.width).toBeCloseTo(841 * 100); // the same paper width, at the same scale
    expect(fb.clip!.outer[1][0]).toBeCloseTo(image.width);
    expect(pdfFallbackImage(ref)).toBe(fb); // the same object per record
    expect(pdfFallbackImage({ ...ref, image: undefined })).toBeNull();
    useDxfDrawings.setState({ entries: { r1: { status: 'error', error: 'File data not found on this device.' } } });
    const m = { ...emptyModel(), references: { r1: ref } };
    // A 2D drawing (parked) holding the page.
    const state = { activeSpaceId: 'host', spaceOrder: ['host', 'd1'], spaces: { host: { id: 'host', name: 'Model' }, d1: { id: 'd1', name: 'Plan', kind: '2d' } }, model: emptyModel(), inactiveSpaceData: { d1: { model: m } } };
    const items = buildItemDrawings(state as never, false);
    expect(items.d1.underlays).toEqual([]);
    expect(items.d1.images?.map((i) => i.placement.scale)).toEqual([fb.placement!.scale]);
    useDxfDrawings.setState({ entries: {} });
  });

  it('a page without line work (null) asked for as lines goes in as the picture and says so', async () => {
    setup();
    const doc = Object.assign(fakeDoc([A4]), { vector: vi.fn(async () => null) });
    const id = await placeReferenceFile(pdfFile(), { openPdf: async () => doc, pickPage: async () => ({ page: 1, as: 'lines' }), pdfEncode: fakeEncode });
    expect(s().model.references[id!]).toMatchObject({ kind: 'image', name: 'plan.pdf' });
    expect(drawsAsVector(s().model.references[id!])).toBe(false);
    expect(s().notice).toBe('plan.pdf has no lines to draw: placed as a picture.');
  });

  it('a page with line work placed as a picture is never converted', async () => {
    setup();
    const doc = vectorDoc([A4, A4]);
    const id = await placeReferenceFile(pdfFile('set.pdf'), { openPdf: async () => doc, pickPage: async () => ({ page: 2, as: 'picture' }), pdfEncode: fakeEncode });
    expect(doc.vector).not.toHaveBeenCalled();
    expect(s().model.references[id!]).toMatchObject({ kind: 'image', name: 'set.pdf, page 2' });
    expect(drawsAsVector(s().model.references[id!])).toBe(false);
  });

  it('draws, frames and prints through the DXF path', () => {
    const ref = { id: 'r1', name: 'plan.pdf', kind: 'pdf' as const, page: 1, placement: { x: 1000, y: 0, scale: 1, rotation: 0 } };
    // The perf accounting mirrors what References2D mounts.
    const stats = underlayStats(
      { activeSpaceId: 's', spaces: {}, model: { references: { r1: ref, old: { id: 'old', kind: 'pdf' } } }, inactiveSpaceData: {} },
      { entries: { r1: { status: 'ready', prepared } } } as never,
    );
    expect(stats.underlays).toEqual([{ id: 'r1', source: 'active', texts: 1, segments: 2 }]);
    const m = { ...emptyModel(), references: { r1: ref } };
    const b = underlayPlanBounds(m, () => prepared.bounds);
    expect(b).toMatchObject({ minX: 1000, maxX: 1210, maxY: 297 });
    const print = underlayPrintOf(ref, prepared);
    expect(print.lines[0]).toMatchObject({ color: '#ff0000', points: [[1000, 0], [1210, 0], [1210, 297]] });
    expect(print.texts[0]).toMatchObject({ text: 'Plan', at: [1020, 20] });
    expect(underlayKindLabel(ref)).toBe('PDF page');
    expect(underlayKindLabel({ kind: 'image', mimeType: 'application/pdf' })).toBe('PDF page (picture)');
  });

  it('the load keeps a whole page number, a page size and a bytes key, and drops malformed ones', () => {
    const m = emptyModel();
    const ref = (id: string, page: unknown, extra: object = {}) => ({ id, name: id, kind: 'pdf', page, ...extra }) as unknown as Reference;
    m.references = {
      a: ref('a', 3, { pageSize: [210, 297], bytesKey: 'sha256:ab' }),
      b: ref('b', 0, { pageSize: [210, -1], bytesKey: '' }),
      c: ref('c', '2', { pageSize: [210], bytesKey: 7 }),
      d: ref('d', 1.5),
    };
    const back = deserializeModel(serializeModel(m));
    expect(back.references.a.pageSize).toEqual([210, 297]);
    expect(back.references.a.bytesKey).toBe('sha256:ab');
    for (const k of ['b', 'c']) {
      expect('pageSize' in back.references[k]).toBe(false);
      expect('bytesKey' in back.references[k]).toBe(false);
    }
    expect(back.version).toBe(SCHEMA_VERSION);
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(120);
    expect(back.references.a.page).toBe(3);
    expect('page' in back.references.b).toBe(false);
    expect('page' in back.references.c).toBe(false);
    expect('page' in back.references.d).toBe(false);
    expect(drawsAsVector(back.references.b)).toBe(false);
  });
});
