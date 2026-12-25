/**
 * Format registry + multi-file entry for external 3D model import. Each loader
 * adapts one format onto the internal contract: per-texture parts (`MeshData`
 * + optional UVs) in model units (mm), Z-up, local frame, plus an embedded
 * texture pool. An import is a file SET — one model file plus optional
 * companions (.mtl, texture images, .bin), picked together or zipped — routed
 * to the loaders through a {@link LoaderContext} built on the bundle layer.
 * Adding a format = one loader + one registry row.
 */

import { type LoadingManager } from 'three';
import { type EmbeddedTexture, type ImportedModelFormat, type ImportedPartFinish, type MeshData } from '@core/index';
import { createBundle, expandFiles, fileExtension } from './bundle';
import { loadGlb } from './loadGlb';
import { loadFbx } from './loadFbx';
import { load3ds } from './load3ds';
import { loadStl } from './loadStl';
import { loadObj } from './loadObj';

/** One loader-produced part: geometry + optional UVs + texture-pool index. */
export interface LoadedModelPart {
  mesh: MeshData;
  uvs: Float32Array | null;
  /** The file's vertex normals as core octNormals codes, two a vertex (glTF). */
  normals?: Uint16Array | null;
  texture?: number;
  /** Source material's alpha mode (mask = cutout, blend = translucent). */
  alpha?: 'mask' | 'blend';
  /** Source base colour `#rrggbb` sRGB (untextured parts). */
  color?: string;
  /** Source opacity below 1 (absent = opaque). */
  opacity?: number;
  /** Source material name, image tint and finish (glTF). */
  material?: string;
  tint?: string;
  finish?: ImportedPartFinish;
}

/** What a format loader returns: per-texture parts + the embedded texture pool. */
export interface LoadedModel {
  parts: LoadedModelPart[];
  textures: EmbeddedTexture[];
  /** Source materials whose opacity fell under the floor and imported opaque (absent = none). */
  faintOpacity?: number;
  /** Images stored with fewer pixels than the file has (absent = none). */
  smallerImages?: number;
  /** Bytes of the images when they stay over what one model should take (absent = within it). */
  heavyImages?: number;
  /** Images left out because the file set does not hold them or they do not read (absent = none). */
  unreadImages?: number;
  /** Images left out because the file has them in the KTX2 format alone (absent = none). */
  ktx2Images?: number;
  /** Triangles left out because a corner has no readable position (absent = none). */
  droppedTriangles?: number;
}

/** What the import changed of the file, for the user; null when nothing. */
export const importRemark = (m: Pick<ImportedFile, 'name' | 'smallerImages' | 'heavyImages' | 'unreadImages' | 'ktx2Images' | 'droppedTriangles'>): string | null => {
  const many = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`;
  const said = [
    ...(m.smallerImages ? [`${many(m.smallerImages, 'image')} made smaller to keep the project light enough to save`] : []),
    ...(m.heavyImages ? [`its images still take ${Math.round(m.heavyImages / 1e6)} MB, and the project may be too large to save`] : []),
    ...(m.unreadImages ? [`${many(m.unreadImages, 'image')} that could not be read left out`] : []),
    ...(m.ktx2Images ? [`${many(m.ktx2Images, 'image')} in the KTX2 format left out, which is not supported`] : []),
    ...(m.droppedTriangles ? [`${many(m.droppedTriangles, 'triangle')} without a readable position left out`] : []),
  ];
  return said.length > 0 ? `${m.name}: ${said.join('; ')}.` : null;
};

/** What a loader gets besides the primary file's bytes (see bundle.ts). */
export interface LoaderContext {
  /** Redirects relative-path URL requests into the picked file set. */
  manager: LoadingManager;
  /** A companion file's bytes by case-insensitive basename, or null. */
  companion: (name: string) => Uint8Array | null;
  /** Resolves once every async load the manager started has finished. */
  settled: () => Promise<void>;
}

export interface ImportedFile extends LoadedModel {
  format: ImportedModelFormat;
  fileName: string;
  /** Display name: the file stem. */
  name: string;
}

interface FormatEntry {
  format: ImportedModelFormat;
  load: (buffer: ArrayBuffer, ctx: LoaderContext) => Promise<LoadedModel>;
}

const REGISTRY: Record<string, FormatEntry> = {
  glb: { format: 'glb', load: loadGlb },
  gltf: { format: 'glb', load: loadGlb },
  fbx: { format: 'fbx', load: loadFbx },
  obj: { format: 'obj', load: loadObj },
  '3ds': { format: '3ds', load: load3ds },
  stl: { format: 'stl', load: loadStl },
};

/** Which entry of a mixed file set is THE model (registry declaration order). */
const PRIMARY_ORDER = Object.keys(REGISTRY);

/** Companion extensions worth accepting alongside a model file. */
const COMPANION_EXTS = ['zip', 'mtl', 'bin', 'png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp'];

/** Accept attribute for the file input: models + companions. */
export const IMPORT_ACCEPT = [...Object.keys(REGISTRY), ...COMPANION_EXTS]
  .map((ext) => `.${ext}`)
  .join(',');

/** Human-readable list of supported model extensions (errors, tooltips). */
export const supportedFormats = (): string[] => Object.keys(REGISTRY);

/**
 * Import one user-picked file SET (a single model file, model + companions, or
 * a zip of an export folder) into a flattened, textured model. Throws
 * (rejects) with a user-readable message when no supported model file is in
 * the set or the model file is unreadable.
 */
export const importModelFiles = async (files: File[]): Promise<ImportedFile> => {
  const entries = await expandFiles(files);
  const primary = PRIMARY_ORDER.map((ext) => entries.find((e) => fileExtension(e.name) === ext)).find(Boolean);
  if (!primary) {
    throw new Error(
      `No supported 3D model file in the selection — supported: ${supportedFormats().join(', ')} ` +
        '(plus companion .mtl / texture files, or one zip containing them).',
    );
  }
  const entry = REGISTRY[fileExtension(primary.name)];
  const bundle = createBundle(entries);
  try {
    const buffer = primary.bytes.buffer.slice(
      primary.bytes.byteOffset,
      primary.bytes.byteOffset + primary.bytes.byteLength,
    ) as ArrayBuffer;
    const loaded = await entry.load(buffer, bundle);
    const base = primary.name.split(/[\\/]/).pop() ?? primary.name;
    const dot = base.lastIndexOf('.');
    return {
      ...loaded,
      format: entry.format,
      fileName: base,
      name: dot > 0 ? base.slice(0, dot) : base,
    };
  } finally {
    bundle.dispose();
  }
};