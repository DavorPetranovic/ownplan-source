/**
 * Placing a file in a 2D drawing as an underlay (Dev Note 29b1670f): a PDF
 * page, an image or a DXF drawing. The entry point is the 2D drawing's row in
 * the Navigator (Place PDF, image or DXF...); the file lands in the drawing
 * that is open, which the row opens first.
 *
 * - An image embeds its re-compressed pixels (`encodeImageFile`).
 * - A PDF asks which page, and whether it goes in as lines or as a picture
 *   (`PdfPageDialog`). Lines: kind 'pdf', bytes out of band like a DXF,
 *   `pdfVector.ts`, with its picture for other devices. Picture: the page is
 *   rendered and embedded like an image (`pdfReference.ts`). Both land at true
 *   paper size. A page with no lines to draw goes in as a picture and says so.
 * - A DXF keeps its bytes in IndexedDB and is parsed now, so it draws at once.
 *
 * Each placed file is one undo step and ends selected, so its Properties
 * (placement, opacity) and palette (Set origin, Rotate, Crop, Delete) are up.
 */
import { create } from 'zustand';
import { DEFAULT_PLACEMENT, type Id, type ReferenceKind } from '@core/index';
import { useStore } from './store';
import { encodeImageFile } from './imageReference';
import { putReferenceBytes } from './dxf/referenceBytes';
import { primeDxf, primePrepared } from './dxf/dxfDrawings';
import {
  contentBytesKey,
  openPdfWithPdfjs,
  pageSizeMm,
  PDF_FALLBACK_MAX_DIM,
  pdfPagePicture,
  pdfPageReference,
  pdfVectorReference,
  type PdfOpener,
  type PdfPageInfo,
} from './pdfReference';

/** What the file picker offers. */
export const REFERENCE_ACCEPT = '.pdf,application/pdf,.dxf,image/*';

/** Classify a picked file from its extension / MIME type ('dwg' is kept for old files only). */
export const kindFromFile = (file: Pick<File, 'name' | 'type'>): ReferenceKind => {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'pdf' || file.type === 'application/pdf') return 'pdf';
  if (ext === 'dxf') return 'dxf';
  if (ext === 'dwg') return 'dwg';
  return 'image';
};

/** How a PDF page goes in: its paths and text as line work, or the page as a picture. */
export type PdfPlaceAs = 'lines' | 'picture';

/** The user's answer to the PDF dialog: which page, and how it goes in. */
export interface PdfPlacement {
  page: number;
  as: PdfPlaceAs;
}

/** The PDF dialog's open request (one at a time). */
export interface PdfPagePick {
  fileName: string;
  pages: PdfPageInfo[];
  resolve: (choice: PdfPlacement | null) => void;
}

/**
 * The PDF dialog state (PdfPageDialog renders it). `as` is the last choice
 * made, offered first next time.
 */
export const usePdfPagePick = create<{ pick: PdfPagePick | null; as: PdfPlaceAs }>(() => ({ pick: null, as: 'lines' }));

/** Ask which page of a PDF to place, and as lines or a picture; null when the user cancels. */
export const askPdfPage = (fileName: string, pages: PdfPageInfo[]): Promise<PdfPlacement | null> =>
  new Promise((resolve) => {
    usePdfPagePick.getState().pick?.resolve(null);
    usePdfPagePick.setState({
      pick: {
        fileName,
        pages,
        resolve: (choice) => {
          usePdfPagePick.setState(choice ? { pick: null, as: choice.as } : { pick: null });
          resolve(choice);
        },
      },
    });
  });

export interface ImportDeps {
  openPdf?: PdfOpener;
  pickPage?: (fileName: string, pages: PdfPageInfo[]) => Promise<PdfPlacement | null>;
  encodeImage?: typeof encodeImageFile;
  pdfEncode?: Parameters<typeof pdfPageReference>[3];
}

/** "plan.pdf" or "Page 2 of plan.pdf", for a notice. */
const pdfPageLabel = (fileName: string, page: number, pages: number): string => (pages > 1 ? `Page ${page} of ${fileName}` : fileName);

const fail = (file: File) => useStore.getState().setNotice(`Couldn't read ${file.name}.`);

/**
 * Place one file into the active 2D drawing; returns the new reference id, or
 * null. A file that cannot be read, rendered or stored gives a notice and
 * leaves nothing behind, so the next picked file still goes in.
 */
export const placeReferenceFile = async (file: File, deps: ImportDeps = {}): Promise<Id | null> => {
  try {
    return await placeOne(file, deps);
  } catch {
    fail(file);
    return null;
  }
};

const placeOne = async (file: File, deps: ImportDeps): Promise<Id | null> => {
  const s = useStore.getState();
  const kind = kindFromFile(file);
  if (kind === 'pdf') {
    let doc;
    try {
      doc = await (deps.openPdf ?? openPdfWithPdfjs)(new Uint8Array(await file.arrayBuffer()));
    } catch {
      fail(file);
      return null;
    }
    try {
      if (!doc.pages.length) {
        fail(file);
        return null;
      }
      const choice = await (deps.pickPage ?? askPdfPage)(file.name, doc.pages);
      if (!choice) return null;
      const { page } = choice;
      // As lines (v109): the bytes go out of band like a DXF's, once per file
      // (keyed by content hash, shared by its pages), and the converted page is
      // cached, so it draws at once. The page also travels as a picture in the
      // model, drawn where the bytes are not (another device, a cleared browser).
      const vector = choice.as === 'lines' && doc.vector ? await doc.vector(page) : null;
      if (choice.as === 'lines' && !vector) useStore.getState().setNotice(`${pdfPageLabel(file.name, page, doc.pages.length)} has no lines to draw: placed as a picture.`);
      if (vector) {
        const buf = await file.arrayBuffer();
        const bytesKey = await contentBytesKey(buf);
        await putReferenceBytes(bytesKey, buf);
        const pic = await pdfPagePicture(doc, page, deps.pdfEncode, PDF_FALLBACK_MAX_DIM);
        const info = doc.pages.find((p) => p.page === page);
        const size = info ? pageSizeMm(info) : null;
        const id = useStore.getState().addReference(
          pdfVectorReference(page, doc.pages.length, { name: file.name, size: file.size }, {
            bytesKey,
            ...(size ? { pageSize: [size.w, size.h] as [number, number] } : {}),
            ...(pic ? { image: pic.image } : {}),
          }),
        );
        primePrepared(id, vector);
        return id;
      }
      // As a picture: the page rendered and embedded like an image.
      const meta = await pdfPageReference(doc, page, { name: file.name, size: file.size }, deps.pdfEncode);
      if (!meta) {
        fail(file);
        return null;
      }
      return useStore.getState().addReference(meta);
    } finally {
      doc.destroy();
    }
  }
  if (kind === 'dxf') {
    const buf = await file.arrayBuffer();
    const id = s.addReference({
      name: file.name,
      kind,
      fileName: file.name,
      mimeType: file.type || undefined,
      size: file.size,
      addedAt: Date.now(),
      placement: { ...DEFAULT_PLACEMENT },
    });
    // The bytes live out of band; parse now so the underlay draws at once. A
    // record whose bytes were never stored would not draw after a reload: drop it.
    try {
      await putReferenceBytes(id, buf);
    } catch (err) {
      useStore.getState().deleteReference(id);
      throw err;
    }
    primeDxf(id, new TextDecoder().decode(buf));
    return id;
  }
  if (kind === 'dwg') {
    s.setNotice('DWG files cannot be drawn: save the drawing as DXF or PDF.');
    return null;
  }
  // The pixels are embedded before the record is added, so it lands complete in one undo step.
  const image = await (deps.encodeImage ?? encodeImageFile)(file);
  if (!image) {
    fail(file);
    return null;
  }
  return s.addReference({
    name: file.name,
    kind: 'image',
    fileName: file.name,
    mimeType: file.type || undefined,
    size: file.size,
    addedAt: Date.now(),
    placement: { ...DEFAULT_PLACEMENT },
    image,
  });
};

/** Place every picked file in turn; the last one placed ends selected. */
export const placeReferenceFiles = async (files: File[], deps: ImportDeps = {}): Promise<Id[]> => {
  const ids: Id[] = [];
  for (const f of files) {
    const id = await placeReferenceFile(f, deps);
    if (id) ids.push(id);
  }
  const last = ids[ids.length - 1];
  if (last) useStore.getState().selectReference(last);
  return ids;
};
