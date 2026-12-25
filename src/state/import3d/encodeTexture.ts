/**
 * Re-encode a loaded texture image into embeddable compressed bytes (v61
 * textures). The original file bytes are awkward to recover from three's
 * loaders (GLB bin slices, data URIs, ImageBitmaps), so the decoded image is
 * drawn to a canvas and re-compressed: JPEG (q0.92) when fully opaque, PNG
 * when any alpha survives. Downscaled to ≤2048px so a photo-textured model
 * doesn't balloon the project save. Returns null when the environment can't
 * encode (no 2D canvas — e.g. headless tests) — the caller degrades that part
 * to untextured rather than failing the import.
 */

import { type EmbeddedTexture } from '@core/index';
import { encodeBinary } from '@core/index';
import { drawScaled, type DrawableImage } from './shrinkImage';

const MAX_TEXTURE_DIM = 2048;

/** The pixel size an image of `width` x `height` is stored at under `maxDim` (never enlarged, at least 1 px). */
export const scaledImageSize = (width: number, height: number, maxDim: number = MAX_TEXTURE_DIM): [number, number] => {
  const scale = Math.min(1, maxDim / Math.max(width, height));
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
};

/** JPEG quality of a colour image. */
const COLOR_QUALITY = 0.92;
/**
 * JPEG quality of an image that holds numbers (a normal or roughness map). At
 * full quality browsers keep every pixel's red and blue; below it they store
 * them at half the size, which smears a normal map into blocks.
 */
export const DATA_MAP_QUALITY = 1;

/** `maxDim`: the longest side kept, in pixels (a material texture passes its own cap). */
export const encodeTextureImage = async (image: unknown, maxDim: number = MAX_TEXTURE_DIM, quality = COLOR_QUALITY): Promise<EmbeddedTexture | null> => {
  const img = image as DrawableImage | null;
  if (!img || !img.width || !img.height || typeof document === 'undefined') return null;
  const [w, h] = scaledImageSize(img.width, img.height, maxDim);
  const drawn = drawScaled(img, w, h);
  if (!drawn) return null;
  const { canvas, ctx } = drawn;
  // Opaque images re-compress as JPEG (much smaller for photos); any alpha
  // keeps PNG. An unreadable canvas (shouldn't happen — same-origin data)
  // conservatively keeps PNG.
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
    /* keep PNG */
  }
  const mime = hasAlpha ? 'image/png' : 'image/jpeg';
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, quality));
  if (!blob) return null;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (bytes.length === 0) return null;
  return { mime: blob.type || mime, data: encodeBinary(bytes) };
};
