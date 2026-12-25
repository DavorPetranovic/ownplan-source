/**
 * What the 3D view draws for walls and extrusions, without React (incremental
 * scale stage 7; tested in node).
 *
 * Each function turns a model and the pane's view inputs into a list of
 * solids (body, placement, look), reading the per-element mesh derive
 * (`ElementMeshCache`, shared by every tile) and holding bodies through a
 * {@link BodyLease} on the shared body store. The lists are what Walls3D and
 * Extrusions3D drew before this stage, solid for solid
 * (tests/drawList3d.test.ts compares them with a frozen copy of the old code
 * on medium and large); selection and member focus are applied by the
 * components, outside the derive, as before.
 */
import {
  dropSeamEdges3d,
  isBooleanTarget,
  isGroupHidden,
  isLayerHidden,
  isOperator,
  isRenoHidden,
  renoStyle,
  resolveLook,
  resolveWallBands,
  resolveWallLayers,
  solidPlacements,
  statusOf,
  wallOpeningGaps3d,
  wallSeams3d,
  type Id,
  type PickCandidate,
  type ResolvedTexture,
  type SurfaceExtras,
  type RenoContext,
  type SceneModel,
} from '@core/index';
import { ElementMeshCache, sameSignature } from '@core/mesh/elementMeshCache';
import { type SolidBody } from './solidBody';
import { BodyLease, sharedBodyStore } from './bodyStore';
import { sharedElementMeshes } from './sharedMeshes';
import { drawnWallZ, wallSeamEdges } from './wallSeamZ';

export { sharedElementMeshes };

/** The pane inputs the derive reads (selection and focus are applied later). */
export interface View3dInputs {
  reno: RenoContext | null;
  hiddenLayerIds: Record<Id, boolean>;
  smoothAngle: number;
}

/** One solid as Walls3D / Extrusions3D hand it to SolidMesh (or to the batch). */
export interface SolidItem3d {
  key: string;
  /** The element the solid belongs to (selection, focus). */
  id: Id;
  /** The group instance placing an extrusion (null when ungrouped; walls leave it out). */
  groupId?: Id | null;
  body: SolidBody;
  color: string;
  renoTint?: string;
  metalness: number;
  roughness: number;
  opacity: number;
  /** The material's image (v116). */
  texture?: ResolvedTexture;
  /** The material's clear coat, glow, reflection and tint (v122). */
  surface?: SurfaceExtras;
  position?: [number, number, number];
  rotation?: [number, number, number];
  /** Applied by the component (selection, member focus, the 3D pick), never by the derive. */
  selected?: boolean;
  ghost?: boolean;
  pick?: PickCandidate | null;
}

/**
 * The seam-trimmed outline of each wall, kept per wall while its inputs (the
 * body, its footprint, height range, seams and layers, the angle) are equal,
 * so an unchanged wall keeps its body object from one commit to the next.
 */
export class WallSeamCache {
  private byWall = new Map<Id, { sig: unknown[]; body: SolidBody }>();
  hits = 0;
  builds = 0;

  get(id: Id, sig: unknown[], make: () => SolidBody): SolidBody {
    const hit = this.byWall.get(id);
    if (hit && sameSignature(hit.sig, sig)) {
      this.hits++;
      return hit.body;
    }
    this.builds++;
    const body = make();
    this.byWall.set(id, { sig, body });
    return body;
  }

  prune(keep: ReadonlySet<Id>): void {
    for (const id of this.byWall.keys()) if (!keep.has(id)) this.byWall.delete(id);
  }

  clear(): void {
    this.byWall.clear();
  }
}

export interface WallDerive {
  meshes: ElementMeshCache;
  lease: BodyLease;
  seams: WallSeamCache;
}

/** A fresh derive state (a component's, or a test's cold run). */
export const newWallDerive = (meshes: ElementMeshCache = sharedElementMeshes): WallDerive => ({
  meshes,
  lease: new BodyLease(sharedBodyStore),
  seams: new WallSeamCache(),
});

/** The plain walls the 3D view draws (Walls3D), in model order. */
export const wallItems3d = (model: SceneModel, view: View3dInputs, d: WallDerive): SolidItem3d[] => {
  const { reno, hiddenLayerIds, smoothAngle } = view;
  const meshes = d.meshes.wallMeshes(model);
  const drawn = Object.entries(meshes)
    // A wall that takes part in a boolean op is drawn by BooleanSolids3D.
    .filter(([id]) => !isBooleanTarget(model, id) && !isOperator(model, id))
    // Renovation hide: a demolished wall is gone from the preview too.
    .filter(([id]) => !isRenoHidden(model.walls[id], reno))
    // A wall on a hidden layer is dropped from the preview.
    .filter(([id]) => !isLayerHidden(model.walls[id]?.layerId, hiddenLayerIds));
  // Height range of every drawn wall: a seam hides lines only against a drawn
  // neighbour. A cut wall (drawn by BooleanSolids3D) is a neighbour too.
  const wallZ = drawnWallZ(model, reno, hiddenLayerIds, meshes);
  const bands = resolveWallBands(model);
  const layers = resolveWallLayers(model);
  const seamEdges = wallSeamEdges(model, smoothAngle, meshes);
  const gaps = new Map<Id, ReturnType<typeof wallOpeningGaps3d>>();
  const gapsOf = (w: Id) => {
    let g = gaps.get(w);
    if (!g) gaps.set(w, (g = wallOpeningGaps3d(model, w)));
    return g;
  };
  d.lease.begin();
  const keep = new Set<Id>();
  const out = drawn.map(([id, data]): SolidItem3d => {
    const cached = d.lease.get(data, smoothAngle);
    const ownZ = wallZ.get(id);
    const seams = wallSeams3d(bands, id, (w) => wallZ.get(w), gapsOf, seamEdges.forWall(id), (w) => layers.get(w));
    let body: SolidBody = cached;
    if (ownZ && seams.length > 0) {
      const polys = bands.get(id)?.polys ?? [];
      const own = layers.get(id);
      keep.add(id);
      // A fresh body object over the stored geometry: the seam pass replaces
      // this wall's outline, never the stored one.
      // The stored body is unique per content, so its geometry stands for it.
      body = d.seams.get(id, [cached.geom, polys, ownZ, seams, smoothAngle, own], () => ({
        geom: cached.geom,
        edgePoints: dropSeamEdges3d(cached.edgePoints, polys, ownZ, seams, smoothAngle, own),
      }));
    }
    const wall = model.walls[id];
    const look = resolveLook(model, wall?.materialId);
    // Renovation override tints the 3D body (e.g. demolition red).
    const renoTint = renoStyle(statusOf(wall), reno)?.materialColor;
    return {
      key: id,
      id,
      body,
      color: look.color,
      renoTint,
      metalness: look.metalness,
      roughness: look.roughness,
      opacity: look.opacity,
      ...(look.texture ? { texture: look.texture } : {}),
      ...(look.surface ? { surface: look.surface } : {}),
    };
  });
  d.lease.end();
  d.seams.prune(keep);
  return out;
};

export interface ExtrusionDerive {
  meshes: ElementMeshCache;
  lease: BodyLease;
}

export const newExtrusionDerive = (meshes: ElementMeshCache = sharedElementMeshes): ExtrusionDerive => ({
  meshes,
  lease: new BodyLease(sharedBodyStore),
});

/**
 * Every extrusion placement the 3D view draws (Extrusions3D): each ungrouped
 * solid once, each grouped member once per instance (`solidPlacements`).
 */
export const extrusionItems3d = (model: SceneModel, view: View3dInputs, d: ExtrusionDerive): SolidItem3d[] => {
  const { reno, hiddenLayerIds, smoothAngle } = view;
  const meshes = d.meshes.extrusionMeshes(model);
  d.lease.begin();
  const out: SolidItem3d[] = [];
  for (const p of solidPlacements(model)) {
    // Solids in a boolean op are drawn by BooleanSolids3D (target as its cut
    // body, operator as a ghost), so skip them here.
    if (isBooleanTarget(model, p.extrusionId) || isOperator(model, p.extrusionId)) continue;
    // An instance on a hidden layer is dropped from the preview: either its
    // group's layer, or (per-element layers) the solid's own.
    const group = p.groupId ? model.groups[p.groupId] : null;
    if (group && isGroupHidden(group, hiddenLayerIds)) continue;
    if (isLayerHidden(model.extrusions[p.extrusionId]?.layerId, hiddenLayerIds)) continue;
    // Renovation hide: an instanced member follows its GROUP's status (D3);
    // a top-level solid its own.
    if (isRenoHidden(group ?? model.extrusions[p.extrusionId], reno)) continue;
    const data = meshes[p.extrusionId];
    if (!data) continue;
    const body = d.lease.get(data, smoothAngle);
    const look = resolveLook(model, model.extrusions[p.extrusionId]?.materialId);
    // Renovation override tints the 3D body (group status for instances).
    const renoTint = renoStyle(statusOf(group ?? model.extrusions[p.extrusionId]), reno)?.materialColor;
    out.push({
      key: `${p.groupId ?? 'top'}:${p.extrusionId}${p.copy ? `:${p.copy}` : ''}`,
      id: p.extrusionId,
      groupId: p.groupId,
      body,
      position: p.position,
      rotation: [0, 0, p.rotation],
      color: look.color,
      renoTint,
      metalness: look.metalness,
      roughness: look.roughness,
      opacity: look.opacity,
      ...(look.texture ? { texture: look.texture } : {}),
      ...(look.surface ? { surface: look.surface } : {}),
    });
  }
  d.lease.end();
  return out;
};
