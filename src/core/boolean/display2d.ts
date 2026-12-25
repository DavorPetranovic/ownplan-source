/**
 * The cut bodies of Solid Element Operations for the 2D outputs (plan cut,
 * sections, elevations, sheets and their SVG / PDF export).
 *
 * The 3D view draws a boolean target from its evaluated body
 * (`booleanMeshes`, BooleanSolids3D) and a terrain target from its display
 * slices (`terrainCutSurfaces`, Terrain3D). The 2D paths read the SAME cached
 * results through these helpers, so a drawing never re-runs the CSG: a call
 * costs the chain's content key (the operand meshes and their hashes), the
 * same price the 3D scene pays on a model change.
 *
 * Fallback, as in 3D: while the CSG engine loads ('pending') or when a chain
 * failed, there is no cut body and the caller draws the plain body.
 */
import { type SceneModel, type Id, type Extrusion } from '../types';
import { type MeshData, type SlabLayerMesh, extrudeOutline } from '../mesh/extrude';
import { booleanMesh } from './evaluate';
import { terrainCutSurfaces } from '../terrain/cutSurfaces';
import { meshBoolean3D } from '../blocks/mesh-boolean-3d';
import { slabLayerBands } from '../slabs';

/** Per-layer splits of a cut body, keyed on the cached body and the band layout. */
const layerSplitCache = new WeakMap<MeshData, { key: string; layers: SlabLayerMesh[] | null }>();

/**
 * A typed slab's cut body split into its layers (G23): the body intersected
 * with each layer's z band, so a slab cut by a void still fills and hatches
 * every layer in its own material. The top band reaches up to the body's top
 * and the bottom band down to its bottom, so a union that adds material above
 * or below the slab stays in the outer layers. Null when the slab has no
 * bands (tilted, tapered) or the CSG engine is not ready; the caller then
 * draws the one body. Cached on the body, which the chain cache keeps stable.
 */
export const slabCutBodyLayers = (model: SceneModel, ex: Extrusion, body: MeshData): SlabLayerMesh[] | null => {
  const bands = slabLayerBands(model, ex);
  const csg = meshBoolean3D.current();
  if (!bands || bands.length === 0 || !csg) return null;
  const key = [meshBoolean3D.key(), ...bands.map((b) => `${b.index}:${b.z0}:${b.z1}:${b.layer.materialId ?? ''}`)].join('|');
  const hit = layerSplitCache.get(body);
  if (hit && hit.key === key) return hit.layers;
  const p = body.positions;
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]);
    y0 = Math.min(y0, p[i + 1]); y1 = Math.max(y1, p[i + 1]);
    z0 = Math.min(z0, p[i + 2]); z1 = Math.max(z1, p[i + 2]);
  }
  let layers: SlabLayerMesh[] | null = [];
  if (Number.isFinite(x0)) {
    const pad = 10;
    const ring: [number, number][] = [[x0 - pad, y0 - pad], [x1 + pad, y0 - pad], [x1 + pad, y1 + pad], [x0 - pad, y1 + pad]];
    // Bands run top (index 0) to bottom.
    const top = Math.min(...bands.map((b) => b.index));
    const bottom = Math.max(...bands.map((b) => b.index));
    for (const b of bands) {
      const lo = b.index === bottom ? Math.min(b.z0, z0 - pad) : b.z0;
      const hi = b.index === top ? Math.max(b.z1, z1 + pad) : b.z1;
      if (!(hi > lo)) continue;
      const slab = extrudeOutline(ring, [], lo, hi - lo);
      if (!slab) continue;
      const r = csg.combine({ target: body, ops: [{ op: 'intersect', mesh: slab }] });
      if (!r.ok) {
        meshBoolean3D.report(r);
        layers = null;
        break;
      }
      if (r.value.mesh.indices.length === 0) continue;
      layers.push({ index: b.index, ...(b.layer.materialId ? { materialId: b.layer.materialId } : {}), mesh: r.value.mesh });
    }
  }
  layerSplitCache.set(body, { key, layers });
  return layers;
};

/** The solid ids that are a boolean target (one pass over the ops). */
export const booleanTargetIds = (model: SceneModel): Set<Id> => {
  const out = new Set<Id>();
  for (const op of Object.values(model.solidOps ?? {})) out.add(op.targetId);
  return out;
};

/**
 * The cut body of a solid (extrusion, wall, revolve, sweep, loft, beam or column) that is a
 * boolean target, or null: not a target, the engine is loading, or the cut
 * failed. Terrains are handled by {@link terrainCutMesh2d}.
 */
export const solidCutBody = (model: SceneModel, id: Id, targets?: Set<Id>): MeshData | null => {
  if (id in model.terrains) return null;
  if (targets ? !targets.has(id) : !booleanTargetIds(model).has(id)) return null;
  return booleanMesh(model, id);
};

/**
 * The surface a terrain target displays after its cut, as one open mesh: the
 * surviving top (every region slice) plus the exposed earth, the same faces
 * Terrain3D draws (the closure's hidden base cap and skirts never reach it).
 *
 * - `null`: no cut body (not a target, the engine is loading, or the cut
 *   failed): the caller draws the plain terrain.
 * - `{ mesh: null }`: a valid cut that left nothing to draw.
 */
export const terrainCutMesh2d = (model: SceneModel, id: Id, targets?: Set<Id>): { mesh: MeshData | null } | null => {
  const t = model.terrains[id];
  if (!t) return null;
  if (targets ? !targets.has(id) : !booleanTargetIds(model).has(id)) return null;
  const surfaces = terrainCutSurfaces(model, t);
  if (!surfaces) return null;
  // The top slices share one vertex buffer: take each buffer once and
  // concatenate the indices that reference it.
  const byBuffer = new Map<Float32Array, Uint32Array[]>();
  for (const s of surfaces) {
    if (s.indices.length === 0) continue;
    const list = byBuffer.get(s.positions);
    if (list) list.push(s.indices);
    else byBuffer.set(s.positions, [s.indices]);
  }
  if (byBuffer.size === 0) return { mesh: null };
  let nPos = 0;
  let nIdx = 0;
  for (const [p, lists] of byBuffer) {
    nPos += p.length;
    for (const l of lists) nIdx += l.length;
  }
  const positions = new Float32Array(nPos);
  const indices = new Uint32Array(nIdx);
  let po = 0;
  let io = 0;
  for (const [p, lists] of byBuffer) {
    positions.set(p, po);
    const base = po / 3;
    for (const l of lists) for (let i = 0; i < l.length; i++) indices[io++] = l[i] + base;
    po += p.length;
  }
  return { mesh: { positions, indices } };
};
