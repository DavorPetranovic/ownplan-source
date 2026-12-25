/**
 * GLB / glTF → textured parts via the shared scene flatten: node transforms
 * baked, per-material chunks split, textures embedded (≤2048px), seams welded
 * (UVs participate on textured chunks), glTF metres scaled to model mm, Y-up
 * remapped to the model's Z-up. Each part keeps its material's name and finish:
 * metalness, roughness, clear coat, transmission as glass, emission, and the
 * normal, metal and roughness, occlusion and emissive images. Which of the two
 * numbers the file leaves open is kept too, and that a sheen says cloth. Not
 * carried: KHR_texture_transform, the sheen itself, specular, second UV sets.
 * A material described only by KHR_materials_pbrSpecularGlossiness, which the
 * loader does not read, is turned into these numbers (specularGlossiness.ts).
 *
 * The file's vertex normals are kept (a primitive without them draws with
 * normals made from its triangles). Welding then joins only vertices that
 * agree on position, UV and normal.
 *
 * Textures/buffers resolve embedded content always; EXTERNAL references
 * (.gltf with a side .bin, image files on disk) resolve only through the
 * import bundle's LoadingManager (multi-select / zip import). Draco needs a
 * wasm decoder we don't ship and fails with a readable error. An image that
 * cannot be loaded (not in the file, damaged, or in the KTX2 format alone) is
 * left out and counted: the rest of the model comes in.
 */

import type { Material } from 'three';
import { GLTFLoader, type GLTFLoaderPlugin, type GLTFParser } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { decodeBinary } from '@core/index';
import { flattenTexturedScene } from './flatten';
import { type ReadImageBytes } from './importImages';
import { type LoadedModel, type LoaderContext } from './importers';
import { glossOnly, specularGlossiness, type GlossMaterialDef } from './specularGlossiness';

/** glTF is metres per spec; the model is millimetres. */
const GLTF_UNIT_MM = 1000;

/** Weld tolerance in source units (metres): 0.1 mm. */
const WELD_TOLERANCE = 1e-4;

/** The images of the file as it holds them: in its buffer, in its text, or beside it. */
const fileImages = (parser: GLTFParser, ctx: LoaderContext): ReadImageBytes => async (map) => {
  const { textures, images } = parser.json as { textures?: { source?: number; extensions?: object }[]; images?: { uri?: string; bufferView?: number }[] };
  const texture = textures?.[parser.associations.get(map)?.textures ?? -1];
  // An extension may name another image than `source`: which one was drawn is not told.
  const image = texture?.extensions ? undefined : images?.[texture?.source ?? -1];
  if (!image) return null;
  try {
    if (image.bufferView !== undefined) return new Uint8Array((await parser.getDependency('bufferView', image.bufferView)) as ArrayBuffer);
    const uri = image.uri ?? '';
    if (!uri.startsWith('data:')) return ctx.companion(uri);
    const at = uri.indexOf(';base64,');
    return at < 0 ? null : decodeBinary(uri.slice(at + 8));
  } catch {
    return null;
  }
};

/** The parts of a file read here to leave out what it names but does not hold. */
interface FileDef {
  textures?: ({ source?: number; extensions?: Record<string, unknown> } | null)[];
  materials?: unknown[];
  meshes?: { primitives?: { material?: unknown }[] }[];
}

/** Takes the fields without a value out of a part of the file: the loader reads into them. The places of a list stay. */
const dropEmpty = (def: unknown): void => {
  if (typeof def !== 'object' || def === null) return;
  for (const [k, v] of Object.entries(def)) {
    if (v === null && !Array.isArray(def)) delete (def as Record<string, unknown>)[k];
    else dropEmpty(v);
  }
};

/** Takes out what stops the loader: empty fields of a material, and the number of a material the file does not hold. */
const dropUnheld = ({ materials, meshes }: FileDef): void => {
  dropEmpty(materials);
  for (const mesh of meshes ?? []) for (const p of mesh?.primitives ?? []) if (p && p.material !== undefined && !materials?.[p.material as number]) delete p.material;
};

/** The images of a material the import keeps; nobody misses the others. */
const KEPT = new Set(['map', 'normalMap', 'metalnessMap', 'roughnessMap', 'aoMap', 'emissiveMap']);

/** The textures of a file left out of the import, by their number in it. */
interface LeftOut {
  unread: Set<unknown>;
  /** Those with an image in the KTX2 format alone. */
  ktx2: Set<unknown>;
}

/**
 * An image the file names but does not hold, or that does not read, counts as none and is noted in `left`; the loader
 * would stop the import. A texture may hold its image in several formats: when the one the loader takes first does not
 * read, the plain one is drawn.
 */
const missingTextures =
  (left: LeftOut) =>
  (parser: GLTFParser): GLTFLoaderPlugin => {
    const def = parser.json as FileDef;
    dropUnheld(def);
    // Every image of a material is asked for here; a plugin's own `loadTexture` comes after the loader's, which already fail.
    const assign = parser.assignTexture.bind(parser);
    parser.assignTexture = async (params, name, map, space) => {
      const load = async (): ReturnType<typeof assign> => {
        try {
          return await assign(params, name, map, space);
        } catch {
          return null;
        }
      };
      const texture = def.textures?.[map.index];
      const others = texture?.extensions;
      let loaded = await load();
      if (!loaded && texture && others && texture.source !== undefined) {
        delete texture.extensions;
        (parser as unknown as { cache: { remove: (key: string) => void } }).cache.remove(`texture:${map.index}`);
        loaded = await load();
      }
      if (!loaded && KEPT.has(name)) (others?.KHR_texture_basisu && texture?.source === undefined ? left.ktx2 : left.unread).add(map.index);
      return loaded;
    };
    return { name: 'OWNPLAN_missing_textures' };
  };

export const loadGlb = (buffer: ArrayBuffer, ctx: LoaderContext): Promise<LoadedModel> =>
  new Promise((resolve, reject) => {
    const left: LeftOut = { unread: new Set(), ktx2: new Set() };
    new GLTFLoader(ctx.manager).register(missingTextures(left)).register(specularGlossiness).parse(
      buffer,
      '',
      (gltf) => {
        const materials = (gltf.parser.json as { materials?: GlossMaterialDef[] }).materials;
        /** Index of a loaded material in the file; undefined for the loader's stand-in. */
        const inFile = (mat: Material): number | undefined => gltf.parser.associations.get(mat)?.materials;
        const unset = (mat: Material): ('metalness' | 'roughness')[] => {
          const def = materials?.[inFile(mat) ?? -1];
          const gloss = glossOnly(def);
          if (gloss) return gloss.specularGlossinessTexture ? ['roughness'] : [];
          const pbr = def?.pbrMetallicRoughness;
          return [...(Number.isFinite(pbr?.metallicFactor) ? [] : ['metalness' as const]), ...(Number.isFinite(pbr?.roughnessFactor) ? [] : ['roughness' as const])];
        };
        ctx
          .settled()
          .then(() =>
            flattenTexturedScene(
              gltf.scene,
              { unitScale: GLTF_UNIT_MM, yUpToZUp: true, keepNormals: true, unset, imageBytes: fileImages(gltf.parser, ctx) },
              WELD_TOLERANCE,
              // A primitive with no material draws in the loader's default (white): not a source colour.
              (mat) => inFile(mat) !== undefined,
            ),
          )
          .then((loaded) => {
            const unreadImages = (loaded.unreadImages ?? 0) + left.unread.size;
            return { ...loaded, ...(unreadImages > 0 ? { unreadImages } : {}), ...(left.ktx2.size > 0 ? { ktx2Images: left.ktx2.size } : {}) };
          })
          .then(resolve, (err) => reject(err instanceof Error ? err : new Error(String(err))));
      },
      (err) =>
        reject(
          new Error(
            `Could not read glTF file (${err instanceof Error ? err.message : String(err)}). ` +
              'Embedded-buffer files (.glb) always load; a .gltf with external files needs them ' +
              'imported together (multi-select or zip); Draco compression is not supported.',
          ),
        ),
    );
  });
