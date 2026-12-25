/**
 * The surface maps of a material's texture (v122): images that say, point by
 * point, which way a face leans, how rough and how metallic it is and how much
 * sky light reaches it. And which map an image file is, from its name.
 */
import type { MaterialTexture, TextureMapKind } from '../types';

export const TEXTURE_MAP_KINDS: readonly { kind: TextureMapKind; label: string }[] = [
  { kind: 'normal', label: 'Normal' },
  { kind: 'roughness', label: 'Roughness' },
  { kind: 'metalness', label: 'Metalness' },
  { kind: 'ao', label: 'Occlusion' },
  { kind: 'arm', label: 'Packed ARM' },
];

/** Every image a texture names: its colour image and its maps. */
export const textureImageIds = (t: MaterialTexture): string[] => {
  const out = t.textureId ? [t.textureId] : [];
  for (const { kind } of TEXTURE_MAP_KINDS) {
    const id = t.maps?.[kind];
    if (id) out.push(id);
  }
  return out;
};

/** Name tokens of each map, as texture libraries write them; `color` is the base image. */
const MAP_TOKENS: readonly [TextureMapKind | 'color', RegExp][] = [
  ['arm', /^(arm|orm|aorm|occlusionroughnessmetallic)$/],
  ['normal', /^(normal|normals|normalgl|normaldx|nor|nrm|norm|nrml)$/],
  ['roughness', /^(roughness|rough|rgh)$/],
  ['metalness', /^(metalness|metallic|metal|mtl|met)$/],
  ['ao', /^(ao|occlusion|ambientocclusion)$/],
  ['color', /^(color|colour|basecolor|basecolour|albedo|diffuse|diff|col)$/],
];

const tokens = (name: string): string[] =>
  name
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/**
 * Which map an image file is ("Bricks076_1K-JPG_NormalGL.jpg"), read from the
 * end of its name since the map comes last; null when the name does not say.
 * `directX`: a normal map whose green runs down.
 */
export const textureMapOfName = (name: string): { kind: TextureMapKind | 'color'; directX?: boolean } | null => {
  const ts = tokens(name);
  for (let i = ts.length - 1; i >= 0; i--) {
    // Two-word names: "base color", "normal gl", "ambient occlusion".
    for (const t of i > 0 ? [ts[i - 1] + ts[i], ts[i]] : [ts[i]]) {
      const hit = MAP_TOKENS.find(([, re]) => re.test(t));
      if (!hit) continue;
      const directX = hit[0] === 'normal' && (t === 'normaldx' || ts.includes('dx') || ts.includes('directx'));
      return directX ? { kind: 'normal', directX } : { kind: hit[0] };
    }
  }
  return null;
};

export interface SortedTextureFile<F> {
  kind: TextureMapKind | 'color';
  file: F;
  directX?: boolean;
}

/**
 * Sorts picked files into maps. A lone file that names no map is the colour
 * image; of two normal maps the OpenGL one wins. Files left over are listed.
 */
export const sortTextureFiles = <F extends { name: string }>(files: readonly F[]): { maps: SortedTextureFile<F>[]; unknown: F[] } => {
  const maps = new Map<TextureMapKind | 'color', SortedTextureFile<F>>();
  const unknown: F[] = [];
  for (const file of files) {
    const hit = textureMapOfName(file.name);
    if (!hit) {
      unknown.push(file);
      continue;
    }
    const had = maps.get(hit.kind);
    if (!had || (had.directX && !hit.directX)) maps.set(hit.kind, { ...hit, file });
    else unknown.push(file);
  }
  if (!maps.has('color') && unknown.length > 0 && !textureMapOfName(unknown[0].name)) maps.set('color', { kind: 'color', file: unknown.shift()! });
  return { maps: [...maps.values()], unknown };
};
