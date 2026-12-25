/**
 * How a styled solid draws (no React; incremental scale stage 7): the batch
 * entry it hands the scene's batcher, and whether that entry covers all of it.
 * Since stage 9 see-through faces (glass, the x-ray style) and member-focus
 * ghosts batch too: glass and x-ray into see-through palette buckets with
 * SolidMesh's opacity and draw order, a ghost as a palette flag that the
 * buckets' ghost pass draws.
 *
 * SolidMesh and the layers that push their solids through `useBatchSync`
 * both decide here, so a solid draws the same whichever path carries it: a
 * solid that is fully batched draws nothing of its own, any other one renders
 * a SolidMesh (which batches what it can, as before).
 */
import { type FaceStyle3D, type ResolvedTexture, type SurfaceExtras } from '@core/index';
import { COLORS } from '../edgeStyle';
import { batchPickOf, placementMatrix, type BatchEntrySpec, type EdgeSource, type FaceLook, type PickSource } from './solidBatch';
import type { SolidBody } from './solidBody';
import { ensureProjectionUv } from './projectionUv';
import { isCloth } from './realGloss';

const WHITE_FACE = '#ffffff';
/** Face opacity of the x-ray style (SolidMesh's TRANSPARENT_OPACITY). */
export const TRANSPARENT_OPACITY = 0.35;

export const faceColor = (style: FaceStyle3D, color: string): string =>
  style === 'white' || style === 'transparent' ? WHITE_FACE : color;

/** The 3D style fields the plan reads. */
export interface PlanStyle {
  faceStyle: FaceStyle3D;
  edges: boolean;
  edgeWidth: number;
  shadows: boolean;
}

/** The SolidMesh props the plan reads. */
export interface PlanSolid {
  body: SolidBody;
  color: string;
  renoTint?: string;
  /** A base-colour texture of the part's own is applied (by-material style
   *  with a map, imported models): the faces draw themselves. */
  mapOn?: boolean;
  /** The material's image (v116), given once a level of it is ready to draw:
   *  in the by-material style the faces batch into the image's class. */
  texture?: ResolvedTexture | null;
  /** The map's alpha blends. */
  alphaBlend?: boolean;
  metalness?: number;
  roughness?: number;
  /** Clear coat, glow, reflection and tint (v122); the by-material style draws them. */
  surface?: SurfaceExtras;
  position?: readonly [number, number, number];
  rotation?: readonly [number, number, number];
  scale?: readonly [number, number, number];
  opacity?: number;
  selected?: boolean;
  ghost?: boolean;
  /** With `ghost`: the outline still draws, in opaque white at the edge width
   *  (the solids around a free form in edit, ghostOthers.ts). A member-focus
   *  ghost leaves it off and draws faces only. */
  ghostEdges?: boolean;
  /** An own click handler (SolidMesh `onPick`): the faces draw themselves. */
  pickable?: boolean;
  /** What a 3D click selects (decision 6): carried by the batch entry, so the
   *  faces stay batched. Undefined: the entry selects nothing. A function is
   *  read at click time. */
  pick?: PickSource;
  /** The faces always draw themselves, also as a ghost; only the outline
   *  batches. Imported models: every placement of a mesh draws one shared
   *  geometry, which the batch would copy per placement into world space
   *  (stage 9 review; instancing is stage 16). */
  unbatchedFaces?: boolean;
}

/** A body's crease edges without building the tuple list a store body makes lazily. */
export const bodyEdges = (body: SolidBody): EdgeSource => {
  const flat = (body as { edges?: Float32Array }).edges;
  return flat instanceof Float32Array ? flat : body.edgePoints;
};

const edgeCount = (e: EdgeSource): number => e.length;

export interface SolidPlan {
  /** The batch entry, or null when nothing of this solid batches. */
  spec: BatchEntrySpec | null;
  /** The entry carries the faces (else the solid draws its own). */
  batchFaces: boolean;
  /** The outline is drawn (edges on, wireframe or selected, and there is one). */
  edgesOn: boolean;
  /** A batcher draws all of it: the solid renders nothing itself. */
  fullyBatched: boolean;
}

/** The decisions of a plan, without the entry (no matrix is built). */
export interface SolidFlags {
  edgesOn: boolean;
  /** Anything of this solid batches (its outline at least). */
  batchEdges: boolean;
  batchFaces: boolean;
  fullyBatched: boolean;
}

/**
 * The decisions of one solid's plan. `batch` is the SolidMesh prop (a solid at
 * the scene root), `hasBatcher` whether the scene has one.
 */
export const solidFlags = (p: PlanSolid, style: PlanStyle, batch: boolean, hasBatcher: boolean): SolidFlags => {
  const { faceStyle, edges } = style;
  const selected = !!p.selected;
  // A selected solid always shows its outline (so it reads even in a solid style).
  const edgesOn = (edges || faceStyle === 'wireframe' || selected) && edgeCount(bodyEdges(p.body)) > 0;
  const mapOn = faceStyle === 'by-material' && !!p.mapOn;
  const alphaBlend = mapOn && !!p.alphaBlend;
  // A ghost draws in the buckets' ghost pass whatever the style, never
  // picked. Member focus: its faces only. Around a free form in edit
  // (`ghostEdges`): its outline too, wherever the style draws outlines; that
  // outline batches like a shown one, also when the faces draw on their own.
  if (p.ghost) {
    const g = batch && hasBatcher && !p.unbatchedFaces;
    const ghostEdgesOn = !!p.ghostEdges && (edges || faceStyle === 'wireframe') && edgeCount(bodyEdges(p.body)) > 0;
    return { edgesOn: ghostEdgesOn, batchEdges: g || (ghostEdgesOn && batch && hasBatcher), batchFaces: g, fullyBatched: g };
  }
  // The outline of a pickable solid, or of one with a map of its own, batches
  // too (it is opaque and takes no clicks); its faces still draw on their own.
  // A material's image batches (its class carries the image). See-through faces
  // (glass, x-ray) batch into see-through buckets unless the see-through
  // comes from a blending texture. Cloth draws its own faces, selected or not:
  // it hides what is behind it fold by fold (depth first) and throws a shadow.
  const cloth = faceStyle === 'by-material' && isCloth(p);
  const batchEdges = batch && hasBatcher && !selected;
  const batchFaces = batchEdges && !p.pickable && !p.unbatchedFaces && !mapOn && !alphaBlend && !cloth && faceStyle !== 'wireframe';
  return { edgesOn, batchEdges, batchFaces, fullyBatched: batchEdges && (faceStyle === 'wireframe' || batchFaces) };
};

/** The plan of one solid: its flags and, when anything batches, its entry. */
export const solidBatchPlan = (p: PlanSolid, style: PlanStyle, batch: boolean, hasBatcher: boolean): SolidPlan => {
  const { faceStyle, edgeWidth, shadows } = style;
  const f = solidFlags(p, style, batch, hasBatcher);
  const { edgesOn, batchFaces } = f;
  const metalness = p.metalness ?? 0.05;
  const roughness = p.roughness ?? 0.85;
  const opacity = p.opacity ?? 1;
  const glass = faceStyle === 'by-material' && opacity < 1;
  // SolidMesh's face opacity: x-ray dims uniformly, glass keeps its own.
  const faceOpacity = faceStyle === 'transparent' ? TRANSPARENT_OPACITY : glass ? Math.max(0, opacity) : 1;
  const texture = faceStyle === 'by-material' && !p.mapOn ? p.texture ?? null : null;
  // The image is projected from the body's face coordinates (made once per geometry).
  if (texture && batchFaces) ensureProjectionUv(p.body.geom);
  const spec: BatchEntrySpec | null = p.ghost
    ? f.batchEdges
      ? {
          geom: batchFaces ? p.body.geom : null,
          // A ghost keeps the class its shown faces would have (when they would
          // batch), so entering and leaving focus are palette writes.
          face: batchFaces ? ghostFaceLook(p, style) : null,
          // The outline of a free form edit ghost keeps the slot of the shown
          // outline (same points, same width): only its palette colour changes.
          edgePoints: edgesOn ? bodyEdges(p.body) : null,
          edge: edgesOn ? { color: COLORS.ghostEdge3d, width: edgeWidth } : null,
          matrix: placementMatrix(p.position, p.rotation, p.scale),
          ghost: true,
        }
      : null
    : f.batchEdges
      ? {
          geom: batchFaces ? p.body.geom : null,
          face: batchFaces
            ? {
                // A material's image replaces its colour (the tint multiplies over it).
                color: p.renoTint ?? (texture?.asset ? WHITE_FACE : faceColor(faceStyle, p.color)),
                metalness: faceStyle === 'by-material' ? metalness : 0,
                roughness: faceStyle === 'by-material' ? roughness : 0.9,
                polygonOffset: edgesOn,
                castShadow: shadows && !glass,
                receiveShadow: shadows,
                opacity: faceOpacity,
                renderOrder: glass ? 1 : 0,
                ...(texture ? { map: texture.key } : {}),
                ...(faceStyle === 'by-material' && p.surface ? { surface: p.surface } : {}),
              }
            : null,
          edgePoints: edgesOn ? bodyEdges(p.body) : null,
          edge: edgesOn ? { color: COLORS.edge3d, width: edgeWidth } : null,
          matrix: placementMatrix(p.position, p.rotation, p.scale),
          ...(batchFaces && p.pick !== undefined ? { pick: batchPickOf(p.pick) } : {}),
        }
      : null;
  return { spec, batchFaces, edgesOn, fullyBatched: f.fullyBatched };
};

/** The face look a ghost is filed under: its shown look when that is an opaque batched one, else a fixed class. */
const ghostFaceLook = (p: PlanSolid, style: PlanStyle): FaceLook => {
  const shown = solidBatchPlan({ ...p, ghost: false, ghostEdges: false, selected: false, pickable: false }, style, true, true).spec?.face;
  if (shown && (shown.opacity ?? 1) >= 1) return shown;
  return { color: COLORS.gridMajor, metalness: 0, roughness: 0.9, polygonOffset: false, castShadow: false, receiveShadow: false, opacity: 1, renderOrder: 0 };
};
