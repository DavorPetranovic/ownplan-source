/**
 * Encode a picked image file into an embeddable `EmbeddedImage` payload for an
 * image reference underlay. Mirrors `import3d/encodeTexture` (v61): the decoded
 * image is drawn to a canvas and re-compressed — JPEG (q0.92) when fully
 * opaque (much smaller for aerial photos), PNG when any alpha survives — and
 * downscaled to ≤2048px so an underlay doesn't balloon the project save (the
 * online save has a hard byte limit). Returns null when the file can't be
 * decoded or the environment can't encode (no 2D canvas — e.g. headless
 * tests); the caller keeps the reference metadata-only in that case.
 */

import { type EmbeddedImage, encodeBinary } from '@core/index';

const MAX_IMAGE_DIM = 2048;

export const encodeImageFile = async (file: File | Blob, maxDim = MAX_IMAGE_DIM): Promise<EmbeddedImage | null> => {
  if (typeof document === 'undefined' || typeof createImageBitmap === 'undefined') return null;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return null; // not a decodable image
  }
  try {
    return await encodeDrawable(bitmap, bitmap.width, bitmap.height, maxDim);
  } finally {
    bitmap.close();
  }
};

/**
 * Re-compress anything a 2D canvas can draw (a decoded image, a rendered PDF
 * page) into an `EmbeddedImage`: downscaled to fit `maxDim`, JPEG (q0.92) when
 * fully opaque, PNG when any alpha survives. Null when there is no 2D canvas.
 */
export const encodeDrawable = async (
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  maxDim = MAX_IMAGE_DIM,
): Promise<EmbeddedImage | null> => {
  if (typeof document === 'undefined') return null;
  const scale = Math.min(1, maxDim / Math.max(srcWidth, srcHeight));
  const w = Math.max(1, Math.round(srcWidth * scale));
  const h = Math.max(1, Math.round(srcHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(source, 0, 0, w, h);
  let hasAlpha = true;
  try {
    const d = ctx.getImageData(0, 0, w, h).data;
    hasAlpha = false;
    for (let i = 3; i < d.length; i += 4) {
      if (d[i] < 255) {
        hasAlpha = true;
        break;
      }
    }
  } catch {
    /* unreadable canvas — conservatively keep PNG */
  }
  const mime = hasAlpha ? 'image/png' : 'image/jpeg';
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, 0.92));
  if (!blob) return null;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (bytes.length === 0) return null;
  return { mime: blob.type || mime, data: encodeBinary(bytes), width: w, height: h };
};

/** Data URL for rendering an embedded image payload as a texture / <img>. */
export const embeddedImageUrl = (image: EmbeddedImage): string =>
  `data:${image.mime};base64,${image.data}`;
