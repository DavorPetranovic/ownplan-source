/**
 * Height range of every wall the 3D view draws as a solid body, for the seam
 * rule (`wallSeams3d`): a wall hides the lines on a join only against a
 * neighbour that is drawn. Plain walls are drawn by Walls3D and cut walls
 * (boolean targets) by BooleanSolids3D; both passes read this one map, so a
 * join between a plain and a cut wall loses its line on both sides. A wall that
 * is only a cutter is a ghost, and a hidden wall is absent: neither counts.
 *
 * A cut wall is measured on its un-cut body (no wait on the boolean engine). A
 * cutter that removes the join itself is not accounted for.
 *
 * Both read the wall bodies from the per-element derive every 3D layer and
 * tile shares (stage 7), so a commit meshes each changed wall once.
 */
import {
  booleanMeshes,
  meshZRange,
  isBooleanTarget,
  isOperator,
  isRenoHidden,
  isLayerHidden,
  type MeshData,
  type RenoContext,
  type SceneModel,
} from '@core/index';
import { buildEdgePoints } from './solidBody';
import { sharedElementMeshes } from './sharedMeshes';

type Pt3 = [number, number, number];

/**
 * The drawn outline of the walls on a seam, for the body-to-body seam rule
 * (`wallSeams3d` `edgesOf`). `forWall(own)` gives the lookup for one wall's
 * seams: a neighbour's outline when that neighbour or the wall itself is cut
 * by a solid operation (the cut body when the boolean engine has it), and
 * nothing for a seam between two plain walls, which keeps the height rule.
 * Outlines are built on first use and shared by both wall passes' calls.
 */
export const wallSeamEdges = (
  model: SceneModel,
  smoothAngleDeg: number,
  plain: Record<string, MeshData> = sharedElementMeshes.wallMeshes(model),
) => {
  const cuts = booleanMeshes(model);
  const cache = new Map<string, Pt3[] | undefined>();
  const edges = (w: string): Pt3[] | undefined => {
    if (!cache.has(w)) {
      const data = cuts[w] ?? plain[w];
      cache.set(w, data ? buildEdgePoints(data, smoothAngleDeg) : undefined);
    }
    return cache.get(w);
  };
  // A wall trimmed to a roof (v92) has no flat top either: match its seams body to body too.
  const shaped = (w: string): boolean => !!cuts[w] || !!model.walls[w]?.topRoofId;
  return {
    forWall:
      (own: string) =>
      (w: string): Pt3[] | undefined =>
        shaped(own) || shaped(w) ? edges(w) : undefined,
  };
};

export const drawnWallZ = (
  model: SceneModel,
  reno: RenoContext | null,
  hiddenLayerIds: Parameters<typeof isLayerHidden>[1],
  meshes: Record<string, MeshData> = sharedElementMeshes.wallMeshes(model),
): Map<string, { min: number; max: number }> => {
  const out = new Map<string, { min: number; max: number }>();
  for (const [id, data] of Object.entries(meshes)) {
    if (isOperator(model, id) && !isBooleanTarget(model, id)) continue; // a ghost
    if (isRenoHidden(model.walls[id], reno)) continue;
    if (isLayerHidden(model.walls[id]?.layerId, hiddenLayerIds)) continue;
    const z = meshZRange(data);
    if (z) out.set(id, z);
  }
  return out;
};
