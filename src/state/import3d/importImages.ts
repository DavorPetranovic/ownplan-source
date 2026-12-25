/**
 * The images of one 3D model import, under the rules the surface maps of a
 * material have (materialTexture.ts): a colour image is compressed again where
 * that makes it smaller, a JPEG of numbers that fits its cap keeps its own bytes, and the roughness,
 * metalness and occlusion images are kept at half the size of the others. When
 * the images of one model together pass {@link IMPORT_IMAGES_MAX_BYTES}, the
 * largest are halved until they fit. None goes below {@link MIN_PX}, so a model
 * of very many images can stay over: `tooManyBytes` says so, for the user.
 */
import { ClampToEdgeWrapping, MirroredRepeatWrapping, type Texture } from 'three';
import { encodeBinary, type EmbeddedTexture, type TextureMapKind } from '@core/index';
import { DATA_MAP_QUALITY, encodeTextureImage } from './encodeTexture';
import { imageMime, isPlainImage } from './imageBytes';
import { textureMaxPx } from './materialTexture';

/** The bytes the images of one model are brought down to, well under half of what an online save holds. */
export const IMPORT_IMAGES_MAX_BYTES = 10_000_000;
/** An image is not halved below the first of these; below the second only when that was not enough. */
const FLOORS = [256, 128];
export const MIN_PX = 128;

/** What an image holds: a colour, a normal map, or numbers kept as roughness is (metalness and occlusion too). */
export type ImageUse = Extract<TextureMapKind, 'normal' | 'roughness'> | 'color';

/** The bytes of an image as the file holds them, or null when they cannot be told. */
export type ReadImageBytes = (map: Texture) => Promise<Uint8Array | null>;

interface Entry {
  image: EmbeddedTexture;
  map: Texture;
  use: ImageUse;
  /** Longest side now, and in the file. */
  px: number;
  sourcePx: number;
}

const bytesOf = (t: EmbeddedTexture): number => Math.ceil((t.data.length * 3) / 4);

/** The sampler wrap the source texture used (undefined = repeat, the default). */
const textureWrap = (map: Texture): 'clamp' | 'mirror' | undefined =>
  map.wrapS === ClampToEdgeWrapping ? 'clamp' : map.wrapS === MirroredRepeatWrapping ? 'mirror' : undefined;

const qualityOf = (use: ImageUse): number | undefined => (use === 'color' ? undefined : DATA_MAP_QUALITY);

const makeImage = async (map: Texture, use: ImageUse, sourcePx: number, read?: ReadImageBytes): Promise<EmbeddedTexture | null> => {
  const maxPx = textureMaxPx(use);
  const bytes = sourcePx > 0 && sourcePx <= maxPx ? await read?.(map) : null;
  const mime = bytes ? imageMime(bytes) : null;
  const own = bytes && mime && (use !== 'color' || isPlainImage(bytes)) ? { mime, data: encodeBinary(bytes) } : null;
  if (use !== 'color' && own?.mime === 'image/jpeg') return own;
  const encoded = await encodeTextureImage(map.image, maxPx, qualityOf(use));
  // What the file holds is exact: it stays when compressing it again would not make it smaller.
  return own && (!encoded || own.data.length <= encoded.data.length) ? own : encoded;
};

export interface ImportImages {
  /** How many images asked for so far hold no picture: the file set has none under the name, or it does not read. */
  unread: () => number;
  /** Index of the stored image, made on first use; -1 when there is none or it does not encode. */
  add: (map: Texture | null, use: ImageUse) => Promise<number>;
  /**
   * The images at `indexes`, in that order, brought down to `maxBytes` together where halving can; `smaller` = how many
   * have fewer pixels than the file's, `tooManyBytes` = what they take when that is still more.
   */
  take: (indexes: readonly number[], maxBytes?: number) => Promise<{ textures: EmbeddedTexture[]; smaller: number; tooManyBytes?: number }>;
}

/** `read` gives the file's own bytes of an image; without it every image is compressed again. */
export const importImages = (read?: ReadImageBytes): ImportImages => {
  const entries: Entry[] = [];
  const known = new Map<string, number>();
  /** The index of each stored image by what it holds: files often carry one image several times. */
  const stored = new Map<string, number>();
  const unread = new Set<string>();
  return {
    unread: () => unread.size,
    add: async (map, use) => {
      if (!map) return -1;
      const wrap = textureWrap(map);
      // One image may serve several uses: it is stored once for each way it is kept.
      const key = `${map.source.uuid}|${wrap ?? ''}|${use}`;
      const had = known.get(key);
      if (had !== undefined) return had;
      const size = map.image as { width?: number; height?: number } | null | undefined;
      const sourcePx = Math.max(size?.width ?? 0, size?.height ?? 0);
      if (sourcePx === 0) unread.add(map.source.uuid);
      const image = await makeImage(map, use, sourcePx, read);
      const same = image ? `${wrap ?? ''}|${use}|${image.data}` : '';
      const index = image ? (stored.get(same) ?? entries.length) : -1;
      if (image && index === entries.length) entries.push({ image: wrap ? { ...image, wrap } : image, map, use, sourcePx, px: Math.min(sourcePx, textureMaxPx(use)) });
      if (image) stored.set(same, index);
      known.set(key, index);
      return index;
    },
    take: async (indexes, maxBytes = IMPORT_IMAGES_MAX_BYTES) => {
      const list = indexes.map((i) => ({ ...entries[i] }));
      const open = new Set<Entry>(list);
      let total = list.reduce((n, e) => n + bytesOf(e.image), 0);
      let floor = 0;
      while (total > maxBytes) {
        let largest: Entry | null = null;
        for (const e of open) if (e.px / 2 >= FLOORS[floor] && (!largest || bytesOf(e.image) > bytesOf(largest.image))) largest = e;
        if (!largest) {
          if (++floor < FLOORS.length) continue;
          break;
        }
        const px = Math.floor(largest.px / 2);
        const half = await encodeTextureImage(largest.map.image, px, qualityOf(largest.use));
        const saved = half ? bytesOf(largest.image) - bytesOf(half) : 0;
        if (!half || saved <= 0) {
          open.delete(largest);
          continue;
        }
        largest.image = largest.image.wrap ? { ...half, wrap: largest.image.wrap } : half;
        largest.px = px;
        total -= saved;
      }
      return { textures: list.map((e) => e.image), smaller: list.filter((e) => e.px < e.sourcePx).length, ...(total > maxBytes ? { tooManyBytes: total } : {}) };
    },
  };
};
