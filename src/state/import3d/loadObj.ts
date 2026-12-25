/**
 * OBJ → textured parts. When the import bundle carries the `mtllib` companion
 * (multi-select or zip), materials are parsed with MTLLoader and their
 * `map_Kd` textures resolve through the bundle's LoadingManager — a bare
 * single-file OBJ imports untextured exactly as before. OBJ is conventionally
 * Y-up (DCC tools) and unitless — remapped to Z-up, imported 1:1 as mm; the
 * record's `scaleFactor` is the escape hatch for metre-authored files.
 * Multi-`usemtl` objects split per material through the shared flatten.
 */

import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { flattenTexturedScene } from './flatten';
import { type LoadedModel, type LoaderContext } from './importers';

/** Weld tolerance in source units (assumed mm): 0.01 mm. */
const WELD_TOLERANCE = 1e-2;

export const loadObj = async (buffer: ArrayBuffer, ctx: LoaderContext): Promise<LoadedModel> => {
  let root;
  // Material names some companion MTL defines: a `usemtl` without one draws in
  // the loader's default (white), which is not a source colour.
  const defined = new Set<string>();
  try {
    const text = new TextDecoder().decode(buffer);
    const loader = new OBJLoader(ctx.manager);
    // Companion materials: every `mtllib` line whose file travelled in the
    // bundle. Later libs merge over earlier ones (OBJ semantics).
    for (const line of text.matchAll(/^[ \t]*mtllib[ \t]+(.+?)[ \t\r]*$/gm)) {
      const mtlBytes = ctx.companion(line[1]);
      if (!mtlBytes) continue;
      const creator = new MTLLoader(ctx.manager).parse(new TextDecoder().decode(mtlBytes), '');
      creator.preload();
      for (const name of Object.keys(creator.materialsInfo)) defined.add(name);
      loader.setMaterials(creator);
    }
    root = loader.parse(text);
  } catch (err) {
    throw new Error(`Could not read OBJ file (${err instanceof Error ? err.message : String(err)}).`);
  }
  await ctx.settled();
  return flattenTexturedScene(root, { unitScale: 1, yUpToZUp: true }, WELD_TOLERANCE, (mat) => defined.has(mat.name));
};
