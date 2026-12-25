/**
 * The 3D look of a material: the one resolver every 3D layer reads, so a
 * surface property added to {@link SurfaceMaterial} (the image texture of
 * v116) reaches walls, solids, roofs and the rest from one place.
 *
 * A look resolves through three tiers, first hit wins:
 *   1. the material the element names;
 *   2. the model's default material ({@link DEFAULT_MATERIAL_ID});
 *   3. `base`, fixed values, so resolution never returns null.
 *
 * An id naming a material that is gone resolves like no id at all: the whole
 * default material (colour, finish, texture). Every loaded model has the
 * default material (the load puts it back), so tier 3 is for model slices
 * and scratch models.
 *
 * A material's texture is part of its look only while its image is in the
 * model's pool; a mapping whose asset is gone resolves to the flat colour.
 */
import { DEFAULT_MATERIAL_ID, type Id, type SceneModel, type SurfaceMaterial, type TextureAsset, type TextureMapKind } from '../types';
import { materialMapAsset, materialTextureAsset } from '../textures';
import { surfaceExtras, type SurfaceExtras } from './surface';
import { TEXTURE_MAP_KINDS } from './textureMaps';

/** A material's texture resolved for drawing: its images and how they lie on a face. */
export interface ResolvedTexture {
  /** The colour image; null = the material's colour under its surface maps (v122). */
  asset: TextureAsset | null;
  /** The surface maps (v122): at least one when present. */
  maps?: Partial<Record<TextureMapKind, TextureAsset>>;
  /** Strength of the normal map (with one). */
  normalScale?: number;
  /** The normal map's green runs down. */
  directX?: boolean;
  /** What one repeat covers, width then height (mm). */
  size: [number, number];
  /** Turn of the image on the face (radians, anticlockwise). */
  rotation: number;
  /** Shift of the image on the face, along its width then its height (mm). */
  offset: [number, number];
  /**
   * Equal keys draw alike (same image, same mapping): the key layers memoise
   * and batch on. It carries the asset's content hash, so an image replaced
   * under the same asset id changes it.
   */
  key: string;
}

/** The fixed values of a look (tier 3, and what an element with no material draws). */
export interface LookBase {
  color: string;
  metalness: number;
  roughness: number;
  opacity: number;
}

/** A material resolved for 3D drawing. */
export interface ResolvedLook extends LookBase {
  /** The material that resolved, or null (tier 3). */
  materialId: Id | null;
  /** The image on its faces, or null (flat colour). */
  texture: ResolvedTexture | null;
  /** Clear coat, glow, reflection strength and glass tint (v122); absent = none set. */
  surface?: SurfaceExtras;
}

/** Tier 3: the neutral grey every solid drew before it had a material. */
export const LOOK_BASE: Readonly<LookBase> = Object.freeze({ color: '#94a3b8', metalness: 0.05, roughness: 0.85, opacity: 1 });

type TexturePool = Partial<Pick<SceneModel, 'textures'>>;
type LookModel = Pick<SceneModel, 'materials'> & TexturePool;

const unit = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : fallback;

const finite = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

const imageKey = (a: TextureAsset): string => `${a.id}:${a.rev}:${a.image.wrap ?? 'repeat'}`;

const resolveTexture = (m: TexturePool, mat: SurfaceMaterial): ResolvedTexture | null => {
  const t = mat.texture;
  if (!t || !m.textures) return null;
  const found = materialTextureAsset(m as SceneModel, mat);
  const asset = found?.image?.data ? found : null;
  let maps: ResolvedTexture['maps'];
  for (const { kind } of t.maps ? TEXTURE_MAP_KINDS : []) {
    const a = materialMapAsset(m as SceneModel, mat, kind);
    if (a?.image?.data) (maps ??= {})[kind] = a;
  }
  if (!asset && !maps) return null;
  const w = finite(t.size?.[0], 0);
  const h = finite(t.size?.[1], 0);
  if (!(w > 0) || !(h > 0)) return null;
  const rotation = finite(t.rotation, 0);
  const offset: [number, number] = [finite(t.offset?.[0], 0), finite(t.offset?.[1], 0)];
  const normal = maps?.normal ? { normalScale: Math.max(0, finite(t.normalScale, 1)), ...(t.directX === true ? { directX: true } : {}) } : null;
  const mapsKey = maps ? `|${TEXTURE_MAP_KINDS.map(({ kind }) => (maps?.[kind] ? imageKey(maps[kind]!) : '')).join(',')}|${normal ? `${normal.normalScale}${normal.directX ? 'd' : ''}` : ''}` : '';
  return {
    asset,
    ...(maps ? { maps } : {}),
    ...normal,
    size: [w, h],
    rotation,
    offset,
    key: `${asset ? imageKey(asset) : ''}|${w}x${h}|${rotation}|${offset[0]},${offset[1]}${mapsKey}`,
  };
};

/**
 * The look of one material (no tiers); unreadable numbers take `base`'s. `m`
 * is the texture pool only, so a memoised component can hold a material and
 * the pool and resolve the look itself.
 */
export const lookOf = (m: TexturePool, mat: SurfaceMaterial, base: LookBase = LOOK_BASE): ResolvedLook => {
  const surface = surfaceExtras(mat);
  return {
    materialId: mat.id,
    color: typeof mat.color === 'string' && mat.color ? mat.color : base.color,
    metalness: unit(mat.metalness, base.metalness),
    roughness: unit(mat.roughness, base.roughness),
    opacity: unit(mat.opacity, 1),
    texture: resolveTexture(m, mat),
    ...(surface ? { surface } : {}),
  };
};

const own = (m: Pick<SceneModel, 'materials'>, id: Id | null | undefined): SurfaceMaterial | undefined =>
  id && m.materials && Object.prototype.hasOwnProperty.call(m.materials, id) ? m.materials[id] ?? undefined : undefined;

/** Tiers 1 and 2 as a record: the material `materialId` names, else the default material, else undefined. */
export const lookMaterial = (m: Pick<SceneModel, 'materials'>, materialId: Id | null | undefined): SurfaceMaterial | undefined =>
  own(m, materialId) ?? own(m, DEFAULT_MATERIAL_ID);

/**
 * The look of exactly the material `materialId` names, or null when it names
 * none (absent, or the material is gone). For the callers whose "no material"
 * is their own colour (terrain earth, railing glass) and not the default
 * material.
 */
export const resolveOwnLook = (m: LookModel, materialId: Id | null | undefined, base: LookBase = LOOK_BASE): ResolvedLook | null => {
  const mat = own(m, materialId);
  return mat ? lookOf(m, mat, base) : null;
};

/** The look an element naming `materialId` draws with: its material, else the default material, else `base`. */
export const resolveLook = (m: LookModel, materialId: Id | null | undefined, base: LookBase = LOOK_BASE): ResolvedLook => {
  const mat = lookMaterial(m, materialId);
  return mat ? lookOf(m, mat, base) : { ...base, materialId: null, texture: null };
};
