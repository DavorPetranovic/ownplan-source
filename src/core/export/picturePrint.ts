/**
 * A 3D view's picture on paper (v129), for the SVG, the screen's sheet (the
 * same string) and the PDF: the stored picture centred in its frame and
 * filling it (doc/pictures.ts `pictureFit`), cut by the frame's clip that the
 * caller has set. The compressed bytes go out as they are stored.
 */
import type { SceneModel, SheetPicture, Viewport } from '../types';
import type { PaperRect } from '../paper/scale';
import type { PdfImageData } from '../layout/drawings';
import { drawingPicture, pictureFit } from '../doc/pictures';
import { pdfImageDataSync } from './imagePrint';

/** The picture a drawing prints and its place on paper (mm, y up); null when it has none. */
const placed = (m: SceneModel, vp: Viewport): { picture: SheetPicture; at: PaperRect } | null => {
  const picture = drawingPicture(m, vp);
  return picture && { picture, at: pictureFit(picture.image, vp.sheetRect) };
};

/** The picture as an SVG `<image>` (page mm, y down), or '' when none is taken. */
export const pictureSvg = (m: SceneModel, vp: Viewport, pageH: number): string => {
  const p = placed(m, vp);
  if (!p) return '';
  const n = (v: number): string => v.toFixed(3);
  // Both spellings of the link would hold the bytes twice; every reader knows this one.
  return (
    `<image xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="data:${p.picture.image.mime};base64,${p.picture.image.data}" ` +
    `x="${n(p.at.x)}" y="${n(pageH - p.at.y - p.at.h)}" width="${n(p.at.w)}" height="${n(p.at.h)}" preserveAspectRatio="none"/>`
  );
};

/** The picture as a PDF image and its place on paper (mm, y up); `key` names the same bytes on every page. */
export const picturePdf = (m: SceneModel, vp: Viewport): { key: string; data: PdfImageData; at: PaperRect } | null => {
  const p = placed(m, vp);
  const data = p && pdfImageDataSync(p.picture.image);
  return p && data ? { key: `picture|${p.picture.id}`, data, at: p.at } : null;
};
