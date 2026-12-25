/**
 * Read an image file the user picked as a material's texture (v116) or one of
 * its surface maps (v122): decoded, scaled so its longer side is at most
 * {@link MATERIAL_TEXTURE_MAX_PX} (the roughness, metalness and occlusion maps
 * {@link MATERIAL_DATA_MAP_MAX_PX}) and re-compressed (JPEG when opaque, PNG
 * with alpha) by the imported-model encoder, unless the file's own bytes fit
 * and are smaller. The caps keep a project with many
 * materials light to save and to draw.
 */
import { encodeBinary, MATERIAL_DATA_MAP_MAX_PX, MATERIAL_TEXTURE_MAX_PX, sortTextureFiles, type TextureMapKind, type TextureSource } from '@core/index';
import { DATA_MAP_QUALITY, encodeTextureImage, scaledImageSize } from './encodeTexture';
import { imageMime, isPlainImage } from './imageBytes';

/** The image types the picker offers (what browsers decode everywhere). */
export const MATERIAL_TEXTURE_ACCEPT = 'image/png,image/jpeg,image/webp';

/** A file name without its folder, cut to a sane length (the asset's display name). */
export const textureNameOf = (fileName: string): string => {
  const base = fileName.split(/[\\/]/).pop()?.trim() || 'image';
  return base.length > 80 ? base.slice(0, 80) : base;
};

/** The longest side kept of an image: what shows detail keeps more. */
export const textureMaxPx = (kind: TextureMapKind | 'color'): number => (kind === 'color' || kind === 'normal' ? MATERIAL_TEXTURE_MAX_PX : MATERIAL_DATA_MAP_MAX_PX);

/** The texture source of `file`, or null when it is not an image the browser can decode. */
export const materialTextureFromFile = async (file: File, kind: TextureMapKind | 'color' = 'color'): Promise<TextureSource | null> => {
  const maxPx = textureMaxPx(kind);
  if (typeof createImageBitmap !== 'function') return null;
  let bitmap: ImageBitmap;
  try {
    // A map's numbers are read as they are: no colour profile, no premultiplied alpha.
    bitmap = await (kind === 'color' ? createImageBitmap(file) : createImageBitmap(file, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }));
  } catch {
    return null;
  }
  try {
    // A JPEG that fits keeps its own bytes as a map: encoding it again would only lose precision.
    const fits = Math.max(bitmap.width, bitmap.height) <= maxPx;
    const keep = kind !== 'color' && file.type === 'image/jpeg' && fits;
    let image = keep
      ? { mime: file.type, data: encodeBinary(new Uint8Array(await file.arrayBuffer())) }
      : await encodeTextureImage(bitmap, maxPx, kind === 'color' ? undefined : DATA_MAP_QUALITY);
    if (!image) return null;
    if (kind === 'color' && fits && file.size < (image.data.length * 3) / 4) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const mime = imageMime(bytes);
      if (mime && isPlainImage(bytes)) image = { mime, data: encodeBinary(bytes) };
    }
    return { name: textureNameOf(file.name), image, px: scaledImageSize(bitmap.width, bitmap.height, maxPx) };
  } finally {
    bitmap.close();
  }
};

/** One image of a texture set, read. */
export interface TextureSetImage {
  kind: TextureMapKind | 'color';
  src: TextureSource & { directX?: boolean };
}

/** Picked files as a texture set, each sorted into its map by name; `skipped` names the files that gave none. */
export const textureSetFromFiles = async (
  files: readonly File[],
  readFile: (file: File, kind: TextureMapKind | 'color') => Promise<TextureSource | null> = materialTextureFromFile,
): Promise<{ images: TextureSetImage[]; skipped: string[] }> => {
  const { maps, unknown } = sortTextureFiles(files);
  const images: TextureSetImage[] = [];
  const skipped = unknown.map((f) => f.name);
  for (const { kind, file, directX } of maps) {
    const src = await readFile(file, kind);
    if (src) images.push({ kind, src: directX ? { ...src, directX } : src });
    else skipped.push(file.name);
  }
  return { images, skipped };
};
