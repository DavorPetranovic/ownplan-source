/**
 * STL (binary + ascii) → MeshData. STL is a bare facet soup: every triangle
 * carries its own three vertices, so welding is what recovers a connected
 * surface (and with it sane crease/silhouette edges). Engineering STLs are
 * conventionally Z-up and unitless — imported 1:1 as mm, no axis remap; the
 * record's `scaleFactor` is the escape hatch for other unit conventions.
 */

import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { assertTriangles, geometryToPart, leftOutTriangles, weldGeometry } from './flatten';
import { type LoadedModel, type LoaderContext } from './importers';

/** Weld tolerance in source units (assumed mm): 0.01 mm. */
const WELD_TOLERANCE = 1e-2;

export const loadStl = (buffer: ArrayBuffer, _ctx: LoaderContext): Promise<LoadedModel> =>
  new Promise((resolve, reject) => {
    try {
      const geometry = new STLLoader().parse(buffer);
      const welded = weldGeometry(geometry, WELD_TOLERANCE);
      const part = geometryToPart(welded, { unitScale: 1, yUpToZUp: false });
      const droppedTriangles = leftOutTriangles(geometry, welded);
      geometry.dispose();
      welded.dispose();
      assertTriangles(part.mesh, droppedTriangles);
      resolve({ parts: [{ mesh: part.mesh, uvs: null }], textures: [], ...(droppedTriangles > 0 ? { droppedTriangles } : {}) });
    } catch (err) {
      reject(
        new Error(`Could not read STL file (${err instanceof Error ? err.message : String(err)}).`),
      );
    }
  });
