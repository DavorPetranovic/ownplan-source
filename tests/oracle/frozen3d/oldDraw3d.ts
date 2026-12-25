// FROZEN copy of what Walls3D and Extrusions3D derived per commit at a096661e (before
// incremental scale stage 7): the memo bodies of the two components, wallSeamZ.ts, and
// buildExtrusionMesh / extrusionRegion from src/core/mesh/extrude.ts and src/core/slabs.ts,
// verbatim but for imports and the body cache (a body is built per call: SolidBodyCache
// only ever handed back a body equal to a fresh build). Wall bodies come from the frozen
// wallMesh.ts. The stage 7 draw-list oracle (tests/drawList3d.test.ts) compares the new
// derive with this. Do not edit: pinned by hash in that test.
import {
  DEFAULT_MATERIAL_ID,
  booleanMeshes,
  dropSeamEdges3d,
  extrudeOutline,
  extrudeTaperedOutline,
  isBooleanTarget,
  isGroupHidden,
  isLayerHidden,
  isOperator,
  isRenoHidden,
  meshZRange,
  mergeMeshes,
  renoStyle,
  resolveMaterial,
  resolveWallBands,
  resolveWallLayers,
  solidPlacements,
  statusOf,
  tiltMeshInPlace,
  wallOpeningGaps3d,
  wallSeams3d,
  type Extrusion,
  type Id,
  type MeshData,
  type RenoContext,
  type SceneModel,
} from '@core/index';
import { profileRing, baseZOfExtrusion } from '@core/model';
import { resolveHeight, resolveTiltAngle } from '@core/mesh/height';
import { stairwellRings } from '@core/slabs';
import { polyBool } from '@core/blocks/polygon-boolean-2d';
import type { MultiPoly } from '@core/geometry/polyTypes';
import { buildEdgePoints, buildSolidBody, type SolidBody } from '../../../src/render/scene3d/solidBody';
import { wallMeshes } from './wallMesh';

type Pt3 = [number, number, number];

// --- src/core/slabs.ts extrusionRegion
const extrusionRegion = (m: SceneModel, ex: Extrusion, height: number = ex.height): MultiPoly => {
  const outer = profileRing(m, ex.outerProfileId);
  if (outer.length < 3) return [];
  const holes = (ex.holeProfileIds ?? []).map((id) => profileRing(m, id)).filter((h) => h.length >= 3);
  const stored: MultiPoly = [{ outer, holes }];
  const wells = stairwellRings(m, ex, height);
  if (wells.length === 0) return stored;
  const r = polyBool('difference', stored, wells.map((w) => ({ outer: w, holes: [] })));
  return r.ok ? r.value : stored;
};

// --- src/core/mesh/extrude.ts buildExtrusionMesh, extrusionMeshes
export const buildExtrusionMesh = (model: SceneModel, extrusion: Extrusion): MeshData | null => {
  const outerRaw = profileRing(model, extrusion.outerProfileId);
  if (outerRaw.length < 3) return null;
  const height = resolveHeight(model, extrusion);
  const baseZ = baseZOfExtrusion(model, extrusion.id);
  const holes = (extrusion.holeProfileIds ?? []).map((id) => profileRing(model, id));
  const taper = extrusion.taperAngle ?? 0;
  if (taper === 0 && !extrusion.tilt && stairwellRings(model, extrusion, height).length > 0) {
    return mergeMeshes(
      extrusionRegion(model, extrusion, height)
        .map((p) => extrudeOutline(p.outer, p.holes, baseZ, height))
        .filter((x): x is MeshData => !!x),
    );
  }
  const mesh = taper !== 0
    ? extrudeTaperedOutline(outerRaw, holes, baseZ, height, taper)
    : extrudeOutline(outerRaw, holes, baseZ, height);
  if (mesh && extrusion.tilt) tiltMeshInPlace(mesh, { ...extrusion.tilt, angle: resolveTiltAngle(model, extrusion) }, baseZ);
  return mesh;
};

export const extrusionMeshes = (model: SceneModel): Record<Id, MeshData> => {
  const out: Record<Id, MeshData> = {};
  for (const ex of Object.values(model.extrusions)) {
    const mesh = buildExtrusionMesh(model, ex);
    if (mesh) out[ex.id] = mesh;
  }
  return out;
};

// --- src/render/scene3d/wallSeamZ.ts
const wallSeamEdges = (model: SceneModel, smoothAngleDeg: number) => {
  const cuts = booleanMeshes(model);
  const plain = wallMeshes(model);
  const cache = new Map<string, Pt3[] | undefined>();
  const edges = (w: string): Pt3[] | undefined => {
    if (!cache.has(w)) {
      const data = cuts[w] ?? plain[w];
      cache.set(w, data ? buildEdgePoints(data, smoothAngleDeg) : undefined);
    }
    return cache.get(w);
  };
  const shaped = (w: string): boolean => !!cuts[w] || !!model.walls[w]?.topRoofId;
  return {
    forWall:
      (own: string) =>
      (w: string): Pt3[] | undefined =>
        shaped(own) || shaped(w) ? edges(w) : undefined,
  };
};

const drawnWallZ = (model: SceneModel, reno: RenoContext | null, hiddenLayerIds: Record<Id, boolean>): Map<string, { min: number; max: number }> => {
  const out = new Map<string, { min: number; max: number }>();
  for (const [id, data] of Object.entries(wallMeshes(model))) {
    if (isOperator(model, id) && !isBooleanTarget(model, id)) continue;
    if (isRenoHidden(model.walls[id], reno)) continue;
    if (isLayerHidden(model.walls[id]?.layerId, hiddenLayerIds)) continue;
    const z = meshZRange(data);
    if (z) out.set(id, z);
  }
  return out;
};

export interface OldItem {
  key: string;
  id: Id;
  body: SolidBody;
  color: string;
  renoTint?: string;
  metalness: number;
  roughness: number;
  opacity: number;
  position?: [number, number, number];
  rotation?: [number, number, number];
}

// --- src/render/scene3d/Walls3D.tsx memo
export const oldWallItems = (model: SceneModel, reno: RenoContext | null, hiddenLayerIds: Record<Id, boolean>, smoothAngle3d: number): OldItem[] => {
  const meshes = wallMeshes(model);
  const drawn = Object.entries(meshes)
    .filter(([id]) => !isBooleanTarget(model, id) && !isOperator(model, id))
    .filter(([id]) => !isRenoHidden(model.walls[id], reno))
    .filter(([id]) => !isLayerHidden(model.walls[id]?.layerId, hiddenLayerIds));
  const wallZ = drawnWallZ(model, reno, hiddenLayerIds);
  const bands = resolveWallBands(model);
  const layers = resolveWallLayers(model);
  const seamEdges = wallSeamEdges(model, smoothAngle3d);
  return drawn.map(([id, data]) => {
    const cached = buildSolidBody(data, smoothAngle3d);
    const body: SolidBody = { geom: cached.geom, edgePoints: cached.edgePoints };
    const ownZ = wallZ.get(id);
    const seams = wallSeams3d(
      bands,
      id,
      (w) => wallZ.get(w),
      (w) => wallOpeningGaps3d(model, w),
      seamEdges.forWall(id),
      (w) => layers.get(w),
    );
    if (ownZ && seams.length > 0) {
      body.edgePoints = dropSeamEdges3d(body.edgePoints, bands.get(id)?.polys ?? [], ownZ, seams, smoothAngle3d, layers.get(id));
    }
    const wall = model.walls[id];
    const mat = model.materials[wall?.materialId ?? DEFAULT_MATERIAL_ID];
    const renoTint = renoStyle(statusOf(wall), reno)?.materialColor;
    // SolidMesh defaults for the props Walls3D left out.
    return { key: id, id, body, color: mat?.color ?? '#94a3b8', renoTint, metalness: mat?.metalness ?? 0.05, roughness: mat?.roughness ?? 0.85, opacity: 1 };
  });
};

// --- src/render/scene3d/Extrusions3D.tsx memo
export const oldExtrusionItems = (model: SceneModel, reno: RenoContext | null, hiddenLayerIds: Record<Id, boolean>, smoothAngle3d: number): OldItem[] => {
  const meshes = extrusionMeshes(model);
  const bodies = new Map<Id, SolidBody>();
  const bodyOf = (id: Id): SolidBody | null => {
    const data = meshes[id];
    if (!data) return null;
    let b = bodies.get(id);
    if (!b) bodies.set(id, (b = buildSolidBody(data, smoothAngle3d)));
    return b;
  };
  return solidPlacements(model)
    .filter((p) => {
      if (isBooleanTarget(model, p.extrusionId) || isOperator(model, p.extrusionId)) return false;
      const group = p.groupId ? model.groups[p.groupId] : null;
      if (group && isGroupHidden(group, hiddenLayerIds)) return false;
      if (isLayerHidden(model.extrusions[p.extrusionId]?.layerId, hiddenLayerIds)) return false;
      return !isRenoHidden(group ?? model.extrusions[p.extrusionId], reno);
    })
    .map((p) => {
      const body = bodyOf(p.extrusionId);
      if (!body) return null;
      const mat = resolveMaterial(model, p.extrusionId);
      const group = p.groupId ? model.groups[p.groupId] : null;
      const renoTint = renoStyle(statusOf(group ?? model.extrusions[p.extrusionId]), reno)?.materialColor;
      return {
        key: `${p.groupId ?? 'top'}:${p.extrusionId}${p.copy ? `:${p.copy}` : ''}`,
        id: p.extrusionId,
        body,
        position: p.position,
        rotation: [0, 0, p.rotation] as [number, number, number],
        color: mat?.color ?? '#94a3b8',
        renoTint,
        metalness: mat?.metalness ?? 0.05,
        roughness: mat?.roughness ?? 0.85,
        opacity: mat?.opacity ?? 1,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
};

// --- src/render/scene3d/SolidMesh.tsx: what one SolidMesh registered with the batcher and
// what it drew itself (the props Walls3D and Extrusions3D passed; no map, no pick).
export interface OldStyle {
  faceStyle: 'by-material' | 'white' | 'transparent' | 'wireframe';
  edges: boolean;
  edgeWidth: number;
  shadows: boolean;
}

export const oldSolidMeshDraw = (
  it: OldItem & { selected?: boolean; ghost?: boolean },
  style: OldStyle,
  hasBatcher: boolean,
) => {
  const { faceStyle, edges, edgeWidth, shadows } = style;
  const { body, opacity, selected = false, ghost = false } = it;
  const edgesOn = (edges || faceStyle === 'wireframe' || selected) && body.edgePoints.length > 0;
  const mapOn = false;
  const alphaBlend = false;
  const glass = faceStyle === 'by-material' && opacity < 1;
  const transparent = faceStyle === 'transparent' || alphaBlend || glass;
  const batchEdges = true && hasBatcher && !ghost && !selected;
  const batchFaces = batchEdges && !mapOn && !transparent && faceStyle !== 'wireframe';
  const faceColor = faceStyle === 'white' || faceStyle === 'transparent' ? '#ffffff' : it.color;
  const spec = batchEdges
    ? {
        geom: batchFaces ? body.geom : null,
        face: batchFaces
          ? {
              color: it.renoTint ?? faceColor,
              metalness: faceStyle === 'by-material' ? it.metalness : 0,
              roughness: faceStyle === 'by-material' ? it.roughness : 0.9,
              polygonOffset: edgesOn,
              castShadow: shadows,
              receiveShadow: shadows,
            }
          : null,
        edgePoints: edgesOn ? body.edgePoints : null,
        edge: edgesOn ? { color: 'EDGE3D', width: edgeWidth } : null,
      }
    : null;
  const batched = hasBatcher && !!spec;
  const ownEdges = edgesOn && !batched;
  const ownFaces = faceStyle !== 'wireframe' && !(batched && batchFaces);
  const drawsNothing = batched && !ownFaces;
  return { spec, ownEdges: !drawsNothing && ownEdges, ownFaces: !drawsNothing && ownFaces, ghost: !drawsNothing && ghost };
};
