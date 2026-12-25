/**
 * What the 3D view draws for stairs, without React or Three.js (tested in
 * node): which stairs are visible, the world part meshes of one stair with
 * their colours, and the signature its geometry depends on.
 *
 * Part colours are fixed here: what a part without a material of its own
 * (`Stair.materials`) draws in.
 */
import {
  isLayerHidden,
  isRenoHidden,
  resolveStairIn,
  stairSite,
  type Id,
  type MeshData,
  type RenoContext,
  type SceneModel,
  type Stair,
  type StairParams,
  type StairPart,
  type StairSite,
} from '@core/index';

export const STAIR_PART_COLORS: Record<StairPart, string> = {
  concrete: '#b9b9b4',
  tread: '#b08968',
  riser: '#d8d2c6',
  stringer: '#e8e8e4',
  post: '#d9d9d4',
};

/** A body mesh with no part tag (a builder without a part breakdown). */
export const STAIR_BODY_COLOR = '#94a3b8';

export interface StairPart3d {
  /** Unique within its stair. */
  key: string;
  part?: StairPart;
  /** World frame. */
  mesh: MeshData;
  color: string;
}

/** The stairs the 3D view draws: every stair not on a hidden layer and not hidden by the renovation filter or the Navigator eye. */
export const visibleStairs3d = (
  model: Pick<SceneModel, 'stairs'>,
  reno: RenoContext | null,
  hiddenLayerIds: Record<Id, boolean>,
): Stair[] =>
  Object.values(model.stairs ?? {}).filter(
    (st) => !isLayerHidden(st.layerId, hiddenLayerIds) && !isRenoHidden(st, reno),
  );

/** The stair as drawn: its stored record, or that record with `params` in place of the stored ones. */
export const drawnStair = (stair: Stair, params?: StairParams | null): Stair => (params ? { ...stair, params } : stair);

/**
 * Everything the body of a stair depends on, as one string. The store clones
 * the model on every commit, so record identity says nothing; equal strings
 * mean equal part meshes.
 */
export const stairBodyKey = (stair: Stair, site: StairSite): string =>
  JSON.stringify([stair.builder, stair.params, stair.position, stair.rotation, site.baseZ, site.storeyRise]);

/** World part meshes of one stair on a known site, in builder order; [] = no body. */
export const stairParts3dIn = (site: StairSite, stair: Stair): StairPart3d[] =>
  resolveStairIn(site, stair)
    .parts()
    .map(({ part, mesh }, i) => ({
      key: `${part ?? 'body'}:${i}`,
      part,
      mesh,
      color: part ? STAIR_PART_COLORS[part] : STAIR_BODY_COLOR,
    }));

/** World part meshes of one stair in its model; `params` replaces the stored ones when given. */
export const stairParts3d = (
  model: Pick<SceneModel, 'levels'>,
  stair: Stair,
  params?: StairParams | null,
): StairPart3d[] => {
  const drawn = drawnStair(stair, params);
  return stairParts3dIn(stairSite(model, drawn), drawn);
};
