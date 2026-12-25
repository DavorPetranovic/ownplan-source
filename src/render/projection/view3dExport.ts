/**
 * 3D views on sheets (G22): the hidden-line block over a 3D view's solids,
 * seen from its saved camera (core `view3dHlrMeshes` maps them into the
 * camera's image frame). The pure core exporters cannot run the HLR engine
 * (three.js), so the export commands call {@link precomputeView3d} and pass
 * the result in the print options, as they do for section beyond lines.
 *
 * Results are cached on a content hash of the projected meshes (the active
 * adapter's key included, as hlrCache keys them): exporting the same sheet
 * twice, or two sheets showing one view, runs the projection once; any model
 * edit the view can see, or a camera change, changes the key.
 */
import { type Id, type MeshData, type SceneModel, type View, meshKey, modelViewOf, view3dHlrMeshes } from '@core/index';
import { hiddenLineProjection } from '../blocks/hidden-line-projection';
import { hlrSegmentsNow } from './hlrCache';

const cache = new Map<string, Float32Array>();
const CACHE_CAP = 16;

/** The content key a 3D view's projection is cached under. */
export const view3dKey = (meshes: readonly MeshData[]): string => `${hiddenLineProjection.key()}|v3d:${meshKey([...meshes])}`;

/** The visible edges of a 3D view (stride 4, its image frame), from the cache when its content is unchanged. */
export const view3dSegments = (m: SceneModel, view: View, meshes: MeshData[] = view3dHlrMeshes(m, view)): Float32Array => {
  const key = view3dKey(meshes);
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  // The sheet drawing caches the same projection under the view id (sheetDrawing.tsx useView3d).
  const segs = meshes.length ? hlrSegmentsNow(meshes, 'plan', view.id) : new Float32Array(0);
  cache.set(key, segs);
  if (cache.size > CACHE_CAP) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return segs;
};

/**
 * The visible edges of every 3D view placed on `sheetIds`, keyed by view id,
 * for the print options' `view3d`. A view the engine cannot project prints an
 * empty frame; the rest of the sheet still prints.
 */
export const precomputeView3d = (model: SceneModel, sheetIds: Id[]): Record<Id, Float32Array> => {
  const out: Record<Id, Float32Array> = {};
  for (const sheetId of sheetIds) {
    const sheet = model.sheets[sheetId];
    if (!sheet) continue;
    for (const vp of Object.values(sheet.viewports)) {
      const view = modelViewOf(model, vp);
      // One printed as a picture has no lines to find.
      if (!view || view.kind !== '3d' || vp.picture || out[view.id]) continue;
      try {
        out[view.id] = view3dSegments(model, view);
      } catch {
        // Left out: the frame prints empty.
      }
    }
  }
  return out;
};

/** Test hook: drop every cached projection. */
export const resetView3dCache = (): void => cache.clear();
