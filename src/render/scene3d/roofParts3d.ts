/**
 * What the 3D view draws for roofs, without React or Three.js (tested in
 * node): which roofs are visible, the world part meshes of one roof with its
 * material colour, and the signature its geometry depends on.
 */
import {
  LOOK_BASE,
  resolveLook,
  isLayerHidden,
  isRenoHidden,
  resolveRoof,
  roofOpeningLocalParts,
  roofAccessoryParts,
  roofPartMeshes,
  roofPitch,
  roofPlateZ,
  type Id,
  type MeshData,
  type RenoContext,
  type ResolvedTexture,
  type SurfaceExtras,
  type RoofPartsModel,
  type Roof,
  type SceneModel,
} from '@core/index';

/** A roof with no material (and no default material in the model). */
export const ROOF_FALLBACK_COLOR = '#94a3b8';

export interface RoofPart3d {
  /** Unique within its roof. */
  key: string;
  /** World frame. */
  mesh: MeshData;
  /** A part's own colour (v101 fascia, gutter, lining, downpipes, skylights); absent = the roof's. */
  color?: string;
  /** 0..1 (skylight glass); absent = opaque. */
  opacity?: number;
  /** The finish and image of a skylight part's project material. */
  metalness?: number;
  roughness?: number;
  texture?: ResolvedTexture;
  surface?: SurfaceExtras;
}

/** What a part draws with beside its colour. */
type RoofPartLook = Pick<RoofPart3d, 'color' | 'opacity' | 'metalness' | 'roughness' | 'texture' | 'surface'>;

/** The roofs the 3D view draws: every roof not on a hidden layer and not hidden by the renovation filter or the Navigator eye. */
export const visibleRoofs3d = (
  model: Pick<SceneModel, 'roofs'>,
  reno: RenoContext | null,
  hiddenLayerIds: Record<Id, boolean>,
): Roof[] =>
  Object.values(model.roofs ?? {}).filter((r) => !isLayerHidden(r.layerId, hiddenLayerIds) && !isRenoHidden(r, reno));

/** The colour of a roof: its material's, else the model's default material. */
export const roofColor3d = (model: Pick<SceneModel, 'materials'>, roof: Roof): string =>
  resolveLook(model, roof.materialId, { ...LOOK_BASE, color: ROOF_FALLBACK_COLOR }).color;

/**
 * Everything the body of a roof depends on, as one string: the record's own
 * geometry fields, the resolved pitch (a linked parameter) and the plate Z (the
 * storey elevation). Equal strings mean equal part meshes.
 */
export const roofBodyKey = (model: Pick<SceneModel, 'levels' | 'parameters' | 'openingTypes'>, roof: Roof): string =>
  JSON.stringify([
    roof.fascia,
    roof.gutter,
    roof.soffit,
    roof.downpipes,
    roof.openings,
    // A skylight type's revision, and the lowest storey (where downpipes end).
    (roof.openings ?? []).map((o) => (o.typeId ? model.openingTypes?.[o.typeId]?.rev ?? null : null)),
    Math.min(...Object.values(model.levels).map((l) => l.elevation)),
    roof.footprint,
    roof.edges,
    roof.overhang,
    roof.vergeOverhang,
    roof.thickness,
    roof.solver,
    roofPitch(model, roof),
    roofPlateZ(model, roof),
  ]);

/**
 * What the skylight parts of a roof look like, by part key: their types'
 * project materials. Apart from the body key, so a colour edit places and
 * creases no mesh again.
 */
export const roofOpeningLooks3d = (model: RoofPartsModel, roof: Roof): Map<string, RoofPartLook> =>
  new Map(
    (roof.openings ?? []).flatMap((o) =>
      roofOpeningLocalParts(model, roof, o).map((p) => [`opening:${o.id}:${p.key}`, { color: p.color, opacity: p.opacity, metalness: p.metalness, roughness: p.roughness, texture: p.texture, surface: p.surface }] as const),
    ),
  );

/** World part meshes of one roof: one per plane piece (openings cut), then its parts (v101); [] = unsolved. */
export const roofParts3d = (model: RoofPartsModel, roof: Roof): RoofPart3d[] => {
  const res = resolveRoof(model, roof);
  return [
    ...roofPartMeshes(res).map((mesh, i) => ({ key: `part:${i}`, mesh })),
    ...roofAccessoryParts(model, roof, res).map((p) => ({ key: p.key, mesh: p.mesh, color: p.color, opacity: p.opacity, metalness: p.metalness, roughness: p.roughness, ...(p.texture ? { texture: p.texture } : {}), ...(p.surface ? { surface: p.surface } : {}) })),
  ];
};
