/**
 * 3DS (old 3D Studio chunk format) → textured parts via the shared scene
 * flatten. 3DS is Z-up (Max heritage) — no axis remap — and carries no
 * reliable unit metadata, so it imports 1:1 as mm with the record's
 * `scaleFactor` as the escape hatch (the STL convention). Texture references
 * are external filenames only (never embedded), so textures resolve solely
 * through the import bundle (multi-select / zip).
 */

import { type Material, type Mesh, type MeshPhongMaterial, type Object3D } from 'three';
import { TDSLoader } from 'three/examples/jsm/loaders/TDSLoader.js';
import { flattenTexturedScene } from './flatten';
import { type LoadedModel, type LoaderContext } from './importers';

/** Weld tolerance in source units (assumed mm): 0.01 mm. */
const WELD_TOLERANCE = 1e-2;

/**
 * TDSLoader reads a material colour chunk with `setRGB(r / 255, ...)` and no
 * colour space, so the display (sRGB) bytes land in three's LINEAR working
 * space, and the sRGB hex the flatten writes would encode them a second time
 * (#002f68 became #0077ab). Reinterpret each material's colour as sRGB, once
 * per material (materials are shared between meshes). The first colour
 * sub-chunk the loader reads is the gamma one (COLOR_24 / COLOR_F) in the
 * files 3ds Max writes; a file holding only the LIN_ variant would come out
 * slightly dark, an accepted edge.
 */
const srgbColorsFromBytes = (root: Object3D): void => {
  const seen = new Set<Material>();
  root.traverse((o) => {
    const m = (o as Mesh).material;
    if (!m) return;
    for (const mat of Array.isArray(m) ? m : [m]) {
      if (seen.has(mat)) continue;
      seen.add(mat);
      (mat as MeshPhongMaterial).color?.convertSRGBToLinear();
    }
  });
};

export const load3ds = async (buffer: ArrayBuffer, ctx: LoaderContext): Promise<LoadedModel> => {
  let root;
  try {
    root = new TDSLoader(ctx.manager).parse(buffer, '');
  } catch (err) {
    throw new Error(`Could not read 3DS file (${err instanceof Error ? err.message : String(err)}).`);
  }
  await ctx.settled();
  srgbColorsFromBytes(root);
  // Every 3DS material entry is named; a mesh without one keeps the loader's unnamed default (white).
  return flattenTexturedScene(root, { unitScale: 1, yUpToZUp: false }, WELD_TOLERANCE, (mat) => mat.name !== '');
};
