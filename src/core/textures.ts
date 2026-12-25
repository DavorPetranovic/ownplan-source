/**
 * Material textures (v116): the model's image pool and a material's mapping
 * onto it.
 *
 * An image is stored once as a {@link TextureAsset} in `SceneModel.textures`
 * and named by any number of materials through `SurfaceMaterial.texture`
 * ({@link MaterialTexture}: which image, and the real size one repeat covers).
 * Assets are immutable once added and carry a content hash (`rev`), so adding
 * the same image twice, or pasting it from another model, reuses the one
 * already there. An asset lives while a material names it: the edits that can
 * drop the last reference prune the pool.
 *
 * Pure and React-free. The saver lifts the image bytes out as binary parts
 * (`BIN_TABLES` in persistence/saveParts.ts).
 */
import type { EmbeddedTexture, Id, MaterialTexture, SceneModel, SurfaceMaterial, TextureAsset, TextureMapKind } from './types';
import { DEFAULT_MATERIAL_ID } from './types';
import { cloneData } from './cloneData';
import { makeId } from './model';
import { normalizeSurface } from './appearance/surface';
import { TEXTURE_MAP_KINDS, textureImageIds } from './appearance/textureMaps';

/** Longest side of a material's colour image and normal map, in pixels. */
export const MATERIAL_TEXTURE_MAX_PX = 2048;
/** Longest side of its other surface maps, which show no detail of their own. */
export const MATERIAL_DATA_MAP_MAX_PX = 1024;
/** Width one repeat of a new texture covers (mm); its height follows the image's proportions. */
export const DEFAULT_TEXTURE_WIDTH_MM = 1000;

const fnv = (h: number, s: string): number => {
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
};

/** Content hash of an image (the asset's `rev`): equal images hash equal. */
export const textureContentRev = (image: EmbeddedTexture): string =>
  fnv(0x811c9dc5, `${image.mime}|${image.wrap ?? ''}|${image.data}`).toString(36);

const isPositive = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;
const isFiniteNumber = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const isPair = (v: unknown, ok: (n: unknown) => boolean): v is [number, number] => Array.isArray(v) && v.length === 2 && ok(v[0]) && ok(v[1]);

/** The size one repeat of an image covers by default: {@link DEFAULT_TEXTURE_WIDTH_MM} wide, in the image's proportions. */
export const defaultTextureSize = (px: readonly [number, number]): [number, number] => {
  const ratio = isPositive(px[0]) && isPositive(px[1]) ? px[1] / px[0] : 1;
  return [DEFAULT_TEXTURE_WIDTH_MM, Math.round(DEFAULT_TEXTURE_WIDTH_MM * ratio)];
};

/** What a new texture asset is made from. */
export interface TextureSource {
  name: string;
  image: EmbeddedTexture;
  /** Pixel size of the image, width then height. */
  px: [number, number];
}

/**
 * The id of the asset holding `src.image`: the one the model already has with
 * the same content, or a new one. Mutates `m`.
 */
export const addTextureAsset = (m: SceneModel, src: TextureSource): Id => {
  const rev = textureContentRev(src.image);
  const table = (m.textures ??= {});
  // The hash is 32 bits: the bytes decide.
  const hit = Object.values(table).find((t) => t.rev === rev && t.image.data === src.image.data && t.image.mime === src.image.mime && (t.image.wrap ?? '') === (src.image.wrap ?? ''));
  if (hit) return hit.id;
  const id = makeId('tex');
  table[id] = { id, name: src.name, image: { ...src.image }, px: [src.px[0], src.px[1]], rev };
  return id;
};

/** A table's own entry of that id (a name every object inherits, like `constructor`, is none). */
const own = <T>(table: Record<Id, T> | undefined, id: Id): T | undefined =>
  table && Object.prototype.hasOwnProperty.call(table, id) ? table[id] : undefined;

/** The asset a material draws with, or null (no texture, or its asset is gone). */
export const materialTextureAsset = (m: SceneModel, mat: SurfaceMaterial | undefined): TextureAsset | null =>
  (mat?.texture?.textureId && own(m.textures, mat.texture.textureId)) || null;

/** The asset of one of a material's surface maps (v122), or null. */
export const materialMapAsset = (m: SceneModel, mat: SurfaceMaterial | undefined, kind: TextureMapKind): TextureAsset | null => {
  const id = mat?.texture?.maps?.[kind];
  return (id && own(m.textures, id)) || null;
};

/** Every asset a material draws with: its image and its surface maps. */
export const materialAssets = (m: SceneModel, mat: SurfaceMaterial | undefined): TextureAsset[] =>
  mat?.texture ? textureImageIds(mat.texture).flatMap((id) => own(m.textures, id) ?? []) : [];

/** Drop the assets no material names. Mutates `m`. */
export const pruneTextureAssets = (m: SceneModel): void => {
  if (!m.textures) return;
  const used = new Set<Id>();
  for (const mat of Object.values(m.materials)) if (mat?.texture) for (const id of textureImageIds(mat.texture)) used.add(id);
  for (const id of Object.keys(m.textures)) if (!used.has(id)) delete m.textures[id];
};

/** Take the normal map's own settings away with it. Mutates `t`. */
const dropNormal = (t: MaterialTexture): void => {
  delete t.normalScale;
  delete t.directX;
};

/**
 * Give a material a texture (`src`), or take it away (null). A new texture
 * starts at the default size; the same image on a second material shares the
 * asset. Surface maps stay, with the size they have. Mutates `m`; false when
 * the material does not exist.
 */
export const setMaterialTexture = (m: SceneModel, materialId: Id, src: TextureSource | null): boolean => {
  const mat = m.materials[materialId];
  if (!mat) return false;
  const maps = mat.texture?.maps;
  if (src) {
    const textureId = addTextureAsset(m, src);
    mat.texture = maps ? { ...mat.texture!, textureId } : { textureId, size: defaultTextureSize(src.px) };
  } else if (maps) {
    mat.texture = { ...mat.texture! };
    delete mat.texture.textureId;
  } else delete mat.texture;
  pruneTextureAssets(m);
  return true;
};

/** Which of the material's numbers a surface map multiplies. */
const DRIVES: Partial<Record<TextureMapKind, readonly ('roughness' | 'metalness')[]>> = {
  roughness: ['roughness'],
  metalness: ['metalness'],
  arm: ['roughness', 'metalness'],
};
/** What a material has with neither the map nor a choice of its own. */
const UNDRIVEN = { roughness: 0.9, metalness: 0 } as const;

/**
 * Give a material a surface map (v122), or take it away (null). A roughness or
 * metalness map multiplies the material's number, so the number becomes 1 with
 * the map (and the plain value again when the map goes while it is still 1).
 * Mutates `m`; false when the material does not exist.
 */
export const setMaterialMap = (m: SceneModel, materialId: Id, kind: TextureMapKind, src: (TextureSource & { directX?: boolean }) | null): boolean => {
  const mat = m.materials[materialId];
  if (!mat) return false;
  const driven = (n: 'roughness' | 'metalness'): boolean => Object.entries(DRIVES).some(([k, list]) => list!.includes(n) && !!mat.texture?.maps?.[k as TextureMapKind]);
  if (src) {
    const id = addTextureAsset(m, src);
    const t: MaterialTexture = { ...(mat.texture ?? { size: defaultTextureSize(src.px) }) };
    t.maps = { ...t.maps, [kind]: id };
    if (kind === 'normal') {
      dropNormal(t);
      if (src.directX) t.directX = true;
    }
    mat.texture = t;
    for (const n of DRIVES[kind] ?? []) mat[n] = 1;
  } else if (mat.texture?.maps?.[kind]) {
    const t: MaterialTexture = { ...mat.texture, maps: { ...mat.texture.maps } };
    delete t.maps![kind];
    if (kind === 'normal') dropNormal(t);
    if (Object.keys(t.maps!).length === 0) delete t.maps;
    if (t.textureId || t.maps) mat.texture = t;
    else delete mat.texture;
    for (const n of DRIVES[kind] ?? []) if (mat[n] === 1 && !driven(n)) mat[n] = UNDRIVEN[n];
  }
  pruneTextureAssets(m);
  return true;
};

/** A mapping with only the values that read (null: no usable mapping). */
const cleanMaterialTexture = (raw: unknown): MaterialTexture | null => {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!isPair(r.size, isPositive)) return null;
  const named = (r.maps && typeof r.maps === 'object' ? r.maps : {}) as Record<string, unknown>;
  const maps: MaterialTexture['maps'] = {};
  for (const { kind } of TEXTURE_MAP_KINDS) {
    const id = named[kind];
    if (typeof id === 'string' && id) maps[kind] = id;
  }
  const textureId = typeof r.textureId === 'string' && r.textureId ? r.textureId : undefined;
  const hasMaps = Object.keys(maps).length > 0;
  if (!textureId && !hasMaps) return null;
  const out: MaterialTexture = { ...(textureId ? { textureId } : {}), size: [r.size[0], r.size[1]] };
  if (hasMaps) out.maps = maps;
  if (maps.normal) {
    if (isFiniteNumber(r.normalScale) && r.normalScale >= 0 && r.normalScale !== 1) out.normalScale = r.normalScale;
    if (r.directX === true) out.directX = true;
  }
  if (isFiniteNumber(r.rotation) && r.rotation !== 0) out.rotation = r.rotation;
  if (isPair(r.offset, isFiniteNumber) && (r.offset[0] !== 0 || r.offset[1] !== 0)) out.offset = [r.offset[0], r.offset[1]];
  return out;
};

/**
 * Change the mapping of a material's texture (size, rotation, offset, normal
 * map strength). The images stay. A patch with a value that does not read is refused whole and
 * leaves the mapping as it was. Mutates `m`; false when refused or when the
 * material has no texture.
 */
export const updateMaterialTexture = (m: SceneModel, materialId: Id, patch: Partial<Omit<MaterialTexture, 'textureId' | 'maps'>>): boolean => {
  const mat = m.materials[materialId];
  if (!mat?.texture) return false;
  if (patch.size !== undefined && !isPair(patch.size, isPositive)) return false;
  if (patch.rotation !== undefined && !isFiniteNumber(patch.rotation)) return false;
  if (patch.offset !== undefined && !isPair(patch.offset, isFiniteNumber)) return false;
  if (patch.normalScale !== undefined && !(isFiniteNumber(patch.normalScale) && patch.normalScale >= 0)) return false;
  const next = cleanMaterialTexture({ ...mat.texture, ...patch, textureId: mat.texture.textureId, maps: mat.texture.maps });
  if (!next) return false;
  mat.texture = next;
  return true;
};

/**
 * Take a material out of the model with every assignment to it, so nothing
 * keeps naming it: elements fall back to their own default look. A terrain
 * region must name a material, so it falls back to the model default, which
 * is why the default itself stays (false). The texture pool is pruned.
 * Mutates `m`.
 */
export const removeMaterial = (m: SceneModel, materialId: Id): boolean => {
  if (materialId === DEFAULT_MATERIAL_ID) return false;
  delete m.materials[materialId];
  const clear = (o: { materialId?: Id } | undefined): void => {
    if (o && o.materialId === materialId) delete o.materialId;
  };
  for (const ex of Object.values(m.extrusions)) clear(ex);
  for (const t of Object.values(m.slabTypes ?? {})) for (const l of t.layers) clear(l);
  for (const r of Object.values(m.revolves)) {
    clear(r);
    for (const sec of r.sections) clear(sec);
  }
  for (const s of Object.values(m.sweeps)) clear(s);
  for (const l of Object.values(m.lofts)) clear(l);
  for (const im of Object.values(m.importedModels)) clear(im);
  for (const w of Object.values(m.walls)) clear(w);
  for (const t of Object.values(m.wallTypes ?? {})) for (const k of t.skins) clear(k);
  for (const t of Object.values(m.terrains)) {
    clear(t);
    for (const r of Object.values(t.regions ?? {})) if (r.materialId === materialId) r.materialId = DEFAULT_MATERIAL_ID;
  }
  for (const r of Object.values(m.roofs ?? {})) clear(r);
  for (const x of Object.values(m.structuralMembers ?? {})) clear(x);
  for (const s of Object.values(m.stairs ?? {})) {
    if (!s.materials || !Object.values(s.materials).includes(materialId)) continue;
    const links = Object.entries(s.materials).filter(([, v]) => v !== materialId);
    if (links.length) s.materials = Object.fromEntries(links);
    else delete s.materials;
  }
  for (const ff of Object.values(m.freeforms ?? {})) clear(ff);
  for (const r of Object.values(m.railings ?? {})) {
    clear(r);
    if (r.panelMaterialId === materialId) delete r.panelMaterialId;
  }
  // Door, window and skylight types link their parts to project materials (v120).
  // The link stays, at the default, so a load does not add the material back.
  // Type entries are shared between history steps: replaced, never edited.
  for (const [id, type] of Object.entries(m.openingTypes ?? {})) {
    if (!Object.values(type?.materials ?? {}).includes(materialId)) continue;
    const links = Object.fromEntries(Object.entries(type.materials!).map(([k, v]) => [k, v === materialId ? DEFAULT_MATERIAL_ID : v]));
    m.openingTypes![id] = { ...type, materials: links };
  }
  pruneTextureAssets(m);
  return true;
};

/**
 * Bring the texture assets `mats` name from `from` into `into`, and point the
 * materials at them. An asset `into` already has (same id and content, or the
 * same content under another id) is reused; an id taken by a different image
 * gets a fresh one. A material whose asset `from` lacks loses its texture, a
 * surface map whose asset is missing goes alone.
 * `mats` are the caller's own copies, about to be inserted into `into`.
 */
export const adoptMaterialTextures = (into: SceneModel, from: Record<Id, TextureAsset> | undefined, mats: Iterable<SurfaceMaterial>): void => {
  const table = (into.textures ??= {});
  const map = new Map<Id, Id>();
  /** The id `oldId`'s image has in `into`, or null when `from` lacks it. */
  const adopt = (oldId: Id): Id | null => {
    const known = map.get(oldId);
    if (known !== undefined) return known;
    const src = own(from, oldId);
    if (!src) return null;
    const same = (t: TextureAsset): boolean => t.rev === src.rev && t.image.data === src.image.data && t.image.mime === src.image.mime && (t.image.wrap ?? '') === (src.image.wrap ?? '');
    const mine = own(table, oldId);
    const hit = mine && same(mine) ? mine : Object.values(table).find(same);
    let id: Id;
    if (hit) id = hit.id;
    else {
      id = mine ? makeId('tex') : oldId;
      table[id] = { ...cloneData(src), id };
    }
    map.set(oldId, id);
    return id;
  };
  for (const mat of mats) if (mat.texture) remapTexture(mat, adopt);
};

/**
 * Point a material's texture at the assets `idOf` names. A map with none goes;
 * so does the texture when its colour image, or everything it had, has none.
 */
const remapTexture = (mat: SurfaceMaterial, idOf: (id: Id) => Id | null): void => {
  const t: MaterialTexture = { ...mat.texture! };
  if (t.textureId) {
    const id = idOf(t.textureId);
    if (!id) {
      delete mat.texture;
      return;
    }
    t.textureId = id;
  }
  if (t.maps) {
    const maps: MaterialTexture['maps'] = {};
    for (const { kind } of TEXTURE_MAP_KINDS) {
      const old = t.maps[kind];
      const id = old && idOf(old);
      if (id) maps[kind] = id;
    }
    t.maps = maps;
  }
  const next = cleanMaterialTexture(t);
  if (next) mat.texture = next;
  else delete mat.texture;
};

/**
 * Load normalisation (v116, absent-safe, idempotent): the pool exists, an
 * asset that does not read is dropped, a material's mapping keeps only values
 * that read and goes when its asset is missing, and unnamed assets are pruned.
 * The reserved, never-written `textureRef` of earlier schemas is dropped.
 */
export const normalizeTextures = (m: SceneModel): void => {
  const raw = (m.textures && typeof m.textures === 'object' && !Array.isArray(m.textures) ? m.textures : {}) as Record<string, unknown>;
  const table: Record<Id, TextureAsset> = {};
  for (const [id, v] of Object.entries(raw)) {
    const t = v as Partial<TextureAsset> | null;
    const img = t?.image as Partial<EmbeddedTexture> | undefined;
    if (!t || !img || typeof img.data !== 'string' || !img.data || typeof img.mime !== 'string') continue;
    const image: EmbeddedTexture = { mime: img.mime, data: img.data };
    if (img.wrap === 'repeat' || img.wrap === 'clamp' || img.wrap === 'mirror') image.wrap = img.wrap;
    table[id] = {
      id,
      name: typeof t.name === 'string' ? t.name : 'Texture',
      image,
      px: isPair(t.px, isPositive) ? [t.px[0], t.px[1]] : [MATERIAL_TEXTURE_MAX_PX, MATERIAL_TEXTURE_MAX_PX],
      rev: typeof t.rev === 'string' && t.rev ? t.rev : textureContentRev(image),
    };
  }
  m.textures = table;
  for (const mat of Object.values(m.materials ?? {})) {
    if (!mat) continue;
    delete (mat as { textureRef?: unknown }).textureRef;
    normalizeSurface(mat);
    if (mat.texture === undefined) continue;
    const next = cleanMaterialTexture(mat.texture);
    if (!next) {
      delete mat.texture;
      continue;
    }
    mat.texture = next;
    remapTexture(mat, (id) => (own(table, id) ? id : null));
  }
  pruneTextureAssets(m);
};
