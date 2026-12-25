/**
 * How a part of an imported model draws with the finish its file gave it
 * (v125): its own metalness, roughness, clear coat and glass tint over the
 * placement material's, its own light, and its images as one set. A part
 * without a finish draws with the placement's material, as before v125.
 */
import * as THREE from 'three';
import { seeThroughKey, START_ROUGHNESS, surfaceExtras, type EmbeddedTexture, type ImportedPartFinish, type OrientedPart, type SurfaceExtras } from '@core/index';
import { newDrawnMaps, normalScaleOf, sharedClone, type DrawnMaps } from './materialMapSet';

/** A face's own light: its colour times the strength, and what its image adds. */
export interface Emissive {
  color: string;
  intensity: number;
}

export interface PartFinish {
  metalness: number;
  roughness: number;
  surface?: SurfaceExtras;
  emissive?: Emissive;
}

/** What a see-through part takes for the numbers its file leaves open: what a new material has, glass nobody gave a finish. */
const NOT_STATED = { metalness: 0, roughness: START_ROUGHNESS };

/**
 * The numbers of a part's own finish, and whether its roughness is one the
 * file states. The format's default is a rough metal, which no pane is: where
 * the file states neither number and has no image of them, a see-through part
 * is plain glass. A project of v125 does not say what its file stated: both at
 * the default count as not stated.
 */
const ownNumbers = (f: ImportedPartFinish, opacity: number): { metalness: number; roughness: number; finishSet: boolean } => {
  const own = { metalness: f.metalness, roughness: f.roughness, finishSet: true };
  if (opacity >= 1 || f.maps?.metalRough !== undefined) return own;
  const unset = f.unset ?? (f.metalness === 1 && f.roughness === 1 ? (['metalness', 'roughness'] as const) : []);
  for (const k of unset) own[k] = NOT_STATED[k];
  return { ...own, finishSet: !unset.some((k) => k === 'roughness') };
};

/** What a part takes from its placement. */
export interface PlacementFinish {
  metalness: number;
  roughness: number;
  surface?: SurfaceExtras;
  /** Glass or cloth by source material ({@link ImportedModel.cloth}). */
  cloth?: Record<string, boolean>;
}

/** The finish of a part: the file's, else the placement material's; cloth where the placement says so. */
export const partFinish = (part: Pick<OrientedPart, 'finish' | 'opacity' | 'color' | 'material'>, placement: PlacementFinish): PartFinish => {
  const f = part.finish;
  const opacity = part.opacity ?? 1;
  const choice = opacity < 1 ? placement.cloth?.[seeThroughKey(part)] : undefined;
  const chosen = typeof choice === 'boolean' ? choice : undefined;
  if (!f) {
    const surface = chosen === undefined ? placement.surface : surfaceExtras({ ...placement.surface, opacity, cloth: chosen || undefined });
    return { metalness: placement.metalness, roughness: placement.roughness, ...(surface ? { surface } : {}) };
  }
  const { metalness, roughness, finishSet } = ownNumbers(f, opacity);
  const surface = surfaceExtras({
    opacity,
    clearCoat: f.clearCoat,
    clearCoatRoughness: f.clearCoatRoughness,
    tint: f.glassTint,
    cloth: (chosen ?? f.cloth) || undefined,
    finishSet: finishSet || undefined,
  });
  return {
    metalness,
    roughness,
    ...(surface ? { surface } : {}),
    ...(f.emissive ? { emissive: { color: f.emissive, intensity: f.emissiveStrength ?? 1 } } : {}),
  };
};

/** A finish as a string: equal strings draw alike (the class key of a lower level). */
export const partFinishKey = (f: PartFinish): string =>
  `${f.metalness}|${f.roughness}|${f.surface?.key ?? ''}|${f.emissive ? `${f.emissive.color}*${f.emissive.intensity}` : ''}`;

const numbers = new WeakMap<THREE.Texture, THREE.Texture>();

/**
 * `base` read as numbers, without the sRGB curve: one clone per texture of the
 * shared store, let go with it.
 */
const asNumbers = (base: THREE.Texture): THREE.Texture => {
  let t = numbers.get(base);
  if (!t) {
    const clone = (t = sharedClone(base, true));
    numbers.set(base, clone);
    const drop = (): void => {
      base.removeEventListener('dispose', drop);
      numbers.delete(base);
      clone.dispose();
    };
    base.addEventListener('dispose', drop);
  }
  return t;
};

/** Sets by their first image: the same images give the same set, so a face's material is not made again. */
const sets = new WeakMap<THREE.Texture, Map<string, DrawnMaps>>();

/**
 * The images of a part as one set, or null when its finish has none (the
 * colour image then draws alone). `get` answers the drawn level of an image of
 * the def, or null while none is made.
 */
export const partMaps = (
  finish: ImportedPartFinish | undefined,
  map: THREE.Texture | undefined,
  textures: readonly EmbeddedTexture[] | undefined,
  get: (t: EmbeddedTexture) => THREE.Texture | null,
): DrawnMaps | null => {
  const of = (i: number | undefined): THREE.Texture | null => {
    const t = i === undefined ? undefined : textures?.[i];
    return t ? get(t) : null;
  };
  if (!finish?.maps) return null;
  const normal = of(finish.maps.normal);
  const metalRough = of(finish.maps.metalRough);
  const occlusion = of(finish.maps.occlusion);
  const emissive = of(finish.maps.emissive);
  const first = normal ?? metalRough ?? occlusion ?? emissive;
  if (!first) return null;
  const strength = finish.normalScale ?? 1;
  const key = [map, normal, metalRough, occlusion, emissive].map((t) => t?.uuid ?? '').join('|') + strength;
  let byKey = sets.get(first);
  if (!byKey) sets.set(first, (byKey = new Map()));
  let set = byKey.get(key);
  if (!set) {
    const data: DrawnMaps['data'] = {};
    if (normal) data.normal = asNumbers(normal);
    if (metalRough) data.roughness = data.metalness = asNumbers(metalRough);
    if (occlusion) data.ao = asNumbers(occlusion);
    set = newDrawnMaps(map ?? null, data, new THREE.Vector2(...normalScaleOf(strength)), emissive);
    byKey.set(key, set);
  }
  return set;
};
