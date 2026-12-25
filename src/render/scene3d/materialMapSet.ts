/**
 * The set of textures a 3D tile's solids draw for the model's materials, by
 * look (no React, no store; materialMaps.tsx mounts it per tile).
 *
 * Per look (image and mapping, `ResolvedTexture.key`) the set keeps a texture
 * ready to draw: a clone of the shared store's texture (the same GPU image,
 * three shares it by source) carrying the mapping matrix. Two materials with
 * one image and two mappings are two clones over one upload; two materials
 * that draw alike share one. The surface maps (v122) hold numbers, so their
 * clones are read without the sRGB curve; three keeps the colour space in its
 * upload key, so an image used both ways is two uploads.
 */
import * as THREE from 'three';
import { lookOf, TEXTURE_MAP_KINDS, type ResolvedTexture, type SceneModel, type TextureMapKind } from '@core/index';
import { applyTextureMapping } from './projectionUv';
import type { TextureLease } from './textureStore';

/** A look's image as the store handed it out this pass. */
export interface MaterialMapSource {
  /** The colour image; null for a look with surface maps only. */
  base: THREE.Texture | null;
  texture: ResolvedTexture;
  /** The surface maps with a level made (v122). */
  data?: Partial<Record<TextureMapKind, THREE.Texture>>;
}

/** The images of one look, ready to draw. A new object when an image arrives or changes: the material is made again. */
export interface DrawnMaps {
  readonly id: number;
  /** The colour image; null = the material's own colour. */
  map: THREE.Texture | null;
  data: Partial<Record<TextureMapKind, THREE.Texture>>;
  normalScale: THREE.Vector2;
  /** What the face's own light shows (imported models, v125). */
  emissive: THREE.Texture | null;
}

let drawnIds = 0;
export const newDrawnMaps = (
  map: THREE.Texture | null,
  data: DrawnMaps['data'] = {},
  normalScale = new THREE.Vector2(1, -1),
  emissive: THREE.Texture | null = null,
): DrawnMaps => ({ id: ++drawnIds, map, data, normalScale, emissive });

/**
 * What three multiplies the normal map's red and green by. The store's images
 * are top-origin (v runs down), so an OpenGL map, whose green runs up, is
 * turned over and a DirectX one is not.
 */
export const normalScaleOf = (strength = 1, directX = false): [number, number] => [strength, directX ? strength : -strength];

/** The maps as properties of three's standard material. */
export const drawMaps = (m: DrawnMaps): Pick<THREE.MeshStandardMaterial, 'map' | 'normalMap' | 'normalScale' | 'roughnessMap' | 'metalnessMap' | 'aoMap'> => ({
  map: m.map,
  normalMap: m.data.normal ?? null,
  normalScale: m.normalScale,
  roughnessMap: m.data.roughness ?? m.data.arm ?? null,
  metalnessMap: m.data.metalness ?? m.data.arm ?? null,
  aoMap: m.data.ao ?? m.data.arm ?? null,
});

interface Entry {
  source: MaterialMapSource;
  drawn: DrawnMaps;
}

/** Whether two looks draw the same store textures (whatever their mapping). */
const sameImages = (a: MaterialMapSource, b: MaterialMapSource): boolean =>
  a.base === b.base && TEXTURE_MAP_KINDS.every(({ kind }) => a.data?.[kind] === b.data?.[kind]);

/** A texture over the same GPU image (three keys the upload on the shared source). */
export const sharedClone = (base: THREE.Texture, data = false): THREE.Texture => {
  // `clone` marks the shared source as changed, which would upload the image
  // again for every texture over it: it has not changed.
  const sourceVersion = base.source.version;
  const t = base.clone();
  base.source.version = sourceVersion;
  // Held, not only set: the React renderer gives every texture a mesh takes as a prop the colour
  // curve of the screen, which tilts a normal map and darkens roughness.
  if (data) Object.defineProperty(t, 'colorSpace', { get: () => THREE.NoColorSpace, set: () => {}, configurable: true });
  return t;
};

const each = (d: DrawnMaps, fn: (t: THREE.Texture) => void): void => {
  if (d.map) fn(d.map);
  for (const t of Object.values(d.data)) fn(t);
};

/** The textures a tile's solids draw, by look key (no React). */
export class MaterialMaps {
  private entries = new Map<string, Entry>();
  private listeners = new Set<() => void>();
  /** Bumped on every change (the snapshot of a reader with no texture of its own). */
  version = 0;

  /** The images of a look, or null (none made yet). */
  drawn = (key: string | null | undefined): DrawnMaps | null => (key ? this.entries.get(key)?.drawn ?? null : null);
  /** The colour image of a look, or null. */
  get = (key: string | null | undefined): THREE.Texture | null => this.drawn(key)?.map ?? null;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  /**
   * Replace the set: a look whose store texture is the same keeps its clone.
   * A look that left hands its clone to a new look over the same store
   * texture (a mapping edit: only the matrix is rewritten, so nothing is
   * uploaded and no material is rebuilt while a size or turn is dragged).
   * Returns whether anything changed; the caller redraws the tile then, since
   * a rewritten matrix re-renders no solid.
   */
  commit(next: ReadonlyMap<string, MaterialMapSource>): boolean {
    let changed = false;
    const left: Entry[] = [];
    for (const [key, e] of this.entries) {
      const n = next.get(key);
      if (n && sameImages(n, e.source)) continue;
      left.push(e);
      this.entries.delete(key);
      changed = true;
    }
    for (const [key, n] of next) {
      if (this.entries.has(key)) continue;
      const i = left.findIndex((e) => sameImages(e.source, n));
      const drawn =
        i >= 0
          ? left.splice(i, 1)[0].drawn
          : newDrawnMaps(
              n.base && sharedClone(n.base),
              Object.fromEntries(Object.entries(n.data ?? {}).map(([kind, base]) => [kind, sharedClone(base, true)])),
            );
      each(drawn, (t) => applyTextureMapping(t, n.texture));
      drawn.normalScale.set(...normalScaleOf(n.texture.normalScale, n.texture.directX));
      this.entries.set(key, { source: n, drawn });
      changed = true;
    }
    for (const e of left) each(e.drawn, (t) => t.dispose());
    if (changed) {
      this.version++;
      for (const fn of [...this.listeners]) fn();
    }
    return changed;
  }

  dispose(): void {
    this.commit(new Map());
  }

  get size(): number {
    return this.entries.size;
  }
}

const ORIGIN = [0, 0, 0] as const;

/**
 * One texture pass: lease the image of every textured material and return
 * the looks whose image has a level made (a surface map joins when its own
 * level is made). Call between renders of a tile
 * (the lease's `begin` / `end` are inside).
 */
export const materialMapSources = (
  model: Pick<SceneModel, 'materials'> & Partial<Pick<SceneModel, 'textures'>>,
  lease: Pick<TextureLease, 'begin' | 'get' | 'end'>,
): Map<string, MaterialMapSource> => {
  const out = new Map<string, MaterialMapSource>();
  lease.begin();
  for (const mat of Object.values(model.materials ?? {})) {
    const texture = mat ? lookOf(model, mat).texture : null;
    if (!texture || out.has(texture.key)) continue;
    // One user per look: material images are small (capped at import), so they are planned as near.
    const base = texture.asset && lease.get(texture.asset.image, { pos: ORIGIN });
    const data: NonNullable<MaterialMapSource['data']> = {};
    for (const { kind } of texture.maps ? TEXTURE_MAP_KINDS : []) {
      const t = texture.maps?.[kind] && lease.get(texture.maps[kind]!.image, { pos: ORIGIN });
      if (t) data[kind] = t;
    }
    const any = Object.keys(data).length > 0;
    if (texture.asset ? base : any) out.set(texture.key, { base, texture, ...(any ? { data } : {}) });
  }
  lease.end();
  return out;
};
