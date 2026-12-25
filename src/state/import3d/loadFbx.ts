/**
 * FBX (binary + ascii) → textured parts via the shared scene flatten.
 * FBXLoader converts to Y-up and centimetre-referenced units (it applies the
 * file's UnitScaleFactor; FBX's native unit is cm), so the convert step is
 * ×10 to mm + the Y-up → Z-up remap; node/root transforms the loader sets are
 * baked by the flatten's matrixWorld pass. Embedded media loads directly;
 * external texture files resolve through the import bundle (multi-select /
 * zip). Skinned meshes and animations flatten to static geometry.
 */

import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { flattenTexturedScene } from './flatten';
import { type LoadedModel, type LoaderContext } from './importers';

/** FBXLoader output is centimetre-scaled; the model is millimetres. */
const FBX_UNIT_MM = 10;

/** Weld tolerance in source units (cm): 0.01 mm. */
const WELD_TOLERANCE = 1e-3;

export const loadFbx = async (buffer: ArrayBuffer, ctx: LoaderContext): Promise<LoadedModel> => {
  let root;
  try {
    root = new FBXLoader(ctx.manager).parse(buffer, '');
  } catch (err) {
    throw new Error(`Could not read FBX file (${err instanceof Error ? err.message : String(err)}).`);
  }
  await ctx.settled();
  return flattenTexturedScene(root, { unitScale: FBX_UNIT_MM, yUpToZUp: true }, WELD_TOLERANCE);
};
