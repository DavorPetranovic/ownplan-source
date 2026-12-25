/**
 * Shared styled-solid renderer for the 3D view (the "3D Styles" feature).
 *
 * Draws one solid body (built by `solidBody.ts` — see there for the smooth-angle
 * crease semantics) honouring the global display prefs: face style (by-material /
 * white / transparent / wireframe) and edge on/off + thickness. Edges use drei
 * `<Line segments>` (LineSegments2 fat lines, same technique as
 * `scene2d/BatchedEdges`) for real pixel widths; faces get a polygon offset while
 * edges are on so coincident lines don't z-fight.
 */
import { useMemo, useState } from 'react';
import * as THREE from 'three';
import { Line } from '@react-three/drei';
import { useStore as useR3fStore, type ThreeEvent } from '@react-three/fiber';
import { CLEAR_COAT_ROUGHNESS, type ResolvedTexture, type SurfaceExtras } from '@core/index';
import { useStore } from '@state/store';
import { useStyle3d } from '../useStyle3d';
import { COLORS } from '../edgeStyle';
import { type SolidBody } from './solidBody';
import { solidClick3d } from './solidClick3d';
import type { PickSource } from './solidBatch';
import { solidBatchPlan, faceColor } from './solidPlan';
import { TINT_USER_DATA, useSolidBatchEntry, useSolidBatcher } from './SolidBatchLayer';
import { TINT_ORDER, tintMaterialProps, tintPatch } from './batchMaterials';
import { drawMaps, type DrawnMaps } from './materialMapSet';
import type { Emissive } from './importedFinish';
import { BLEND_ORDER, CLOTH_PROPS, clothShades, faceProps } from './clothLayers';
import { finishPatch, finishUniforms, isCloth, setFinishUniforms } from './realGloss';
import { useDrawnMaps } from './materialMaps';
import { ensureProjectionUv } from './projectionUv';
import { useGhostOthers } from './ghostOthers';
import { MIRROR_SKIP } from './mirrorHooks';

export { buildSolidBody, buildSolidGeometry, buildEdgePoints, type SolidBody } from './solidBody';

/** Face opacity of the x-ray style. */
const TRANSPARENT_OPACITY = 0.35;
/** Object Editor member focus (v60): every non-focused member ghosts at this
 *  opacity — dimmer than the x-ray style above so the two read as distinct. */
const GHOST_OPACITY = 0.15;

const NO_RAYCAST = { raycast: () => null };
const NO_LINE_RAYCAST = () => null;
const NO_USER_DATA = {};


/**
 * One styled solid: optional face mesh (per the face style) + optional crease
 * outline. `renoTint` (demolition red etc.) is semantic, so it overrides the
 * face colour even in white/transparent styles; wireframe has no faces to tint.
 */
/** SolidMesh renders since load (the stress driver reads it in dev builds as `window.__caddSolidMesh`). */
export const solidMeshRenders = { n: 0 };
if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__caddSolidMesh = solidMeshRenders;

export const SolidMesh = ({
  body,
  color,
  renoTint,
  map,
  maps,
  emissive,
  texture,
  alphaMode,
  metalness = 0.05,
  roughness = 0.85,
  surface,
  position,
  rotation,
  scale,
  opacity = 1,
  selected = false,
  ghost: ghostProp = false,
  onPick,
  pick,
  batch = false,
  unbatchedFaces = false,
  inert = false,
}: {
  body: SolidBody;
  color: string;
  renoTint?: string;
  /** Base-color texture (imported models, v61). Applied only in the
   *  by-material face style — white/transparent deliberately flatten the look;
   *  the geometry must carry a `uv` attribute. A reno tint multiplies over it. */
  map?: THREE.Texture;
  /** The part's own images as one set, `map` among them (imported models, v125):
   *  on the geometry's `uv`, by-material style only. */
  maps?: DrawnMaps | null;
  /** The part's own light (imported models, v125; by-material style only). */
  emissive?: Emissive;
  /** The material's image and surface maps (v116, v122), projected onto the faces from the body's
   *  own face coordinates (projectionUv.ts), so the geometry needs no `uv`.
   *  Like `map`, only the by-material face style draws it, and `map` wins
   *  when both are given. Until the image is ready the flat colour draws. */
  texture?: ResolvedTexture | null;
  /** How the map's alpha channel renders (imported models): `mask` = cutout at
   *  0.5 (foliage cards), `blend` = translucent. Only meaningful with `map`,
   *  so — like the map — only the by-material face style honours it. */
  alphaMode?: 'mask' | 'blend';
  metalness?: number;
  roughness?: number;
  /** Clear coat, glow, reflection strength and glass tint (v122; by-material style only). */
  surface?: SurfaceExtras;
  position?: [number, number, number];
  rotation?: [number, number, number];
  /** Axis scale applied after the rotation (v81: -1 mirrors a flipped door or
   *  window). Faces take it as a group scale; edge points are scaled here, so
   *  the fat lines never sit under a mirroring transform. */
  scale?: [number, number, number];
  /** Material opacity 0..1 (v81 glass). Below 1 the faces blend and skip the
   *  depth buffer, drawn after the opaque solids; cloth (`surface.cloth`)
   *  keeps to the depth buffer (clothLayers.ts). Only the by-material face
   *  style honours it. */
  opacity?: number;
  /** Highlight this solid — the current plan/elevation selection, shown in 3D (v57). */
  selected?: boolean;
  /** Object Editor member focus (v60): render a faint, unpickable silhouette
   *  instead of the normal styled solid — every member but the focused one,
   *  while a focus is active. Overrides the global face style and `selected`
   *  (a ghosted member is by definition not the thing being edited). */
  ghost?: boolean;
  /** A left click on the faces (G34): the 3D view's pick of this solid. The
   *  nearest hit wins (the event stops there); an orbit drag is no click. */
  onPick?: (shiftKey: boolean, clientX: number, clientY: number) => void;
  /** What a left click on the faces selects, by the plan's rules (decision 6;
   *  core `pickCandidate3d`): null selects nothing, the faces still hide what
   *  is behind them. Unlike `onPick` it keeps the solid batched: the bucket's
   *  click resolves the hit to this solid. A function is read at click
   *  time. Ignored when `onPick` is set. */
  pick?: PickSource;
  /** Let the scene's solid batcher draw this solid (SolidBatchLayer): only
   *  for a solid placed at the scene root, since the batch draws in world
   *  space. A selected solid, one with a `map` of its own, or one with
   *  `onPick`, still draws its own faces. */
  batch?: boolean;
  /** With `batch`: only the outline batches, the faces (and a ghost) always
   *  draw here (imported models share one geometry across placements). */
  unbatchedFaces?: boolean;
  /** The faces take no pointer events at all (the free form in edit: its own
   *  pick mesh resolves the clicked face). */
  inert?: boolean;
}) => {
  solidMeshRenders.n++;
  // A canvas that ghosts its solids (a free form in edit, ghostOthers.ts) ghosts this one too,
  // and that ghost keeps its outline (white); a member-focus ghost (the prop) draws faces only.
  const ghostEdges = useGhostOthers();
  const ghost = ghostEdges || ghostProp;
  const style = useStyle3d();
  const { faceStyle, edgeWidth, shadows } = style;
  // The canvas store, no subscription (stage 17: one per solid was a per-tile heap cost); the scene is read at click time.
  const r3f = useR3fStore();
  const sx = scale?.[0] ?? 1;
  const sy = scale?.[1] ?? 1;
  const sz = scale?.[2] ?? 1;
  const scaled = sx !== 1 || sy !== 1 || sz !== 1;

  // Batched: the same faces and outline, drawn by the scene's merged buckets
  // (the decision lives in solidPlan.ts, shared with useBatchSync). The
  // outline of a see-through, textured or pickable solid batches too (it is
  // opaque and takes no clicks); its faces still draw here, so blending keeps
  // its per-object sort and the pick keeps its mesh.
  const batcher = useSolidBatcher();
  // The material's images, once a level of one is made (never over a part's own map).
  const drawn = useDrawnMaps(faceStyle === 'by-material' && !map && !maps ? texture : null);
  const own = faceStyle === 'by-material' ? maps : null;
  const mapOn = faceStyle === 'by-material' && !!map;
  const light = faceStyle === 'by-material' && !selected ? emissive : undefined;
  // The projected image needs the body's face coordinates (made once per geometry).
  useMemo(() => {
    if (drawn) ensureProjectionUv(body.geom);
  }, [drawn, body.geom]);
  // Cloth hides what is behind it fold by fold (depth) and throws a shadow, which glass does not.
  const cloth = faceStyle === 'by-material' && isCloth({ opacity, surface });
  const plan = solidBatchPlan(
    { body, color, renoTint, mapOn: !!map || !!maps, texture: drawn ? texture : null, alphaBlend: alphaMode === 'blend', metalness, roughness, surface, position, rotation, scale, opacity, selected, ghost, ghostEdges, pickable: !!onPick, unbatchedFaces, pick },
    style,
    batch,
    !!batcher,
  );
  const { edgesOn, batchFaces } = plan;
  const alphaBlend = mapOn && alphaMode === 'blend';
  const glass = faceStyle === 'by-material' && opacity < 1;
  const transparent = faceStyle === 'transparent' || alphaBlend || glass;
  const finish =
    faceStyle === 'by-material' ? { metalness, roughness, opacity: glass ? opacity : 1, surface } : { metalness: 0, roughness: 0.9, opacity: 1, surface: undefined };
  // The finish goes through uniforms (realGloss.ts): an edit recompiles nothing.
  const [uniforms] = useState(() => finishUniforms(finish));
  setFinishUniforms(uniforms, finish, !!light);
  const patch = useMemo(() => finishPatch(uniforms), [uniforms]);
  const batched = useSolidBatchEntry(batcher, plan.spec);
  const ownEdges = edgesOn && !batched;
  // A ghost draws its faint faces in every style, wireframe included.
  const ownFaces = (ghost || faceStyle !== 'wireframe') && !(batched && batchFaces);
  // The tuple list is read only for an outline this solid draws itself (a
  // store body builds it on first use).
  const edgePoints = useMemo(
    () =>
      !ownEdges
        ? []
        : scaled
          ? body.edgePoints.map(([x, y, z]): [number, number, number] => [x * sx, y * sy, z * sz])
          : body.edgePoints,
    [ownEdges, body, scaled, sx, sy, sz],
  );
  if (batched && !ownFaces) return null;
  // The click of a solid drawing its own faces: `onPick`, else the commit of
  // `pick` (read from the store at click time, so no subscription per solid).
  const pickSource = pick ?? null;
  const clickPick =
    onPick ??
    (pickSource
      ? (shiftKey: boolean, clientX: number, clientY: number) => {
          const c = typeof pickSource === 'function' ? pickSource() : pickSource;
          if (c) useStore.getState().commitPick3d(c, shiftKey, clientX, clientY);
        }
      : undefined);

  const coat = finish.surface?.clearCoat;
  // A clear coat is three's physical material; the rest of the props are the same.
  const FaceMaterial = coat ? 'meshPhysicalMaterial' : 'meshStandardMaterial';
  // A material's image replaces its colour (three multiplies the colour over the map).
  const faceCol = renoTint ?? (drawn?.map ? '#ffffff' : faceColor(faceStyle, color));
  const tint = glass && !cloth ? finish.surface?.tint : undefined;

  if (ghost) {
    return (
      <group position={position} rotation={rotation}>
        <mesh geometry={body.geom} scale={scale} raycast={() => null}>
          <meshBasicMaterial
            color={COLORS.gridMajor}
            transparent
            opacity={GHOST_OPACITY}
            depthWrite={false}
            side={THREE.DoubleSide}
          />
        </mesh>
        {ownEdges && (
          // The outline of a free form edit ghost: opaque white at the edge width, answering no ray.
          <Line points={edgePoints} segments color={COLORS.ghostEdge3d} lineWidth={edgeWidth} raycast={NO_LINE_RAYCAST} />
        )}
      </group>
    );
  }

  return (
    <group position={position} rotation={rotation}>
      {ownFaces && (
        <mesh
          geometry={body.geom}
          scale={scale}
          castShadow={shadows && (cloth ? clothShades(opacity) : !glass)}
          receiveShadow={shadows}
          {...(cloth ? CLOTH_PROPS : faceProps(glass ? 1 : alphaBlend ? BLEND_ORDER : 0))}
          {...(inert ? NO_RAYCAST : null)}
          // Always handled, even when it selects nothing: a visible solid takes
          // the click like a bucket does, so it never reads as an empty click
          // (which deselects, Viewport3D onPointerMissed).
          onClick={(e: ThreeEvent<MouseEvent>) => solidClick3d(e, () => r3f.getState().scene, clickPick)}
        >
          <FaceMaterial
            // Toggling a texture / alpha mode needs a shader recompile —
            // re-mounting the material on identity change is the reliable way.
            key={own ? `own${own.id}|${alphaMode ?? ''}|${light ? 1 : 0}` : mapOn ? `${(map as THREE.Texture).uuid}|${alphaMode ?? ''}` : drawn ? `maps${drawn.id}` : 'flat'}
            {...(own ? { ...drawMaps(own), emissiveMap: light ? own.emissive : null } : drawn ? drawMaps(drawn) : { map: mapOn ? map : null })}
            {...(coat ? { clearcoat: coat, clearcoatRoughness: finish.surface?.clearCoatRoughness ?? CLEAR_COAT_ROUGHNESS } : null)}
            onBeforeCompile={patch}
            userData={{ finish }}
            // Cutout foliage cards etc.: discard below the glTF default cutoff.
            alphaTest={mapOn && alphaMode === 'mask' ? 0.5 : 0}
            color={faceCol}
            emissive={selected ? COLORS.selected : light?.color ?? '#000000'}
            emissiveIntensity={selected ? 0.28 : light?.intensity ?? 0}
            side={THREE.DoubleSide}
            metalness={finish.metalness}
            roughness={finish.roughness}
            transparent={transparent}
            // The x-ray style dims uniformly; an alpha-BLEND part keeps full
            // opacity — its translucency comes from the map's alpha channel.
            opacity={faceStyle === 'transparent' ? TRANSPARENT_OPACITY : glass ? Math.max(0, opacity) : 1}
            // X-ray: transparent faces skip the depth buffer so edges show through.
            depthWrite={!transparent || cloth}
            // Push faces behind their coincident outline so lines don't z-fight.
            polygonOffset={edgesOn}
            polygonOffsetFactor={1}
            polygonOffsetUnits={1}
          />
        </mesh>
      )}
      {ownFaces && !!tint && (
        <mesh geometry={body.geom} scale={scale} renderOrder={TINT_ORDER} raycast={NO_LINE_RAYCAST} userData={TINT_USER_DATA}>
          <meshBasicMaterial {...tintMaterialProps} onBeforeCompile={tintPatch} color={new THREE.Color('#ffffff').lerp(new THREE.Color(faceCol), tint)} />
        </mesh>
      )}
      {ownEdges && (
        <Line
          points={edgePoints}
          segments
          color={selected ? COLORS.selected : COLORS.edge3d}
          lineWidth={selected ? Math.max(edgeWidth, 2) : edgeWidth}
          userData={selected ? MIRROR_SKIP : NO_USER_DATA}
        />
      )}
    </group>
  );
};
